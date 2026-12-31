import { expect, it, vi } from 'vitest'
import { auditCallback } from '../src/platforms/xianyu/web/audit-callback.js'

const path = '/newlogin/qrcode/ivCheckLogin.do'
it.each([
  [{}, 'NO_API_DECLARATION'],
  [{ ivCheckLoginApi: path }, 'QR_TEMPLATE_REVIEW'],
  [{ ivCheckLoginApi: path + '?private=PRIVATE' }, 'MANUAL_REVIEW'],
  [{ ivCheckLoginApi: 'https://example.org' + path }, 'MANUAL_REVIEW'],
  [{ other: path }, 'MANUAL_REVIEW'],
  [{ ivCheckLoginApi: '/newlogin/PRIVATE/ivCheckLogin' }, 'MANUAL_REVIEW'],
  [{ checkQRCodeApi: '/other' }, 'CONFIG_UNRECOGNIZED'],
] as const)('public config audit #%#', async (extra, result) => {
  const api = { getQRCodeApi: '/newlogin/qrcode/generate.do?PRIVATE', checkQRCodeApi: '/newlogin/qrcode/query.do', ...extra }
  const send = vi.fn(async () => new Response('window.viewConfig = ' + JSON.stringify({ api }) + ';', { headers: { 'content-type': 'text/html' } }))
  expect(await auditCallback(send)).toBe(result)
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^https:\/\/passport\.goofish\.com\/mini_login\.htm\?/),
    expect.objectContaining({ credentials: 'omit', redirect: 'manual' }),
  )
})
it('stops on redirects or errors', async () => {
  expect(await auditCallback(async () => Response.redirect('https://example.org/PRIVATE'))).toBe('PAGE_UNAVAILABLE')
  expect(
    await auditCallback(async () => {
      throw Error('PRIVATE')
    }),
  ).toBe('CHECK_INCONCLUSIVE')
})
