import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readCredential, writeCredential } from '../src/core/auth-store.js'
import { fakeResponse, type HeaderPairs, mockSender, type PreparedRequest } from '../src/core/http.js'
import { jsonDumps } from '../src/core/py.js'
import { deterministic } from '../src/core/rand.js'
import { RAW } from '../src/core/schemas.js'
import * as api from '../src/platforms/xianyu/web/api.js'
import { Xianyu } from '../src/platforms/xianyu/web/client.js'
import { authLogin, itemGet, itemPublish, msgHistory, msgListen, msgSend } from '../src/platforms/xianyu/web/commands.js'
import {
  ackDiffFrame,
  createChatFrame,
  createdCid,
  DEFAULT_ITEM_ID,
  heartbeatFrame,
  type ImSocket,
  listFrame,
  mockConnect,
  regFrame,
  sendMsgFrame,
} from '../src/platforms/xianyu/web/im.js'
import { SESSION_HEADERS } from '../src/platforms/xianyu/web/profile.js'
import { resolveConversation, resolveItem, resolveUser } from '../src/platforms/xianyu/web/resolve.js'
import { decrypt, generateDeviceId, generateMid, generateSign, generateUuid, genTfstk } from '../src/platforms/xianyu/web/sign.js'
import { expectRequests, type GoldenCase, type GoldenRequest, loadCase, makeCtx, replay } from './golden.js'
import { cli, useTempHome } from './helpers.js'

// 与 scripts/golden/xianyu/gen.py 相同的假凭证
const MY_ID = '2200000001'
const PEER_ID = '2200000999'
const CID = '47000000001'
const ITEM_ID = '900000000001'
const TOKEN = '0123456789abcdef0123456789abcdef'
const COOKIES =
  `cna=fakecna; cookie2=fakecookie2; t=faket; _tb_token_=faketbtoken; unb=${MY_ID}; tracknick=tester; ` +
  `sgcookie=fakesg; _m_h5_tk=${TOKEN}_1790003600000; _m_h5_tk_enc=fakeenc`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const FILE = { data: new Uint8Array(PNG), filename: '1.png', contentType: 'image/png' }

function ctxOf(init: { cookies?: string; account?: string | null; args?: Record<string, string>; options?: Record<string, unknown> } = {}) {
  return makeCtx({ platform: 'xianyu', account: init.account, cookies: init.cookies ?? COOKIES, cookieDomain: '.goofish.com', args: init.args, options: init.options })
}

const xOf = (cookies?: string) => new Xianyu(ctxOf({ cookies }))

/** 与上游一致，只是 cookie 的先后不比：requests 按域名分组发送（刷新过的 cookie 换到新的域名组），catbus 原位更新。 */
function sortCookies(list: GoldenRequest[]): GoldenRequest[] {
  return list.map((r) => ({ ...r, cookies: [...r.cookies].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) }))
}

function pngFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'catbus-xianyu-'))
  writeFileSync(join(dir, '1.png'), PNG)
  return join(dir, '1.png')
}

// ---------------------------------------------------------------- 假的私信长连

interface Script {
  /** 客户端发出多少帧之后推送。 */
  after: number
  data: string
}

/** 按脚本推送的假连接：第 i 帧等客户端发出 after 帧后才推，推完不断开，直到客户端关闭。 */
function fakeConnect(script: Script[]) {
  const state = { url: '', headers: [] as HeaderPairs, sent: [] as string[], closed: false, connects: 0 }
  let wake: (() => void) | null = null
  const poke = () => {
    const w = wake
    wake = null
    w?.()
  }
  const wait = () => new Promise<void>((r) => (wake = r))
  const socket: ImSocket = {
    async send(data) {
      state.sent.push(data)
      poke()
    },
    close() {
      state.closed = true
      poke()
    },
    messages: {
      async *[Symbol.asyncIterator]() {
        for (const s of script) {
          while (state.sent.length < s.after && !state.closed) await wait()
          if (state.closed) return
          yield s.data
        }
        while (!state.closed) await wait()
      },
    },
  }
  const restore = mockConnect(async (url, headers) => {
    state.connects++
    state.url = url
    state.headers = headers
    return socket
  })
  return { state, restore }
}

/** 断线重连用：每次连接给一个新的假 socket，按 conns 依次推送；drop 的连接推完就断开（服务端关闭），其余等 hangup()。 */
function fakeReconnects(conns: { script: Script[]; drop?: boolean }[]) {
  const sockets: { sent: string[]; closed: boolean }[] = []
  let hung = false
  const wakes = new Set<() => void>()
  const poke = () => {
    for (const w of wakes) w()
    wakes.clear()
  }
  const wait = () => new Promise<void>((r) => wakes.add(r))
  const restore = mockConnect(async () => {
    const conn = conns[sockets.length] ?? { script: [] }
    const state = { sent: [] as string[], closed: false }
    sockets.push(state)
    const socket: ImSocket = {
      async send(data) {
        state.sent.push(data)
        poke()
      },
      close() {
        state.closed = true
        poke()
      },
      messages: {
        async *[Symbol.asyncIterator]() {
          for (const s of conn.script) {
            while (state.sent.length < s.after && !state.closed) await wait()
            if (state.closed) return
            yield s.data
          }
          if (conn.drop) return
          while (!state.closed && !hung) await wait()
        },
      },
    }
    return socket
  })
  /** 服务端断开所有还开着的连接。 */
  const hangup = () => {
    hung = true
    poke()
  }
  return { sockets, hangup, restore }
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 5000 && !cond(); i++) await new Promise((r) => setImmediate(r))
  if (!cond()) throw new Error('等待超时')
}

/** 把几个用例的请求与响应拼起来：catbus 的一条命令对应上游几个方法的组合时用。 */
function combine(...cases: GoldenCase[]): GoldenCase {
  return { ...cases[0]!, requests: cases.flatMap((c) => c.requests), responses: cases.flatMap((c) => c.responses) }
}

/** 用例里上游发出的帧：ws_frames 的 result 就是帧列表，其余在 result.sent。 */
function frames(name: string): string[] {
  const { result } = loadCase('xianyu', name)
  return Array.isArray(result) ? result : result.sent
}

// ================================================================ 纯算

describe('xianyu 对拍：上游 JS', () => {
  it('设备 ID、mid、uuid、mtop 签名、推送解码、tfstk', async () => {
    const c = loadCase('xianyu', 'pure')
    const restore = deterministic({ seed: c.seed, now: c.now })
    try {
      expect({
        device_id: generateDeviceId(MY_ID),
        mid: generateMid(),
        uuid: generateUuid(),
        sign: generateSign('1790000000000', TOKEN, '{"itemId":"中文"}'),
        decrypt: (c.input.pushes as string[]).map(decrypt),
        tfstk: await genTfstk(),
      }).toEqual(c.result)
    } finally {
      restore()
    }
  })
})

// ================================================================ HTTP

describe('xianyu 对拍：HTTP 请求', () => {
  const cases: Record<string, () => Promise<unknown>> = {
    get_token: () => api.getToken(xOf()),
    refresh_token: () => api.refreshToken(xOf()),
    public_channel: () => api.publicChannel(xOf(), '九成新机械键盘', [{ url: 'https://img.alicdn.com/imgextra/fake.png', width: 100, height: 80 }]),
    default_location: () => api.defaultLocation(xOf()),
    upload_media: () => api.uploadMedia(xOf(), FILE),
    publish: () => api.publish(xOf(), { images: [FILE], desc: '九成新机械键盘', price: { current: 199.9, original: 399 }, shipping: 'fixed', postage: 12.5, pickup: true }),
    publish_free: () => api.publish(xOf(), { images: [], desc: '全新未拆封', price: null, shipping: 'free', postage: 0, pickup: false }),
    publish_distance: () => api.publish(xOf(), { images: [], desc: '按距离', price: { current: 10, original: 0 }, shipping: 'distance', postage: 0, pickup: false }),
    publish_none: () => api.publish(xOf(), { images: [], desc: '无需邮寄', price: { current: 0.1, original: 0 }, shipping: 'none', postage: 0, pickup: false }),
  }
  for (const [name, run] of Object.entries(cases)) {
    it(name, async () => {
      const c = loadCase('xianyu', name)
      const { requests, result, error } = await replay(c, run)
      if (error) throw error
      expectRequests(requests, c.requests)
      expect(result).toEqual(c.result)
    })
  }

  it('get_token：令牌过期时用响应下发的新 _m_h5_tk 重签', async () => {
    const c = loadCase('xianyu', 'get_token_retry')
    const { requests, result, error } = await replay(c, () => api.getToken(xOf()))
    if (error) throw error
    expectRequests(sortCookies(requests), sortCookies(c.requests))
    expect(result).toEqual(c.result)
  })

  it('item_detail：只带 session 的 UA（上游 cookie 构造的 session 里是 requests 默认的 python-requests UA，不照抄）', async () => {
    const c = loadCase('xianyu', 'item_detail')
    const { requests, result, error } = await replay(c, () => api.itemInfo(xOf(), ITEM_ID))
    if (error) throw error
    expect(c.requests[0]!.headers).toEqual([['Content-Type', 'application/x-www-form-urlencoded']])
    expectRequests(requests, [{ ...c.requests[0]!, headers: [...SESSION_HEADERS, ...c.requests[0]!.headers] }])
    expect(result).toEqual(c.result)
  })
})

