import { closeSync, openSync, writeSync } from 'node:fs'
import type { HttpClient } from '../../../core/http.js'
import { CatbusError, type ErrorCode } from '../../../core/errors.js'

type Stage =
  | 'INIT'
  | 'FORM'
  | 'QR_CREATE'
  | 'QR_DISPLAY'
  | 'QR_POLL'
  | 'TOKEN_LOGIN'
  | 'VERIFY_ENTRY'
  | 'VERIFY_MODES'
  | 'VERIFY_DISPLAY'
  | 'VERIFY_POLL'
  | 'CALLBACK_VALIDATE'
  | 'CALLBACK_REQUEST'
  | 'CALLBACK_SESSION'
  | 'SESSION_REFRESH'
  | 'IDENTITY_CHECK'
  | 'SAVE'

type Reason =
  | 'REQUEST_FAILED'
  | 'HTTP_REJECTED'
  | 'BODY_READ_FAILED'
  | 'BODY_TOO_LARGE'
  | 'INVALID_URL'
  | 'ORIGIN_BLOCKED'
  | 'PATH_BLOCKED'
  | 'REDIRECT_MISSING'
  | 'REDIRECT_LIMIT'
  | 'SESSION_CHANGED'
  | 'SESSION_MISSING'
  | 'MODE_UNKNOWN'
  | 'QR_MISSING'
  | 'STATUS_INVALID_JSON'
  | 'STATUS_MISSING'
  | 'STATUS_UNRECOGNIZED'
  | 'CALLBACK_MISSING'
  | 'ENTRY_MISSING'
  | 'QR_EXPIRED'
  | 'POLL_TIMEOUT'
  | 'IDENTITY_MISMATCH'
  | 'RATE_LIMITED'
  | 'CHALLENGE_REQUIRED'
  | 'FAILED'

// 仅分类已拒绝的 pathname。不得把分类结果用于决定是否发请求。
// 只返回固定字面量，不解码、截取、哈希或保留任何输入片段。
function blockedPathClass(path: string) {
  if (path.includes('%')) return 'ENCODED'
  if (path.includes('//')) return 'REPEATED_SEPARATOR'
  if (/\/ivCheckLogin(?:\.htm|\.do)?\/$/.test(path)) return 'TRAILING_SLASH'
  if (/\/ivCheckLogin(?:\.htm|\.do)?$/.test(path)) {
    if (path.startsWith('/iv/mini/')) return 'IV_MINI_LEAF'
    if (path.startsWith('/iv/')) return 'IV_NESTED_LEAF'
    if (path.startsWith('/newlogin/')) return 'NEWLOGIN_NESTED_LEAF'
    return 'OTHER_PREFIX_LEAF'
  }
  if (/\/ivCheckLogin(?:\.htm|\.do)?$/i.test(path)) return 'CASE_VARIANT'
  if (/\/ivCheckLogin\.[^/]+$/.test(path)) return 'SUFFIX_VARIANT'
  if (path.includes('ivCheckLogin')) return 'EMBEDDED_NAME'
  return 'OTHER'
}

// 每次登录独立记录阶段。禁止透传上游 message、detail、cause 或响应字段。
class LoginFailure extends CatbusError {}

const message = '闲鱼扫码登录未完成，请检查官方页面'

// Never emit input substrings. Only these constants can reach the dedicated file.
function classify(raw: string) {
  const other = { host: 'OTHER', path_class: 'OTHER' }
  try {
    const u = new URL(raw)
    const host = ['passport.goofish.com', 'h5api.m.goofish.com', 'log.mmstat.com'].find((h) => u.origin === 'https://' + h)
    if (!host) return other
    const p = u.pathname
    const path_class =
      new Map([
        ['/eg.js', 'BOOTSTRAP'],
        ['/mini_login.htm', 'LOGIN_FORM'],
        ['/newlogin/qrcode/generate.do', 'QR_CREATE'],
        ['/newlogin/qrcode/query.do', 'QR_QUERY'],
        ['/login_token/login.do', 'LOGIN_EXCHANGE'],
        ['/iv/photoVerify/check.do', 'VERIFY_QUERY'],
        ['/newlogin/safe/ivCheckLogin.htm', 'SAFE_CALLBACK'],
        ['/h5/mtop.idle.web.user.page.nav/1.0/', 'SESSION_REFRESH'],
        ['/h5/mtop.taobao.idlemessage.pc.loginuser.get/1.0/', 'IDENTITY'],
      ]).get(p) ??
      (/^\/(?:iv\/|newlogin\/)?ivCheckLogin(?:\.htm|\.do)?$/.test(p)
        ? 'CALLBACK'
        : p.startsWith('/iv/')
          ? 'VERIFY_PAGE'
          : p.startsWith('/h5/')
            ? 'MTOP'
            : 'OTHER')
    return { host, path_class }
  } catch {
    return other
  }
}

