// Offline, current Catbus Xianyu web account only. No browser or network access.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { ACCOUNT_RE, GUEST } from './auth-store.js'
import { writeFileAtomic } from './fsutil.js'
import { authDir, catbusHome } from './paths.js'
import { CredentialSchema, type Credential } from './schemas.js'
import { health } from '../platforms/xianyu/web/session-health.js'

const header = Buffer.from('CATBUS-XY-1\n')
const max = 4 * 1024 * 1024
export class SessionFailure extends Error {}
function fail(reason: string): never {
  throw new SessionFailure(reason)
}
async function directory(dir: string, create = false) {
  if (create)
    await mkdir(dir, { mode: 0o700 }).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
  const s = await lstat(dir)
  if (!s.isDirectory() || s.uid !== process.getuid?.() || s.mode & 0o077) fail('PRIVATE_DIRECTORY_REQUIRED')
}
async function read(file: string, missing: string) {
  const f = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) =>
    fail(e.code === 'ENOENT' ? missing : 'READ_FAILED'),
  )
  try {
    const s = await f.stat()
    if (!s.isFile() || s.uid !== process.getuid?.() || s.nlink !== 1 || s.mode & 0o077) fail('UNSAFE_FILE')
    if (!s.size || s.size > max) fail('INVALID_SIZE')
    return await f.readFile()
  } finally {
    await f.close()
  }
}
function decode(bytes: Buffer, account?: string): Credential {
  let data
  try {
    data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))
  } catch {
    fail('INVALID_JSON')
  }
  if (data?.schema !== 1) fail('UNSUPPORTED_SCHEMA')
  const result = CredentialSchema.safeParse(data)
  if (!result.success) fail('INVALID_CREDENTIAL')
  const c = result.data
  if (
    c.platform !== 'xianyu' ||
    c.endpoint !== 'web' ||
    !ACCOUNT_RE.test(c.account) ||
    c.account === GUEST ||
    (account !== undefined && c.account !== account) ||
    !['qrcode', 'cookie'].includes(c.method) ||
    !c.scopes.main ||
    !c.user?.id
  )
    fail('INVALID_BINDING')
  if (Object.keys(c.scopes).length !== 1 || Object.keys(c.scopes.main.tokens).length || Object.keys(c.extra).length) fail('UNSUPPORTED_STATE')
  if (c.scopes.main.cookies.some((k) => !k.domain || !k.path.startsWith('/') || /[\r\n\0]/.test(k.name + k.value + k.domain + k.path)))
    fail('INVALID_CREDENTIAL')
  c.device = {}
  return c
}
async function load() {
  const dir = authDir('xianyu', 'web')
  await directory(authDir('xianyu'))
  await directory(dir)
  const account = (await read(join(dir, '_current'), 'NO_CURRENT')).toString().trim()
  if (!ACCOUNT_RE.test(account) || account === GUEST) fail('INVALID_CURRENT')
  return decode(await read(join(dir, account + '.json'), 'MISSING_ACCOUNT'), account)
}
async function key() {
  if (process.stdin.isTTY) fail('KEY_REQUIRED')
  const bytes = Buffer.alloc(32)
  let n = 0
  for await (const part of process.stdin) {
    if (n + part.length > 32) fail('KEY_REQUIRED')
    n += part.copy(bytes, n)
  }
  if (n !== 32) fail('KEY_REQUIRED')
  return bytes
}
async function seal(c: Credential) {
  const iv = randomBytes(12),
    k = await key()
  try {
    const cipher = createCipheriv('aes-256-gcm', k, iv)
    cipher.setAAD(header)
    const bytes = Buffer.concat([header, iv, cipher.update(JSON.stringify(c)), cipher.final(), cipher.getAuthTag()])
    if (bytes.length > max) fail('INVALID_SIZE')
    return bytes
  } finally {
    k.fill(0)
  }
}
async function unlock(bytes: Buffer) {
  const n = header.length
  if (bytes.length <= n + 28 || !bytes.subarray(0, n).equals(header)) fail('INVALID_ARCHIVE')
  const k = await key()
  let plain
  try {
    const cipher = createDecipheriv('aes-256-gcm', k, bytes.subarray(n, n + 12))
    cipher.setAAD(header)
    cipher.setAuthTag(bytes.subarray(-16))
    plain = Buffer.concat([cipher.update(bytes.subarray(n + 12, -16)), cipher.final()])
  } catch {
    fail('AUTHENTICATION_FAILED')
  } finally {
    k.fill(0)
  }
  try {
    return decode(plain)
  } finally {
    plain.fill(0)
  }
}
async function publish(c: Credential) {
  const parent = authDir('xianyu')
  await directory(authDir(), true)
  await directory(parent, true)
  const target = join(parent, 'web')
  if (
    await lstat(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  )
    fail('TARGET_EXISTS')
  const stage = await mkdtemp(join(parent, '.restore-'))
  try {
    const opts = { flag: 'wx', mode: 0o600, flush: true } as const
    await writeFile(join(stage, c.account + '.json'), JSON.stringify(c) + '\n', opts)
    await writeFile(join(stage, '_current'), c.account + '\n', opts)
    await rename(stage, target)
  } catch (e) {
    await rm(stage, { force: true, recursive: true })
    throw e
  }
}
export async function session(args: string[]) {
  const [cmd, path] = args
  if (!cmd || !['inspect', 'export', 'import', 'verify'].includes(cmd) || args.length !== (cmd === 'inspect' ? 1 : 2)) fail('USAGE')
  if (process.platform !== 'linux' || !process.env.CATBUS_HOME) fail('EXPLICIT_LINUX_HOME_REQUIRED')
  const local = cmd === 'inspect' || cmd === 'export'
  if (cmd !== 'verify') {
    await directory(catbusHome(), cmd === 'import')
    await directory(authDir(), cmd === 'import')
  }
  const file = resolve(path ?? '.')
  if (cmd === 'export') await directory(dirname(file))
  const c = local ? await load() : await unlock(await read(file, 'ARCHIVE_MISSING'))
  const state = health(c)
  if (cmd === 'export' || cmd === 'import') {
    if (state.identity !== 'PRESENT') fail('LOCAL_IDENTITY_INVALID')
    if (cmd === 'export') await writeFileAtomic(file, await seal(c), { overwrite: false })
    else await publish(c)
  }
  return { ok: true, operation: cmd, schema: 1, online_verified: false, local: state }
}
