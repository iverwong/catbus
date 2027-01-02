import { health } from './session-health.js'
import { snapshot, annotate, observe } from './recent.js'
import { handshakeHint } from './handshake.js'
import { LoginDiagnostic } from './login-diagnostic.js'
import { newest, summaries } from './conversations.js'
import { completeHumanVerification } from './human-verification.js'
import { GUEST } from '../../../core/auth-store.js'
import { CatbusError } from '../../../core/errors.js'
import { readMedia } from '../../../core/files.js'
import { cookieCredential, finishLogin, freshCredential, loginContext, poll, showQrcode } from '../../../core/login.js'
import * as n from '../../../core/normalize.js'
import * as rand from '../../../core/rand.js'
import type { HandlerContext } from '../../../core/registry.js'
import type { AuthStatus, Media, Message } from '../../../core/schemas.js'
import { history, type Im, type ImStage, listen, pushedPayloads } from '../../_shared/impaas.js'
import * as api from './api.js'
import { unsignedMtop, Xianyu, xianyu } from './client.js'
import { createChatFrame, createdCid, FIRST_CURSOR, openIm, type OutgoingMessage, sendMsgFrame } from './im.js'
import * as norm from './normalize.js'
import { COOKIE_DOMAIN, itemUrl } from './profile.js'
import { resolveConversation, resolveItem, resolveUser } from './resolve.js'
import { decrypt } from './sign.js'

type Ctx = HandlerContext

const isAuthError = (err: unknown) => err instanceof CatbusError && (err.code === 'AUTH_REQUIRED' || err.code === 'AUTH_EXPIRED')

/** 常驻进程续期 cookie 的间隔（上游 user_alive 为 600 秒）。 */
const KEEPALIVE_MS = 600_000

// ================================================================ auth

async function completeLogin(ctx: Ctx, x: Xianyu) {
  if (!x.myId) throw new CatbusError('AUTH_REQUIRED', '登录没有成功：cookie 里没有 unb', { hint: `catbus xianyu auth login` })
  return finishLogin(ctx, x.ctx.credential, x.me())
}