// ================================================================ 私信帧

describe('xianyu 对拍：私信帧', () => {
  it('init：/reg 与 ackDiff', () => {
    const c = loadCase('xianyu', 'ws_init')
    const restore = deterministic({ seed: c.seed, now: c.now })
    try {
      expect([jsonDumps(regFrame('fake-access-token', generateDeviceId(MY_ID))), jsonDumps(ackDiffFrame())]).toEqual(c.result.sent)
    } finally {
      restore()
    }
  })

  it('create_chat、send_msg（文字 / 图片）、heart_beat', () => {
    const c = loadCase('xianyu', 'ws_frames')
    const restore = deterministic({ seed: c.seed, now: c.now })
    try {
      expect([
        jsonDumps(createChatFrame(MY_ID, PEER_ID, ITEM_ID)),
        jsonDumps(sendMsgFrame(MY_ID, CID, PEER_ID, { type: 'text', text: '你好 "quote"' })),
        jsonDumps(sendMsgFrame(MY_ID, CID, PEER_ID, { type: 'image', image_url: 'https://img.alicdn.com/imgextra/fake.png', width: 100, height: 80 })),
        jsonDumps(heartbeatFrame()),
      ]).toEqual(c.result)
    } finally {
      restore()
    }
  })

  it('listUserMessages 翻页：游标取上一页的 nextCursor', () => {
    const c = loadCase('xianyu', 'ws_history_pages')
    const restore = deterministic({ seed: c.seed, now: c.now })
    try {
      const lists = (c.result.sent as string[]).filter((f) => f.includes('listUserMessages'))
      expect(lists).toEqual([jsonDumps(listFrame(CID, '9007199254740991')), jsonDumps(listFrame(CID, '1789990000000'))])
    } finally {
      restore()
    }
  })
})

// ================================================================ 命令流程

