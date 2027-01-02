import type { Conversation, Message } from '../../../core/schemas.js'
import { CatbusError } from '../../../core/errors.js'
import { historyMessage } from './normalize.js'

export function annotate(m: Message, ext: any, me: string, timestamp?: unknown, uid?: unknown) {
  // Core timestamps omit fractions. Keep millisecond ordering for IM pages and push bursts.
  if ((typeof timestamp === 'string' || typeof timestamp === 'number') && /^\d{13}$/.test(String(timestamp)))
    m.created_at = new Date(Number(timestamp)).toISOString()
  const sender = m.from?.id
  const item = ext?.itemId
  const valid = (v: unknown) => typeof v === 'string' || Number.isSafeInteger(v)
  const direction =
    !me ||
    !sender ||
    !/^[1-9]\d*$/.test(sender) ||
    [ext?.senderUserId, uid].some((v) => v != null && (!valid(v) || (String(v) !== sender && v !== sender + '@goofish')))
      ? 'unknown'
      : sender === me
        ? 'outgoing'
        : 'incoming'
  return Object.assign(m, { direction, item_id: valid(item) && /^[1-9]\d*$/.test(String(item)) ? String(item) : null })
}

// First page only. An absent anchor never implies that the page is all new.
export function snapshot(models: any[], cid: string, me: string, since?: string) {
  const ids = new Set<string>()
  let ordered = true
  let previous = Infinity
  const messages = models.map((model) => {
    const raw = model?.message
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CatbusError('UPSTREAM', '无法识别历史消息')
    const m = annotate(historyMessage(model, cid), raw.extension, me, raw.createAt, raw.sender?.uid)
    if (m.conversation_id !== cid) throw new CatbusError('UPSTREAM', '会话不匹配')
    const id = raw.messageId ?? raw.uuid
    const time = /^\d{10}(?:\d{3})?$/.test(String(raw.createAt)) ? Date.parse(m.created_at ?? '') : NaN
    if (
      !raw.cid ||
      (typeof raw.cid !== 'string' && !Number.isSafeInteger(raw.cid)) ||
      (typeof id !== 'string' && !Number.isSafeInteger(id)) ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(m.id) ||
      ids.has(m.id) ||
      !(time > 0 && time <= previous)
    )
      ordered = false
    ids.add(m.id)
    previous = time
    return m
  })
  const index = messages.findIndex((m) => m.id === since)
  const head = messages[0]
  const tied = (i: number) => !!messages[i] && messages[i].created_at === messages[i + 1]?.created_at
  const state = !head
    ? 'empty'
    : !ordered || tied(0) || (index > 0 && (tied(index - 1) || tied(index)))
      ? 'ambiguous'
      : !since
        ? 'baseline'
        : index < 0
          ? 'gap'
          : 'matched'
  const delta = state === 'matched' ? messages.slice(0, index).reverse() : null
  const latest = state === 'ambiguous' ? null : (head ?? null)
  return {
    conversation_id: cid,
    state,
    sample_count: messages.length,
    unread: null,
    checkpoint: state === 'matched' || state === 'baseline' ? head?.id : null,
    latest,
    item_id: latest?.item_id ?? null,
    peer: latest?.direction === 'incoming' ? latest.from : null,
    incoming_since: delta?.filter((m) => m.direction === 'incoming') ?? null,
    unknown_since: delta?.filter((m) => m.direction === 'unknown').length ?? null,
    outgoing_since: delta?.filter((m) => m.direction === 'outgoing').length ?? null,
  }
}

export function observe(rows: Map<string, Conversation>, m: Message & Partial<{ direction: string; item_id: string | null }>) {
  const id = m.conversation_id
  if (!id || m.direction !== 'incoming') return
  const prev = rows.get(id)
  if (prev?.updated_at && (!m.created_at || Date.parse(prev.updated_at) >= Date.parse(m.created_at))) return
  rows.set(id, {
    id,
    peer: m.from,
    unread: null,
    last_message: m.text,
    updated_at: m.created_at,
    ...{ item_id: m.item_id ?? null, message_id: m.id || null, message_type: m.type, direction: m.direction },
  })
}
