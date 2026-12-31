import { it, expect, vi } from 'vitest'
import { makeCtx } from './golden.js'
import { parseLoginForm } from '../src/platforms/xianyu/web/api.js'
import { editPayload } from '../src/platforms/xianyu/web/seller.js'
import { completeHumanVerification } from '../src/platforms/xianyu/web/human-verification.js'
import type { Xianyu } from '../src/platforms/xianyu/web/client.js'
vi.mock('../src/core/login.js', async (importOriginal) => ({ ...(await importOriginal<object>()), showQrcode: vi.fn() }))
it('表单只接受闲鱼配置和已知标量', () => {
  const form = { appName: 'xianyu', fromSite: 77, _csrf_token: 'fixture', hsiz: 'mock', other: 'ignore' }
  const parse = (f: unknown) => Object.fromEntries(parseLoginForm('var viewData = ' + JSON.stringify({ loginFormData: f }) + ';'))
  expect(parse(form)).toEqual({ appName: 'xianyu', fromSite: 77, _csrf_token: 'fixture', hsiz: 'mock', umidTag: 'SERVER' })
  for (const f of [null, { ...form, fromSite: 1 }, { ...form, _csrf_token: '' }, { ...form, appName: 'other' }]) expect(() => parse(f)).toThrow()
})
const entry = 'https://passport.goofish.com/iv/mini/normal_validate.htm?htoken=fixture'
const ctx = makeCtx({ platform: 'xianyu' })
it('同一会话官方验证、回调和登录态', async () => {
  const x = {
    myId: '',
    http: {
      request: vi.fn(async ({ url, redirect }) => {
        expect(redirect).toBe('manual')
        const u = new URL(url)
        expect(u.hostname).toBe('passport.goofish.com')
        switch (u.pathname) {
          case '/iv/mini/normal_validate.htm':
            return new Response('window.location.href="//passport.goofish.com/iv/mini/verify_modes.htm?htoken=fixture"')
          case '/iv/mini/verify_modes.htm':
            return new Response('new Qrcode({text:"placeholder"})')
          case '/iv/photoVerify/check.do':
            expect(u.searchParams.get('htoken')).toBe('fixture')
            return Response.json({ content: { code: 3, url: '/iv/ivCheckLogin.htm' } })
          case '/iv/ivCheckLogin.htm':
            x.myId = 'mock'
            return new Response('ok')
          default:
            throw Error('unexpected')
        }
      }),
    },
  }
  await completeHumanVerification(ctx, x as unknown as Xianyu, entry)
  expect(x.myId).toBe('mock')
})
it.each(['https://example.org/iv/', '/iv/?htoken=changed', 'http://passport.goofish.com/iv/'])('拒绝跨域或会话变化 %s', async (location) => {
  const request = vi.fn(async () => new Response(null, { status: 302, headers: { location } }))
  await expect(completeHumanVerification(ctx, { http: { request } } as unknown as Xianyu, entry)).rejects.toMatchObject({ code: 'RISK_CONTROL' })
  expect(request).toHaveBeenCalledTimes(1)
})
it('改价按分，保留原有字段，拒绝跨商品和多规格', () => {
  const d = {
    itemId: '1',
    itemStatus: 0,
    itemTextDTO: { desc: 'a' },
    itemPriceDTO: { priceInCent: '99', origPriceInCent: '3000' },
    imageInfoDOList: [{}],
  }
  expect(editPayload('1', d, { price: 19.99 }, false)).toMatchObject({
    itemPriceDTO: { priceInCent: '1999', origPriceInCent: '3000' },
    itemTextDTO: { desc: 'a' },
  })
  expect(() => editPayload('1', d, { price: 1.001 }, false)).toThrow()
  expect(() => editPayload('2', d, {}, false)).toThrow()
  expect(() => editPayload('1', { ...d, itemSkuList: [{}] }, {}, false)).toThrow()
})