/** 扫码登录（上游 qrcode_login）。 */
async function qrcodeLogin(ctx: Ctx, diag: LoginDiagnostic) {
  const x = new Xianyu({ ...ctx, account: GUEST, credential: freshCredential(ctx, 'qrcode') })
  diag.observe(x.http)
  await x.buildInitialCookies()
  const cna = x.jar.get('cna', COOKIE_DOMAIN) ?? x.jar.get('cna', '.mmstat.com') ?? ''
  diag.stage = 'FORM'
  const init = await api.miniLogin(x)
  if (init.status !== 200) throw diag.fail('HTTP_REJECTED', 'AUTH_REQUIRED')
  const form = api.parseLoginForm(await init.text())
  diag.stage = 'QR_CREATE'
  const qr = await api.qrGenerate(x, form)
  diag.stage = 'QR_DISPLAY'
  await showQrcode(ctx, qr.codeContent, '请用闲鱼 App 扫码（左上角 → 扫一扫）并确认')
  diag.stage = 'QR_POLL'
  let last = ''
  const confirmed = await poll(
    async () => {
      const d = await api.qrQuery(x, form, cna, qr).catch(() => {
        throw diag.fail('REQUEST_FAILED', 'AUTH_REQUIRED')
      })
      const status = String(d.qrCodeStatus ?? '')
      if (status !== last && ['SCANNED', 'SCANED'].includes(status)) ctx.log.info('已扫码，请在手机上确认')
      if (status !== last && (status === 'SCANNED' || status === 'SCANED')) diag.progress('SCANNED')
      if (status === 'CONFIRMED') diag.progress('CONFIRMED')
      last = status
      if (status === 'CONFIRMED') return d
      if (!['NEW', 'WAITING', 'SCANED', 'SCANNED', 'EXPIRED'].includes(status)) throw diag.fail('STATUS_UNRECOGNIZED', 'AUTH_REQUIRED')
      if (status === 'EXPIRED') throw diag.fail('QR_EXPIRED', 'AUTH_REQUIRED')
      return undefined
    },
    { interval: 3000, timeout: 120_000, what: '扫码' },
  )
  // CONFIRMED 响应的 Set-Cookie 里一般已经有 unb 等登录态；有 token 时再走一次 login.do
  diag.stage = 'TOKEN_LOGIN'
  const token = confirmed.token || confirmed.lgToken
  let requireExplicitIdentity = false
  if (['1', 'true'].includes(String(confirmed.iframeRedirect)) || (!token && confirmed.iframeRedirectUrl))
    requireExplicitIdentity = (await completeHumanVerification(ctx, x, confirmed.iframeRedirectUrl, diag)).requireExplicitIdentity
  else if (token) {
    const response = await api.loginByToken(x, token, cna)
    if (response.status !== 200) throw diag.fail('HTTP_REJECTED', 'AUTH_REQUIRED')
  } else if (!x.myId) throw new CatbusError('AUTH_REQUIRED', '扫码超时，未完成登录', { hint: '重新执行 catbus xianyu auth login' })
  // 登录后 _m_h5_tk 会变，空签名调一次 mtop 刷新
  diag.stage = 'SESSION_REFRESH'
  const beforeRefresh = x.myId
  const refresh = await x.http.request(unsignedMtop('mtop.idle.web.user.page.nav'))
  if (refresh.status < 200 || refresh.status >= 300) throw diag.fail('HTTP_REJECTED', 'UPSTREAM')
  const id = x.myId
  if (!id) throw diag.fail('SESSION_MISSING', 'AUTH_REQUIRED')
  if (beforeRefresh && beforeRefresh !== id) throw diag.fail('SESSION_CHANGED', 'AUTH_REQUIRED')
  diag.stage = 'IDENTITY_CHECK'
  const me = (await api.refreshToken(x)).data
  // A safe callback must be confirmed by the signed response, without the cookie fallback.
  if (requireExplicitIdentity && (me?.userId ?? me?.userID ?? me?.uid) == null) throw diag.fail('IDENTITY_MISMATCH', 'AUTH_REQUIRED')
  if (id !== x.myId || norm.me(me, x.me()).id !== id) throw diag.fail('IDENTITY_MISMATCH', 'AUTH_REQUIRED')
  diag.stage = 'SAVE'
  return completeLogin(ctx, x)
}

export async function authLogin(ctx: Ctx) {
  if (ctx.options.method === 'cookie') {
    const credential = cookieCredential(ctx, COOKIE_DOMAIN)
    const x = new Xianyu(loginContext(ctx, credential))
    const hint = '复制浏览器里登录后的闲鱼 cookie（需要包含 unb、_m_h5_tk、cookie2）'
    if (!x.myId) throw new CatbusError('USAGE', 'cookie 里没有 unb，不是登录后的闲鱼 cookie', { hint })
    try {
      await api.refreshToken(x)
    } catch (err) {
      if (isAuthError(err)) throw new CatbusError('AUTH_REQUIRED', '登录没有成功：cookie 无效或已过期', { hint })
      throw err
    }
    return completeLogin(ctx, x)
  }
  const diag = new LoginDiagnostic(process.env.CATBUS_XIANYU_TRACE_FILE)
  try {
    const result = await qrcodeLogin(ctx, diag)
    diag.finish()
    return result
  } catch (err) {
    const failure = diag.sanitize(err)
    diag.finish(failure)
    throw failure
  }
}

