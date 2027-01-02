// Installed entry point, synthetic account and frames only. No outbound transport.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = resolve(process.argv[2] ?? 'dist')
const mode = process.argv[3]
if (!mode) {
  const home = mkdtempSync(join(tmpdir(), 'catbus-im-'))
  try {
    function run(scenario, id = '') {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), root, scenario, id], {
        timeout: 15000,
        env: { PATH: process.env.PATH, CATBUS_HOME: home },
      })
      assert(!child.error)
      assert(!child.stderr.includes('PRIVATE_FIXTURE'))
      assert(!child.stdout.includes('PRIVATE_FIXTURE'))
      return JSON.parse(child.stdout.toString())
    }
    const [row, sparse] = run('list').data
    const id = row.id
    assert.equal(row.peer.id, '2200000999')
    assert.equal(row.item_id, '123')
    assert.equal(row.unread, 0)
    assert.equal(row.last_message, '模拟')
    assert.equal(sparse.unread, null)
    assert.equal(id, '90071992547409931234')
    assert.equal(run('newest', id).data[0].id, id)
    const nested = run('newestSingle', id)
    assert.equal(nested.data.length, 5)
    assert.equal(nested.data[0].id, id)
    assert.equal(nested.data[0].peer.id, '2200000999')
    assert.equal(nested.data[0].unread, null)
    assert.equal(nested.data[0].red_point, 3)
    assert.equal(nested.data[0].item_id, '123')
    assert.equal(nested.data[0].last_message, '模拟')
    assert.equal(nested.page.has_more, true)
    const mixed = run('newestZero', id)
    assert.equal(mixed.data.length, 5)
    assert.deepEqual(mixed.data[0], { status: 'unidentified', actionable: false, coverage: 'partial' })
    assert(!JSON.stringify(mixed).includes(id))
    assert.equal(mixed.data[1].id, '1')
    assert.equal(mixed.data[1].coverage, 'partial')
    assert.equal(mixed.data[1].peer.id, '2200000999')
    assert.equal(mixed.page.cursor, '#skip=5')
    const failed = run('newestWrong', id).error
    assert.equal(failed.detail.stage, 'ROW')
    assert.equal(failed.detail.reason, 'SELF_NOT_MEMBER')
    for (const [scenario, reason, format] of [
      ['newestType', 'TYPE_UNSUPPORTED'],
      ['newestVisibility', 'VISIBILITY_UNKNOWN'],
      ['newestCid', 'CID_FORMAT', 'OTHER_SUFFIX'],
      ['newestFirst', 'FIRST_FORMAT', 'ZERO'],
      ['newestSecond', 'SECOND_FORMAT', 'LEADING_ZERO'],
      ['newestSeller', 'SELLER_FORMAT', 'NON_DECIMAL'],
      ['newestMismatch', 'SELLER_CONFLICT'],
      ['newestEncoded', 'SELLER_CONFLICT'],
      ['newestInvalid', 'EXTENSION_INVALID'],
    ]) {
      const failure = run(scenario, id)
      assert.equal(failure.data, null)
      assert.equal(failure.error.detail.stage, 'ROW')
      assert.equal(failure.error.detail.reason, reason)
      assert.equal(failure.error.detail.id_class, format)
      for (const sensitive of [id, '2200000001', '2200000999']) assert(!JSON.stringify(failure.error).includes(sensitive))
      if (!['newestEncoded', 'newestInvalid'].includes(scenario)) assert.deepEqual(failure.error.detail.row, failed.detail.row)
    }
    assert.equal(failed.detail.row.fields.singleChatUserConversation.fields.singleChatConversation.fields.cid, 'string')
    assert(!JSON.stringify(failed).includes(id))
    for (const [scenario, stage] of [
      ['newestWrapped', 'LIST'],
      ['newestDenied', 'REPLY'],
      ['newestLimit', 'STATUS'],
    ]) {
      const error = run(scenario, id).error
      assert.equal(error.detail.stage, stage)
      assert(!JSON.stringify(error).includes(id))
      if (scenario === 'newestLimit') assert.equal(error.code, 'RISK_CONTROL')
      if (scenario === 'newestWrapped') assert.equal(error.detail.body.fields.data.fields.userConvs.length, 1)
    }
    console.log('newest --limit 5, shape and rejection redaction OK')
    const batch = run('shop').data
    assert.equal(batch.coverage, 'partial')
    assert.equal(batch.matched_count, 3)
    assert.equal(batch.checked_count, 1)
    const first = batch.conversations[0]
    assert.equal(first.state, 'baseline')
    assert.equal(first.incoming_since, null)
    assert.equal(first.unread, null)
    const next = run('shopNext', first.checkpoint).data
    assert.equal(next.checked_count, 2)
    assert.equal(next.conversations[0].state, 'matched')
    assert.deepEqual(
      next.conversations[0].incoming_since.map((m) => m.id),
      ['m3'],
    )
    assert.equal(next.conversations[1].state, 'baseline')
    assert.equal(run('shopNone').data.checked_count, 0)
    for (const [scenario, stage] of [
      ['shopSold', 'ITEM'],
      ['shopForeign', 'ITEM'],
      ['shopSeller', 'ROW'],
      ['shopDenied', 'STATUS'],
      ['shopBad', 'HISTORY'],
    ]) {
      const error = run(scenario).error
      assert.equal(error.detail.stage, stage)
    }
    console.log('inquiries item, directory, limits, checkpoint, refusals OK')
    const baseline = run('recent', id).data
    assert.equal(baseline.state, 'baseline')
    assert.equal(baseline.checkpoint, 'm3')
    assert.equal(baseline.unread, null)
    assert.equal(baseline.incoming_since, null)
    const delta = run('delta', id).data
    assert.equal(delta.state, 'matched')
    assert.deepEqual(
      delta.incoming_since.map((m) => m.id),
      ['m2', 'm3'],
    )
    assert.equal(delta.item_id, '123')
    assert.equal(run('empty', id).data.state, 'empty')
    assert.equal(run('invalid', id).ok, false)
    const success = run('history', id)
    assert.equal(success.data.length, 1)
    assert.equal(success.data[0].conversation_id, id)
    for (const [scenario, stage] of [
      ['connect', 'WS_CONNECT'],
      ['tls', 'WS_CONNECT'],
      ['blocked', 'WS_CONNECT'],
      ['reject', 'HISTORY_REPLY'],
      ['drop', 'WS_READY'],
      ['token', 'TOKEN'],
      ['mismatch', 'DECODE'],
    ]) {
      const error = run(scenario, id).error
      assert.equal(error.detail.stage, stage)
      assert(!JSON.stringify(error).includes(id))
      if (scenario === 'tls') {
        assert.equal(error.detail.reason, 'CERT_TRUST')
        assert.equal(error.detail.proxy_configured, false)
      }
      if (scenario === 'blocked') {
        assert.equal(error.detail.reason, 'HTTP_REJECTED')
        assert.equal(error.detail.http_status, 403)
      }
      if (scenario === 'reject') assert.equal(error.detail.protocol_code, 403)
      console.log(scenario, error.code, stage)
    }
    const reply = run('reply', id)
    assert.equal(reply.data?.conversation_id, id)
    console.log('list -> history --limit 1 -> mock reply OK')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
} else {
  assert(process.env.CATBUS_HOME?.startsWith(join(tmpdir(), 'catbus-im-')))
  const load = (path) => import(pathToFileURL(join(root, path)).href)
  const { mockSender, fakeResponse } = await load('core/http.js')
  const { mockConnect } = await load('platforms/_shared/impaas.js')
  const { newCredential, writeCredential } = await load('core/auth-store.js')
  const { parseCookieInput } = await load('core/cookies.js')
  const fixture = JSON.parse(readFileSync(new URL('../tests/golden/xianyu/ws_history.json', import.meta.url), 'utf8'))
  const cid = '90071992547409931234@goofish'
  if (mode === 'list') {
    const credential = newCredential({ platform: 'xianyu', endpoint: 'web', account: 'default', method: 'cookie' })
    credential.scopes.main.cookies = parseCookieInput('unb=2200000001; cookie2=fake; _m_h5_tk=sample_1790003600000', '.goofish.com')
    await writeCredential(credential)
  }
  const shop = mode.startsWith('shop')
  let connections = 0
  mockSender((p) => {
    if (shop && String(p.url).includes('mtop.taobao.idle.pc.detail'))
      return fakeResponse(
        {
          ret: ['SUCCESS'],
          data: {
            itemDO: { itemId: '123', itemStatus: mode === 'shopSold' ? 1 : 0 },
            sellerDO: { sellerId: mode === 'shopForeign' ? '17' : '2200000001' },
          },
        },
        { status: 200, url: p.url },
      )
    if (mode === 'token') throw Object.assign(Error('timeout PRIVATE_FIXTURE'), { name: 'AbortError' })
    const body =
      mode === 'list'
        ? {
            ret: ['SUCCESS'],
            data: {
              sessions: [
                {
                  session: {
                    sessionId: cid,
                    receiverId: '2200000999',
                    itemId: '123',
                    unreadCount: 0,
                    lastMessage: { contentSummary: '模拟', createdAt: 1700000000000 },
                  },
                },
                { sessionId: '12' },
              ],
              hasMore: false,
            },
          }
        : fixture.responses[0].body
    return fakeResponse(body, { status: 200, url: p.url })
  })
  const { CatbusError } = await load('core/errors.js')
  mockConnect(async () => {
    if (mode === 'tls') throw new CatbusError('NETWORK', 'invalid peer certificate: UnknownIssuer PRIVATE_FIXTURE', { detail: { kind: 'tls' } })
    if (mode === 'blocked') throw new CatbusError('NETWORK', 'HTTP error: 403 Forbidden PRIVATE_FIXTURE', { detail: { kind: 'connect' } })
    if (mode === 'connect') throw Error('PRIVATE_FIXTURE')
    const socket = connections++
    const target = socket === 2 ? '456@goofish' : cid
    let ack
    const sent = new Promise((r) => (ack = r))
    let reply, stop
    const request = new Promise((r) => (reply = r))
    const end = new Promise((r) => (stop = r))
    return {
      async send(data) {
        const f = JSON.parse(data)
        if (f.lwp === '/r/MessageSend/sendByReceiverScope') {
          assert.equal(mode, 'reply')
          assert.equal(f.body[0].cid, cid)
          assert.deepEqual(f.body[1].actualReceivers, ['2200000999@goofish', '2200000001@goofish'])
          ack(f.headers.mid)
        }
        if (f.lwp === '/r/Conversation/listNewestPagination') {
          assert(mode.startsWith('newest') || (shop && socket === 0))
          assert.deepEqual(f.body, [Number.MAX_SAFE_INTEGER, 20])
          reply(f.headers.mid)
        }
        if (f.lwp === '/r/MessageManager/listUserMessages') {
          assert.equal(f.body[0], target)
          reply(f.headers.mid)
        }
      },
      close() {
        stop()
      },
      messages: {
        async *[Symbol.asyncIterator]() {
          if (mode === 'drop') return
          yield fixture.result.server[0].data
          const response = JSON.parse(fixture.result.server[1].data)
          response.headers.mid = await request
          if (mode !== 'mismatch') for (const model of response.body.userMessageModels) model.message.cid = cid
          if (mode.startsWith('newest')) response.body = { userConvs: [{ cid }], hasMore: false }
          if (mode.startsWith('newest') && !['newest', 'newestWrapped', 'newestDenied', 'newestLimit'].includes(mode)) {
            const userConvs = Array.from({ length: 20 }, (_, i) => {
              const key = i ? String(i) : cid
              return {
                type: 1,
                singleChatUserConversation: {
                  singleChatConversation: {
                    cid: key,
                    pairFirst: mode === 'newestWrong' ? '42' : '2200000001',
                    pairSecond: '2200000999',
                    extension: { itemId: '123' },
                  },
                  lastMessage: { msgStatus: 1, message: { cid: key, createAt: 1700000000000, extension: { reminderContent: '模拟' } } },
                  redPoint: 3,
                  PRIVATE_FIXTURE: cid,
                },
              }
            })
            if (mode !== 'newestSingle') {
              const row = userConvs[0],
                u = row.singleChatUserConversation,
                chat = u.singleChatConversation
              delete u.lastMessage
              Object.assign(u, { visible: 1, topRank: 0, modifyTime: 1700000000000, extraA: 0, extraB: 0 })
              Object.assign(chat, { createAt: 1700000000000, extraA: 0, extraB: 0 })
              if (mode === 'newestType') row.type = 9
              if (mode === 'newestVisibility') u.visible = 9
              if (mode === 'newestCid') chat.cid = '123@PRIVATE_FIXTURE'
              if (mode === 'newestZero') {
                chat.pairSecond = '0@goofish'
                chat.extension.itemId = 'PRIVATE_FIXTURE'
              }
              if (mode === 'newestFirst') chat.pairFirst = '0@goofish'
              if (mode === 'newestSecond') chat.pairSecond = '0123'
              if (mode === 'newestSeller') chat.extension.itemSellerId = 'PRIVATE_FIXTURE'
              if (mode === 'newestMismatch') chat.extension.itemSellerId = '987'
              if (mode === 'newestEncoded') chat.extension = JSON.stringify({ itemSellerId: '987' })
              if (mode === 'newestInvalid') chat.extension = '{PRIVATE_FIXTURE'
            }
            response.body = { userConvs, hasMore: 1, nextCursor: 1700000000000 }
          }
          if (mode === 'newestWrapped') response.body = { data: response.body, PRIVATE_FIXTURE: cid }
          if (mode === 'newestDenied') {
            response.code = 401
            response.body = { reason: 'PRIVATE_FIXTURE' }
          }
          if (mode === 'newestLimit') response.body = { code: '400600001', message: 'PRIVATE_FIXTURE' }
          if (shop && !socket) {
            const make = (key, itemId) => ({
              type: 1,
              singleChatUserConversation: {
                visible: 1,
                singleChatConversation: {
                  cid: key,
                  pairFirst: '2200000001',
                  pairSecond: '2200000999',
                  extension: { itemId, itemSellerId: mode === 'shopSeller' ? '2200000999' : '2200000001' },
                },
              },
            })
            const one = make(cid, '123')
            response.body = {
              userConvs: mode === 'shopNone' ? [make('321', '456')] : [make('321', '456'), one, one, make('456', '123'), make('789', '123')],
              hasMore: 1,
              nextCursor: 123,
            }
            if (mode === 'shopDenied') response.body.code = 403
          } else if (shop) {
            for (const model of response.body.userMessageModels) model.message.cid = target
            if (mode === 'shop') response.body.userMessageModels.shift()
            if (mode === 'shopBad') response.body.userMessageModels[0].message.extension.itemId = '999'
          }
          if (mode === 'delta') response.body.userMessageModels[0].message.extension.itemId = '123'
          if (mode === 'empty') response.body.userMessageModels = []
          if (mode === 'invalid') response.body = {}
          if (mode === 'reject') {
            response.code = 403
            response.body = { reason: 'PRIVATE_FIXTURE' }
          }
          yield JSON.stringify(response)
          if (mode === 'reply') yield JSON.stringify({ code: 200, headers: { mid: await sent }, body: { messageId: 'mock' } })
          await end
        },
      },
    }
  })
  const args = shop
    ? ['inquiries', '123', ...(mode === 'shopNext' ? ['--max-chats', '2', '--since', process.argv[4]] : [])]
    : mode.startsWith('newest')
      ? ['list', '--source', 'newest', '--limit', '5']
      : ['recent', 'empty', 'invalid', 'delta'].includes(mode)
        ? ['recent', process.argv[4], ...(mode === 'delta' ? ['--since-id', 'm1'] : [])]
        : mode === 'list'
          ? ['list']
          : mode === 'reply'
            ? ['send', '模拟回复', '--conversation', process.argv[4]]
            : ['history', process.argv[4], '--limit', '1']
  process.argv = [process.execPath, join(root, 'cli/main.js'), 'xianyu', 'msg', ...args, '-a', 'default']
  await load('cli/main.js')
}
