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

// 每次登录独立记录阶段。禁止透传上游 message、detail、cause 或响应字段。
class LoginFailure extends CatbusError {}

export class LoginDiagnostic {
  stage: Stage = 'INIT'

  fail(reason: Reason, code: ErrorCode = 'RISK_CONTROL') {
    return new LoginFailure(code, '闲鱼扫码登录未完成，请检查官方页面', {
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
