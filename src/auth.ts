import { readFile as fsReadFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_DOMAIN = 'www.codebuddy.cn'

const AUTH_RELATIVE_SEGMENTS = [
  'CodeBuddyExtension',
  'Data',
  'Public',
  'auth',
  'Tencent-Cloud.coding-copilot.info'
] as const

export interface AuthInfo {
  accessToken: string
  domain: string
  expiresAt: number | null
  accountName: string | null
  sourcePath: string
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

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim()
    if (localAppData) {
      rawCandidates.push(pathImpl.join(localAppData, ...AUTH_RELATIVE_SEGMENTS))
    }
    if (homeDir) {
      rawCandidates.push(pathImpl.join(homeDir, 'AppData', 'Local', ...AUTH_RELATIVE_SEGMENTS))
    }
  } else if (platform === 'darwin') {
    if (homeDir) {
      rawCandidates.push(
        pathImpl.join(homeDir, 'Library', 'Application Support', ...AUTH_RELATIVE_SEGMENTS)
      )
    }
    const xdgDataHome = env.XDG_DATA_HOME?.trim()
    if (xdgDataHome) {
      rawCandidates.push(pathImpl.join(xdgDataHome, ...AUTH_RELATIVE_SEGMENTS))
    }
    if (homeDir) {
      rawCandidates.push(pathImpl.join(homeDir, '.local', 'share', ...AUTH_RELATIVE_SEGMENTS))
    }
  } else {
    const xdgDataHome = env.XDG_DATA_HOME?.trim()
    if (xdgDataHome) {
      rawCandidates.push(pathImpl.join(xdgDataHome, ...AUTH_RELATIVE_SEGMENTS))
    }
    if (homeDir) {
      rawCandidates.push(pathImpl.join(homeDir, '.local', 'share', ...AUTH_RELATIVE_SEGMENTS))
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

export function sanitizeDomain(rawDomain: unknown): string {
  if (typeof rawDomain !== 'string') {
    return DEFAULT_DOMAIN
  }
  const stripped = rawDomain
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')

  if (/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/.test(stripped)) {
    return stripped
  }
  return DEFAULT_DOMAIN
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

  return {
    accessToken,
    domain,
    expiresAt,
    accountName,
    sourcePath: matchedPath
  }
}
