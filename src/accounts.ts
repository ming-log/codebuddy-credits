import type { OrcaWorkerApi } from 'orca/worker'
import { mkdir, readFile, writeFile, rename, unlink, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { parseAuthSession, type AuthInfo } from './auth.ts'

export const ACCOUNT_IDS_KEY = 'accountIds'
export const ACCOUNT_META_KEY = 'accountMeta'
export const CURRENT_ACCOUNT_KEY = 'current'
export const WORKBUDDY_DESKTOP_DOMAIN = 'www.workbuddy.cn'
const ACCOUNT_ID_RE = /^www\.codebuddy\.cn:[\w-]{1,128}$/

export type AccountMeta = {
  alias?: string
  group?: string
  note?: string
}

function cleanMetaText(value: unknown, maxLength: number, multiline: boolean): string | undefined {
  if (typeof value !== 'string') return undefined
  let text = value.replace(/\r\n?/g, '\n')
  text = multiline
    ? text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\n{4,}/g, '\n\n\n').trim()
    : text.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return Array.from(text).slice(0, maxLength).join('')
}

export function sanitizeAccountMeta(raw: unknown): AccountMeta {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null
  if (!source) return {}
  const alias = cleanMetaText(source.alias, 40, false)
  const group = cleanMetaText(source.group, 40, false)
  const note = cleanMetaText(source.note, 500, true)
  return {
    ...(alias ? { alias } : {}),
    ...(group ? { group } : {}),
    ...(note ? { note } : {})
  }
}

export function accountKey(auth: AuthInfo): string {
  return auth.accountId ?? CURRENT_ACCOUNT_KEY
}

export interface WorkBuddyDesktopPathOptions {
  homeDir?: string
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
}

export function getWorkBuddyDesktopAuthPath(options: WorkBuddyDesktopPathOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  const configDir = env.WORKBUDDY_CONFIG_DIR?.trim() || pathImpl.join(homeDir, '.workbuddy')
  return pathImpl.join(configDir, 'auth', 'workbuddy-desktop.info')
}

export function buildWorkBuddyDesktopSession(auth: AuthInfo): Record<string, unknown> {
  if (!auth.session || !auth.accountId || auth.domain !== 'www.codebuddy.cn') {
    throw new Error('当前账号凭证不支持同步到 WorkBuddy 桌面端')
  }
  const session = JSON.parse(JSON.stringify(auth.session)) as Record<string, unknown>
  const sessionAuth = session.auth && typeof session.auth === 'object' && !Array.isArray(session.auth)
    ? session.auth as Record<string, unknown>
    : null
  if (!sessionAuth || typeof sessionAuth.accessToken !== 'string' || !sessionAuth.accessToken.trim()) {
    throw new Error('当前账号缺少 CodeBuddy 访问凭证，无法同步到 WorkBuddy 桌面端')
  }
  const account = session.account && typeof session.account === 'object' && !Array.isArray(session.account)
    ? session.account as Record<string, unknown>
    : null
  if (!account) {
    throw new Error('当前账号缺少账号信息，无法同步到 WorkBuddy 桌面端')
  }
  sessionAuth.domain = WORKBUDDY_DESKTOP_DOMAIN
  delete sessionAuth.refreshToken
  delete sessionAuth.refreshExpiresAt
  delete sessionAuth.refreshExpiresIn
  session.auth = sessionAuth
  if (!Array.isArray(session.accounts) || session.accounts.length === 0) session.accounts = [account]
  if (!Array.isArray(session.allAccounts) || session.allAccounts.length === 0) session.allAccounts = [account]
  return session
}

async function removeFileIfExists(file: string): Promise<void> {
  try {
    await unlink(file)
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error
  }
}