export async function authStatus(ctx: Ctx): Promise<AuthStatus> {
  const off: AuthStatus = { logged_in: false, user: null, method: null, expires_at: null }
  const local = health(ctx.credential)
  const staged = structuredClone(ctx.credential)
  const x = new Xianyu({ ...ctx, credential: staged })
  const report = (reason: string, ok = false) =>
    ctx.options.diagnose
      ? { ...off, logged_in: ok, diagnosis: { reason, local, resigned: x.resigned, proxy_configured: Boolean(ctx.config.proxy) } }
      : off
  if (ctx.credential.method === 'guest') return report(ctx.account ? 'LOCAL_UNREADABLE' : 'NO_SELECTION')
  if (
    ctx.credential.platform !== 'xianyu' ||
    ctx.credential.endpoint !== 'web' ||
    ctx.credential.account !== ctx.account ||
    local.identity !== 'PRESENT'
  )
    return report('LOCAL_IDENTITY')
  const id = x.myId
  try {
    const { data } = await api.refreshToken(x)
    const ids = [data?.userId, data?.userID, data?.uid].filter((v) => v != null)
    if (
      !ids.length ||
      !ids.every((v) => (typeof v === 'string' || Number.isSafeInteger(v)) && String(v) === id) ||
      x.myId !== id ||
      health(staged).identity !== 'PRESENT'
    )
      return report('IDENTITY_UNCONFIRMED')
  } catch (err) {
    if (isAuthError(err)) return report('SESSION_REJECTED')
    const code = err instanceof CatbusError ? err.code : 'UPSTREAM'
    throw new CatbusError(code, '闲鱼状态核对未完成，已停止', { detail: { stage: 'STATUS', resigned: x.resigned } })
  }
  ctx.credential.scopes = staged.scopes
  if (ctx.options.diagnose) return report('VERIFIED', true)
  const expires = ['cookie2', 'sgcookie', 'unb'].map((name) => x.jar.cookies.find((c) => c.name === name)?.expires).find((e) => e != null)
  return { logged_in: true, user: x.me(), method: ctx.credential.method, expires_at: n.time(expires) }
}

// ================================================================ user

export async function userGet(ctx: Ctx) {
  if (ctx.args.user !== 'me') {
    throw new CatbusError('NOT_IMPLEMENTED', 'xianyu 的 user get 只支持 me，查询他人尚未实现', { detail: { upstream: 'none' } })
  }
  const x = xianyu(ctx)
  x.requireLogin()
  return norm.me((await api.refreshToken(x)).data, x.me())
}

// ================================================================ item

export async function itemGet(ctx: Ctx) {
  const x = xianyu(ctx)
  const id = await resolveItem(x, ctx.args.item!)
  return norm.item((await api.itemInfo(x, id)).data, x.myId)
}

type Shipping = api.Shipping

export async function itemPublish(ctx: Ctx) {
  const x = xianyu(ctx)
  x.requireLogin()
  const o = ctx.options as Record<string, any>
  const desc = (o.text ?? o.title) as string | undefined
  if (!desc)
    throw new CatbusError('USAGE', '闲鱼发布需要 --text（商品描述，同时用作标题）', {
      hint: 'catbus xianyu item publish --text <描述> --image <图片> --price <元>',
    })
  if (o.shipping === 'fixed' && o.postage == null) throw new CatbusError('USAGE', '--shipping fixed 需要 --postage（运费，元）')
  // 上游不填价格时（price=None）不看原价
  if (o.originalPrice != null && o.price == null) throw new CatbusError('USAGE', '--original-price 要和 --price 一起用')
  const images = []
  for (const input of (o.image as string[] | undefined) ?? []) {
    const file = await readMedia(x.http, input)
    if (!file.contentType.startsWith('image/')) throw new CatbusError('UNSUPPORTED', `闲鱼只支持上传图片：${input}`)
    images.push(file)
  }
  const price = o.price != null ? { current: Number(o.price), original: Number(o.originalPrice ?? 0) } : null
  const res = await api.publish(x, {
    images,
    desc,
    price,
    shipping: (o.shipping as Shipping) ?? 'free',
    postage: Number(o.postage ?? 0),
    pickup: Boolean(o.pickup),
  })
  const id = n.id(res.data?.itemId ?? res.data?.item?.itemId)
  return n.item(
    {
      id,
      kind: 'goods',
      url: id ? itemUrl(id) : null,
      title: desc,
      text: desc,
      author: x.me(),
      price: price ? n.price(price.current) : null,
      status: 'on_sale',
    },
    res,
  )
}

