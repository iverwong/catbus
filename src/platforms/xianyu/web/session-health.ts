import { nowSeconds } from '../../../core/rand.js'
import { CookieJar } from '../../../core/cookies.js'
import type { Credential } from '../../../core/schemas.js'
import { H5API } from './profile.js'

// Use the actual status target for scope/expiry checks. No names or values in output.
export function health(c: Credential) {
  const jar = new CookieJar(c.scopes.main?.cookies ?? [])
  const url = H5API + '/mtop.taobao.idlemessage.pc.loginuser.get/1.0/'
  const active = jar.forUrl(url)
  function state(name: string) {
    const all = jar.cookies.filter((v) => v.name === name)
    if (!all.length) return 'MISSING'
    const eligible = active.filter((v) => v.name === name)
    if (!eligible.length) return new CookieJar(all.map((v) => ({ ...v, expires: null }))).forUrl(url).length ? 'EXPIRED' : 'OUT_OF_SCOPE'
    if (new Set(eligible.map((v) => v.value)).size > 1) return 'CONFLICT'
    return eligible[0]?.value ? 'PRESENT' : 'EMPTY'
  }
  const id = jar.get('unb')
  const identity = state('unb')
  return {
    identity:
      identity === 'PRESENT' &&
      (!id || !/^[1-9]\d*$/.test(id) || active.some((v) => v.name === 'unb' && v.value !== id) || (c.user && c.user.id !== id))
        ? 'CONFLICT'
        : identity,
    session: state('cookie2'),
    signature: state('_m_h5_tk'),
    expired_entries: jar.cookies.length - jar.cookies.filter((v) => v.expires == null || v.expires > nowSeconds()).length,
  }
}