describe('xianyu 对拍：命令流程', () => {
  it('item publish：传图 → 推荐类目 → 默认地址 → 提交', async () => {
    const c = loadCase('xianyu', 'publish')
    const ctx = ctxOf({ options: { text: '九成新机械键盘', image: [pngFile()], price: 199.9, originalPrice: 399, shipping: 'fixed', postage: 12.5, pickup: true } })
    const { requests, result, error } = await replay(c, () => itemPublish(ctx))
    if (error) throw error
    expectRequests(requests, c.requests)
    const body = JSON.parse(decodeURIComponent(String(requests[3]!.body).slice('data='.length).replaceAll('+', '%20')))
    expect(body.itemPriceDTO).toEqual({ priceInCent: '19990', origPriceInCent: '39900' })
    expect(result).toMatchObject({ id: ITEM_ID, kind: 'goods', url: `https://www.goofish.com/item?id=${ITEM_ID}`, text: '九成新机械键盘', price: { amount: 199.9 }, status: 'on_sale' })
  })

  it('item publish：--original-price 要和 --price 一起用', async () => {
    const { error } = await replay(loadCase('xianyu', 'publish_free'), () => itemPublish(ctxOf({ options: { text: '全新', originalPrice: 10, shipping: 'free' } })))
    expect(error).toMatchObject({ code: 'USAGE' })
  })

  it.each(['stalled', 'silent', 'send'] as const)('历史查询发送和等待共享超时 %s', async (mode) => {
    const c = loadCase('xianyu', 'ws_history')
    const ctx = ctxOf({ args: { conversation: CID } })
    const closed = vi.fn()
    let wake!: () => void
    const stop = new Promise<void>((resolve) => {
      wake = resolve
    })
    const restore = mockConnect(async () => ({
      async send(data) {
        if (!data.includes('listUserMessages')) return
        if (mode === 'send') throw Error('PRIVATE')
        if (mode === 'stalled') await stop
      },
      close() {
        closed()
        wake()
      },
      messages: {
        async *[Symbol.asyncIterator]() {
          yield c.result.server[0].data
          await stop
        },
      },
    }))
    try {
      const { error } = await replay(c, () => msgHistory({ ...ctx, config: { ...ctx.config, timeout: 0.03 } }))
      expect(error).toMatchObject({
        code: 'NETWORK',
        detail: { stage: mode === 'silent' ? 'HISTORY_REPLY' : 'HISTORY_SEND', ready_seen: true, kind: mode === 'send' ? 'transport' : 'timeout' },
      })
      expect(closed).toHaveBeenCalledOnce()
    } finally {
      restore()
      wake()
    }
  })

  it('msg history：get_token → 握手 → 注册 → 等 /s/vulcan → 取一页', async () => {
    const c = loadCase('xianyu', 'ws_history')
    const { state, restore } = fakeConnect(c.result.server)
    const ctx = ctxOf({ args: { conversation: CID } })
    const { requests, result, error } = await replay(c, () => msgHistory(ctx))
    restore()
    if (error) throw error
    expectRequests(requests, c.requests)
    expect(state.url).toBe(c.result.url)
    expect(state.headers).toEqual(c.result.headers)
    expect(state.sent).toEqual(c.result.sent)
    expect(state.closed).toBe(true)

    const { data, page } = result as any
    expect(page).toEqual({ cursor: null, has_more: false })
    // 与上游一样从旧到新（接口从新到旧给，上游每条都插到最前面）
    const upstream = c.result.result
    expect(data.map((m: any) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(data.map((m: any) => m.from.id)).toEqual(upstream.map((u: any) => u.send_user_id))
    expect(data.map((m: any) => m.from.name)).toEqual(upstream.map((u: any) => u.send_user_name))
    expect(data[2]).toMatchObject({
      id: 'm3',
      conversation_id: CID,
      type: 'image',
      text: null,
      media: [{ type: 'image', url: upstream[2].message.image.pics[0].url, width: 100, height: 80 }],
    })
    expect(data[1]).toMatchObject({ id: 'm2', type: 'text', text: upstream[1].message.text.text, media: [] })
    expect(data[0].created_at).toMatch(/^2026-/)
    expect(data[2][RAW]).toEqual(JSON.parse(c.result.server[1].data).body.userMessageModels[0])
  })

  it('msg history --all：同一条连接上按 nextCursor 翻完三页（只取一次 token、只注册一次），从旧到新', async () => {
    const c = loadCase('xianyu', 'ws_history_all')
    const { state, restore } = fakeConnect(c.result.server)
    const { requests, result, error } = await replay(c, () => msgHistory(ctxOf({ args: { conversation: CID }, options: { all: true } })))
    restore()
    if (error) throw error
    expectRequests(requests, c.requests)
    expect(state.sent).toEqual(c.result.sent)
    expect(state.closed).toBe(true)
    const { data, page } = result as any
    expect(page).toEqual({ cursor: null, has_more: false })
    expect(data.map((m: any) => m.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm5', 'm6'])
    expect(data.map((m: any) => m.from.id)).toEqual(c.result.result.map((u: any) => u.send_user_id))
    expect(data.map((m: any) => m.text ?? m.media[0].url)).toEqual(c.result.result.map((u: any) => u.message.text?.text ?? u.message.image.pics[0].url))
  })

  it('msg history --limit：翻到够数就停；截在页中间时游标指回这一页的起始游标，带上已输出的条数', async () => {
    const c = loadCase('xianyu', 'ws_history_all')
    // 第一页 2 条、第二页 3 条：--limit 4 翻两页，保留最新的 4 条
    const { state, restore } = fakeConnect(c.result.server.slice(0, 3))
    const { result, error } = await replay(c, () => msgHistory(ctxOf({ args: { conversation: CID }, options: { limit: 4 } })))
    restore()
    if (error) throw error
    expect(state.sent).toEqual(c.result.sent.slice(0, 7))
    const { data, page } = result as any
    expect(data.map((m: any) => m.id)).toEqual(['m2', 'm3', 'm5', 'm6'])
    // 第二页的起始游标是第一页的 nextCursor，这一页输出了 2 条
    expect(page).toEqual({ cursor: '1789990002000+2', has_more: true })

    // 正好翻完整页：游标就是接口的 nextCursor
    const again = fakeConnect(c.result.server.slice(0, 2))
    const one = await replay(c, () => msgHistory(ctxOf({ args: { conversation: CID }, options: { limit: 2 } })))
    again.restore()
    if (one.error) throw one.error
    expect((one.result as any).data.map((m: any) => m.id)).toEqual(['m5', 'm6'])
    expect((one.result as any).page).toEqual({ cursor: '1789990002000', has_more: true })
  })

  it('msg history：hasMore 时返回 nextCursor', async () => {
    const c = loadCase('xianyu', 'ws_history_pages')
    const { restore } = fakeConnect(c.result.server.slice(0, 2))
    const { result, error } = await replay(c, () => msgHistory(ctxOf({ args: { conversation: CID } })))
    restore()
    if (error) throw error
    expect((result as any).page).toEqual({ cursor: '1789990000000', has_more: true })
  })

  it('msg listen：注册、心跳、逐帧 ack；解出别人发来的文字和图片，跳过状态推送和自己发的', async () => {
    const c = loadCase('xianyu', 'ws_listen')
    const upstream: string[] = c.result.sent
    // 上游的 handle_message 收到消息后会回一条 echo（示例代码），catbus 不回
    const isReply = (f: string) => f.includes('/r/MessageSend/sendByReceiverScope')
    const replies = upstream.filter(isReply).map((f) => JSON.parse(f))
    const script = (c.result.server as Script[]).map((s) => ({ after: upstream.slice(0, s.after).filter((f) => !isReply(f)).length, data: s.data }))
    const expected = upstream.filter((f) => !isReply(f))
    const { state, restore } = fakeConnect(script)
    const controller = new AbortController()
    const ctx = { ...ctxOf(), signal: controller.signal }
    const got: any[] = []
    const { requests, error } = await replay(c, async () => {
      const it = msgListen(ctx)[Symbol.asyncIterator]()
      got.push((await it.next()).value, (await it.next()).value)
      await until(() => state.sent.length >= expected.length)
      controller.abort()
      await it.return?.(undefined)
    })
    restore()
    if (error) throw error
    expectRequests(requests, c.requests)
    expect(state.headers).toEqual(c.result.headers)
    expect(state.sent).toEqual(expected)
    expect(state.closed).toBe(true)

    const [text, image] = got
    // 上游 echo：`{send_user_name} 说了: {send_message}`，回给 cid / send_user_id
    const echo = replies[0].body
    const said = JSON.parse(Buffer.from(echo[0].content.custom.data, 'base64').toString()).text.text
    expect(`${text.conversation_id}@goofish`).toBe(echo[0].cid)
    expect(`${text.from.id}@goofish`).toBe(echo[1].actualReceivers[0])
    expect(`${text.from.name} 说了: ${text.text}`).toBe(said)
    expect(text).toMatchObject({ id: '3400000000001.PNM', type: 'text', media: [] })
    expect(text.created_at).toMatch(/^2026-/)
    expect(image).toMatchObject({ id: '3400000000002.PNM', type: 'image', text: null, media: [{ url: 'https://img.alicdn.com/fake.png', width: 100, height: 80 }] })
  })

  it('msg listen：注册被拒（token 无效）时报 AUTH_EXPIRED，不再重连', async () => {
    const c = loadCase('xianyu', 'ws_listen')
    const mid = JSON.parse(c.result.sent[0]).headers.mid
    const { state, restore } = fakeConnect([{ after: 3, data: jsonDumps({ code: 401, headers: { mid }, body: { reason: 'decode token failed' } }) }])
    const { error } = await replay(c, async () => {
      for await (const _ of msgListen(ctxOf())) void _
    })
    restore()
    expect(error).toMatchObject({ code: 'AUTH_EXPIRED' })
    expect(state.closed).toBe(true)
  })

  it('msg listen：断线重连后旧连接的心跳停掉，只有新连接每 15 秒发心跳', async () => {
    const c = loadCase('xianyu', 'ws_listen')
    // 第一条连接注册完就断开；重连时再取一次 token
    const { sockets, hangup, restore } = fakeReconnects([{ script: [], drop: true }, { script: [] }])
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const controller = new AbortController()
    const ctx = { ...ctxOf(), signal: controller.signal }
    try {
      const { error } = await replay(combine(c, c), async () => {
        const it = msgListen(ctx)[Symbol.asyncIterator]()
        const next = it.next()
        await until(() => sockets.length === 2 && sockets[1]!.sent.length === 3)
        // 两条连接都发了 /reg、ackDiff、心跳
        for (const s of sockets) expect(s.sent.map((f) => JSON.parse(f).lwp)).toEqual(['/reg', '/r/SyncStatus/ackDiff', '/!'])
        vi.advanceTimersByTime(15_000)
        expect(sockets[0]!.sent).toHaveLength(3)
        expect(sockets[1]!.sent.map((f) => JSON.parse(f).lwp)).toEqual(['/reg', '/r/SyncStatus/ackDiff', '/!', '/!'])
        controller.abort()
        hangup()
        expect(await next).toEqual({ done: true, value: undefined })
        // 结束后不再有心跳
        vi.advanceTimersByTime(60_000)
        expect(sockets[1]!.sent).toHaveLength(4)
      })
      if (error) throw error
    } finally {
      vi.useRealTimers()
      restore()
    }
  })

  it('msg send --item：商品详情取卖家 → get_token → 建会话 → 发文字', async () => {
    const detail = loadCase('xianyu', 'item_detail')
    const token = loadCase('xianyu', 'get_token')
    const init = frames('ws_init')
    const [create, text] = frames('ws_frames')
    const createResp = jsonDumps({ code: 200, headers: { mid: JSON.parse(create!).headers.mid }, body: { singleChatConversation: { cid: `${CID}@goofish` } } })
    const sendResp = jsonDumps({ code: 200, headers: { mid: JSON.parse(text!).headers.mid }, body: { messageId: '3400000000009.PNM', createAt: 1790000000999 } })
    const { state, restore } = fakeConnect([
      { after: 2, data: jsonDumps({ lwp: '/s/vulcan', headers: { sid: 'v' } }) },
      { after: 4, data: createResp },
      { after: 6, data: sendResp },
    ])
    const ctx = ctxOf({ args: { text: '你好 "quote"' }, options: { item: ITEM_ID } })
    const { requests, result, error } = await replay(combine(detail, token), () => msgSend(ctx))
    restore()
    if (error) throw error
    expect(requests.map((r) => r.url)).toEqual([...detail.requests, ...token.requests].map((r) => r.url))
    expectRequests(requests.slice(1), token.requests)
    expect(state.sent.filter((f) => !f.startsWith('{"code"'))).toEqual([...init, create, text])
    expect(result).toMatchObject({ id: '3400000000009.PNM', conversation_id: CID, from: { id: MY_ID, name: 'tester' }, type: 'text', text: '你好 "quote"' })
  })

  it('msg send --to：用上游 create_chat 的默认商品建会话，再发文字（不取商品详情）', async () => {
    const token = loadCase('xianyu', 'get_token')
    const init = frames('ws_init')
    const [create, text] = frames('ws_send_to')
    expect(JSON.parse(create!).body[0].extension.itemId).toBe(DEFAULT_ITEM_ID)
    const { state, restore } = fakeConnect([
      { after: 2, data: jsonDumps({ lwp: '/s/vulcan', headers: { sid: 'v' } }) },
      { after: 4, data: jsonDumps({ code: 200, headers: { mid: JSON.parse(create!).headers.mid }, body: { singleChatConversation: { cid: `${CID}@goofish` } } }) },
      { after: 6, data: jsonDumps({ code: 200, headers: { mid: JSON.parse(text!).headers.mid }, body: {} }) },
    ])
    const ctx = ctxOf({ args: { text: '你好' }, options: { to: `https://www.goofish.com/personal?userId=${PEER_ID}` } })
    const { requests, result, error } = await replay(token, () => msgSend(ctx))
    restore()
    if (error) throw error
    expectRequests(requests, token.requests)
    expect(state.sent.filter((f) => !f.startsWith('{"code"'))).toEqual([...init, create, text])
    expect(result).toMatchObject({ conversation_id: CID, from: { id: MY_ID }, type: 'text', text: '你好' })
  })

  it('msg send --to --item：按指定商品建会话（卖家联系买家）', async () => {
    const token = loadCase('xianyu', 'get_token')
    const init = frames('ws_init')
    const [create, text] = frames('ws_frames')
    const { state, restore } = fakeConnect([
      { after: 2, data: jsonDumps({ lwp: '/s/vulcan', headers: {} }) },
      { after: 4, data: jsonDumps({ code: 200, headers: { mid: JSON.parse(create!).headers.mid }, body: { singleChatConversation: { cid: `${CID}@goofish` } } }) },
      { after: 6, data: jsonDumps({ code: 200, headers: { mid: JSON.parse(text!).headers.mid }, body: { messageId: '3400000000010.PNM' } }) },
    ])
    const ctx = ctxOf({ args: { text: '你好 "quote"' }, options: { to: PEER_ID, item: `https://www.goofish.com/item?id=${ITEM_ID}` } })
    const { requests, result, error } = await replay(token, () => msgSend(ctx))
    restore()
    if (error) throw error
    expectRequests(requests, token.requests)
    expect(state.sent.filter((f) => !f.startsWith('{"code"'))).toEqual([...init, create, text])
    expect(result).toMatchObject({ id: '3400000000010.PNM', conversation_id: CID })
  })

  it('msg send：不能发给自己；自己的商品只给 --item 时提示用 --to', async () => {
    const token = loadCase('xianyu', 'get_token')
    for (const to of ['me', MY_ID]) {
      const { error, requests } = await replay(token, () => msgSend(ctxOf({ args: { text: 'hi' }, options: { to } })))
      expect(error).toMatchObject({ code: 'USAGE', message: '不能给自己发私信' })
      expect(requests).toEqual([])
    }
    const detail = loadCase('xianyu', 'item_detail')
    const mine = { ...detail, responses: [{ ...detail.responses[0]!, body: { ...(detail.responses[0]!.body as any), data: { ...(detail.responses[0]!.body as any).data, sellerDO: { sellerId: Number(MY_ID) } } } }] }
    const { error } = await replay(mine, () => msgSend(ctxOf({ args: { text: 'hi' }, options: { item: ITEM_ID } })))
    expect(error).toMatchObject({ code: 'USAGE', hint: '联系买家用 --to <买家> --item <商品>' })
  })

  it('msg send --conversation：最近一页只有自己的消息时，在同一条连接上往前翻找对方', async () => {
    const token = loadCase('xianyu', 'get_token')
    const history = loadCase('xianyu', 'ws_history_all')
    const lists = (history.result.sent as string[]).filter((f) => f.includes('listUserMessages'))
    const text = frames('ws_send_to')[1]!
    const { state, restore } = fakeConnect([
      ...history.result.server.slice(0, 3),
      { after: 8, data: jsonDumps({ code: 200, headers: { mid: JSON.parse(text).headers.mid }, body: {} }) },
    ])
    const { requests, result, error } = await replay(token, () => msgSend(ctxOf({ args: { text: '你好' }, options: { conversation: CID } })))
    restore()
    if (error) throw error
    expectRequests(requests, token.requests)
    expect(state.sent.filter((f) => !f.startsWith('{"code"'))).toEqual([...frames('ws_init'), lists[0], lists[1], text])
    expect(result).toMatchObject({ conversation_id: CID, type: 'text', text: '你好' })
  })

  it('msg send --conversation：整个会话都只有自己的消息时报 USAGE，提示用 --to', async () => {
    const token = loadCase('xianyu', 'get_token')
    const history = loadCase('xianyu', 'ws_history_all')
    const first = JSON.parse(history.result.server[1].data)
    const { state, restore } = fakeConnect([
      history.result.server[0],
      { after: 4, data: jsonDumps({ ...first, body: { ...first.body, hasMore: 0 } }) },
    ])
    const { error } = await replay(token, () => msgSend(ctxOf({ args: { text: '你好' }, options: { conversation: CID } })))
    restore()
    expect(error).toMatchObject({ code: 'USAGE', hint: '用 --to <对方用户>（可加 --item <商品>）发送' })
    expect((error as Error).message).toContain('全部消息记录')
    expect(state.closed).toBe(true)
  })

  it('msg send --conversation --image：先上传，从最近消息里找到对方，再发图片', async () => {
    const upload = loadCase('xianyu', 'upload_media')
    const token = loadCase('xianyu', 'get_token')
    const history = loadCase('xianyu', 'ws_history')
    const init = frames('ws_init')
    const image = frames('ws_frames')[2]!
    const mid = JSON.parse(image).headers.mid
    const { state, restore } = fakeConnect([
      { after: 2, data: jsonDumps({ lwp: '/s/vulcan', headers: {} }) },
      { after: 4, data: history.result.server[1].data },
      { after: 6, data: jsonDumps({ code: 200, headers: { mid }, body: {} }) },
    ])
    const ctx = ctxOf({ options: { conversation: CID, image: [pngFile()] } })
    const { requests, result, error } = await replay(combine(upload, token), () => msgSend(ctx))
    restore()
    if (error) throw error
    expectRequests(requests, [...upload.requests, ...token.requests])
    expect(state.sent.filter((f) => !f.startsWith('{"code"'))).toEqual([...init, frames('ws_history')[3]!, image])
    expect(result).toMatchObject({
      conversation_id: CID,
      type: 'image',
      media: [{ id: '12345678901', type: 'image', url: 'https://img.alicdn.com/imgextra/fake.png', width: 100, height: 80 }],
    })
  })
})

describe('xianyu auth', () => {
  useTempHome()

  it('扫码登录：初始 cookie → mini_login → 生成二维码 → 轮询 → login_token → 刷新 mtop cookie', async () => {
    const c = loadCase('xianyu', 'qrcode_login')
    const loginFormData = Object.fromEntries(new URL(c.requests[4]!.url).searchParams)
    c.responses[3]!.body = 'window.viewData = ' + JSON.stringify({ loginFormData }) + ';'
    c.responses.push({ status: 200, headers: {}, body: { ret: ['SUCCESS'], data: { userId: MY_ID } } })
    const ctx = makeCtx({ platform: 'xianyu', account: null, options: { method: 'qrcode' } })
    // 二维码字符画写在 stderr 上
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { requests, result, error } = await replay(c, () => authLogin(ctx)).finally(() => stderr.mockRestore())
    if (error) throw error
    expectRequests(sortCookies(requests.slice(0,-1)), sortCookies(c.requests))
    expect(requests.at(-1)!.url).toContain('loginuser.get')
    expect(result).toMatchObject({ platform: 'xianyu', account: 'default', current: true, method: 'qrcode', user: { id: MY_ID, name: 'tester' } })
    const saved = (await readCredential('xianyu', 'web', 'default'))!
    expect(saved.scopes.main!.cookies.map((x) => [x.name, x.value, x.domain]).sort()).toEqual([...c.result.cookies].sort())
  })

  it('cookie 登录：refresh_token 校验，user 取自 unb / tracknick；之后 auth status、user get me', async () => {
    const c = loadCase('xianyu', 'refresh_token')
    const { requests, result, error } = await replay(c, () => cli('xianyu', 'auth', 'login', '--method', 'cookie', '--cookie', COOKIES))
    if (error) throw error
    expectRequests(requests, c.requests)
    const r = result as Awaited<ReturnType<typeof cli>>
    expect(r.code).toBe(0)
    expect(r.env.data).toMatchObject({ platform: 'xianyu', account: 'default', current: true, user: { id: MY_ID, name: 'tester' }, method: 'cookie' })

    const status = await replay(c, () => cli('xianyu', 'auth', 'status'))
    expect((status.result as any).env.data).toMatchObject({ logged_in: true, user: { id: MY_ID, name: 'tester' }, method: 'cookie' })
    const me = await replay(c, () => cli('xianyu', 'user', 'get', 'me'))
    expect((me.result as any).env.data).toMatchObject({ id: MY_ID, name: 'tester', url: `https://www.goofish.com/personal?userId=${MY_ID}` })
  })

  it('卖家主页、明确在售筛选与游标', async () => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'refresh_token')
    const run = async (rows: unknown[], ...args: string[]) => {
      const body = { ret: ['SUCCESS'], data: { cardList: rows, nextPage: true } }
      return replay({ ...c, responses: [{ status: 200, headers: {}, body }] }, () => cli('xianyu', 'user', 'items', ...args, '-a', 'default'))
    }
    const rows = [0, '0', 1, 2, null].map((itemStatus, i) => ({ cardData: { id: String(i + 1), itemStatus } }))
    const r = await run([...rows, { cardData: { id: '9', sellerId: MY_ID, itemStatus: 0 } }], 'https://www.goofish.com/personal?userId=789', '--on-sale', '--cursor', '2')
    expect(r.result?.code).toBe(0)
    expect(r.result?.env.data).toMatchObject([{ id: '1', author: { id: '789' }, status: null }, { id: '2' }])
    expect(r.requests).toHaveLength(1)
    expect(JSON.parse(new URLSearchParams(String(r.requests[0]!.body)).get('data')!)).toEqual({ userId: '789', pageSize: 20, pageNumber: 2, needGroupInfo: false })
    const empty = await run(rows.slice(2), '789', '--on-sale')
    expect(empty.result?.env.data).toEqual([])
    expect(empty.result?.env.page).toEqual({ cursor: '2', has_more: true })
    expect((await run(rows, 'me')).result?.env.data).toHaveLength(5)
    expect((await run([{}], '789')).result?.env.error.code).toBe('UPSTREAM')
    for (const bad of ['https://example.org/?userId=789', 'https://www.goofish.com/personal?userId=1&userId=2', 'foo']) {
      const invalid = await run([], bad)
      expect(invalid.result?.env.error.code).toBe('USAGE')
      expect(invalid.requests).toHaveLength(0)
    }
  })

  it('CLI 查询、我的商品、确认保护和退出', async () => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu','refresh_token')
    const run = async (data:unknown,...args:string[]) => {
      const result = await replay({...c,responses:[{status:200,headers:{},body:{ret:['SUCCESS'],data}}]},()=>cli('xianyu',...args,'-a','default'))
      if(result.error) throw result.error
      return result
    }
    const row={id:ITEM_ID,title:'测试',price:'12'}
    const search=await run({resultList:[{data:{item:{main:{exContent:row}}}}],hasNextPage:true},'item','search','测试','--sort','price_asc','--cursor','2')
    expect((search.result as any).env.data[0].id).toBe(ITEM_ID)
    expect(JSON.parse(new URLSearchParams(String(search.requests[0]!.body)).get('data')!)).toMatchObject({pageNumber:2,sortField:'price',sortValue:'asc'})
    const mine=await run({cardList:[{cardData:row}]},'item','list')
    expect((mine.result as any).env.data[0].id).toBe(ITEM_ID)
    expect(JSON.parse(new URLSearchParams(String(mine.requests[0]!.body)).get('data')!).userId).toBe(MY_ID)
    for(const action of ['polish','downshelf','reshelf','edit']){
      const change=await run({},'item',action,ITEM_ID)
      expect(change.requests).toHaveLength(0)
      expect((change.result as any).code).not.toBe(0)
    }
    expect((await cli('xianyu','auth','logout','-a','default')).code).toBe(0)
    expect(await readCredential('xianyu','web','default')).toBeFalsy()
  })

  it.each([['--cursor','bad'],['--source','newest','--cursor','0'],['--seconds','1','--source','newest']])('无效会话选项不联网 %s',async (...args)=>{
    await writeCredential(ctxOf().credential)
    const r=await replay(loadCase('xianyu','refresh_token'),()=>cli('xianyu','msg','list','-a','default',...args))
    expect(r.requests).toHaveLength(0)
    expect(r.result?.env.error.code).toBe('USAGE')
  })

  it('合成商品 CLI 图片发布后按返回 ID 独立回读', async () => {
    await writeCredential(ctxOf().credential)
    const posted = await replay(loadCase('xianyu', 'publish'), () =>
      cli('xianyu', 'item', 'publish', '--text', '九成新机械键盘', '--price', '199.9', '--image', pngFile(), '-a', 'default'),
    )
    expect(posted.result?.env.data?.id).toBe(ITEM_ID)
    expect(posted.requests).toHaveLength(4)
    const c = loadCase('xianyu', 'item_detail')
    const itemDO = {
      itemId: ITEM_ID,
      sellerId: MY_ID,
      soldPrice: '199.90',
      desc: '九成新机械键盘',
      imageInfos: [{ url: 'https://example.invalid/mock.png' }],
    }
    c.responses[0]!.body = { ret: ['SUCCESS'], data: { itemDO } }
    const read = await replay(c, () => cli('xianyu', 'item', 'get', posted.result!.env.data.id, '-a', 'default'))
    expect(read.requests).toHaveLength(1)
    expect(read.result?.env.data).toMatchObject({ id: ITEM_ID, author: { id: MY_ID }, price: { amount: 199.9 }, media: [{ type: 'image' }] })
  })
  it.each(['edit', 'downshelf', 'reshelf', 'polish'])('合成商品写入和归属保护 %s', async (action) => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'item_detail')
    const itemDO = { itemId: ITEM_ID, sellerId: MY_ID, itemStatus: action === 'reshelf' ? 2 : 0 }
    const details = { ...itemDO, itemPriceDTO: { priceInCent: '1000' }, itemTextDTO: { desc: '模拟' }, imageInfoDOList: [{}] }
    const edit = action === 'edit' || action === 'reshelf'
    c.responses = [{ itemDO }, ...(edit ? [details] : []), { success: true }].map((data) => ({
      status: 200,
      headers: {},
      body: { ret: ['SUCCESS'], data },
    }))
    const run = () =>
      replay(c, () => cli('xianyu', 'item', action, ITEM_ID, ...(action === 'edit' ? ['--price', '12.55'] : []), '-a', 'default', '--yes'))
    const ok = await run()
    expect(ok.result?.env.data).toMatchObject({ id: ITEM_ID })
    expect(ok.requests).toHaveLength(edit ? 3 : 2)
    if (action === 'edit') expect(JSON.parse(new URLSearchParams(String(ok.requests[2]!.body)).get('data')!).itemPriceDTO.priceInCent).toBe('1255')
    itemDO.sellerId = PEER_ID
    const denied = await run()
    expect(denied.requests).toHaveLength(1)
    expect(denied.result?.env.error.code).toBe('AUTH_REQUIRED')
  })

  it('CLI 摘要区分缺失、零未读和有明确关联的商品', async () => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'refresh_token')
    const lastMessage = {
      message: { createAt: 1700000000000, extension: { senderUserId: PEER_ID, reminderTitle: '模拟', reminderContent: '模拟摘要' } },
    }
    const sessions = [
      { session: { sessionId: CID, lastMessage, extension: { itemId: ITEM_ID }, unreadCount: '0' } },
      { sessionId: '22' },
      { sessionId: '23', receiverId: MY_ID, unreadCount: -1, lastMsg: { summary: {} }, itemId: 9007199254740992 },
    ]
    c.responses = [{ status: 200, headers: {}, body: { ret: ['SUCCESS'], data: { sessions, hasMore: false } } }]
    const r = await replay(c, () => cli('xianyu', 'msg', 'list', '--limit', '15', '-a', 'default'))
    expect(r.requests).toHaveLength(1)
    expect(r.result?.env.data).toMatchObject([
      { id: CID, item_id: ITEM_ID, peer: { id: PEER_ID, name: '模拟' }, unread: 0, last_message: '模拟摘要', updated_at: expect.any(String) },
      { id: '22', item_id: null, peer: null, unread: null, last_message: null, updated_at: null },
      { id: '23', item_id: '9007199254740992', peer: null, unread: null, last_message: null, updated_at: null },
    ])
  })
  it.each(['cid', 'multiple', 'conflict', 'missing'] as const)('回复无法核实原会话或收件人即停 %s', async (mode) => {
    const c = loadCase('xianyu', 'ws_history')
    const script = c.result.server
    const frame = JSON.parse(script[1].data)
    const m = frame.body.userMessageModels[1].message
    if (mode === 'cid') m.cid = '999@goofish'
    if (mode === 'multiple') m.extension.senderUserId = '123'
    if (mode === 'conflict') m.sender = { uid: '456' }
    if (mode === 'missing') delete m.cid
    script[1].data = JSON.stringify(frame)
    const { state, restore } = fakeConnect(script)
    try {
      const { error } = await replay(c, () => msgSend(ctxOf({ args: { text: '测试' }, options: { conversation: CID } })))
      expect(error).toMatchObject({ code: 'UPSTREAM' })
      expect(state.sent.map((s) => JSON.parse(s).lwp).filter(Boolean)).toEqual(['/reg', '/r/SyncStatus/ackDiff', '/r/MessageManager/listUserMessages'])
      expect(state.closed).toBe(true)
    } finally {
      restore()
    }
  })

  it('msg list 默认查询已有会话，保留大整数双游标，分页不调用发送接口',async()=>{
    await writeCredential(ctxOf().credential)
    const c=loadCase('xianyu','refresh_token')
    const first={session:{sessionId:CID+'@goofish',lastMsgTime:1700000000000},unreadCount:2,lastMsg:{summary:'测试'}}
    const second={sessionId:'42',unreadCount:0}
    const position={sortIndex:'9007199254740993123',sessionId:CID}
    const data=[{sessions:[first,first],hasMore:true,nextSessionId:CID,nextSortIndex:position.sortIndex},{sessions:[second],hasMore:false}]
    c.responses=data.map(data=>({status:200,headers:{},body:{data,ret:['SUCCESS']}}))
    const r=await replay(c,()=>cli('xianyu','msg','list','--all','-a','default'))
    expect(r.result?.code).toBe(0)
    expect(r.result?.env.data).toMatchObject([{id:CID,unread:2,last_message:'测试',peer:null},{id:'42',unread:0}])
    expect(r.requests.map(req=>new URL(req.url).pathname)).toEqual(Array(2).fill('/h5/mtop.taobao.idlemessage.pc.session.sync/3.0/'))
    const base={sessionTypes:'[1,19,15,32,3,44,51,52,24]',fetchNum:30}
    expect(r.requests.map(req=>JSON.parse(new URLSearchParams(String(req.body)).get('data')!))).toEqual([base,{...base,...position}])
  })

  it.each([{}, {sessions:[],hasMore:true},{sessions:[{}]}])('摘要结构异常即停 %j',async data=>{
    await writeCredential(ctxOf().credential)
    const c=loadCase('xianyu','refresh_token')
    c.responses=[{status:200,headers:{},body:{data,ret:['SUCCESS']}}]
    const r=await replay(c,()=>cli('xianyu','msg','list','-a','default'))
    expect(r.result?.env.error.code).toBe('UPSTREAM')
    expect(r.requests).toHaveLength(1)
  })

  it.each(['ok','limit','stuck','denied','reject','wrapped','badRow','badMore','badBody','falseSuccess','nonDecimal'])('WS 最近会话 %s：核对请求及关闭连接，不自动回退',async mode=>{
    await writeCredential(ctxOf().credential)
    const c=loadCase('xianyu','ws_history_all')
    const script=c.result.server.slice(0,2)
    const response=JSON.parse(script[1].data)
    response.body=mode==='limit'?{code:'400600001'}:{userConvs:[{cid:CID+'@goofish',receiverId:PEER_ID+'@goofish',receiverNick:'test',lastMessage:{contentSummary:'hello'},unreadCount:1}],hasMore:true,nextCursor:mode==='stuck'?100:50}
    if(mode==='denied')response.body={code:403}
    if(mode==='reject')response.code=403
    const secret = 'PRIVATE_FIXTURE'
    if(mode==='wrapped') response.body={data:response.body,[secret]:CID,token:secret}
    if(mode==='badRow') response.body.userConvs.push({cid:{[secret]:CID},session:{sessionId:[secret]}})
    if(mode==='badMore') response.body.hasMore=secret
    if(mode==='badBody') response.body=secret
    if(mode==='falseSuccess') response.body.success=false
    if(mode==='nonDecimal') response.body.nextCursor='1e1'
    script[1]={...script[1],data:JSON.stringify(response)}
    const {state,restore}=fakeConnect(script)
    try{
      const r=await replay(c,()=>cli('xianyu','msg','list','--source','newest','--cursor','100','-a','default'))
      expect(r.requests).toHaveLength(1)
      expect(state.closed).toBe(true)
      expect(state.sent.map(s=>JSON.parse(s)).filter(f=>f.lwp?.startsWith('/r/')&&f.lwp!=='/r/SyncStatus/ackDiff')).toMatchObject([{lwp:'/r/Conversation/listNewestPagination',body:[100,20]}])
      if(mode==='ok'){
        expect(r.result?.env.data).toMatchObject([{id:CID,peer:{id:PEER_ID},last_message:'hello',unread:1}])
        expect(r.result?.env.page).toEqual({cursor:'50',has_more:true})
      }else {
        const error=r.result?.env.error
        expect(error.code).toBe(mode==='limit'?'RISK_CONTROL':'UPSTREAM')
        const stages: Record<string,string>={limit:'STATUS',stuck:'CURSOR',denied:'STATUS',reject:'REPLY',wrapped:'LIST',badRow:'ROW',badMore:'MORE',badBody:'BODY',falseSuccess:'STATUS',nonDecimal:'CURSOR'}
        expect(error.detail.stage).toBe(stages[mode])
        for(const value of [CID,PEER_ID,secret,'hello','token'])expect(JSON.stringify(error)).not.toContain(value)
        if(mode==='wrapped')expect(error.detail.body.fields.data.fields.userConvs).toMatchObject({type:'array',length:1})
        if(mode==='badRow')expect(error.detail.row.fields.session.fields.sessionId.type).toBe('array')
      }
    }finally{restore()}
  })

  it.each([
    'pair',
    'reverse',
    'wrongOwner',
    'duplicate',
    'otherSeller',
    'wrongType',
    'unsafe',
    'longWireId',
    'jsonExtension',
    'hidden',
    'wrongCid',
    'wrongSender',
    'wrongItem',
    'withdrawn',
    'missing',
    'unknown',
  ])('newest nested single %s', async (mode) => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'ws_history_all')
    const script = c.result.server.slice(0, 2)
    const response = JSON.parse(script[1].data)
    const chat = {
      cid: mode === 'unsafe' ? 1e25 : CID + '@goofish',
      pairFirst: mode === 'wrongOwner' ? '123' : mode === 'reverse' ? PEER_ID : MY_ID + '@goofish',
      pairSecond: { uid: mode === 'reverse' || mode === 'duplicate' ? MY_ID : PEER_ID },
      extension: { itemId: '90071992547409931234', itemSellerId: mode === 'otherSeller' ? '123' : MY_ID },
    }
    const message = {
      cid: mode === 'wrongCid' ? '123' : CID,
      createAt: 1700000000123,
      unreadCount: 7,
      sender: { uid: mode === 'wrongSender' ? '123' : mode === 'reverse' ? MY_ID : PEER_ID },
      extension: { reminderContent: 'PRIVATE_FIXTURE', reminderTitle: 'title', itemId: mode === 'wrongItem' ? '12' : chat.extension.itemId },
    }
    const user = {
      singleChatConversation: chat,
      redPoint: 2,
      visible: mode === 'hidden' ? 0 : 1,
      lastMessage: mode === 'missing' ? null : { message, msgStatus: mode === 'withdrawn' ? 0 : 1, readStatus: 1 },
      PRIVATE_FIXTURE: CID,
    }
    const row = mode === 'unknown' ? { PRIVATE_FIXTURE: CID, [CID]: chat } : { type: mode === 'wrongType' ? 2 : 1, singleChatUserConversation: user }
    if (mode === 'jsonExtension') Object.assign(chat, {extension:JSON.stringify(chat.extension)})
    response.body = { userConvs: [row, row], hasMore: 0, nextCursor: 10 }
    script[1] = { ...script[1], data: mode === 'longWireId' ? JSON.stringify(response).replaceAll(JSON.stringify(chat.cid), '90071992547409931237') : JSON.stringify(response) }
    const { state, restore } = fakeConnect(script)
    try {
      const r = await replay(c, () => cli('xianyu', 'msg', 'list', '--source', 'newest', '--limit', '5', '-a', 'default'))
      expect(r.requests).toHaveLength(1)
      expect(state.closed).toBe(true)
      const env = r.result!.env
      if (mode === 'jsonExtension') {
        expect(env.data).toMatchObject([{id:CID,item_id:'90071992547409931234'}])
        return
      }
      if (mode === 'longWireId') {
        expect(env.data).toMatchObject([{ id: '90071992547409931237', last_message: null }])
        return
      }
      if (['wrongOwner', 'duplicate', 'otherSeller', 'wrongType', 'unsafe', 'unknown'].includes(mode)) {
        expect(env.error.detail.stage).toBe('ROW')
        const reasons:Record<string,string>={wrongOwner:'SELF_NOT_MEMBER',duplicate:'PAIR_DUPLICATE',otherSeller:'SELLER_CONFLICT',wrongType:'TYPE_UNSUPPORTED',unsafe:'CID_FORMAT',unknown:'ROW_OTHER'}
        expect(env.error.detail.reason).toBe(reasons[mode])
        for (const secret of [CID, MY_ID, PEER_ID, 'PRIVATE_FIXTURE', chat.extension.itemId]) expect(JSON.stringify(env.error)).not.toContain(secret)
        if (mode !== 'unknown')
          expect(env.error.detail.row.fields.singleChatUserConversation.fields.singleChatConversation.fields.cid).toBe(typeof chat.cid)
        return
      }
      if (mode === 'hidden') {
        expect(env.data).toEqual([])
        return
      }
      const valid = ['pair', 'reverse'].includes(mode)
      expect(env.data).toMatchObject([
        {
          id: CID,
          peer: { id: PEER_ID, name: mode === 'pair' ? 'title' : null },
          item_id: chat.extension.itemId,
          unread: null,
          red_point: 2,
          last_message: valid ? 'PRIVATE_FIXTURE' : null,
          updated_at: valid ? '2023-11-14T22:13:20.123Z' : null,
        },
      ])
    } finally {
      restore()
    }
  })

  it.each([
    'plain',
    'qualified',
    'cut',
    'foreign',
    'seller',
    'missingVisibility',
    'zeroFirst',
    'number',
    'invalid',
    'collision',
    'reverseCollision',
    'mixed',
    'laterError',
    'denied',
  ])('newest zero participant %s', async (mode) => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'ws_history_all')
    const script = c.result.server.slice(0, 2)
    const response = JSON.parse(script[1].data)
    const marker = 'PRIVATE_FIXTURE'
    const ordinary = (cid: string) => ({
      type: 1,
      singleChatUserConversation: { visible: 1, singleChatConversation: { cid, pairFirst: MY_ID, pairSecond: PEER_ID } },
    })
    const before = ordinary('123'),
      after = ordinary('456')
    const event = {
      type: 1,
      singleChatUserConversation: {
        visible: mode === 'missingVisibility' ? undefined : 1,
        redPoint: 8,
        singleChatConversation: {
          cid: CID,
          pairFirst: mode === 'foreign' ? PEER_ID : mode === 'zeroFirst' ? '0' : MY_ID + '@goofish',
          pairSecond: mode === 'qualified' ? '0@goofish' : mode === 'number' ? 0 : mode === 'invalid' ? '0@other' : '0',
          extension: { itemSellerId: mode === 'seller' ? PEER_ID : MY_ID, itemId: '99999' },
        },
        lastMessage: { msgStatus: 1, message: { cid: CID, extension: { reminderContent: marker } } },
      },
    }
    if (mode === 'laterError') after.singleChatUserConversation.singleChatConversation.pairFirst = '42'
    const userConvs = [
      mode === 'collision' ? ordinary(CID) : before,
      event,
      mode === 'reverseCollision' ? ordinary(CID) : mode === 'mixed' ? { cid: '789' } : after,
    ]
    response.body = { userConvs, hasMore: 0, ...(mode === 'denied' ? { code: 403 } : {}) }
    script[1] = { ...script[1], data: JSON.stringify(response) }
    const { state, restore } = fakeConnect(script)
    try {
      const r = await replay(c, () => cli('xianyu', 'msg', 'list', '--source', 'newest', '--limit', mode === 'cut' ? '1' : '5', '-a', 'default'))
      expect(r.requests).toHaveLength(1)
      expect(state.closed).toBe(true)
      expect(
        state.sent
          .map((s) => JSON.parse(s))
          .filter((f) => f.lwp?.startsWith('/r/') && f.lwp !== '/r/SyncStatus/ackDiff')
          .map((f) => f.lwp),
      ).toEqual(['/r/Conversation/listNewestPagination'])
      const env = r.result!.env
      for (const secret of [CID, marker, '99999']) expect(JSON.stringify(env)).not.toContain(secret)
      if (['plain', 'qualified', 'cut'].includes(mode)) {
        expect(env.data[0]).toMatchObject({ id: '123', coverage: 'partial' })
        if (mode === 'cut') {
          expect(env.data).toHaveLength(1)
          return
        }
        expect(env.data[1]).toEqual({ status: 'unidentified', actionable: false, coverage: 'partial' })
        expect(env.data[2]).toMatchObject({ id: '456', peer: { id: PEER_ID }, coverage: 'partial' })
        return
      }
      expect(env.data).toBeNull()
      if (mode === 'denied') {
        expect(env.error.detail.stage).toBe('STATUS')
        return
      }
      const reasons: Record<string, string> = {
        foreign: 'SELF_NOT_MEMBER',
        seller: 'SELLER_CONFLICT',
        missingVisibility: 'VISIBILITY_UNKNOWN',
        zeroFirst: 'FIRST_FORMAT',
        number: 'SECOND_FORMAT',
        invalid: 'SECOND_FORMAT',
        collision: 'ROW_CONFLICT',
        reverseCollision: 'ROW_CONFLICT',
        mixed: 'ROW_CONFLICT',
        laterError: 'SELF_NOT_MEMBER',
      }
      expect(env.error.detail.reason).toBe(reasons[mode])
    } finally {
      restore()
    }
  })

  it('近期会话只接收推送，连接按时关闭', async()=>{
    await writeCredential(ctxOf().credential)
    const c=loadCase('xianyu','ws_listen')
    const script=(c.result.server as Script[]).map(s=>({after:c.result.sent.slice(0,s.after).filter((f:string)=>!f.includes('/r/MessageSend')).length,data:s.data}))
    const {state,restore}=fakeConnect(script)
    try{
      const r=await replay(c,()=>cli('xianyu','msg','list','--seconds','1','-a','default'))
      if(r.error)throw r.error
      expect((r.result as any).env.data[0].id).toBeTruthy()
      expect(state.closed).toBe(true)
      expect(state.sent.join('')).not.toContain('/r/MessageSend')
    }finally{restore()}
  })

  it.each(['edit','polish','reshelf','downshelf'])('模拟确认后执行 %s，核对卖家与路由',async action=>{
    await writeCredential(ctxOf().credential)
    const c=loadCase('xianyu','refresh_token')
    const d={itemId:ITEM_ID,itemStatus:action==='reshelf'?2:0,itemTextDTO:{desc:'a'},itemPriceDTO:{priceInCent:'99'},imageInfoDOList:[{}]}
    const call=async(sellerId:string)=>{
      const rows=[{itemDO:d,sellerDO:{sellerId}},...(['edit','reshelf'].includes(action)?[d]:[]),{success:true}]
      c.responses=rows.map(data=>({body:{data,ret:['SUCCESS']},headers:{},status:200}))
      return replay(c,()=>cli('xianyu','item',action,ITEM_ID,...(action==='edit'?['--price','1.01']:[]),'-y','-a','default'))
    }
    const bad=await call(PEER_ID)
    expect(bad.requests).toHaveLength(1)
    expect(bad.result?.code).not.toBe(0)
    const ok=await call(MY_ID)
    expect(ok.result?.code).toBe(0)
    expect(ok.requests.at(-1)?.url).toContain(action==='reshelf'||action==='edit'?'.edit/1.0/':'.'+action+'/2.0/')
  })

  it('CLI 二次验证不接受另一账号，错误中不输出会话参数',async()=>{
    const c=loadCase('xianyu','qrcode_login')
    const loginFormData=Object.fromEntries(new URL(c.requests[4]!.url).searchParams)
    c.responses[3]!.body='window.viewData='+JSON.stringify({loginFormData})+';'
    const row=(body:unknown)=>({status:200,headers:{},body})
    c.responses[5]!.body=({content:{data:{qrCodeStatus:'CONFIRMED',iframeRedirect:true,iframeRedirectUrl:'/iv/mini/normal_validate.htm?htoken=testSession'}}})
    c.responses.splice(6,0,row('new Qrcode({text:"placeholder"})'),row({content:{code:3,url:'/iv/ivCheckLogin.htm'}}))
    c.responses.push(row({data:{userId:PEER_ID},ret:['SUCCESS']}))
    const r=await replay(c,()=>cli('xianyu','auth','login'))
    expect(r.requests.at(-1)?.url).toContain('loginuser.get')
    expect(r.result?.code).not.toBe(0)
    expect(JSON.stringify(r.result)).not.toContain('testSession')
    expect(await readCredential('xianyu','web','default')).toBeFalsy()
  })

  it('cookie 失效：AUTH_REQUIRED', async () => {
    const c = loadCase('xianyu', 'refresh_token')
    const expired = { ...c, responses: [{ status: 200, headers: {}, body: { api: 'x', data: {}, ret: ['FAIL_SYS_SESSION_EXPIRED::Session过期'], v: '1.0' } }] }
    const { result } = await replay(expired, () => cli('xianyu', 'auth', 'login', '--method', 'cookie', '--cookie', COOKIES))
    expect((result as any).env.error).toMatchObject({ code: 'AUTH_REQUIRED' })
    expect((result as any).code).toBe(3)
  })

  it('游客 auth status：不联网，logged_in 为 false；未登录时 user get 报 AUTH_REQUIRED', async () => {
    const r = await cli('xianyu', 'auth', 'status')
    expect(r.env.data).toEqual({ logged_in: false, user: null, method: null, expires_at: null })
    const other = await cli('xianyu', 'user', 'get', PEER_ID)
    expect(other.code).toBe(3)
    expect(other.env.error.code).toBe('AUTH_REQUIRED')
  })

  it.each(['input', 'token', 'connect', 'register', 'drop', 'collision', 'ok'] as const)('历史消息 CLI 分阶段脱敏 %s', async (mode) => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'ws_history')
    const marker = 'PRIVATE_FIXTURE'
    const script = c.result.server
    if (mode === 'token') c.responses[0]!.body = { ret: ['SUCCESS'], data: {} }
    // 固定时钟的 golden 用例中注册与历史请求的 mid 相同，优先按注册拒绝处理。
    if (mode === 'collision') {
      const frame = JSON.parse(script[1].data)
      script[1].data = JSON.stringify({ ...frame, code: 403, body: { reason: marker } })
    }
    if (mode === 'register')
      script.splice(0, script.length, {
        after: 2,
        data: JSON.stringify({ code: 401, headers: { mid: JSON.parse(c.result.sent[0]).headers.mid }, body: { reason: marker } }),
      })
    const restore =
      mode === 'connect'
        ? mockConnect(async () => {
            throw Error(marker)
          })
        : mode === 'drop'
          ? fakeReconnects([{ script: [], drop: true }]).restore
          : fakeConnect(script).restore
    try {
      const r = await replay(c, () => cli('xianyu', 'msg', 'history', mode === 'input' ? marker : CID + '@goofish', '--limit', '1', '-a', 'default'))
      expect(r.requests).toHaveLength(mode === 'input' ? 0 : 1)
      if (mode === 'ok') {
        expect(r.result?.env.data).toMatchObject([{ conversation_id: CID, id: 'm3' }])
        return
      }
      expect(JSON.stringify(r.result)).not.toContain(marker)
      expect(JSON.stringify(r.result)).not.toContain(CID)
      const stages = { input: 'INPUT', token: 'TOKEN', connect: 'WS_CONNECT', register: 'REGISTER_REJECTED', drop: 'WS_READY', collision: 'REGISTER_REJECTED' }
      expect(r.result?.env.error.detail.stage).toBe(stages[mode])
      if (mode === 'register') expect(r.result?.env.error.code).toBe('AUTH_EXPIRED')
      if (mode === 'collision') expect(r.result?.env.error.detail.protocol_code).toBe(403)
    } finally {
      restore()
    }
  })

  it('msg history --limit 经 core 分页：handler 只调一次，只取一次 token、只建一条连接', async () => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'ws_history_all')
    const { state, restore } = fakeConnect(c.result.server.slice(0, 3))
    const { result, error } = await replay(c, () => cli('xianyu', 'msg', 'history', CID, '--limit', '4', '-a', 'default'))
    restore()
    if (error) throw error
    const r = result as Awaited<ReturnType<typeof cli>>
    expect(r.code).toBe(0)
    expect(r.env.data.map((m: any) => m.id)).toEqual(['m2', 'm3', 'm5', 'm6'])
    expect(r.env.page).toEqual({ cursor: '1789990002000+2', has_more: true })
    expect(state.connects).toBe(1)
    expect(state.sent).toEqual(c.result.sent.slice(0, 7))
  })

  it('msg history --cursor <起始游标>+<N>：core 原样交给 handler；重取那一页、跳过已输出的，接着往更早翻', async () => {
    await writeCredential(ctxOf().credential)
    const c = loadCase('xianyu', 'ws_history_all')
    const [vulcan, , second, third] = c.result.server as Script[]
    // 从第二页开始：/s/vulcan 之后回第二页、第三页
    const { state, restore } = fakeConnect([vulcan!, { ...second!, after: 4 }, { ...third!, after: 6 }])
    const { result, error } = await replay(c, () => cli('xianyu', 'msg', 'history', CID, '--limit', '4', '--cursor', '1789990002000+2', '-a', 'default'))
    restore()
    if (error) throw error
    const r = result as Awaited<ReturnType<typeof cli>>
    expect(r.code).toBe(0)
    expect(r.env.data.map((m: any) => m.id)).toEqual(['m0', 'm1'])
    expect(r.env.page).toEqual({ cursor: null, has_more: false })
    expect(state.connects).toBe(1)
    // 与上游翻第二、三页的请求相同
    expect(state.sent).toEqual([...c.result.sent.slice(0, 3), ...c.result.sent.slice(5, 9)])
  })

  it('风控：RGV587 → RISK_CONTROL（captcha），退出码 5', async () => {
    const c = loadCase('xianyu', 'item_detail')
    const blocked = { ...c, responses: [{ status: 200, headers: {}, body: { api: 'mtop.taobao.idle.pc.detail', data: { url: 'https://x' }, ret: ['RGV587_ERROR::SM::哎哟喂,被挤爆啦,请稍后重试!'] } }] }
    const { error } = await replay(blocked, () => itemGet(ctxOf({ args: { item: ITEM_ID } })))
    expect(error).toMatchObject({ code: 'RISK_CONTROL', detail: { kind: 'captcha' } })
  })
})