// ================================================================ msg

/** 消息记录：在一条连接上往更早翻，输出从旧到新；游标见 _shared/impaas.ts 的 history。 */
export function msgHistory(ctx: Ctx) {
  return readHistory(ctx, false)
}

export function msgRecent(ctx: Ctx) {
  return readHistory(ctx, true)
}

async function readHistory(ctx: Ctx, recent: boolean) {
  const x = xianyu(ctx)
  x.requireLogin()
  let readySeen = false
  let stage: ImStage | 'INPUT' | 'DECODE' = 'INPUT'
  const started = performance.now()
  try {
    const cid = resolveConversation(ctx.args.conversation!)
    const open = () =>
      openIm(x, {
        onStage(next) {
          if (next === 'VULCAN') readySeen = true
          else stage = next
        },
      })
    if (recent) {
      const im = await open()
      try {
        await im.ready()
        const page = await im.historyPage(cid, FIRST_CURSOR, true)
        stage = 'DECODE'
        return snapshot(page.models, cid, x.myId, ctx.options.sinceId as string | undefined)
      } finally {
        im.close()
      }
    }
    return await history(ctx, open, cid, (m) => {
      stage = 'DECODE'
      const message = norm.historyMessage(m, cid)
      if (message.conversation_id !== cid) throw new CatbusError('UPSTREAM', '历史响应会话不匹配')
      return annotate(message, (m as any)?.message?.extension, x.myId, undefined, (m as any)?.message?.sender?.uid)
    })
  } catch (err) {
    throw historyFailure(stage, err, started, readySeen, Boolean(ctx.config.proxy))
  }
}

function historyFailure(stage: ImStage | 'INPUT' | 'DECODE', err: unknown, started: number, readySeen: boolean, configured: boolean) {
  const known = err instanceof CatbusError ? err : null
  const raw = known?.detail as { kind?: unknown; code?: unknown } | undefined
  const transport = ['WS_CONNECT', 'WS_REGISTER', 'WS_SYNC', 'WS_READY', 'HISTORY_SEND', 'HISTORY_REPLY'].includes(stage)
  const code = transport && (!known || known.code === 'ERROR') ? 'NETWORK' : (known?.code ?? 'ERROR')
  const kind = ['timeout', 'dns', 'tls', 'proxy', 'connect', 'abort', 'rate_limit', 'captcha'].find((k) => k === raw?.kind)
  const status = [400, 401, 403, 404, 429, 500, 502, 503, 504].find((n) => n === raw?.code)
  return new CatbusError(code, stage === 'INPUT' ? '请检查数字会话 ID 或历史游标' : '闲鱼历史消息查询未完成', {
    detail: {
      stage,
      ready_seen: readySeen,
      kind: kind ?? (code === 'NETWORK' ? 'transport' : 'failed'),
      ...(stage === 'WS_CONNECT' && code === 'NETWORK' ? handshakeHint(err, kind, configured) : {}),
      elapsed_ms: Math.round(performance.now() - started),
      ...(status ? { protocol_code: status } : {}),
    },
  })
}

/** 上传一张图，返回发图片消息要用的字段（上游 make_image 的参数）。 */
async function uploadImage(x: Xianyu, input: string): Promise<{ media: Media; message: OutgoingMessage }> {
  const file = await readMedia(x.http, input)
  if (!file.contentType.startsWith('image/')) throw new CatbusError('UNSUPPORTED', `闲鱼私信只支持图片：${input}`)
  const media = norm.uploaded((await api.uploadMedia(x, file)).object)
  if (!media.url) throw new CatbusError('UPSTREAM', '图片上传没有返回地址')
  return { media, message: { type: 'image', image_url: media.url, width: media.width ?? 0, height: media.height ?? 0 } }
}

/** 找对方时最多往前翻几页（每页 20 条）。 */
const PEER_PAGES = 10

/**
 * 已有会话的对方：照上游 list_all_conversations 在同一条连接上往更早翻，找不是自己发的消息的发送者；
 * 找不到（对方从没回过）就报错，让用户改用 --to。
 */
