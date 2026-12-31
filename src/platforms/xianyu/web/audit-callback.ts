// Advisory only. Never import this into the login authorization path.
const endpoint =
  'https://passport.goofish.com/mini_login.htm?lang=zh_cn&appName=xianyu&appEntrance=web&styleType=vertical&notLoadSsoView=false&notKeepLogin=false&isMobile=false&qrCodeFirst=false&stie=77'

export async function auditCallback(send: typeof fetch = fetch) {
  try {
    const response = await send(endpoint, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(10000) })
    if (response.status !== 200 || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? '')) return 'PAGE_UNAVAILABLE'
    const html = await response.text()
    const configs = [...html.matchAll(/window\.viewConfig\s*=\s*(\{[\s\S]*?\});/g)]
    if (configs.length !== 1) return 'CONFIG_UNRECOGNIZED'
    const { api } = JSON.parse(configs[0]![1]!)
    if (
      typeof api?.getQRCodeApi !== 'string' ||
      api.getQRCodeApi.split('?')[0] !== '/newlogin/qrcode/generate.do' ||
      typeof api.checkQRCodeApi !== 'string' ||
      api.checkQRCodeApi.split('?')[0] !== '/newlogin/qrcode/query.do'
    )
      return 'CONFIG_UNRECOGNIZED'
    // Only compare public literal templates. No path extraction, hashing or candidate requests.
    const entries = Object.entries(api)
    const hits = entries.filter(([key, value]) => /ivCheckLogin/i.test(key) || (typeof value === 'string' && /ivCheckLogin/i.test(value)))
    if (!hits.length) return 'NO_API_DECLARATION'
    if (
      hits.length === 1 &&
      /^ivCheckLogin(?:Api)?$/.test(hits[0]![0]) &&
      typeof hits[0]![1] === 'string' &&
      /^\/newlogin\/qrcode\/ivCheckLogin(?:\.do|\.htm)?$/.test(hits[0]![1])
    )
      return 'QR_TEMPLATE_REVIEW'
    return 'MANUAL_REVIEW'
  } catch {
    return 'CHECK_INCONCLUSIVE'
  }
}

if (import.meta.main) console.log(await auditCallback())
