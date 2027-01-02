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

// Never round long identifiers or coerce objects into displayed text.
function numericId(value: unknown) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const id = plainId(value)
  return /^[1-9]\d*$/.test(id) ? id : null
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null
}

function rows(list: unknown, myId: string, inspecting?: (row: unknown) => void) {
  if (!Array.isArray(list)) invalid()
  const out = new Map<string, Conversation>()
  for (const row of list) {
    inspecting?.(row)
    const session = row?.session ?? row
    const id = plainId(field(session?.sessionId ?? session?.cid))
    if (!id) invalid()
    if (out.has(id)) continue
    const last = row.lastMessage ?? row.lastMsg ?? session.lastMessage ?? session.lastMsg
    const message = last?.message ?? last
    const ext = message?.extension
    const receiver = numericId(row.receiverId ?? session.receiverId)
    const sender = numericId(ext?.senderUserId ?? message?.sender?.uid)
    const peer = receiver && receiver !== myId ? receiver : sender && sender !== myId ? sender : null
    const name = peer === receiver ? text(row.receiverNick ?? session.receiverNick) : text(ext?.reminderTitle)
    const unread = row.unreadCount ?? session.unreadCount
    const itemId = numericId(row.itemId ?? session.itemId ?? session.extension?.itemId)
    const conversation = n.conversation({
      id,
      peer: peer ? n.userRef({ id: peer, name, url: userUrl(peer) }) : null,
      unread:
        (typeof unread === 'number' || typeof unread === 'string') && /^\d+$/.test(String(unread)) && Number.isSafeInteger(Number(unread))
          ? Number(unread)
          : null,
      last_message: text(last?.contentSummary) ?? text(last?.summary) ?? text(ext?.reminderContent) ?? text(message?.content?.custom?.summary),
      updated_at: n.time(session.lastMsgTime ?? row.lastMsgTime ?? last?.createdAt ?? message?.createAt),
    })
    out.set(id, Object.assign(conversation, { item_id: itemId }))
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

// Never reflect arbitrary keys (a map key may itself be an account or session ID).
const shapeKeys = [
  'code',
  'success',
  'data',
  'result',
  'list',
  'items',
  'models',
  'userConvs',
  'conversations',
  'conversationList',
  'userConvModels',
  'sessions',
  'hasMore',
  'nextCursor',
  'cursor',
  'next',
  'session',
  'sessionId',
  'cid',
  'conversation',
  'conversationId',
  'userConv',
  'receiverId',
  'unreadCount',
  'lastMessage',
  'lastMsg',
  'lastMsgTime',
  'itemId',
  'extension',
]

function shape(value: unknown, depth = 0): unknown {
  if (value === null) return 'null'
  if (Array.isArray(value))
    return { type: 'array', length: value.length, ...(depth < 3 && value.length ? { first: shape(value[0], depth + 1) } : {}) }
  if (typeof value !== 'object' || depth >= 3) return typeof value
  const fields = shapeKeys.filter((k) => Object.hasOwn(value, k))
  return {
    type: 'object',
    fields: Object.fromEntries(fields.map((k) => [k, shape((value as Record<string, unknown>)[k], depth + 1)])),
    other_count: Object.keys(value).length - fields.length,
  }
}

export async function newest(x: Xianyu, cursor: string | null) {
  const raw = cursor ?? FIRST_CURSOR
  const start = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(start) || start <= 0) throw new CatbusError('USAGE', '请使用 newest 返回的正整数游标')
  let im: Awaited<ReturnType<typeof openIm>> | undefined
  let stage = 'CONNECT'
  let body: any
  let row: unknown
  try {
    im = await openIm(x)
    stage = 'READY'
    await im.ready()
    stage = 'REPLY'
    body = (await im.request(newestFrame(start))).body
    stage = 'BODY'
    if (!body || typeof body !== 'object' || Array.isArray(body)) invalid()
    stage = 'STATUS'
    if ([400600001, '400600001', 429, '429'].includes(body.code)) throw new CatbusError('RISK_CONTROL', '已停止')
    if ((body.code != null && ![0, '0', 200, '200'].includes(body.code)) || (body.success != null && ![true, 1, '1', 'true'].includes(body.success)))
      invalid()
    stage = 'LIST'
    if (!Array.isArray(body.userConvs)) invalid()
    stage = 'ROW'
    const list = rows(body.userConvs, x.myId, (value) => {
      row = value
    })
    stage = 'MORE'
    if (!more(body)) return paged(list, null, false)
    stage = 'CURSOR'
    const digits = field(body.nextCursor)
    if (!/^\d+$/.test(digits)) invalid()
    const next = Number(digits)
    if (!list.length || !Number.isSafeInteger(next) || next <= 0 || next >= start) invalid()
    return paged(list, next, true)
  } catch (err) {
    // Even errors without detail can carry server text, notably an IM 401.
    const code = err instanceof CatbusError ? err.code : 'UPSTREAM'
    throw new CatbusError(code, '闲鱼最近会话查询未完成，已停止', {
      detail: { stage, ...(body !== undefined ? { body: shape(body) } : {}), ...(stage === 'ROW' ? { row: shape(row) } : {}) },
    })
  } finally {
    im?.close()
  }
}