async function peerOf(im: Im, x: Xianyu, cid: string): Promise<string> {
  let pages = 0
  let more = false
  for await (const page of im.historyPages(cid, FIRST_CURSOR)) {
    const peers = new Set<string>()
    for (const model of page.models) {
      const m = (model as any)?.message
      const matches = (value: unknown, id: string) =>
        (typeof value === 'string' || Number.isSafeInteger(value)) && (String(value) === id || value === id + '@goofish')
      if (!matches(m?.cid, cid)) throw new CatbusError('UPSTREAM', '回复会话无法核实，已停止')
      const sender = norm.historyMessage(model, cid).from?.id
      if (!sender) continue
      if (!/^[1-9]\d*$/.test(sender) || [m.extension?.senderUserId, m.sender?.uid].some((v) => v != null && !matches(v, sender)))
        throw new CatbusError('UPSTREAM', '消息发送者标识不一致，已停止')
      if (sender !== x.myId) peers.add(sender)
    }
    if (peers.size > 1) throw new CatbusError('UPSTREAM', '会话中有多个对方，已停止')
    if (peers.size === 1) return [...peers][0]!
    more = page.hasMore
    if (++pages >= PEER_PAGES) break
  }
  const where = more ? `最近 ${pages} 页消息` : '全部消息记录'
  throw new CatbusError('USAGE', `会话 ${cid} 的${where}里只有你自己发的消息，确定不了收信人`, {
    hint: '用 --to <对方用户>（可加 --item <商品>）发送',
  })
}

/** 要新建（或取回已有）会话的对方与商品；null 表示发到 --conversation 指定的会话。 */
async function chatTarget(x: Xianyu, o: { to?: string; item?: string }): Promise<{ peer: string; item?: string } | null> {
  if (o.to != null) {
    // 主动发给指定用户（上游 create_chat 不给 item_id 时用写死的默认商品）；带 --item 时就这件商品联系，卖家可以借此联系买家
    const peer = await resolveUser(x, o.to)
    if (peer === x.myId) throw new CatbusError('USAGE', '不能给自己发私信')
    return { peer, ...(o.item != null ? { item: await resolveItem(x, o.item) } : {}) }
  }
  if (o.item == null) return null
  // 只给商品：取商品详情拿卖家
  const id = await resolveItem(x, o.item)
  const seller = norm.item((await api.itemInfo(x, id)).data).author?.id
  if (!seller) throw new CatbusError('UPSTREAM', '商品详情里没有卖家 ID')
  if (seller === x.myId) throw new CatbusError('USAGE', '这是你自己的商品，不能给自己发私信', { hint: '联系买家用 --to <买家> --item <商品>' })
  return { peer: seller, item: id }
}

/**
 * 发私信：
 * - `--to <user>`：建会话（create_chat，默认商品）再发（send_msg）；加 `--item` 时按这件商品建会话；
 * - `--item`：取商品详情拿卖家，建会话，再发；
 * - `--conversation`：发到已有会话，对方从消息记录里找。
 * 文字和图片都有时依次发送，返回最后一条。
 */
