import type { Xianyu } from './client.js'
import type { HandlerContext } from '../../../core/registry.js'
import { LoginDiagnostic } from './login-diagnostic.js'
import { poll, showQrcode } from '../../../core/login.js'
import { PASSPORT, UA } from './profile.js'
const origin = new URL(PASSPORT).origin
const safeCallback = '/newlogin/safe/ivCheckLogin.htm'

function checkedURL(diag: LoginDiagnostic, raw: string, base = PASSPORT) {
  if (!URL.canParse(raw, base)) throw diag.fail('INVALID_URL')
  const u = new URL(raw, base)
  if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password || (u.port && u.port !== '443')) throw diag.fail('ORIGIN_BLOCKED')
  return u
}
function htmlText(s: string) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}
async function request(
  diag: LoginDiagnostic,
  x: Xianyu,
  raw: string,
  referer: string,
  expectedSession?: string,
  accept = 'text/html,application/xhtml+xml,*/*;q=0.8',
) {
  let u = checkedURL(diag, raw, referer || PASSPORT)
  let session = expectedSession ?? u.searchParams.get('htoken')
  function validateSession(url: URL) {
    const values = url.searchParams.getAll('htoken')
    if (values.some((value) => !value || value !== session)) throw diag.fail('SESSION_CHANGED')
  }
  validateSession(u)
  for (let i = 0; i < 6; i++) {
    const headers: [string, string][] = [
      ['User-Agent', UA],
      ['Accept', accept],
      ['Accept-Language', 'zh-CN,zh;q=0.9'],
    ]
    if (referer) headers.push(['Referer', referer])
    if (accept.includes('application/json')) headers.push(['X-Requested-With', 'XMLHttpRequest'])
    const res = await x.http.request({ url: u.href, headers, redirect: 'manual', timeout: 20 }).catch(() => {
      throw diag.fail('REQUEST_FAILED')
    })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location')
      if (!location) throw diag.fail('REDIRECT_MISSING')
      const target = checkedURL(diag, location, u.href)
      session ??= target.searchParams.get('htoken')
      validateSession(target)
      referer = u.href
      u = target
      continue
    }
    if (res.status < 200 || res.status >= 300) throw diag.fail('HTTP_REJECTED')
    const length = Number(res.headers.get('content-length') || 0)
    if (length > 2_000_000) throw diag.fail('BODY_TOO_LARGE')
    const body = await res.text().catch(() => {
      throw diag.fail('BODY_READ_FAILED')
    })
    if (body.length > 2_000_000) throw diag.fail('BODY_TOO_LARGE')
    return { body, url: u, session }
  }
  throw diag.fail('REDIRECT_LIMIT')
}
function qrFromHTML(html: string) {
  const m = /new\s+Qrcode\s*\(\s*\{\s*text\s*:\s*"((?:\\.|[^"\\])*)"/i.exec(html)
  if (!m) return null
  try {
    return htmlText(JSON.parse('"' + m[1] + '"'))
  } catch {
    return null
  }
}
export async function completeHumanVerification(ctx: HandlerContext, x: Xianyu, redirectURL: unknown, diag = new LoginDiagnostic()) {
  diag.stage = 'VERIFY_ENTRY'
  if (typeof redirectURL !== 'string' || !redirectURL) throw diag.fail('ENTRY_MISSING')
  const entry = checkedURL(diag, redirectURL)
  if (entry.origin !== origin || !entry.pathname.startsWith('/iv/')) throw diag.fail('PATH_BLOCKED')
  // URL query strings contain session identifiers. Keep them out of diagnostic logs.
  ctx.log.info('闲鱼要求额外安全验证，正在准备官方验证二维码')
  const start = await request(diag, x, entry.href, PASSPORT + '/mini_login.htm')
  const token = start.session || /htoken=([A-Za-z0-9_-]+)/.exec(start.body)?.[1]
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw diag.fail('SESSION_MISSING')
  function checkSession(url: URL) {
    if (url.origin !== origin || url.searchParams.getAll('htoken').some((v) => v !== token)) throw diag.fail('SESSION_CHANGED')
  }
  checkSession(start.url)
  let page = start
  if (!qrFromHTML(page.body)) {
    diag.stage = 'VERIFY_MODES'
    const next = /window\.location\.href\s*=\s*"((?:https?:)?\/\/[^"\s]*?\/iv\/mini\/verify_modes\.htm\?[^"\s]*)"/.exec(start.body)?.[1]
    if (!next) throw diag.fail('MODE_UNKNOWN')
    const modes = checkedURL(diag, htmlText(next.replace(/\\\//g, '/')), start.url.href)
    if (modes.origin !== origin || modes.pathname !== '/iv/mini/verify_modes.htm') throw diag.fail('PATH_BLOCKED')
    checkSession(modes)
    page = await request(diag, x, modes.href, start.url.href, token)
  }
  checkSession(page.url)
  const qr = qrFromHTML(page.body)
  if (!qr || qr.length > 4000) throw diag.fail('QR_MISSING')
  // The QR comes from the verified HTTPS passport page. It is only displayed
  // for the account owner to scan in the official app; we never scan it ourselves.
  diag.stage = 'VERIFY_DISPLAY'
  await showQrcode(ctx, qr, '【第二步】请由账号本人用闲鱼 App 扫码，按官方提示完成安全/人脸验证')
  ctx.log.info('XIANYU_HUMAN_VERIFICATION_QR_READY')
  diag.stage = 'VERIFY_POLL'
  const check = new URL('/iv/photoVerify/check.do', PASSPORT)
  check.searchParams.set('htoken', token)
  const identity = new URL('/iv/mini/identity_verify.htm', PASSPORT)
  identity.searchParams.set('htoken', token)
  const finalURL = await poll(
    async () => {
      const response = await request(diag, x, check.href, identity.href, token, 'application/json, text/javascript, */*; q=0.01')
      let result
      try {
        result = JSON.parse(response.body)
      } catch {
        throw diag.fail('STATUS_INVALID_JSON')
      }
      const status = result?.content?.code
      if (status == null) throw diag.fail('STATUS_MISSING')
      if (typeof status !== 'number' && typeof status !== 'string') throw diag.fail('STATUS_UNRECOGNIZED')
      const code = String(status)
      if (code === '3') {
        diag.progress('VERIFY_PASSED')
        diag.stage = 'CALLBACK_VALIDATE'
        if (typeof result.content.url !== 'string' || !result.content.url.trim()) throw diag.fail('CALLBACK_MISSING')
        const callback = checkedURL(diag, result.content.url, check.href)
        checkSession(callback)
        if (callback.pathname === safeCallback) {
          // Only accept a literal endpoint returned by this session's successful poll.
          // URL parsing alone would also accept dot segments and backslashes.
          const raw: string = result.content.url
          const endpoint = raw.split('?', 1)[0]
          if ((endpoint !== safeCallback && endpoint !== origin + safeCallback) || raw.includes('#') || /[\x00-\x20\x7f]/.test(raw))
            throw diag.blockedCallback(callback.pathname)
          if (callback.searchParams.getAll('htoken').length > 1) throw diag.fail('SESSION_CHANGED')
          return callback.href
        }
        if (callback.origin !== origin || !/^\/(?:iv\/|newlogin\/)?ivCheckLogin(?:\.htm|\.do)?$/.test(callback.pathname))
          throw diag.blockedCallback(callback.pathname)
        return callback.href
      }
      if (!['0', '1', '2'].includes(code)) throw diag.fail('STATUS_UNRECOGNIZED')
      diag.progress(code === '0' ? 'VERIFY_WAITING' : code === '1' ? 'VERIFY_ACTIVE' : 'VERIFY_REVIEW')
      return undefined
    },
    { interval: 3000, timeout: 180000, what: '官方安全验证' },
  )
  diag.stage = 'CALLBACK_REQUEST'
  await request(diag, x, finalURL, identity.href, token)
  diag.stage = 'CALLBACK_SESSION'
  if (!x.myId) throw diag.fail('SESSION_MISSING')
  ctx.log.info('官方额外验证已完成，正在检查登录状态')
  return { requireExplicitIdentity: new URL(finalURL).pathname === safeCallback }
}
