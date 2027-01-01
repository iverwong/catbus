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
    const id = run('list').data[0].id
    assert.equal(id, '90071992547409931234')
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
    console.log('list -> history --limit 1 OK')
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
  mockSender((p) => {
    if (mode === 'token') throw Object.assign(Error('timeout PRIVATE_FIXTURE'), { name: 'AbortError' })
    const body = mode === 'list' ? { ret: ['SUCCESS'], data: { sessions: [{ sessionId: cid }], hasMore: false } } : fixture.responses[0].body
    return fakeResponse(body, { status: 200, url: p.url })
  })
  const { CatbusError } = await load('core/errors.js')
  mockConnect(async () => {
    if (mode === 'tls') throw new CatbusError('NETWORK', 'invalid peer certificate: UnknownIssuer PRIVATE_FIXTURE', { detail: { kind: 'tls' } })
    if (mode === 'blocked') throw new CatbusError('NETWORK', 'HTTP error: 403 Forbidden PRIVATE_FIXTURE', { detail: { kind: 'connect' } })
    if (mode === 'connect') throw Error('PRIVATE_FIXTURE')
    let reply, stop
    const request = new Promise((r) => (reply = r))
    const end = new Promise((r) => (stop = r))
    return {
      async send(data) {
        const f = JSON.parse(data)
        if (f.lwp === '/r/MessageManager/listUserMessages') {
          assert.equal(f.body[0], cid)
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
          if (mode === 'reject') {
            response.code = 403
            response.body = { reason: 'PRIVATE_FIXTURE' }
          }
          yield JSON.stringify(response)
          await end
        },
      },
    }
  })
  const args = mode === 'list' ? ['list'] : ['history', process.argv[4], '--limit', '1']
  process.argv = [process.execPath, join(root, 'cli/main.js'), 'xianyu', 'msg', ...args, '-a', 'default']
  await load('cli/main.js')
}
