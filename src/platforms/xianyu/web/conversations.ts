import { jsonLoads } from '../../../core/py.js'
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

// Only the explicit single-chat envelope is eligible. Never search a row recursively for IDs.
function participant(raw: any) {
  return numericId(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.uid : raw)
}

type RowReason =
  | 'TYPE_UNSUPPORTED'
  | 'CHAT_STRUCTURE'
  | 'MIXED_ENVELOPE'
  | 'VISIBILITY_UNKNOWN'
  | 'CID_FORMAT'
  | 'FIRST_FORMAT'
  | 'SECOND_FORMAT'
  | 'PAIR_DUPLICATE'
  | 'SELF_FORMAT'
  | 'SELF_NOT_MEMBER'
  | 'EXTENSION_INVALID'
  | 'SELLER_FORMAT'
  | 'SELLER_CONFLICT'
  | 'ROW_CONFLICT'

function idClass(value: unknown) {
  if (value == null || value === '') return 'MISSING'
  if (typeof value === 'number') return Number.isSafeInteger(value) ? 'NON_POSITIVE' : 'UNSAFE_NUMBER'
  if (typeof value !== 'string') return 'NON_SCALAR'
  if (/^0(?:@goofish)?$/.test(value)) return 'ZERO'
  if (/^0\d+(?:@goofish)?$/.test(value)) return 'LEADING_ZERO'
  if (/^[1-9]\d*@/.test(value)) return 'OTHER_SUFFIX'
  return 'NON_DECIMAL'
}

// Only this local exception can supply extra diagnostic fields. Never propagate server detail.
class RowFailure extends Error {
  constructor(
    readonly reason: RowReason,
    readonly format?: ReturnType<typeof idClass>,
  ) {
    super('Invalid conversation row')
  }
}

function memberId(raw: any, reason: 'FIRST_FORMAT' | 'SECOND_FORMAT' | 'SELLER_FORMAT') {
  const id = participant(raw)
  if (!id) throw new RowFailure(reason, idClass(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.uid : raw))
  return id
}

