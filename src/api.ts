import { DEFAULT_DOMAIN, parseAuthSession, sanitizeDomain, type AuthInfo } from './auth.ts'
import { formatCredit } from './config.ts'

const BILLING_PATH = '/billing/meter/get-user-resource-summary'
const CHECKIN_STATUS_PATH = '/v2/billing/meter/checkin-activity-status'
const DAILY_CHECKIN_PATH = '/v2/billing/meter/daily-checkin'
export const ALREADY_CHECKED_IN_CODE = 10001
export const DEFAULT_TIMEOUT_MS = 8000
export class AuthRejectedError extends Error {}
export const AUTH_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
const AUTH_REFRESH_WINDOW_MS = 7 * AUTH_REFRESH_INTERVAL_MS

export function canRenewAuth(auth: AuthInfo): boolean {
  return Boolean(auth.session && auth.accountId && auth.refreshToken && auth.domain === DEFAULT_DOMAIN)
}

export function shouldRenewAuth(auth: AuthInfo, now: number): boolean {
  return canRenewAuth(auth) && (
    (auth.expiresAt !== null && auth.expiresAt - now <= AUTH_REFRESH_WINDOW_MS) ||
    (auth.refreshExpiresAt !== undefined && auth.refreshExpiresAt - now <= AUTH_REFRESH_WINDOW_MS) ||
    now - (auth.lastRefreshTime ?? 0) >= AUTH_REFRESH_INTERVAL_MS
  )
}

export async function renewAuth(auth: AuthInfo, options: ApiRequestOptions = {}): Promise<AuthInfo> {
  if (!canRenewAuth(auth)) throw new Error('此账号不支持自动续期，请重新登录 CodeBuddy CLI')
  const now = options.now ?? Date.now
  if (auth.refreshExpiresAt !== undefined && auth.refreshExpiresAt <= now()) {
    throw new Error('刷新凭证已过期，请重新登录并保存账号')
  }
  const response = await (options.fetchImpl ?? fetch)(`https://${DEFAULT_DOMAIN}/v2/plugin/auth/token/refresh`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${auth.accessToken}`,
      'X-Domain': auth.domain,
      'X-User-Id': auth.accountId!.split(':')[1],
      'X-Refresh-Token': auth.refreshToken!,
      'X-Auth-Refresh-Source': 'plugin'
    },
    body: '{}'
  })
  if (response.status === 401 || response.status === 403) {
    throw new Error('刷新凭证已失效，请重新登录并保存账号')
  }
  if (!response.ok) throw new Error(`凭证续期失败 (HTTP ${response.status})`)
  let body: Record<string, unknown> | null
  try { body = asObject(await response.json()) }
  catch { throw new Error('凭证续期接口返回了无效 JSON') }
  const next = asObject(body?.data)
  if (body?.code !== 0 || !next || typeof next.accessToken !== 'string' || !next.accessToken ||
    typeof next.refreshToken !== 'string' || !next.refreshToken || (next.domain && next.domain !== auth.domain)) {
    throw new Error('凭证续期接口返回异常')
  }
  const refreshedAt = now()
  const expiry = toFiniteNumber(next.expiresAt) || refreshedAt + toFiniteNumber(next.expiresIn) * 1000
  const refreshExpiry = toFiniteNumber(next.refreshExpiresAt) || refreshedAt + toFiniteNumber(next.refreshExpiresIn) * 1000
  if (expiry <= refreshedAt || refreshExpiry <= refreshedAt) throw new Error('凭证续期返回的有效期异常')
  return parseAuthSession({
    ...auth.session,
    auth: {
      ...asObject(auth.session?.auth), ...next, domain: auth.domain,
      expiresAt: expiry, refreshExpiresAt: refreshExpiry, lastRefreshTime: refreshedAt
    }
  }, auth.sourcePath)
}

export interface FetchBalanceResult {
  credits: number
  formatted: string
}

export interface CheckinStatusResult {
  active: boolean
  todayCheckedIn: boolean
  dailyCredit: number
  todayCredit: number
  streakDays: number
  cumulativeDays: number
  themeName: string | null
}

export interface DailyCheckinResult {
  status: 'checked_in' | 'already_checked_in'
  credit: number
  streakDays: number
  message: string
}

export interface ApiRequestOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
  platform?: NodeJS.Platform
  now?: () => number
}

export type FetchBalanceOptions = ApiRequestOptions

export function buildUserAgent(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddy/1.0.0 Chrome/120 Electron/30 Safari/537.36'
  }
  if (platform === 'darwin') {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddy/1.0.0 Chrome/120 Electron/30 Safari/537.36'
  }
  return 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) WorkBuddy/1.0.0 Chrome/120 Electron/30 Safari/537.36'
}

interface JsonPostResponse {
  status: number
  ok: boolean
  body: Record<string, unknown> | null
}

async function postJson(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  endpointPath: string,
  options: ApiRequestOptions = {}
): Promise<JsonPostResponse> {
  const origin = `https://${sanitizeDomain(auth.domain)}`
  const url = `${origin}${endpointPath}`
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const platform = options.platform ?? process.platform

  const controller = new AbortController()
  let timedOut = false

  const onExternalAbort = () => {
    controller.abort()
  }

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort()
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Accept-Language': 'zh',
        'User-Agent': buildUserAgent(platform),
        Origin: origin,
        Referer: `${origin}/`
      },
      body: '{}',
      signal: controller.signal
    })

    if (response.status === 401 || response.status === 403) {
      throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
    }

    let parsed: Record<string, unknown> | null = null
    try {
      const raw = await response.json()
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>
      }
    } catch {
      parsed = null
    }

    return {
      status: response.status,
      ok: response.ok,
      body: parsed
    }
  } catch (err) {
    if (timedOut) {
      throw new Error(`请求接口超时 (${Math.round(timeoutMs / 1000)}s)`)
    }
    if (err instanceof Error) {
      throw err
    }
    throw new Error(String(err))
  } finally {
    clearTimeout(timer)
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort)
    }
  }
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const num = Number(value)
    if (Number.isFinite(num)) {
      return num
    }
  }
  return fallback
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function fetchCreditBalance(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: FetchBalanceOptions = {}
): Promise<FetchBalanceResult> {
  const now = options.now ?? Date.now
  const res = await postJson(auth, BILLING_PATH, options)

  if (!res.ok) {
    throw new Error(`计费接口返回 HTTP ${res.status}`)
  }
  if (!res.body) {
    throw new Error('计费接口返回了无法解析的 JSON')
  }

  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`计费接口错误 code=${String(res.body.code)}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  const rawCredits = data?.TotalCredits
  const credits =
    typeof rawCredits === 'number'
      ? rawCredits
      : typeof rawCredits === 'string' && rawCredits.trim().length > 0
        ? Number(rawCredits)
        : Number.NaN

  if (!Number.isFinite(credits)) {
    throw new Error('计费接口未返回有效的 TotalCredits 数值')
  }

  return {
    credits,
    formatted: formatCredit(credits)
  }
}

export async function fetchCheckinStatus(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<CheckinStatusResult> {
  const now = options.now ?? Date.now
  const res = await postJson(auth, CHECKIN_STATUS_PATH, options)

  if (!res.ok) {
    throw new Error(`签到状态接口返回 HTTP ${res.status}`)
  }
  if (!res.body) {
    throw new Error('签到状态接口返回了无法解析的 JSON')
  }
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`签到状态接口错误 code=${String(res.body.code)}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  if (!data) {
    throw new Error('签到状态接口缺少 data 字段')
  }

  const themeName =
    typeof data.theme_name === 'string' && data.theme_name.trim().length > 0
      ? data.theme_name.trim()
      : null

  return {
    active: Boolean(data.active),
    todayCheckedIn: Boolean(data.today_checked_in),
    dailyCredit: toFiniteNumber(data.daily_credit, 0),
    todayCredit: toFiniteNumber(data.today_credit, 0),
    streakDays: Math.max(0, Math.round(toFiniteNumber(data.streak_days, 0))),
    cumulativeDays: Math.max(0, Math.round(toFiniteNumber(data.cumulative_days, 0))),
    themeName
  }
}

