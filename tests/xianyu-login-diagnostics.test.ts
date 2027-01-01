import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { LoginDiagnostic } from '../src/platforms/xianyu/web/login-diagnostic.js'
import type { HttpClient } from '../src/core/http.js'
import { describe, it, expect, vi } from 'vitest'
import { readCredential } from '../src/core/auth-store.js'
import { loadCase, replay } from './golden.js'
import { cli, useTempHome } from './helpers.js'

// Simulate the two official QR displays without emitting terminal art or writing images.
vi.mock('../src/core/login.js', async (actual) => ({ ...(await actual<object>()), showQrcode: vi.fn() }))
const marker = 'PRIVATE_FIXTURE'
const response = (body: unknown, status = 200, headers: Record<string, string> = {}) => ({ body, status, headers })
const safe = '/newlogin/safe/ivCheckLogin.htm'
const callback = '/iv/ivCheckLogin.htm'
const complete = (url: unknown) => response({ content: { code: 3, url } })
function fixture() {
  const c = loadCase('xianyu', 'qrcode_login')
  const form = Object.fromEntries(new URL(c.requests[4]!.url).searchParams)
  c.responses[3]!.body = 'window.viewData=' + JSON.stringify({ loginFormData: { ...form, _csrf_token: marker } }) + ';'
  c.responses[5]!.body = {
    content: { data: { qrCodeStatus: 'CONFIRMED', iframeRedirect: true, iframeRedirectUrl: '/iv/mini/normal_validate.htm?htoken=' + marker } },
  }
  c.responses.splice(6, 0, response('new Qrcode({text:"placeholder"})'), complete(callback))
  c.responses.push(response({ ret: ['SUCCESS'], data: { userId: '2200000001' } }))
  return c
}

