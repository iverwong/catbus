import { createHash } from 'node:crypto'
import { CatbusError } from '../../../core/errors.js'
import type { HandlerContext } from '../../../core/registry.js'
import { itemInfo } from './api.js'
import { xianyu } from './client.js'
import { newest } from './conversations.js'
import { FIRST_CURSOR, openIm } from './im.js'
import { snapshot } from './recent.js'

const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const valid = (value: unknown, id: string) => (Number.isSafeInteger(value) || typeof value === 'string') && String(value) === id
function bound(values: unknown[], id: string) {
  const known = values.filter((v) => v != null)
  return known.length > 0 && known.every((v) => valid(v, id))
}
function stop(): never {
  throw new CatbusError('UPSTREAM', '关联核对失败')
}

export function inquiryWindow(models: any[], me: string, item: string, cid: string, peer: string, marks: string[]) {
  const tag = hash(me, item, cid, peer)
  const prior = marks.find((t) => t.startsWith(tag + '.'))
  const stamp = (id: string) => tag + '.' + hash(tag, id)
  let anchor: string | undefined
  for (const model of models) {
    const m = model?.message
    const ext = m?.extension
    if (!m || (!valid(m.cid, cid) && m.cid !== cid + '@goofish')) stop()
    if (ext != null && (typeof ext !== 'object' || Array.isArray(ext))) stop()
    if (ext?.itemId != null && !valid(ext.itemId, item)) stop()
    if (ext?.itemSellerId != null && !valid(ext.itemSellerId, me) && ext.itemSellerId !== me + '@goofish') stop()
    if (ext?.senderUserId == null && m.sender?.uid == null) stop()
    const senders = [ext?.senderUserId, typeof m.sender === 'object' ? m.sender?.uid : m.sender].filter((v) => v != null)
    if (!senders.length || ![me, peer].some((id) => senders.every((v) => valid(v, id) || v === id + '@goofish'))) stop()
    if (model.msgStatus != null && ![1, '1'].includes(model.msgStatus)) stop()
    const id = String(m.messageId ?? m.uuid ?? '')
    if (prior && stamp(id) === prior) anchor = id
  }
  // A missing anchor must never turn the page into "all new".
  const result = snapshot(models, cid, me, prior ? (anchor ?? '!') : undefined)
  const { checkpoint, latest, incoming_since, peer: _peer, ...info } = result
  const summary = (m: NonNullable<typeof latest>) => ({ id: m.id, type: m.type, direction: m.direction, created_at: m.created_at, text: m.text })
  return {
    ...info,
    peer_id: peer,
    item_id: item,
    checkpoint: checkpoint ? stamp(checkpoint) : null,
    latest: latest ? summary(latest) : null,
    incoming_since: incoming_since?.map(summary) ?? null,
  }
}

export async function msgInquiries(ctx: HandlerContext) {
  const x = xianyu(ctx)
  x.requireLogin()
  const me = x.myId,
    item = ctx.args.item!
  const marks = typeof ctx.options.since === 'string' ? ctx.options.since.split(',') : []
  if (!/^[1-9]\d{0,63}$/.test(item) || new Set(marks.map((m) => m.split('.')[0])).size !== marks.length)
    throw new CatbusError('USAGE', '请检查商品 ID 及重复检查点')
  let stage = 'ITEM'
  try {
    const detail = (await itemInfo(x, item)).data
    const it = detail?.itemDO
    if (x.myId !== me || !bound([it?.itemId, it?.id], item) || !bound([detail?.sellerDO?.sellerId, it?.sellerId], me)) stop()
    if (![0, '0'].includes(it.itemStatus)) throw new CatbusError('UNSUPPORTED', '非在售')
    stage = 'DIRECTORY'
    const directory = await newest(x, null, item)
    if (x.myId !== me) stop()
    const matches = directory.data.flatMap((c) => {
      if (!('id' in c) || !('item_id' in c) || c.item_id !== item) return []
      if (!c.peer?.id || c.peer.id === me) stop()
      return [{ cid: c.id, peer: c.peer.id }]
    })
    const conversations = []
    stage = 'HISTORY'
    for (const { cid, peer } of matches.slice(0, ctx.options.maxChats === 2 ? 2 : 1)) {
      const im = await openIm(x)
      try {
        await im.ready()
        if (x.myId !== me) stop()
        const page = await im.historyPage(cid, FIRST_CURSOR, true)
        if (x.myId !== me) stop()
        conversations.push(inquiryWindow(page.models, me, item, cid, peer, marks))
      } finally {
        im.close()
      }
    }
    return {
      item_id: item,
      coverage: 'partial',
      unread: null,
      matched_count: matches.length,
      checked_count: conversations.length,
      directory_has_more: directory.page.has_more,
      conversations,
    }
  } catch (err) {
    if (stage === 'DIRECTORY' && err instanceof CatbusError && err.detail) throw err
    throw new CatbusError(err instanceof CatbusError ? err.code : 'UPSTREAM', '商品会话核对未完成，已停止', { detail: { stage } })
  }
}
