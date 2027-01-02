// Isolated, synthetic homes. The only online command uses a fully mocked transport.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync, existsSync, symlinkSync, chmodSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = resolve(process.argv[2] ?? 'dist')
const mode = process.argv[3]
const here = fileURLToPath(import.meta.url)
const marker = 'PRIVATE_FIXTURE'
const uid = '2200000001'
const web = 'auth/xianyu/web'
const account = join(web, 'default.json')
if (mode) {
  assert(process.env.CATBUS_HOME.startsWith(join(tmpdir(), 'catbus-offline-')))
  const { mockSender, fakeResponse } = await import(pathToFileURL(join(root, 'core/http.js')).href)
  let calls = 0
  mockSender((p) => {
    assert(String(p.url).includes('loginuser.get'))
    calls++
    if (mode === 'offline' || calls > 2) throw Error(marker)
    const headers = [['set-cookie', 'cookie2=' + marker + '; Domain=.goofish.com; Path=/']]
    let ret = ['SUCCESS']
    if (mode === 'expired') ret = ['FAIL_SYS_SESSION_EXPIRED::' + marker]
    if (mode === 'blocked') ret = ['RGV587_ERROR::' + marker]
    if (mode === 'retry' && calls === 1) {
      ret = ['FAIL_SYS_TOKEN_EXOIRED::' + marker]
      headers.push(['set-cookie', '_m_h5_tk=newSynthetic_1; Domain=.goofish.com; Path=/'])
    }
    if (mode === 'race') writeFileSync(join(process.env.CATBUS_HOME, account), '{}')
    if (mode === 'network') throw Object.assign(Error(marker), { name: 'AbortError' })
    return fakeResponse({ ret, data: { userId: mode === 'mismatch' ? '17' : uid } }, { headers, url: p.url })
  })
  process.argv = [process.execPath, join(root, 'cli/main.js'), 'xianyu', 'auth', 'status', '--diagnose']
  await import(pathToFileURL(process.argv[1]).href)
} else {
  const dir = mkdtempSync(join(tmpdir(), 'catbus-offline-'))
  const from = join(dir, 'before'),
    to = join(dir, 'after'),
    archive = join(dir, 'sealed')
  const k = randomBytes(32)
  const exec = (home, args, input, extra = {}) =>
    spawnSync(process.execPath, args, { timeout: 30000, input, env: { PATH: process.env.PATH, CATBUS_HOME: home, ...extra } })
  const read = (r) => {
    assert(!r.error && r.signal === null)
    const txt = r.stdout.toString() + r.stderr.toString()
    for (const s of [marker, uid, 'tester', 'newSynthetic', 'fakecookie', dir]) assert(!txt.includes(s))
    return JSON.parse(txt)
  }
  function run(home, op, file = archive, key = k) {
    return read(exec(home, [join(root, 'cli/session.js'), op, ...(op === 'inspect' ? [] : [file])], key))
  }
  const status = (scenario) => read(exec(to, [here, root, scenario]))
  try {
    const login = exec(
      from,
      [fileURLToPath(new URL('./xianyu-trace-smoke.mjs', import.meta.url)), process.env.CATBUS_TEST_PREVIOUS_DIST ?? root, 'success'],
      undefined,
      {
        CATBUS_XIANYU_TRACE_FILE: join(dir, 'trace'),
      },
    )
    assert.equal(login.status, 0)
    const original = JSON.parse(readFileSync(join(from, account)))
    original.device = { device_id: marker }
    writeFileSync(join(from, account), JSON.stringify(original))
    assert.equal(run(from, 'inspect').local.identity, 'PRESENT')
    assert(run(from, 'export').ok)
    const bytes = readFileSync(archive)
    assert(!bytes.includes(marker) && !bytes.includes(uid))
    assert.equal(statSync(archive).mode & 0o777, 0o600)
    assert.equal(run(from, 'export').reason, 'TARGET_EXISTS')
    assert(run(from, 'verify').ok)
    assert.equal(run(to, 'import', archive, randomBytes(32)).reason, 'AUTHENTICATION_FAILED')
    const corrupt = Buffer.from(bytes)
    corrupt[corrupt.length - 1] ^= 1
    writeFileSync(join(dir, 'bad'), corrupt, { mode: 0o600 })
    assert.equal(run(to, 'import', join(dir, 'bad')).reason, 'AUTHENTICATION_FAILED')
    assert(!existsSync(join(to, web)))
    assert(run(to, 'import').ok)
    assert.equal(run(to, 'import').reason, 'TARGET_EXISTS')
    const file = join(to, account),
      restored = JSON.parse(readFileSync(file))
    assert(JSON.stringify(restored.scopes) === JSON.stringify(original.scopes))
    assert.deepEqual(restored.device, {})
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(join(to, web)).mode & 0o777, 0o700)
    assert.equal(readFileSync(join(to, web, '_current'), 'utf8'), 'default\n')
    const initial = readFileSync(file)
    assert.equal(status('expired').data.diagnosis.reason, 'SESSION_REJECTED')
    assert.equal(status('mismatch').data.diagnosis.reason, 'IDENTITY_UNCONFIRMED')
    assert.equal(status('blocked').error.code, 'RISK_CONTROL')
    assert.equal(status('network').error.code, 'NETWORK')
    assert(initial.equals(readFileSync(file)))
    const ok = status('retry')
    assert.equal(ok.data.diagnosis.reason, 'VERIFIED')
    assert.equal(ok.data.diagnosis.resigned, true)
    assert.equal(ok.account, null)
    assert(readFileSync(file).includes('newSynthetic'))
    assert.equal(status('race').error.detail.stage, 'SAVE')
    assert.equal(run(to, 'inspect').reason, 'UNSUPPORTED_SCHEMA')
    const identity = restored.scopes.main.cookies.find((c) => c.name === 'unb')
    identity.expires = 1
    writeFileSync(file, JSON.stringify(restored))
    assert.equal(status('offline').data.diagnosis.local.identity, 'EXPIRED')
    assert.equal(run(to, 'export', join(dir, 'invalid')).reason, 'LOCAL_IDENTITY_INVALID')
    chmodSync(file, 0o644)
    assert.equal(run(to, 'inspect').reason, 'UNSAFE_FILE')
    rmSync(file)
    symlinkSync(join(from, account), file)
    assert.equal(run(to, 'inspect').reason, 'READ_FAILED')
    assert(bytes.equals(readFileSync(archive)))
    console.log('synthetic login, encrypted rebuild, status, rotation, expiry, conflicts and non-overwrite OK')
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
}
