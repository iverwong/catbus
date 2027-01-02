import { expect, it } from 'vitest'
import { listOrders, normalize, parseOrders } from '../src/platforms/xianyu/orders.js'

const buy = {
  direction: 'buy',
  order_id: '90071992547409931234',
  title: '耳机 A',
  status: '待收货',
  actual_yuan: '0.1',
  created_at: '2026-02-02T08:30:00+08:00',
}
const sell = { ...buy, direction: 'sell', order_id: '234', status: '待平台处理', actual_yuan: null, created_at: null }
const parse = (...rows: unknown[]) => parseOrders(JSON.stringify(rows))

it('保留长订单号、实付与 UTC 时间', () => {
  expect(normalize(buy)).toMatchObject({
    order_id: buy.order_id,
    status_code: 'in_transit',
    actual_yuan: '0.10',
    created_at: '2026-02-02T00:30:00.000Z',
  })
  expect(normalize(sell)).toMatchObject({ status: '待平台处理', status_code: 'unknown', actual_yuan: null, created_at: null })
  expect(normalize({ ...buy, status: null, actual_yuan: '0' })).toMatchObject({ status_code: 'unknown', actual_yuan: '0.00' })
})
it.each([
  { order_id: 42 },
  { order_id: 'XY_123' },
  { order_id: undefined, item_id: '23' },
  { title: '' },
  { direction: 'sold' },
  { actual_yuan: '1.234' },
  { actual_yuan: 12 },
  { actual_yuan: '-1' },
  { created_at: '2026-02-29T12:00:00Z' },
  { created_at: '2026-01-01T12:00:00' },
  { address: 'PRIVATE' },
])('拒绝不可靠或多余字段 #%#', (patch) => {
  expect(() => parse({ ...buy, ...patch })).toThrow('INVALID_RECORD')
})
it('拒绝已售商品卡片和冲突，不按商品 ID 去重', () => {
  expect(() => parse({ item_id: '2', status: '已售出' })).toThrow()
  expect(() => parse(buy, { ...buy, status: '交易成功' })).toThrow('CONFLICT')
  expect(parse(buy, buy, { ...buy, order_id: '44' })).toHaveLength(2)
})
it('固定列 TSV 兼容 BOM、空字段、CRLF', () => {
  const header = 'direction\torder_id\titem_id\ttitle\tstatus\tactual_yuan\tcreated_at'
  expect(parseOrders('\uFEFF' + header + '\r\nsell\t234\t\t耳机 A\t待平台处理\t\t\r\n')).toEqual(parse(sell))
  expect(() => parseOrders(header + '\ninvalid')).toThrow('INVALID_COLUMNS')
  expect(() => parseOrders('item_id\n1')).toThrow('INVALID_HEADER')
})
it('先筛选再分页，缺失时间排最后', () => {
  const rows = parse(sell, buy)
  const first = listOrders(rows, { limit: '1' })
  expect(first.data[0]?.order_id).toBe(buy.order_id)
  expect(first.page).toEqual({ cursor: '1', has_more: true })
  expect(listOrders(rows, { cursor: first.page.cursor, limit: '1' })).toMatchObject({
    data: [{ order_id: '234' }],
    page: { cursor: null, has_more: false },
  })
  expect(listOrders(rows, { direction: 'sell', status: 'unknown', keyword: '耳机 a' }).total).toBe(1)
  expect(listOrders(rows, { status: 'completed' }).total).toBe(0)
  for (const q of [{ limit: '101' }, { cursor: '-1' }, { direction: 'all' }, { status: 'xxx' }]) expect(() => listOrders(rows, q)).toThrow()
})

it('按商品 ID 精确筛选，不用订单号或标题推断关联', () => {
  const rows = parse({ ...buy, item_id: '234' }, sell)
  expect(listOrders(rows, { item: '234' }).data.map(row => row.direction)).toEqual(['buy'])
  expect(listOrders(rows, { item: '23' }).total).toBe(0)
  expect(() => listOrders(rows, { item: '1e2' })).toThrow()
})
