import { it, expect } from 'vitest'
import { newCredential } from '../src/core/auth-store.js'
import { CookieJar } from '../src/core/cookies.js'
import { health } from '../src/platforms/xianyu/web/session-health.js'

function seed() {
  const c = newCredential({ platform: 'xianyu', endpoint: 'web', method: 'qrcode', account: 'default', user: { id: '123', name: null, url: null } })
  const jar = new CookieJar(c.scopes.main!.cookies)
  jar.set('unb', '123', '.goofish.com').set('cookie2', 'PRIVATE_FIXTURE', '.goofish.com').set('_m_h5_tk', 'PRIVATE_FIXTURE', '.goofish.com')
  return { c, jar }
}
it('reports cookie expiry and scope independently of remote validity', () => {
  const { c, jar } = seed()
  expect(health(c)).toMatchObject({ identity: 'PRESENT', session: 'PRESENT', signature: 'PRESENT', expired_entries: 0 })
  jar.set('cookie2', 'PRIVATE_FIXTURE', '.goofish.com', { expires: 1 })
  jar.delete('_m_h5_tk').set('_m_h5_tk', 'PRIVATE_FIXTURE', '.goofish.com', { path: '/another' })
  expect(health(c)).toMatchObject({ identity: 'PRESENT', session: 'EXPIRED', signature: 'OUT_OF_SCOPE', expired_entries: 1 })
  expect(JSON.stringify(health(c))).not.toContain('PRIVATE_FIXTURE')
})
it('rejects conflicting identity bindings, distinct active values and missing identity', () => {
  const { c, jar } = seed()
  jar.set('unb', '456', 'h5api.m.goofish.com')
  expect(health(c).identity).toBe('CONFLICT')
  jar.delete('unb')
  expect(health(c).identity).toBe('MISSING')
  jar.set('unb', '456', '.goofish.com')
  expect(health(c).identity).toBe('CONFLICT')
})
