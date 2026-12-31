import { CatbusError } from '../../../core/errors.js'
import * as n from '../../../core/normalize.js'
import { paged } from '../../../core/toolkit.js'
import type { Conversation } from '../../../core/schemas.js'
import { sessionSync } from './api.js'
import type { Xianyu } from './client.js'
import { FIRST_CURSOR, newestFrame, openIm, plainId } from './im.js'
import { userUrl } from './profile.js'

function invalid(): never {
  throw new CatbusError('UPSTREAM', '闲鱼返回了无法识别的会话列表或游标')
}

function field(value: unknown): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) invalid()
  if (typeof value !== 'number' && typeof value !== 'string') invalid()
  const s = String(value)
  if (!/^[\w@.-]{1,128}$/.test(s)) invalid()
  return s
}

function rows(list: unknown, myId: string) {
  if (!Array.isArray(list)) invalid()
  const out = new Map<string, Conversation>()
  for (const row of list) {
    const session = row?.session ?? row
    const id = plainId(field(session?.sessionId ?? session?.cid))
    if (!id) invalid()
    if (out.has(id)) continue
    const last = row.lastMessage ?? row.lastMsg ?? session.lastMsg
    const peer = plainId(row.receiverId ?? session.receiverId)
    out.set(
      id,
      n.conversation({
        id,
        peer: peer && peer !== myId ? n.userRef({ id: peer, name: row.receiverNick ?? session.receiverNick, url: userUrl(peer) }) : null,
        unread: n.count(row.unreadCount ?? session.unreadCount),
        last_message: n.str(last?.contentSummary ?? last?.summary),
        updated_at: n.time(session.lastMsgTime ?? last?.createdAt),
      }),
    )
  }
  return [...out.values()]
}

function more(body: any) {
  if ([true, 1, '1', 'true'].includes(body?.hasMore)) return true
  if ([false, 0, '0', 'false', undefined, null].includes(body?.hasMore)) return false
  return invalid()
}

function syncCursor(raw: string) {
  try {
    if (raw.length > 400 || !/^s\.[\w-]+$/.test(raw)) throw Error()
    const pair: unknown = JSON.parse(Buffer.from(raw.slice(2), 'base64url').toString())
    if (!Array.isArray(pair) || pair.length !== 2) throw Error()
    const [index, id] = pair
    return { sortIndex: field(index), sessionId: field(id) }
  } catch {
    throw new CatbusError('USAGE', '请使用上次 msg list 返回的摘要游标')
  }
}

export async function summaries(x: Xianyu, cursor: string | null) {
  const prev = cursor === null ? undefined : syncCursor(cursor)
  const { data } = await sessionSync(x, prev)
  const list = rows(data?.sessions, x.myId)
  if (!more(data)) return paged(list, null, false)
  const index = field(data.nextSortIndex ?? data.sortIndex)
  const id = field(data.nextSessionId ?? data.sessionId)
  if (!list.length || (prev?.sortIndex === index && prev.sessionId === id)) invalid()
  return paged(list, 's.' + Buffer.from(JSON.stringify([index, id])).toString('base64url'), true)
}

export async function newest(x: Xianyu, cursor: string | null) {
  const raw = cursor ?? FIRST_CURSOR
  const start = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(start) || start <= 0) throw new CatbusError('USAGE', '请使用 newest 返回的正整数游标')
  const im = await openIm(x)
  try {
    await im.ready()
    const { body } = await im.request(newestFrame(start))
    if (String(body?.code) === '400600001') throw new CatbusError('RISK_CONTROL', '闲鱼会话查询被限流，已停止')
    if (body?.code != null && !['0', '200'].includes(String(body.code))) invalid()
    const list = rows(body?.userConvs, x.myId)
    if (!more(body)) return paged(list, null, false)
    const next = Number(field(body.nextCursor))
    if (!list.length || !Number.isSafeInteger(next) || next <= 0 || next >= start) invalid()
    return paged(list, next, true)
  } catch (err) {
    // IMPaaS 错误可能携带服务端返回的会话正文。
    if (err instanceof CatbusError && err.detail) throw new CatbusError(err.code, '闲鱼会话查询未完成，已停止')
    throw err
  } finally {
    im.close()
  }
}
