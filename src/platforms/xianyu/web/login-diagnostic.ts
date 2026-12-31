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

export class LoginDiagnostic {
  blockedCallback(pathname: string) {
    return new LoginFailure('RISK_CONTROL', message, {
      detail: { stage: 'CALLBACK_VALIDATE', reason: 'PATH_BLOCKED', path_class: blockedPathClass(pathname) },
    })
  }

  stage: Stage = 'INIT'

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
