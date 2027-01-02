import { expect, it, vi } from 'vitest'
import { RequestError, createSession, websocket } from 'wreq-js'
import { toNetworkError } from '../src/core/http.js'
import { handshakeHint } from '../src/platforms/xianyu/web/handshake.js'
import { impaas } from '../src/platforms/_shared/impaas.js'
import { makeCtx } from './golden.js'

vi.mock('wreq-js', async (original) => ({ ...(await original<object>()), websocket: vi.fn(), createSession: vi.fn() }))

it.each([
  ['CERT_HAS_EXPIRED', 'tls', 'CERT_EXPIRED'],
  ['invalid peer certificate: UnknownIssuer', 'tls', 'CERT_TRUST'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'tls', 'CERT_TRUST'],
  ['CERT_NOT_YET_VALID', 'tls', 'CERT_NOT_YET_VALID'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls', 'CERT_NAME'],
  ['SSL: CERTIFICATE_VERIFY_FAILED', 'tls', 'CERT_VERIFY'],
  ['SSL wrong version number', 'tls', 'TLS_NEGOTIATION'],
  ['TLS alert handshake failure', 'tls', 'TLS_HANDSHAKE'],
  ['TLS error', 'tls', 'TLS_UNSPECIFIED'],
  ['proxy tunnel HTTP/1.1 407', 'proxy', 'PROXY_AUTH_REQUIRED'],
  ['HTTP error: 403 Forbidden', 'http', 'HTTP_REJECTED'],
  ['TLS timed out', 'timeout', 'TRANSPORT'],
  ['connection reset', 'connect', 'TRANSPORT'],
])('握手错误仅输出枚举 #%#', (message, kind, reason) => {
  const err = toNetworkError(new RequestError(message + ' PRIVATE_FIXTURE'))
  const detail = handshakeHint(err, (err.detail as { kind: string }).kind, false)
  expect(detail).toMatchObject({ kind, reason, proxy_configured: false })
  expect(JSON.stringify(detail)).not.toContain('PRIVATE')
})
it.each([null, 'http://example.invalid:1234'])('显式代理透传至 WSS 客户端，不覆盖证书校验 #%#', async (proxy) => {
  const socket = vi.mocked(websocket)
  expect(vi.isMockFunction(socket)).toBe(true)
  socket.mockReset().mockRejectedValue(new RequestError('invalid peer certificate: UnknownIssuer'))
  const close = vi.fn(async () => {})
  vi.mocked(createSession)
    .mockReset()
    .mockResolvedValue({ websocket: socket, close } as unknown as Awaited<ReturnType<typeof createSession>>)
  const client = impaas({
    url: 'wss://example.invalid/',
    headers: () => [],
    appKey: 'fake',
    ua: 'fake',
    domain: 'invalid',
    mid: () => '',
    token: async () => 'fake',
  })
  const ctx = makeCtx({ platform: 'xianyu' })
  await expect(client.open({ ctx: { ...ctx, config: { ...ctx.config, proxy } }, deviceId: 'fake', cookieString: () => '' })).rejects.toMatchObject({
    code: 'NETWORK',
    detail: { kind: 'tls' },
  })
  expect(close).toHaveBeenCalledOnce()
  expect(socket).toHaveBeenCalledExactlyOnceWith('wss://example.invalid/', { headers: [], binaryType: 'nodebuffer' })
  expect(createSession).toHaveBeenCalledExactlyOnceWith({
    trustStore: 'combined',
    insecure: false,
    emulation: undefined,
    proxy: proxy ?? undefined,
    browser: 'chrome',
    os: 'windows',
  })
})