export class LoginDiagnostic {
  blockedCallback(pathname: string) {
    return new LoginFailure('RISK_CONTROL', message, {
      detail: { stage: 'CALLBACK_VALIDATE', reason: 'PATH_BLOCKED', path_class: blockedPathClass(pathname) },
    })
  }

  private current: Stage = 'INIT'
  private fd?: number
  private readonly started = performance.now()
  private since = this.started
  private sequence = 0
  private requestFailure?: string

  constructor(file?: string) {
    if (!file) return
    try {
      this.fd = openSync(file, 'wx', 0o600)
      this.emit('START')
      this.emit('STAGE_START')
    } catch {
      this.disable()
    }
  }
  private disable() {
    if (this.fd !== undefined) {
      try {
        closeSync(this.fd)
      } catch {}
      this.fd = undefined
    }
    try {
      process.stderr.write('XIANYU_TRACE_UNAVAILABLE\n')
    } catch {}
  }
  private emit(event: string, fields: Record<string, string | number | null> = {}) {
    if (this.fd === undefined) return
    try {
      const line =
        JSON.stringify({
          seq: ++this.sequence,
          at: new Date().toISOString(),
          elapsed_ms: this.ms(this.started),
          stage: this.current,
          event,
          ...fields,
        }) + '\n'
      if (writeSync(this.fd, line) !== line.length) this.disable()
    } catch {
      this.disable()
    }
  }
  private ms(start: number) {
    return Math.max(0, Math.round(performance.now() - start))
  }
  get stage() {
    return this.current
  }
  set stage(next: Stage) {
    this.emit('STAGE_END', { duration_ms: this.ms(this.since), result: 'OK' })
    this.current = next
    this.since = performance.now()
    this.emit('STAGE_START')
  }
  progress(event: 'SCANNED' | 'CONFIRMED' | 'VERIFY_WAITING' | 'VERIFY_ACTIVE' | 'VERIFY_REVIEW' | 'VERIFY_PASSED') {
    this.emit(event)
  }

  observe(http: HttpClient) {
    if (this.fd === undefined) return
    const send = http.request.bind(http)
    http.request = async (req) => {
      const start = performance.now()
      const target = classify(req.url)
      this.requestFailure = undefined
      this.emit('REQUEST_START', target)
      try {
        const response = await send(req)
        const status = response.status
        const valid = Number.isInteger(status) && status >= 100 && status <= 599
        this.emit('REQUEST_END', {
          ...target,
          duration_ms: this.ms(start),
          http: valid ? status : null,
          result: !valid ? 'UNKNOWN' : status >= 400 ? 'HTTP_ERROR' : status >= 300 ? 'REDIRECT' : 'RESPONSE',
        })
        return response
      } catch (err) {
        const network = err instanceof CatbusError && err.code === 'NETWORK'
        const kind = network ? (err.detail as { kind?: unknown } | null)?.kind : null
        const known = ['timeout', 'proxy', 'tls', 'abort', 'dns', 'connect'].find((value) => value === kind)
        this.requestFailure = network ? (known ? 'NETWORK_' + known.toUpperCase() : 'NETWORK') : 'REQUEST_FAILED'
        this.emit('REQUEST_END', {
          ...target,
          duration_ms: this.ms(start),
          http: null,
          result: this.requestFailure,
        })
        throw err
      }
    }
  }
  finish(failure?: LoginFailure) {
    if (this.fd === undefined) return
    const result = failure ? 'FAILED' : 'OK'
    let reason: string | null = failure ? (failure.detail as { reason: Reason }).reason : null
    if (failure && this.current === 'SAVE') reason = 'SAVE_FAILED'
    else if (failure && this.requestFailure) reason = this.requestFailure
    this.emit('STAGE_END', { duration_ms: this.ms(this.since), result, reason })
    this.emit('END', { result, reason })
    if (this.fd !== undefined) {
      try {
        closeSync(this.fd)
      } catch {}
      this.fd = undefined
    }
  }

  fail(reason: Reason, code: ErrorCode = 'RISK_CONTROL') {
    return new LoginFailure(code, message, {
      detail: { stage: this.stage, reason },
    })
  }

  sanitize(err: unknown) {
    if (err instanceof LoginFailure) return err
    // 轮询回调内的业务失败都已标记，核心 poll 自身只在超时时抛 AUTH_REQUIRED。
    if ((this.stage === 'QR_POLL' || this.stage === 'VERIFY_POLL') && err instanceof CatbusError && err.code === 'AUTH_REQUIRED')
      return this.fail('POLL_TIMEOUT', err.code)
    const code = err instanceof CatbusError ? err.code : 'AUTH_REQUIRED'
    if (err instanceof CatbusError && code === 'RISK_CONTROL' && this.stage === 'IDENTITY_CHECK') {
      const kind = (err.detail as { kind?: unknown } | null)?.kind
      if (kind === 'rate_limit') return this.fail('RATE_LIMITED')
      if (kind === 'captcha') return this.fail('CHALLENGE_REQUIRED')
    }
    return this.fail('FAILED', code)
  }
}
