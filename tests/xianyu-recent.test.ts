import { expect, it } from 'vitest'
import { snapshot, observe } from '../src/platforms/xianyu/web/recent.js'

function row(messageId: string, ms: number, senderUserId?: string) {
  return { message: { cid: '3@goofish', messageId, createAt: 1700000000000 + ms, extension: { senderUserId, itemId: '90071992547409931234' } } }
}
const first = row('2', 40, '4')
const page = [first, row('99', 30, '5'), row('12', 20), row('6', 10, '4')]
const read = (rows: unknown[], since?: string) => snapshot(rows, '3', '5', since)
it('counts incoming separately, without assigning unread or ordering by ID', () => {
  const res = read(page, '6')
  expect(res).toMatchObject({
    state: 'matched',
    unread: null,
    checkpoint: '2',
    unknown_since: 1,
    outgoing_since: 1,
    item_id: '90071992547409931234',
    peer: { id: '4' },
  })
  expect(res.incoming_since?.map((m) => m.id)).toEqual(['2'])
  expect(read(page, '2').incoming_since).toEqual([])
  expect(read(page.slice(1)).peer).toBeNull()
})
it('never advances across uncertainty', () => {
  expect(read([], '2')).toMatchObject({ state: 'empty', checkpoint: null })
  expect(read(page, '1')).toMatchObject({ state: 'gap', checkpoint: null, incoming_since: null })
  for (const sample of [[first, first], [...page].reverse(), [first, row('8', 40)], [row('1', NaN)]])
    expect(read(sample)).toMatchObject({ state: 'ambiguous', checkpoint: null, latest: null })
  expect(() => snapshot(page, '7', '5')).toThrow()
  expect(() => read([{}])).toThrow()
})
it('does not infer direction from conflicting IDs or replace newer pushes with delayed frames', () => {
  const conflict = { message: { ...first.message, sender: { uid: '5' } } }
  expect(read([conflict]).latest?.direction).toBe('unknown')
  const rows = new Map()
  for (const model of [first, ...page.slice(1)]) observe(rows, read([model]).latest!)
  expect(rows.get('3')).toMatchObject({ message_id: '2', unread: null, direction: 'incoming' })
})
