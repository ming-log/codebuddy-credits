import { readFile as fsReadFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_DOMAIN = 'www.codebuddy.cn'

const OFFICIAL_AUTH_DOMAINS = new Set([
  DEFAULT_DOMAIN,
  'codebuddy.cn',
  'www.workbuddy.cn',
  'www.workbuddy.ai'
])

const AUTH_DIR_SEGMENTS = ['CodeBuddyExtension', 'Data', 'Public', 'auth'] as const
const AUTH_FILENAMES = ['Tencent-Cloud.coding-copilot.info', 'workbuddy-desktop.info'] as const

export interface AuthInfo {
  accessToken: string
  domain: string
  expiresAt: number | null
  accountName: string | null
  sourcePath: string
  accountId?: string
  refreshToken?: string
  refreshExpiresAt?: number
  lastRefreshTime?: number
  session?: Record<string, unknown>
}

export interface ResolveAuthPathOptions {
  customPath?: string
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  homeDir?: string
}

export interface ReadAuthOptions extends ResolveAuthPathOptions {
  readFile?: (filePath: string) => Promise<string>
}

export function expandHome(inputPath: string, homeDir: string, platform: NodeJS.Platform): string {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  if (inputPath === '~') {
    return homeDir
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return pathImpl.join(homeDir, inputPath.slice(2))
  }
  return inputPath
}

export function getCandidateAuthPaths(options: ResolveAuthPathOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pathImpl = platform === 'win32' ? path.win32 : path.posix

  const customPath = options.customPath?.trim()
  if (customPath) {
    return [expandHome(customPath, homeDir, platform)]
  }

  const rawCandidates: string[] = []
  const pushForBase = (...baseSegments: string[]) => {
    for (const filename of AUTH_FILENAMES) {
      rawCandidates.push(pathImpl.join(...baseSegments, ...AUTH_DIR_SEGMENTS, filename))
    }
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim()
    if (localAppData) {
      pushForBase(localAppData)
    }
    if (homeDir) {
      pushForBase(homeDir, 'AppData', 'Local')
    }
  } else if (platform === 'darwin') {
    if (homeDir) {
      pushForBase(homeDir, 'Library', 'Application Support')
    }
    const xdgDataHome = env.XDG_DATA_HOME?.trim()
    if (xdgDataHome) {
      pushForBase(xdgDataHome)
    }
    if (homeDir) {
      pushForBase(homeDir, '.local', 'share')
    }
  } else {
    const xdgDataHome = env.XDG_DATA_HOME?.trim()
    if (xdgDataHome) {
      pushForBase(xdgDataHome)
    }
    if (homeDir) {
      pushForBase(homeDir, '.local', 'share')
    }
  }

  const seen = new Set<string>()
  const unique: string[] = []
  for (const candidate of rawCandidates) {
    const normalized = pathImpl.normalize(candidate)
    const key = platform === 'win32' ? normalized.toLowerCase() : normalized
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(normalized)
    }
  }

  return unique
}

export function getPrimaryCodeBuddyAuthPath(options: ResolveAuthPathOptions = {}): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pathImpl = platform === 'win32' ? path.win32 : path.posix
  const customPath = options.customPath?.trim()
  if (customPath) {
    const expanded = expandHome(customPath, homeDir, platform)
    return pathImpl.normalize(expanded)
  }
  const found = getCandidateAuthPaths({ platform, env, homeDir })
    .find(candidate => /(?:^|[\\/])Tencent-Cloud\.coding-copilot\.info$/i.test(candidate))
  if (!found) {
    throw new Error('无法定位 CodeBuddy CLI 凭证路径，请在插件设置中填写 authFilePath')
  }
  return pathImpl.normalize(found)
}

export function sanitizeDomain(rawDomain: unknown): string {
  if (rawDomain == null) return DEFAULT_DOMAIN
  const hostname = typeof rawDomain === 'string'
    ? /^(?:https?:\/\/)?([a-z0-9.-]+)(?:\/[^\\\s]*)?$/i.exec(rawDomain.trim())?.[1].toLowerCase()
    : undefined
  if (!hostname || !OFFICIAL_AUTH_DOMAINS.has(hostname)) {
    throw new Error('凭证域名不在支持列表中，请使用官方 CodeBuddy 或 WorkBuddy 登录凭证')
  }
  return hostname
}

function isNotFoundError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  )
}

export async function readCodeBuddyAuth(options: ReadAuthOptions = {}): Promise<AuthInfo> {
  const candidates = getCandidateAuthPaths(options)
  if (candidates.length === 0) {
    throw new Error('无法定位 CodeBuddy 凭证路径，请在插件设置中填写 authFilePath')
  }

  const readFileImpl = options.readFile ?? ((filePath: string) => fsReadFile(filePath, 'utf8'))

  let rawText: string | null = null
  let matchedPath: string | null = null

  for (const candidate of candidates) {
    try {
      rawText = await readFileImpl(candidate)
      matchedPath = candidate
      break
    } catch (err) {
      if (isNotFoundError(err)) {
        continue
      }
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`读取凭证文件失败 (${candidate}): ${message}`)
    }
  }

  if (rawText === null || matchedPath === null) {
    throw new Error(
      `未找到 CodeBuddy 凭证文件（已查找: ${candidates.join(' ; ')}），请先登录 CodeBuddy 或在设置中指定路径`
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error(`CodeBuddy 凭证文件 JSON 解析失败 (${matchedPath})`)
  }

  return parseAuthSession(parsed, matchedPath)
}

export function parseAuthSession(parsed: unknown, matchedPath: string): AuthInfo {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`CodeBuddy 凭证文件结构异常 (${matchedPath})`)
  }

  const root = parsed as Record<string, unknown>
  const auth = root.auth && typeof root.auth === 'object' && !Array.isArray(root.auth)
    ? (root.auth as Record<string, unknown>)
    : null

  const accessToken = typeof auth?.accessToken === 'string' ? auth.accessToken.trim() : ''
  if (!accessToken) {
    throw new Error('CodeBuddy 凭证中缺少 accessToken，请重新登录 CodeBuddy')
  }

  const domain = sanitizeDomain(auth?.domain)
  const expiresAt =
    typeof auth?.expiresAt === 'number' && Number.isFinite(auth.expiresAt) ? auth.expiresAt : null

  const account =
    root.account && typeof root.account === 'object' && !Array.isArray(root.account)
      ? (root.account as Record<string, unknown>)
      : null
  const accountName =
    typeof account?.nickname === 'string' && account.nickname.trim().length > 0
      ? account.nickname.trim()
      : null
  const uid = typeof account?.uid === 'string' && /^[\w-]{1,128}$/.test(account.uid)
    ? account.uid
    : undefined

  return {
    accessToken,
    domain,
    expiresAt,
    accountName,
    sourcePath: matchedPath,
    ...(uid ? { accountId: `${domain.toLowerCase()}:${uid}` } : {}),
    ...(typeof auth?.refreshToken === 'string' && auth.refreshToken ? { refreshToken: auth.refreshToken } : {}),
    ...(typeof auth?.refreshExpiresAt === 'number' && Number.isFinite(auth.refreshExpiresAt) ? { refreshExpiresAt: auth.refreshExpiresAt } : {}),
    ...(typeof auth?.lastRefreshTime === 'number' && Number.isFinite(auth.lastRefreshTime) ? { lastRefreshTime: auth.lastRefreshTime } : {}),
    session: root
  }
}
