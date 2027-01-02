#!/usr/bin/env node
import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { listOrders, parseOrders } from '../platforms/xianyu/orders.js'

const usage = `仅处理本地文件，不登录、不联网。输入为 JSON 数组或固定列 TSV。
catbus-orders import <输入> <新文件.json>
catbus-orders list <文件> [--direction buy|sell] [--status unknown|pending_payment|pending_shipment|in_transit|pending_review|completed|closed|refunding|refunded] [--item 商品ID] [--keyword 商品] [--limit 1..100] [--cursor 偏移量]
catbus-orders get <文件> <订单号>
TSV 列顺序：direction order_id item_id title status actual_yuan created_at（制表符分隔）`
async function main() {
  const str = { type: 'string' } as const
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { item: str, direction: str, status: str, keyword: str, limit: str, cursor: str, help: { type: 'boolean' } },
  })
  if (values.help || !process.argv.slice(2).length) return console.log(usage)
  const [cmd, file, arg] = positionals
  if (
    !cmd ||
    !file ||
    !['import', 'list', 'get'].includes(cmd) ||
    positionals.length !== (cmd === 'list' ? 2 : 3) ||
    (cmd !== 'list' && Object.keys(values).length)
  )
    throw Error()
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let rows
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error()
    rows = parseOrders(new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile()))
  } finally {
    await handle.close()
  }
  if (cmd === 'import') {
    const data = rows.map(({ status_code, ...row }) => row)
    const serialized = JSON.stringify(data) + '\n'
    if (Buffer.byteLength(serialized) > 16 * 1024 * 1024) throw Error()
    await writeFile(arg!, serialized, { flag: 'wx', mode: 0o600 })
    return { ok: true, count: data.length }
  }
  if (cmd === 'get') {
    const order = rows.find((o) => o.order_id === arg)
    if (!order) return { ok: false, error: 'NOT_FOUND' }
    return { ok: true, data: order }
  }
  return { ok: true, ...listOrders(rows, values) }
}
try {
  const result = await main()
  if (result) {
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
  }
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code
  const message = e instanceof Error ? e.message : ''
  const error = ['CONFLICT', 'INVALID_RECORD', 'INVALID_HEADER', 'INVALID_COLUMNS'].includes(message)
    ? message
    : code && ['EEXIST', 'ENOENT', 'EACCES', 'ENOSPC'].includes(code)
      ? code
      : 'INVALID_INPUT'
  console.error(JSON.stringify({ ok: false, error }))
  process.exitCode = 2
}