async function writeSessionAtomic(destination: string, session: Record<string, unknown>): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true })
  const temporary = `${destination}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(session, null, 2), { flag: 'wx', mode: 0o600 })
  try {
    await rename(temporary, destination)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

export async function writeCliSession(auth: AuthInfo, destination: string): Promise<void> {
  if (!auth.session || !auth.accountId || auth.domain !== 'www.codebuddy.cn') {
    throw new Error('当前账号凭证不支持写入 CodeBuddy CLI')
  }
  await writeSessionAtomic(destination, auth.session)
  await removeFileIfExists(`${destination}.logged-out`)
}

export async function clearCliSession(current: AuthInfo): Promise<void> {
  if (!isCliSessionPath(current.sourcePath)) {
    throw new Error('仅支持清除本机 CodeBuddy CLI 凭证文件')
  }
  await removeFileIfExists(current.sourcePath)
  await removeFileIfExists(`${current.sourcePath}.logged-out`)
}

export async function syncWorkBuddyDesktopSession(
  auth: AuthInfo,
  options: { filePath?: string } = {}
): Promise<void> {
  const session = buildWorkBuddyDesktopSession(auth)
  const destination = options.filePath ?? getWorkBuddyDesktopAuthPath()
  await writeSessionAtomic(destination, session)
  await removeFileIfExists(`${destination}.logged-out`)
}

function secretKey(id: string): string {
  return `account:${id}`
}

export class AccountVault {
  private readonly orca: Pick<OrcaWorkerApi, 'storage' | 'secrets'>

  constructor(orca: Pick<OrcaWorkerApi, 'storage' | 'secrets'>) {
    this.orca = orca
  }

  async ids(): Promise<string[]> {
    const stored = await this.orca.storage.get(ACCOUNT_IDS_KEY)
    return Array.isArray(stored)
      ? [...new Set(stored.filter((id): id is string => typeof id === 'string' && ACCOUNT_ID_RE.test(id)))]
      : []
  }

  async metaAll(): Promise<Record<string, AccountMeta>> {
    const stored = await this.orca.storage.get(ACCOUNT_META_KEY)
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
    const metas: Record<string, AccountMeta> = {}
    for (const [id, raw] of Object.entries(stored as Record<string, unknown>)) {
      if (!ACCOUNT_ID_RE.test(id)) continue
      const meta = sanitizeAccountMeta(raw)
      if (Object.keys(meta).length > 0) metas[id] = meta
    }
    return metas
  }

  async setMeta(id: string, raw: unknown): Promise<AccountMeta> {
    if (!ACCOUNT_ID_RE.test(id)) throw new Error('当前凭证缺少账号 UID，无法保存账号信息')
    const metas = await this.metaAll()
    const meta = sanitizeAccountMeta(raw)
    if (Object.keys(meta).length > 0) metas[id] = meta
    else delete metas[id]
    await this.orca.storage.set(ACCOUNT_META_KEY, metas)
    return meta
  }

  async get(id: string): Promise<AuthInfo> {
    const raw = await this.orca.secrets.get(secretKey(id))
    if (!raw) throw new Error('账号凭证不存在，请重新登录并保存')
    const auth = parseAuthSession(JSON.parse(raw), '')
    if (auth.accountId !== id || auth.domain !== 'www.codebuddy.cn') throw new Error('保存的账号身份不一致')
    return auth
  }

  async save(auth: AuthInfo): Promise<AuthInfo> {
    if (!auth.accountId || !auth.session || auth.domain !== 'www.codebuddy.cn') {
      throw new Error('请选择已登录的 CodeBuddy 国内版 CLI 凭证')
    }
    const ids = await this.ids()
    if (ids.includes(auth.accountId)) {
      let previous: AuthInfo | undefined
      try { previous = await this.get(auth.accountId) } catch { /* Allow explicit re-import to repair missing data. */ }
      if (previous && (previous.lastRefreshTime ?? 0) > (auth.lastRefreshTime ?? 0)) return previous
      if (previous && JSON.stringify(previous.session) === JSON.stringify(auth.session)) return previous
    }
    await this.orca.secrets.set(secretKey(auth.accountId), JSON.stringify(auth.session))
    if (!ids.includes(auth.accountId)) await this.orca.storage.set(ACCOUNT_IDS_KEY, [...ids, auth.accountId])
    return auth
  }

  async remove(id: string): Promise<void> {
    await this.orca.storage.set(ACCOUNT_IDS_KEY, (await this.ids()).filter(candidate => candidate !== id))
    await this.orca.secrets.delete(secretKey(id))
    const metas = await this.metaAll()
    if (metas[id]) {
      delete metas[id]
      await this.orca.storage.set(ACCOUNT_META_KEY, metas)
    }
  }
}

export async function previousBackupPaths(): Promise<string[]> {
  const directory = path.join(os.homedir(), '.codebuddy-credits', 'profiles')
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries.filter(entry => entry.isDirectory()).map(entry =>
      path.join(directory, entry.name, 'Tencent-Cloud.coding-copilot.info'))
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return []
    throw error
  }
}

export async function assertNotLoggedOut(file: string): Promise<void> {
  try {
    await readFile(`${file}.logged-out`, 'utf8')
    throw new Error('CLI 已退出登录，请重新登录后再切换')
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error
  }
}

export function isCliSessionPath(file: string): boolean {
  return /(?:^|[\\/])CodeBuddyExtension[\\/]Data[\\/]Public[\\/]auth[\\/]Tencent-Cloud\.coding-copilot\.info$/i.test(file)
}

export async function replaceCurrentSession(current: AuthInfo, next: AuthInfo): Promise<void> {
  if (!current.session || !next.session || !isCliSessionPath(current.sourcePath) || next.domain !== current.domain) {
    throw new Error('无法定位当前 CLI 凭证')
  }
  const destination = current.sourcePath
  const expected = JSON.stringify(current.session)
  const checkCurrent = async () => {
    await assertNotLoggedOut(destination)
    if (JSON.stringify(JSON.parse(await readFile(destination, 'utf8'))) !== expected) {
      throw new Error('CLI 凭证已发生变化，请刷新后重试')
    }
  }
  await checkCurrent()
  const temporary = `${destination}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(next.session, null, 2), { flag: 'wx', mode: 0o600 })
  try {
    await checkCurrent()
    await rename(temporary, destination)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}
