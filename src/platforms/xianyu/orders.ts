import { z } from 'zod'

const states = [
  'unknown',
  'pending_payment',
  'pending_shipment',
  'in_transit',
  'pending_review',
  'completed',
  'closed',
  'refunding',
  'refunded',
] as const
const aliases = new Map<string, (typeof states)[number]>([
  ['待付款', 'pending_payment'],
  ['待发货', 'pending_shipment'],
  ['待收货', 'in_transit'],
  ['待评价', 'pending_review'],
  ['交易成功', 'completed'],
  ['交易完成', 'completed'],
  ['交易关闭', 'closed'],
  ['退款中', 'refunding'],
  ['退款成功', 'refunded'],
])
const label = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\p{Cc}]+$/u)
const id = z.string().regex(/^[1-9]\d{0,39}$/)
const amount = z
  .string()
  .regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/)
  .nullable()
const time = z.iso.datetime({ offset: true }).refine((s) => Number.isFinite(Date.parse(s)))
const record = z.strictObject({
  direction: z.enum(['buy', 'sell']),
  order_id: id,
  item_id: id.nullable().optional(),
  title: label,
  status: label.nullable(),
  actual_yuan: amount,
  created_at: time.nullable(),
})
export type OrderInput = z.infer<typeof record>
// A future authorized source must supply explicit order-level values. No network provider is registered.
export interface OrderSource {
  detail(direction: OrderInput['direction'], orderId: string): Promise<OrderInput | null>
  page(direction: OrderInput['direction'], cursor: string | null): Promise<{ rows: OrderInput[]; next: string | null }>
}
export function normalize(input: unknown) {
  const result = record.safeParse(input)
  if (!result.success) throw Error('INVALID_RECORD')
  const r = result.data
  const [units, fraction = ''] = r.actual_yuan?.split('.') ?? []
  const status = states.find((s) => s === r.status) ?? aliases.get(r.status ?? '') ?? 'unknown'
  return {
    ...r,
    item_id: r.item_id ?? null,
    actual_yuan: units == null ? null : units + '.' + fraction.padEnd(2, '0'),
    created_at: r.created_at === null ? null : new Date(r.created_at).toISOString(),
    status_code: status,
  }
}
const fields = ['direction', 'order_id', 'item_id', 'title', 'status', 'actual_yuan', 'created_at']
export function parseOrders(text: string) {
  const s = text.replace(/^\uFEFF/, '')
  let rows: unknown[]
  if (s.trimStart().startsWith('[')) rows = JSON.parse(s)
  else {
    const lines = s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
    if (lines.shift() !== fields.join('\t')) throw Error('INVALID_HEADER')
    rows = lines.map((line) => {
      const values = line.split('\t')
      if (values.length !== fields.length) throw Error('INVALID_COLUMNS')
      return Object.fromEntries(fields.map((key, i) => [key, values[i] || null]))
    })
  }
  const seen = new Map<string, ReturnType<typeof normalize>>()
  for (const row of rows) {
    const order = normalize(row)
    const existing = seen.get(order.order_id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(order)) throw Error('CONFLICT')
    seen.set(order.order_id, order)
  }
  return [...seen.values()].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || a.order_id.localeCompare(b.order_id))
}
export const querySchema = z.strictObject({
  item: record.shape.order_id.optional(),
  direction: record.shape.direction.optional(),
  status: z.enum(states).optional(),
  keyword: label.optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]\d?|100)$/)
    .default('20'),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,8})$/)
    .default('0'),
})
export function listOrders(rows: ReturnType<typeof parseOrders>, options: unknown) {
  const q = querySchema.parse(options)
  const matches = rows.filter(
    (o) =>
      (!q.item || o.item_id === q.item) &&
      (!q.direction || o.direction === q.direction) &&
      (!q.status || o.status_code === q.status) &&
      (!q.keyword || o.title.toLowerCase().includes(q.keyword.toLowerCase())),
  )
  const offset = Number(q.cursor),
    end = offset + Number(q.limit)
  return {
    data: matches.slice(offset, end),
    total: matches.length,
    page: { cursor: end < matches.length ? String(end) : null, has_more: end < matches.length },
  }
}