export async function submitDailyCheckin(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<DailyCheckinResult> {
  const now = options.now ?? Date.now
  const res = await postJson(auth, DAILY_CHECKIN_PATH, options)

  // Already checked in returns HTTP 400 with JSON code === 10001
  if (res.body && res.body.code === ALREADY_CHECKED_IN_CODE) {
    const msg =
      typeof res.body.msg === 'string' && res.body.msg.trim().length > 0
        ? res.body.msg.trim()
        : '今天已签到，请明天再来'
    return {
      status: 'already_checked_in',
      credit: 0,
      streakDays: 0,
      message: msg
    }
  }

  if (!res.ok) {
    const serverMsg =
      typeof res.body?.msg === 'string' && res.body.msg.trim().length > 0
        ? ` (${res.body.msg.trim()})`
        : ''
    throw new Error(`签到接口返回 HTTP ${res.status}${serverMsg}`)
  }
  if (!res.body) {
    throw new Error('签到接口返回了无法解析的 JSON')
  }

  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    const serverMsg =
      typeof res.body.msg === 'string' && res.body.msg.trim().length > 0
        ? ` ${res.body.msg.trim()}`
        : ''
    throw new Error(`签到接口错误 code=${String(res.body.code)}${serverMsg}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  const credit = toFiniteNumber(data?.credit ?? data?.today_credit ?? data?.daily_credit, 0)
  const streakDays = Math.max(0, Math.round(toFiniteNumber(data?.streak_days, 0)))

  const parts: string[] = []
  if (credit > 0) {
    parts.push(`+${formatCredit(credit)} 积分`)
  }
  if (streakDays > 0) {
    parts.push(`连续 ${streakDays} 天`)
  }
  const detail = parts.length > 0 ? `：${parts.join('，')}` : ''

  return {
    status: 'checked_in',
    credit,
    streakDays,
    message: `签到成功${detail}`
  }
}
