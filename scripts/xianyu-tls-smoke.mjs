// No production hosts or proxy settings. Temporary CA exists only in an isolated test child.
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:https'
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const dist = resolve(process.argv[2] || 'dist')
if (!process.argv[3]) {
  const dir = mkdtempSync(join(tmpdir(), 'catbus-test-ca-'))
  try {
    const ssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
    for (const ca of ['local', 'other'])
      ssl(
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        ca + '.key',
        '-out',
        ca + '.pem',
        '-subj',
        '/CN=' + ca,
        '-days',
        '1',
        '-addext',
        'basicConstraints=critical,CA:TRUE',
      )
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=fixture.invalid')
    for (const name of ['valid', 'mismatch', 'untrusted']) {
      const ca = name === 'untrusted' ? 'other' : 'local'
      writeFileSync(join(dir, 'ext'), 'subjectAltName=IP:' + (name === 'mismatch' ? '127.0.0.2' : '127.0.0.1') + '\nextendedKeyUsage=serverAuth\n')
      ssl(
        'x509',
        '-req',
        '-in',
        'server.csr',
        '-CA',
        ca + '.pem',
        '-CAkey',
        ca + '.key',
        '-CAcreateserial',
        '-days',
        '1',
        '-extfile',
        'ext',
        '-out',
        name + '.pem',
      )
    }
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), dist, dir], {
      env: { PATH: process.env.PATH, SSL_CERT_FILE: join(dir, 'local.pem') },
      stdio: 'inherit',
      timeout: 30000,
    })
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
} else {
  const dir = process.argv[3]
  const req = createRequire(join(dist, 'core/http.js'))
  const { createSession, websocket } = await import(pathToFileURL(req.resolve('wreq-js')))
  const { openSocket } = await import(pathToFileURL(join(dist, 'core/stream.js')))
  const options = { browser: 'chrome', os: 'windows' }
  for (const name of ['valid', 'mismatch', 'untrusted']) {
    const server = createServer({ key: readFileSync(join(dir, 'server.key')), cert: readFileSync(join(dir, name + '.pem')) }, (_, res) =>
      res.end('ok'),
    )
    server.on('upgrade', (request, socket) => {
      const accept = createHash('sha1')
        .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64')
      socket
        .on('data', () => socket.end(Buffer.from([136, 0])))
        .on('error', () => {})
        .write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const url = 'wss://127.0.0.1:' + server.address().port + '/'
    const session = await createSession({ ...options, trustStore: 'combined' })
    try {
      for (const [label, fn] of [
        ['http', () => session.fetch(url.replace('wss:', 'https:'))],
        ['standalone', () => websocket(url, options)],
        ['session', () => session.websocket(url)],
        ['candidate', () => openSocket(url, { useHttpTrust: true })],
      ]) {
        let ok = false
        try {
          const res = await fn()
          if (label === 'http') ok = (await res.text()) === 'ok'
          else {
            ok = true
            res.close()
          }
        } catch (e) {
          if (!/certificate|ssl|tls/i.test(e.message)) throw e
        }
        console.log(name, label, ok ? 'accepted' : 'rejected')
        if (label !== 'standalone' || name !== 'valid') assert.equal(ok, name === 'valid')
      }
    } finally {
      await session.close()
      server.close()
    }
  }
}