describe('xianyu 参数与解析', () => {
  it('商品：纯数字、商品页链接、分享文本里的链接', async () => {
    const x = xOf()
    expect(await resolveItem(x, ITEM_ID)).toBe(ITEM_ID)
    expect(await resolveItem(x, `https://www.goofish.com/item?spm=a.b&id=${ITEM_ID}&categoryId=1`)).toBe(ITEM_ID)
    expect(await resolveItem(x, `【闲鱼】https://h5.m.goofish.com/item?itemId=${ITEM_ID} 点击链接直接打开`)).toBe(ITEM_ID)
    await expect(resolveItem(x, 'abc')).rejects.toMatchObject({ code: 'USAGE' })
  })

  it('用户：纯数字、@goofish、主页链接、分享文本里的主页链接、me', async () => {
    const x = xOf()
    expect(await resolveUser(x, PEER_ID)).toBe(PEER_ID)
    expect(await resolveUser(x, `${PEER_ID}@goofish`)).toBe(PEER_ID)
    expect(await resolveUser(x, `https://www.goofish.com/personal?userId=${PEER_ID}`)).toBe(PEER_ID)
    expect(await resolveUser(x, `快来看看 https://h5.m.goofish.com/app/idleFish-F2e/fish-mini-home/pages/personal?userid=${PEER_ID}&spm=a 的主页`)).toBe(PEER_ID)
    expect(await resolveUser(x, 'me')).toBe(MY_ID)
    await expect(resolveUser(x, 'abc')).rejects.toMatchObject({ code: 'USAGE' })
  })

  it('用户：分享短链跟一次跳转取 userId；跳转地址里没有时打开落地页找；都没有时报 USAGE', async () => {
    const x = xOf()
    const sent: PreparedRequest[] = []
    const restore = mockSender((p) => {
      sent.push(p)
      if (p.url === 'https://m.tb.cn/h.a') return fakeResponse('', { status: 302, headers: [['location', `https://www.goofish.com/personal?userId=${PEER_ID}&spm=x`]] })
      if (p.url === 'https://m.tb.cn/h.b') return fakeResponse('', { status: 302, headers: [['location', 'https://h5.m.goofish.com/landing?code=b']] })
      if (p.url === 'https://h5.m.goofish.com/landing?code=b') return fakeResponse(`<script>location.href = "https://www.goofish.com/personal?from=share&amp;userId=${PEER_ID}"</script>`)
      if (p.url === 'https://m.tb.cn/h.c') return fakeResponse('<html>页面不存在</html>')
      throw new Error(`多发了请求：${p.url}`)
    })
    try {
      expect(await resolveUser(x, 'https://m.tb.cn/h.a')).toBe(PEER_ID)
      expect(await resolveUser(x, '【闲鱼】https://m.tb.cn/h.b 点击链接直接打开')).toBe(PEER_ID)
      await expect(resolveUser(x, 'https://m.tb.cn/h.c')).rejects.toMatchObject({ code: 'USAGE' })
    } finally {
      restore()
    }
    expect(sent.map((p) => p.url)).toEqual(['https://m.tb.cn/h.a', 'https://m.tb.cn/h.b', 'https://h5.m.goofish.com/landing?code=b', 'https://m.tb.cn/h.c'])
    // 跟跳转不带账号的 cookie
    for (const p of sent) {
      expect(p.cookies).toEqual([])
      expect(p.headers).toEqual([['user-agent', 'Mozilla/5.0']])
    }
  })

  it('会话 ID：带不带 @goofish 都行', () => {
    expect(resolveConversation(CID)).toBe(CID)
    expect(resolveConversation(`${CID}@goofish`)).toBe(CID)
    expect(() => resolveConversation('a-b')).toThrow(/会话/)
  })

  it('建会话的响应里取会话 ID', () => {
    expect(createdCid({ body: { singleChatConversation: { cid: `${CID}@goofish` } } })).toBe(CID)
    expect(createdCid({ body: {} })).toBeNull()
  })
})

describe('推送解码（_shared/impaas）', () => {
  it('base64 里直接是 JSON 的状态推送（会话唤起）跳过，不当成解码失败', async () => {
    const { pushedPayloads } = await import('../src/platforms/_shared/impaas.js')
    const debug = vi.fn()
    const ctx = { log: { debug, info: vi.fn(), warn: vi.fn() } } as any
    const arouse = Buffer.from(JSON.stringify({ chatType: 1, incrementType: 1, operation: { content: { contentType: 8 } } })).toString('base64')
    const frame = { body: { syncPushPackage: { data: [{ data: arouse }, { data: '{"plain":1}' }] } } }
    const decrypt = vi.fn(() => '{}')
    expect([...pushedPayloads(frame, decrypt, ctx)]).toEqual([])
    expect(decrypt).not.toHaveBeenCalled()
    expect(debug).not.toHaveBeenCalled()
  })
})
