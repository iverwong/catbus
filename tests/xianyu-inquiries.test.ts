import { expect, it } from 'vitest'
import { inquiryWindow } from '../src/platforms/xianyu/web/inquiries.js'

const row = (id: string, t: number, from = '2') => ({
  message: { messageId: id, createAt: 1700000000000 + t, cid: '4', extension: { itemId: '3', senderUserId: from } },
})
const read = (models: unknown[], marks: string[] = []) => inquiryWindow(models, '1', '3', '4', '2', marks)

it('binds anchors to seller, item, conversation and peer without guessing across a gap', () => {
  const old = row('old', 1),
    fresh = row('fresh', 3),
    mine = row('mine', 2, '1')
  const marks = [read([old]).checkpoint!]
  expect(read([fresh, mine, old], marks)).toMatchObject({ state: 'matched', outgoing_since: 1, incoming_since: [{ id: 'fresh' }] })
  expect(read([fresh, mine], marks)).toMatchObject({ state: 'gap', incoming_since: null, checkpoint: null })
  expect(read([fresh, fresh], marks)).toMatchObject({ state: 'ambiguous', checkpoint: null })
  expect(read([], marks)).toMatchObject({ state: 'empty', checkpoint: null })
  expect(inquiryWindow([old], '9', '3', '4', '2', marks).state).toBe('baseline')
  expect(read([old], marks).incoming_since).toEqual([])
})
it('rejects history outside the bound chat or inconsistent identity', () => {
  for (const patch of [
    { cid: '5' },
    { sender: { uid: '1' } },
    { extension: { itemId: '5', senderUserId: '2' } },
    { extension: { senderUserId: '9' } },
    { extension: { senderUserId: '2', itemSellerId: '2' } },
    { extension: {} },
  ]) {
    expect(() => read([{ message: { ...row('old', 1).message, ...patch } }])).toThrow()
  }
})
