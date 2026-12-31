import type { Xianyu } from './client.js'
import type { HandlerContext } from '../../../core/registry.js'
import { CatbusError } from '../../../core/errors.js'
import { poll, showQrcode } from '../../../core/login.js'
import { PASSPORT, UA } from './profile.js'
const origin = new URL(PASSPORT).origin

const fail = (message: string) => new CatbusError('RISK_CONTROL', message, { hint: '请在闲鱼官方登录页面完成验证；不要不断重试' })
function checkedURL(raw: string, base = PASSPORT) {
  const u = new URL(raw, base)
  if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password || (u.port && u.port !== '443')) throw fail('非预期验证页面，已停止')
  return u
}
function htmlText(s: string) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}
async function request(x: Xianyu, raw: string, referer: string, accept = 'text/html,application/xhtml+xml,*/*;q=0.8') {
  let u = checkedURL(raw, referer || PASSPORT)
  let session = u.searchParams.get('htoken')
  for (let i = 0; i < 6; i++) {
    const headers: [string, string][] = [
      ['User-Agent', UA],
      ['Accept', accept],
      ['Accept-Language', 'zh-CN,zh;q=0.9'],
    ]
    if (referer) headers.push(['Referer', referer])
    if (accept.includes('application/json')) headers.push(['X-Requested-With', 'XMLHttpRequest'])
    const res = await x.http.request({ url: u.href, headers, redirect: 'manual', timeout: 20 }).catch(() => {
      throw fail('验证请求失败')
    })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location')
      if (!location) throw fail('验证页面跳转无地址')
      const target = checkedURL(location, u.href)
      if (target.origin !== origin || (session && target.searchParams.getAll('htoken').some((v) => v !== session))) throw fail('非预期跳转')
      referer = u.href
      session ??= target.searchParams.get('htoken')
      u = target
      continue
    }
    if (res.status < 200 || res.status >= 300) throw fail('验证页面返回 HTTP ' + res.status)
    const length = Number(res.headers.get('content-length') || 0)
    if (length > 2_000_000) throw fail('验证响应过大')
    const body = await res.text()
    if (body.length > 2_000_000) throw fail('验证响应过大')
    return { body, url: u }
  }
  throw fail('验证页面跳转次数过多')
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
export async function completeHumanVerification(ctx: HandlerContext, x: Xianyu, redirectURL: unknown) {
  if (typeof redirectURL !== 'string' || !redirectURL) throw fail('闲鱼要求额外验证，但未提供验证地址')
  const entry = checkedURL(redirectURL)
  if (entry.origin !== origin || !entry.pathname.startsWith('/iv/')) throw fail('未识别的官方验证入口，需要在网页完成')
  // URL query strings contain session identifiers. Keep them out of diagnostic logs.
  ctx.log.info('闲鱼要求额外安全验证，正在准备官方验证二维码')
  const start = await request(x, entry.href, PASSPORT + '/mini_login.htm')
  const token = entry.searchParams.get('htoken') || start.url.searchParams.get('htoken') || /htoken=([A-Za-z0-9_-]+)/.exec(start.body)?.[1]
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw fail('未找到官方验证会话标识')
  function checkSession(url: URL) {
    if (url.origin !== origin || url.searchParams.getAll('htoken').some((v) => v !== token)) throw fail('验证会话发生变化')
  }
  checkSession(start.url)
  let page = start
  if (!qrFromHTML(page.body)) {
    const next = /window\.location\.href\s*=\s*"((?:https?:)?\/\/[^"\s]*?\/iv\/mini\/verify_modes\.htm\?[^"\s]*)"/.exec(start.body)?.[1]
    if (!next) throw fail('当前验证方式不是可识别的人脸扫码，请在官方页面完成')
    const modes = checkedURL(htmlText(next.replace(/\\\//g, '/')), start.url.href)
    if (modes.origin !== origin || modes.pathname !== '/iv/mini/verify_modes.htm') throw fail('未识别的验证方式页面')
    checkSession(modes)
    page = await request(x, modes.href, start.url.href)
  }
  checkSession(page.url)
  const qr = qrFromHTML(page.body)
  if (!qr || qr.length > 4000) throw fail('未找到官方验证二维码，请在闲鱼网页完成')
  // The QR comes from the verified HTTPS passport page. It is only displayed
  // for the account owner to scan in the official app; we never scan it ourselves.
  await showQrcode(ctx, qr, '【第二步】请由账号本人用闲鱼 App 扫码，按官方提示完成安全/人脸验证')
  ctx.log.info('XIANYU_HUMAN_VERIFICATION_QR_READY')
  const check = new URL('/iv/photoVerify/check.do', PASSPORT)
  check.searchParams.set('htoken', token)
  const identity = new URL('/iv/mini/identity_verify.htm', PASSPORT)
  identity.searchParams.set('htoken', token)
  const finalURL = await poll(
    async () => {
      const response = await request(x, check.href, identity.href, 'application/json, text/javascript, */*; q=0.01')
      let result
      try {
        result = JSON.parse(response.body)
      } catch {
        throw fail('官方验证状态返回异常')
      }
      const code = String(result?.content?.code ?? '')
      if (code === '3') {
        if (typeof result.content.url !== 'string' || !result.content.url) throw fail('验证已结束但未收到官方登录回调')
        const callback = checkedURL(result.content.url, check.href)
        checkSession(callback)
        if (callback.origin !== origin || !/^\/(?:iv\/|newlogin\/)?ivCheckLogin(?:\.htm|\.do)?$/.test(callback.pathname))
          throw fail('不识别的登录回调')
        return callback.href
      }
      if (!['0', '1', '2'].includes(code)) throw fail('验证未通过')
      return undefined
    },
    { interval: 3000, timeout: 180000, what: '官方安全验证' },
  )
  await request(x, finalURL, identity.href)
  if (!x.myId) throw fail('验证完成但未取得有效登录态')
  ctx.log.info('官方额外验证已完成，正在检查登录状态')
}
