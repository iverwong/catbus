// Run only against a built Catbus dist. Synthetic HTTP for every request, isolated login home.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = resolve(process.argv[2] ?? 'dist')
const mode = process.argv[3]
if (!mode) {
  for (const scenario of ['success', 'kill', 'network', 'save']) {
    const home = mkdtempSync(join(tmpdir(), 'catbus-offline-'))
    try {
      const file = join(home, 'trace.jsonl')
      if (scenario === 'save') mkdirSync(join(home, 'auth/xianyu/web/default.json'), { recursive: true })
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), root, scenario], {
        timeout: 30000,
        env: { PATH: process.env.PATH, CATBUS_HOME: home, CATBUS_XIANYU_TRACE_FILE: file },
      })
      const text = readFileSync(file, 'utf8')
      assert(!/PRIVATE_FIXTURE|2200000001|placeholder|tester|cookie|https:|[?&=]/i.test(text))
      const last = JSON.parse(text.trim().split('\n').at(-1))
      if (scenario === 'kill') {
        assert.equal(child.signal, 'SIGKILL')
        assert.equal(last.event, 'REQUEST_START')
        assert.equal(last.stage, 'SESSION_REFRESH')
      } else {
        assert.equal(last.event, 'END')
        if (scenario === 'success') {
          assert.equal(child.status, 0)
          assert.equal(last.result, 'OK')
        } else {
          assert(child.status > 0)
          assert.equal(last.reason, scenario === 'network' ? 'NETWORK_TIMEOUT' : 'SAVE_FAILED')
        }
      }
      console.log(scenario, 'OK')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
} else {
  assert(process.env.CATBUS_HOME?.startsWith(join(tmpdir(), 'catbus-offline-')) && process.env.CATBUS_XIANYU_TRACE_FILE)
  const { mockSender, fakeResponse } = await import(pathToFileURL(join(root, 'core/http.js')).href)
  const c = JSON.parse(readFileSync(new URL('../tests/golden/xianyu/qrcode_login.json', import.meta.url), 'utf8'))
  const marker = 'PRIVATE_FIXTURE'
  const form = Object.fromEntries(new URL(c.requests[4].url).searchParams)
  c.responses[3].body = 'window.viewData=' + JSON.stringify({ loginFormData: { ...form, _csrf_token: marker } }) + ';'
  c.responses[5].body = {
    content: { data: { qrCodeStatus: 'CONFIRMED', iframeRedirect: true, iframeRedirectUrl: '/iv/mini/normal_validate.htm?htoken=' + marker } },
  }
  c.responses.splice(
    6,
    0,
    { body: 'new Qrcode({text:"placeholder"})' },
    { body: { content: { code: 3, url: 'https://passport.goofish.com/newlogin/safe/ivCheckLogin.htm?havana_iv_token=' + marker } } },
  )
  c.responses.push({ body: { ret: ['SUCCESS'], data: { userId: '2200000001' } } })
  let i = 0
  mockSender((p) => {
    if (i === 9 && mode === 'kill') process.kill(process.pid, 'SIGKILL')
    if (i === 9 && mode === 'network') throw Object.assign(Error('timeout ' + marker), { name: 'AbortError' })
    if (i >= 11) throw Error('unexpected')
    const r = c.responses[i++]
    return fakeResponse(r.body, {
      status: r.status ?? 200,
      headers: Object.entries(r.headers ?? {}).flatMap(([k, v]) => [v].flat().map((value) => [k, value])),
      url: p.url,
    })
  })
  process.argv = [process.execPath, join(root, 'cli/main.js'), 'xianyu', 'auth', 'login']
  await import(pathToFileURL(process.argv[1]).href)
}