export async function msgSend(ctx: Ctx): Promise<Message> {
  const x = xianyu(ctx)
  x.requireLogin()
  const o = ctx.options as { to?: string; conversation?: string; item?: string; image?: string[]; video?: string }
  if (o.video != null) throw new CatbusError('UNSUPPORTED', '闲鱼私信不支持发视频')
  if (o.conversation != null && (o.to != null || o.item != null)) throw new CatbusError('USAGE', '指定会话不能同时指定用户或商品')
  const existing = o.conversation == null ? null : resolveConversation(o.conversation)
  const chat = await chatTarget(x, o)

  const outgoing: { media: Media[]; message: OutgoingMessage }[] = []
  if (ctx.args.text != null) outgoing.push({ media: [], message: { type: 'text', text: ctx.args.text } })
  for (const input of o.image ?? []) {
    const img = await uploadImage(x, input)
    outgoing.push({ media: [img.media], message: img.message })
  }

  const im = await openIm(x)
  try {
    await im.ready()
    let cid: string
    let peer: string
    if (chat) {
      const created = createdCid(await im.request(createChatFrame(x.myId, chat.peer, chat.item)))
      if (!created) throw new CatbusError('UPSTREAM', '建立会话失败：响应里没有会话 ID')
      cid = created
      peer = chat.peer
    } else {
      cid = existing!
      peer = await peerOf(im, x, cid)
    }
    let last!: Message
    for (const { media, message } of outgoing) {
      const frame = sendMsgFrame(x.myId, cid, peer, message)
      const res = await im.request(frame)
      const b = res.body ?? {}
      last = n.message(
        {
          id: n.id(b.messageId ?? frame.body[0].uuid),
          conversation_id: cid,
          from: x.me(),
          type: message.type,
          text: message.type === 'text' ? message.text : null,
          media,
          created_at: n.time(b.createAt ?? rand.now()),
        },
        res,
      )
    }
    return last
  } finally {
    im.close()
  }
}

/** 推送帧里别人发来的聊天消息。 */
function pushedMessages(x: Xianyu, frame: unknown): Message[] {
  const out: Message[] = []
  for (const decoded of pushedPayloads(frame, decrypt, x.ctx)) {
    const message = norm.pushMessage(decoded)
    // 自己发出的消息不输出
    if (message && message.from?.id !== x.myId) out.push(annotate(message, (decoded as any)?.[1]?.[10], x.myId, (decoded as any)?.[1]?.[5]))
  }
  return out
}

export function msgListen(ctx: Ctx) {
  return (async function* () {
    const x = xianyu(ctx)
    x.requireLogin()
    // 上游 user_alive：常驻时每 10 分钟调一次 refresh_token 续期 cookie
    const keepalive = setInterval(() => {
      api.refreshToken(x).catch((err) => ctx.log.warn(`续期失败：${(err as Error).message}`))
    }, KEEPALIVE_MS)
    keepalive.unref()
    try {
      yield* listen(
        ctx,
        () => openIm(x, { heartbeat: true }),
        (frame) => pushedMessages(x, frame),
      )
    } finally {
      clearInterval(keepalive)
    }
  })()
}

// ================================================================ media

export async function mediaUpload(ctx: Ctx): Promise<Media> {
  const x = xianyu(ctx)
  x.requireLogin()
  const file = await readMedia(x.http, ctx.args.file!)
  if (!file.contentType.startsWith('image/')) throw new CatbusError('UNSUPPORTED', `闲鱼只支持上传图片：${ctx.args.file}`)
  return norm.uploaded((await api.uploadMedia(x, file)).object)
}

export { itemSearch, itemList, userItems, itemDownshelf, itemEdit, itemPolish, itemReshelf } from './seller.js'
import { paged } from '../../../core/toolkit.js'
import type { Conversation } from '../../../core/schemas.js'

export async function msgList(ctx: Ctx) {
  const x = xianyu(ctx)
  x.requireLogin()
  if (ctx.options.seconds == null) return ctx.options.source === 'newest' ? newest(x, ctx.cursor) : summaries(x, ctx.cursor)
  if (ctx.options.source || ctx.cursor) throw new CatbusError('USAGE', '--seconds 不能与 --source 或 --cursor 同用')
  const im = await openIm(x, { heartbeat: true })
  const recent = new Map<string, Conversation>()
  const timer = setTimeout(() => im.close(), Number(ctx.options.seconds ?? 5) * 1000)
  try {
    for await (const frame of im.pushFrames()) {
      for (const m of pushedMessages(x, frame)) {
        observe(recent, m)
      }
    }
    return paged(
      [...recent.values()].sort((a, b) => (Date.parse(b.updated_at ?? '') || 0) - (Date.parse(a.updated_at ?? '') || 0)),
      null,
      false,
    )
  } finally {
    clearTimeout(timer)
    im.close()
  }
}
export { msgInquiries } from './inquiries.js'