describe('扫码登录诊断（CLI 离线回放）', () => {
  const home = useTempHome()
  it.each(['success', 'network', 'save', 'http', 'interrupted'] as const)('独立脱敏日志 %s', async (mode) => {
    const file = join(home.dir, 'trace.jsonl')
    vi.stubEnv('CATBUS_XIANYU_TRACE_FILE', file)
    try {
      const c = fixture()
      c.responses[7] = complete('/newlogin/safe/ivCheckLogin.htm?havana_iv_token=' + marker)
      if (mode === 'network') c.responses.length = 9
      if (mode === 'save') mkdirSync(join(home.dir, 'auth/xianyu/web/default.json'), { recursive: true })
      if (mode === 'http') c.responses[8] = response(marker, 403)
      if (mode === 'interrupted') {
        const d = new LoginDiagnostic(file)
        d.stage = 'SESSION_REFRESH'
        const http = { request: () => new Promise(() => {}) } as unknown as HttpClient
        d.observe(http)
        void http.request({ url: 'https://h5api.m.goofish.com/h5/' + marker + '?id=' + marker })
        const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)!)
        expect(last).toMatchObject({ stage: 'SESSION_REFRESH', event: 'REQUEST_START', path_class: 'MTOP' })
        d.finish(d.fail('REQUEST_FAILED'))
        return
      }
      const { result } = await replay(c, () => cli('xianyu', 'auth', 'login'))
      const text = readFileSync(file, 'utf8')
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(text).not.toMatch(/PRIVATE_FIXTURE|2200000001|htoken|havana_iv_token|placeholder|tester|cookie|https:|[?&=]/i)
      const events = text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
      expect(events.every((e) => Number.isFinite(Date.parse(e.at)) && e.elapsed_ms >= 0)).toBe(true)
      expect(events.filter((e) => e.event === 'STAGE_END').every((e) => e.duration_ms >= 0)).toBe(true)
      expect(events.some((e) => e.event === 'VERIFY_PASSED')).toBe(true)
      expect(events.at(-1)).toMatchObject({ event: 'END', result: mode === 'success' ? 'OK' : 'FAILED' })
      if (mode === 'success') expect(result?.code).toBe(0)
      if (mode === 'save') expect(events.at(-1)).toMatchObject({ stage: 'SAVE', reason: 'SAVE_FAILED' })
      if (mode === 'network') expect(events.at(-3)).toMatchObject({ event: 'REQUEST_END', stage: 'SESSION_REFRESH', http: null })
      if (mode === 'http') expect(events.at(-3)).toMatchObject({ http: 403, result: 'HTTP_ERROR' })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    [7, response({ content: { code: -1, url: safe } }), 'VERIFY_POLL'],
    [8, response(marker, 403), 'CALLBACK_REQUEST'],
    [8, response(marker, 302, { location: 'https://example.org/' + marker }), 'CALLBACK_REQUEST'],
    [8, response(marker, 302, { location: '/iv/next?htoken=other' }), 'CALLBACK_REQUEST'],
    [10, response({ ret: ['SUCCESS'], data: {} }), 'IDENTITY_CHECK'],
    [10, response({ ret: ['SUCCESS'], data: { uid: '999' } }), 'IDENTITY_CHECK'],
  ] as const)('safe 回调拒绝后停止且不保存 #%#', async (index, row, stage) => {
    const c = fixture()
    c.responses[7] = complete(safe + '?havana_iv_token=' + marker)
    c.responses[index] = row
    const { result, requests } = await replay(c, () => cli('xianyu', 'auth', 'login', '--verbose'))
    expect(result?.env.error.detail.stage).toBe(stage)
    expect(requests).toHaveLength(index + 1)
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(await readCredential('xianyu', 'web', 'default')).toBeFalsy()
  })
  it.each([safe + '?htoken=' + marker, 'https://passport.goofish.com' + safe + '?havana_iv_token=' + marker])(
    '同轮官方 safe 回调 #%#',
    async (url) => {
      const c = fixture()
      c.responses[7] = complete(url)
      const { result, requests } = await replay(c, () => cli('xianyu', 'auth', 'login', '--verbose'))
      expect(result?.code).toBe(0)
      expect(requests[8]?.url).toBe(new URL(url, 'https://passport.goofish.com').href)
      expect(JSON.stringify(result)).not.toContain(marker)
      expect(await readCredential('xianyu', 'web', 'default')).toBeTruthy()
    },
  )
  it.each([
    safe + '/',
    safe + '#fragment',
    safe.replace('.htm', '.do'),
    safe.replace('safe', 'SAFE'),
    safe.replace('safe', 'other/../safe'),
    safe.replace('safe', '%73afe'),
    safe.replace('safe/', 'safe\\'),
    'https://example.org' + safe,
    'https://user@passport.goofish.com' + safe,
    'http://passport.goofish.com' + safe,
    safe + '?htoken=other',
    safe + '?htoken=' + marker + '&htoken=' + marker,
  ])('拒绝非规范或冲突的 safe 回调 #%#', async (url) => {
    const c = fixture()
    c.responses[7] = complete(url)
    const { result, requests } = await replay(c, () => cli('xianyu', 'auth', 'login', '--verbose'))
    expect(result?.code).toBe(5)
    expect(result?.env.error.detail.stage).toBe('CALLBACK_VALIDATE')
    expect(requests).toHaveLength(8)
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(await readCredential('xianyu', 'web', 'default')).toBeFalsy()
  })
  it.each([
    ['/iv/mini/ivCheckLogin.htm', 'IV_MINI_LEAF'],
    ['/iv/' + marker + '/ivCheckLogin.do', 'IV_NESTED_LEAF'],
    ['/newlogin/qrcode/ivCheckLogin.do', 'NEWLOGIN_NESTED_LEAF'],
    ['/newlogin/' + marker + '/ivCheckLogin', 'NEWLOGIN_NESTED_LEAF'],
    ['/' + marker + '/ivCheckLogin.htm', 'OTHER_PREFIX_LEAF'],
    ['/iv/ivCheckLogin.' + marker, 'SUFFIX_VARIANT'],
    ['/iv/ivchecklogin.htm', 'CASE_VARIANT'],
    ['/iv/ivCheckLogin.do/', 'TRAILING_SLASH'],
    ['/iv//ivCheckLogin', 'REPEATED_SEPARATOR'],
    ['/iv/%69vCheckLogin.htm', 'ENCODED'],
    ['/iv/ivCheckLogin/' + marker, 'EMBEDDED_NAME'],
    ['/iv/' + marker, 'OTHER'],
  ])('拒绝路径只输出固定类别 #%#', async (path, category) => {
    const c = fixture()
    c.responses[7] = complete(path + '?next=ivCheckLogin&x=' + marker + '#' + marker)
    const { requests, result, error } = await replay(c, () => cli('xianyu', 'auth', 'login', '--verbose'))
    if (error) throw error
    expect(result?.code).toBe(5)
    expect(result?.env.error.detail).toEqual({ stage: 'CALLBACK_VALIDATE', reason: 'PATH_BLOCKED', path_class: category })
    expect(result?.env.error.code).toBe('RISK_CONTROL')
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(JSON.stringify(result)).not.toContain(path)
    expect(requests).toHaveLength(8)
    expect(await readCredential('xianyu', 'web', 'default')).toBeFalsy()
  })
  it.each([
    [10, response({ ret: ['FAIL_SYS_TRAFFIC_LIMIT::' + marker] }), 'IDENTITY_CHECK', 'RATE_LIMITED'],
    [7, response(marker), 'VERIFY_POLL', 'STATUS_INVALID_JSON'],
    [7, response({ content: { message: marker } }), 'VERIFY_POLL', 'STATUS_MISSING'],
    [7, response({ content: { code: marker } }), 'VERIFY_POLL', 'STATUS_UNRECOGNIZED'],
    [7, response(marker, 403), 'VERIFY_POLL', 'HTTP_REJECTED'],
    [7, complete(null), 'CALLBACK_VALIDATE', 'CALLBACK_MISSING'],
    [7, complete('https://[' + marker), 'CALLBACK_VALIDATE', 'INVALID_URL'],
    [7, complete('https://example.org/iv/ivCheckLogin.htm?x=' + marker), 'CALLBACK_VALIDATE', 'ORIGIN_BLOCKED'],
    [7, complete(callback + '?htoken=other'), 'CALLBACK_VALIDATE', 'SESSION_CHANGED'],
    [8, response(marker, 302, { location: '/iv/next?htoken=other' }), 'CALLBACK_REQUEST', 'SESSION_CHANGED'],
    [8, response(marker, 302, { location: 'https://example.org/' + marker }), 'CALLBACK_REQUEST', 'ORIGIN_BLOCKED'],
    [8, response(marker, 302), 'CALLBACK_REQUEST', 'REDIRECT_MISSING'],
    [8, response(marker, 403), 'CALLBACK_REQUEST', 'HTTP_REJECTED'],
    [10, response({ ret: ['FAIL_SYS_USER_VALIDATE::' + marker], data: { url: marker } }), 'IDENTITY_CHECK', 'CHALLENGE_REQUIRED'],
  ] as const)('诊断 #%#', async (index, row, stage, reason) => {
    const c = fixture()
    c.responses[index] = row
    const { requests, result, error } = await replay(c, () => cli('xianyu', 'auth', 'login', '--verbose'))
    if (error) throw error
    expect(result?.code).toBe(5)
    expect(result?.env.error).toEqual({ code: 'RISK_CONTROL', message: '闲鱼扫码登录未完成，请检查官方页面', hint: null, detail: { stage, reason } })
    expect(result?.stdout).not.toContain(marker)
    expect(result?.stderr).not.toContain(marker)
    expect(requests).toHaveLength(index + 1)
    expect(await readCredential('xianyu', 'web', 'default')).toBeFalsy()
  })
  it.each([
    [response(marker, 403), 'HTTP_REJECTED', 7],
    [response({}, 200, { 'set-cookie': 'unb=999; Domain=.goofish.com; Path=/' }), 'SESSION_CHANGED', 3],
  ] as const)('刷新异常立即停止 #%#', async (row, reason, exit) => {
    const c = fixture()
    c.responses[9] = row
    const { result, requests } = await replay(c, () => cli('xianyu', 'auth', 'login'))
    expect(result?.code).toBe(exit)
    expect(result?.env.error.detail).toEqual({ stage: 'SESSION_REFRESH', reason })
    expect(requests).toHaveLength(10)
    expect(await readCredential('xianyu', 'web', 'default')).toBeFalsy()
  })
  it('轮询网络异常不回显 URL，也不重试', async () => {
    const c = fixture()
    c.responses.length = 7
    const { result, requests } = await replay(c, () => cli('xianyu', 'auth', 'login', '--verbose'))
    expect(result?.env.error.detail).toEqual({ stage: 'VERIFY_POLL', reason: 'REQUEST_FAILED' })
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(requests).toHaveLength(8)
  })
  it('回调未取得登录态，不能落盘', async () => {
    const c = fixture()
    c.responses[5]!.headers = {}
    c.responses[8] = response('OK')
    const { result } = await replay(c, () => cli('xianyu', 'auth', 'login'))
    expect(result?.env.error.detail).toEqual({ stage: 'CALLBACK_SESSION', reason: 'SESSION_MISSING' })
    expect(await readCredential('xianyu', 'web', 'default')).toBeFalsy()
  })
  it('同源合法回调和身份校验完成后才保存', async () => {
    const { result } = await replay(fixture(), () => cli('xianyu', 'auth', 'login'))
    expect(result?.code).toBe(0)
    expect(await readCredential('xianyu', 'web', 'default')).toBeTruthy()
  })
})