function chatExtension(value: unknown): Record<string, unknown> {
  if (value == null) return {}
  if (typeof value === 'string' && value.length <= 65536) {
    try {
      value = jsonLoads(value)
    } catch {
      throw new RowFailure('EXTENSION_INVALID')
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RowFailure('EXTENSION_INVALID')
  return value as Record<string, unknown>
}

// This internal key is used only to reject conflicting rows. Never expose it as an event ID.
type Unidentified = { blockedCid: string }
function singleChat(row: any, me: string, target?: string): Conversation | Unidentified | null {
  const user = row.singleChatUserConversation
  const chat = user?.singleChatConversation
  if (![1, '1'].includes(row.type)) throw new RowFailure('TYPE_UNSUPPORTED')
  if (!chat || typeof chat !== 'object' || Array.isArray(chat)) throw new RowFailure('CHAT_STRUCTURE')
  if (row.cid != null || row.sessionId != null || row.session != null) throw new RowFailure('MIXED_ENVELOPE')
  if ([0, '0'].includes(user.visible)) return null
  if (user.visible != null && ![1, '1'].includes(user.visible)) throw new RowFailure('VISIBILITY_UNKNOWN')
  const id = numericId(chat.cid)
  if (!id) throw new RowFailure('CID_FORMAT', idClass(chat.cid))
  const a = memberId(chat.pairFirst, 'FIRST_FORMAT')
  if (chat.pairSecond === '0' || chat.pairSecond === '0@goofish') {
    if (a !== me) throw new RowFailure('SELF_NOT_MEMBER')
    if (![1, '1'].includes(user.visible)) throw new RowFailure('VISIBILITY_UNKNOWN')
    const extension = chatExtension(chat.extension)
    if (extension.itemSellerId != null && memberId(extension.itemSellerId, 'SELLER_FORMAT') !== me) throw new RowFailure('SELLER_CONFLICT')
    return { blockedCid: id }
  }
  const b = memberId(chat.pairSecond, 'SECOND_FORMAT')
  if (a === b) throw new RowFailure('PAIR_DUPLICATE')
  if (!/^[1-9]\d*$/.test(me)) throw new RowFailure('SELF_FORMAT')
  if (me !== a && me !== b) throw new RowFailure('SELF_NOT_MEMBER')
  const peer = me === a ? b : a
  const extension = chatExtension(chat.extension)
  const item = numericId(extension.itemId)
  const seller = extension.itemSellerId
  if (seller != null && ![a, b].includes(memberId(seller, 'SELLER_FORMAT'))) throw new RowFailure('SELLER_CONFLICT')

  if (target && item === target) {
    if (![1, '1'].includes(user.visible)) throw new RowFailure('VISIBILITY_UNKNOWN')
    if (seller != null && participant(seller) !== me) throw new RowFailure('SELLER_CONFLICT')
  }
  const last = user.lastMessage
  const msg = last?.message
  const ext = msg?.extension
  const senders = [msg?.sender, ext?.senderUserId].filter((v) => v != null).map(participant)
  const consistent =
    [1, '1'].includes(last?.msgStatus) &&
    numericId(msg?.cid) === id &&
    (msg.displayStyle == null || [1, '1'].includes(msg.displayStyle)) &&
    senders.every((v) => v === a || v === b) &&
    new Set(senders).size <= 1 &&
    (ext?.itemId == null || (item !== null && numericId(ext.itemId) === item))
  const name = consistent && senders[0] === peer ? text(ext?.reminderTitle) : null
  const time =
    consistent && (typeof msg.createAt === 'string' || typeof msg.createAt === 'number') && /^\d{13}$/.test(String(msg.createAt))
      ? new Date(Number(msg.createAt)).toISOString()
      : null
  const conv = n.conversation({
    id,
    peer: n.userRef({ id: peer, name, url: userUrl(peer) }),
    unread: null,
    last_message: consistent ? (text(ext?.reminderContent) ?? text(msg.content?.custom?.summary) ?? text(msg.searchableContent?.summary)) : null,
    updated_at: time,
  })
  return Object.assign(conv, { item_id: item, red_point: Number.isSafeInteger(user.redPoint) && user.redPoint >= 0 ? user.redPoint : null })
}

function rows(list: unknown, myId: string, inspecting?: (row: unknown) => void, target?: string) {
  if (!Array.isArray(list)) invalid()
  const out = new Map<string, Conversation | { status: 'unidentified'; actionable: false }>()
  let partial = false
  let flat = false
  for (const row of list) {
    inspecting?.(row)
    if (inspecting && row && Object.hasOwn(row, 'singleChatUserConversation')) {
      const conv = singleChat(row, myId, target)
      if (!conv) continue
      if ('blockedCid' in conv) {
        if (flat || out.has(conv.blockedCid)) throw new RowFailure('ROW_CONFLICT')
        partial = true
        out.set(conv.blockedCid, { status: 'unidentified', actionable: false })
        continue
      }
      const prior = out.get(conv.id)
      if (prior && (!('id' in prior) || prior.peer?.id !== conv.peer?.id)) throw new RowFailure('ROW_CONFLICT')
      if (target && prior && 'item_id' in prior && 'item_id' in conv && prior.item_id !== conv.item_id) throw new RowFailure('ROW_CONFLICT')
      if (!prior) out.set(conv.id, conv)
      continue
    }
    if (partial || target) throw new RowFailure('ROW_CONFLICT')
    flat = true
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
  // Keep the warning even if CLI pagination cuts off the marker itself.
  const result = [...out.values()]
  if (partial) for (const entry of result) Object.assign(entry, { coverage: 'partial' })
  return result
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
  'type',
  'singleChatUserConversation',
  'singleChatConversation',
  'pairFirst',
  'pairSecond',
  'visible',
  'redPoint',
  'topRank',
  'modifyTime',
  'message',
  'msgStatus',
  'readStatus',
  'createAt',
  'displayStyle',
  'sender',
  'itemSellerId',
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

export async function newest(x: Xianyu, cursor: string | null, target?: string) {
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
    const list = rows(
      body.userConvs,
      x.myId,
      (value) => {
        row = value
      },
      target,
    )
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
      detail: {
        stage,
        ...(body !== undefined ? { body: shape(body) } : {}),
        ...(stage === 'ROW'
          ? {
              row: shape(row),
              reason: err instanceof RowFailure ? err.reason : 'ROW_OTHER',
              ...(err instanceof RowFailure && err.format ? { id_class: err.format } : {}),
            }
          : {}),
      },
    })
  } finally {
    im?.close()
  }
}
