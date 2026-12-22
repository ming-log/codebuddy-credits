import { DEFAULT_DOMAIN, parseAuthSession, sanitizeDomain, type AuthInfo } from './auth.ts'
import { formatCredit, getBeijingDateString } from './config.ts'
import { request as httpsRequest } from 'node:https'
import {
  FREE_PACKAGE_CODES,
  PAID_PACKAGE_CODES,
  parseCreditPackageResponse,
  summarizeCreditPackages,
  type CreditPackage
} from './packages.ts'

const BILLING_PATH = '/billing/meter/get-user-resource-summary'
const PAID_PACKAGES_PATH = '/billing/meter/get-user-resource-paid-packages'
const FREE_PACKAGES_PATH = '/billing/meter/get-user-resource-free-packages'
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
  const response = await postRaw(
    `https://${DEFAULT_DOMAIN}/v2/plugin/auth/token/refresh`,
    {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${auth.accessToken}`,
      'X-Domain': auth.domain,
      'X-User-Id': auth.accountId!.split(':')[1],
      'X-Refresh-Token': auth.refreshToken!,
      'X-Auth-Refresh-Source': 'plugin'
    },
    '{}',
    options
  )
  if (response.status === 401 || response.status === 403) {
    throw new Error('刷新凭证已失效，请重新登录并保存账号')
  }
  if (!response.ok) throw new Error(`凭证续期失败 (HTTP ${response.status})`)
  const body = response.body
  if (!body) throw new Error('凭证续期接口返回了无效 JSON')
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
  packages?: CreditPackage[]
  packagesError?: string
}

export interface CreditPackagesResult {
  packages: CreditPackage[]
  errors: string[]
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

export interface FetchBalanceOptions extends ApiRequestOptions {
  includePackages?: boolean
}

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
  options: ApiRequestOptions = {},
  body = '{}'
): Promise<JsonPostResponse> {
  const origin = `https://${sanitizeDomain(auth.domain)}`
  const url = `${origin}${endpointPath}`
  const platform = options.platform ?? process.platform
  const response = await postRaw(url, {
    Authorization: `Bearer ${auth.accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'Accept-Language': 'zh',
    'User-Agent': buildUserAgent(platform),
    Origin: origin,
    Referer: `${origin}/`
  }, body, options)
  if (response.status === 401 || response.status === 403) {
    throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
  }
  return response
}

function parseJsonBody(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  try {
    return asObject(JSON.parse(raw))
  } catch {
    return null
  }
}

async function fetchPost(
  url: string,
  headers: Record<string, string>,
  body: string,
  fetchImpl: typeof fetch,
  options: ApiRequestOptions,
  timeoutMs: number
): Promise<JsonPostResponse> {
  const controller = new AbortController()
  let timedOut = false
  const onExternalAbort = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body,
      signal: controller.signal
    })
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asObject(await response.json())
    } catch {
      parsed = null
    }
    return { status: response.status, ok: response.ok, body: parsed }
  } catch (err) {
    if (timedOut) throw new Error(`请求接口超时 (${Math.round(timeoutMs / 1000)}s)`)
    if (err instanceof Error) throw err
    throw new Error(String(err))
  } finally {
    clearTimeout(timer)
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort)
  }
}

function httpsPost(
  url: string,
  headers: Record<string, string>,
  body: string,
  options: ApiRequestOptions,
  timeoutMs: number
): Promise<JsonPostResponse> {
  return new Promise((resolve, reject) => {
    let settled = false
    let req: ReturnType<typeof httpsRequest> | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer)
      if (options.signal) options.signal.removeEventListener('abort', onAbort)
    }
    const finish = (action: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      action()
    }
    const timeoutError = () => new Error(`请求接口超时 (${Math.round(timeoutMs / 1000)}s)`)
    const cancel = (error: Error) => {
      const active = req
      finish(() => {
        active?.destroy()
        reject(error)
      })
    }
    const onAbort = () => cancel(new Error('请求已取消'))
    if (options.signal?.aborted) {
      reject(new Error('请求已取消'))
      return
    }
    if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => cancel(timeoutError()), timeoutMs)
    try {
      req = httpsRequest(url, {
        method: 'POST',
        headers: { ...headers, Connection: 'close' },
        timeout: timeoutMs
      }, response => {
        const status = response.statusCode ?? 0
        let raw = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { raw += chunk })
        response.on('end', () => {
          finish(() => resolve({ status, ok: status >= 200 && status < 300, body: parseJsonBody(raw) }))
        })
        response.on('error', error => finish(() => reject(error)))
      })
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))))
      return
    }
    req.on('timeout', () => cancel(timeoutError()))
    req.on('error', error => finish(() => reject(error)))
    req.end(body)
  })
}

function postRaw(
  url: string,
  headers: Record<string, string>,
  body: string,
  options: ApiRequestOptions
): Promise<JsonPostResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return options.fetchImpl
    ? fetchPost(url, headers, body, options.fetchImpl, options, timeoutMs)
    : httpsPost(url, headers, body, options, timeoutMs)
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

export async function fetchCreditPackages(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<CreditPackagesResult> {
  const now = options.now ?? Date.now
  const date = getBeijingDateString(now())
  const paidBody = JSON.stringify({
    PageNumber: 1,
    PageSize: 100,
    PackageCodes: PAID_PACKAGE_CODES,
    Status: [0, 3],
    NeedRenewInfo: true,
    IsDisplayTotalInfo: true
  })
  const freeBody = JSON.stringify({
    PageNumber: 1,
    PageSize: 100,
    PackageCodes: FREE_PACKAGE_CODES,
    Status: [0, 3],
    SlicePeriodStartTime: `${date} 00:00:00`,
    SlicePeriodEndTime: `${date} 23:59:59`,
    IsDisplayTotalInfo: true
  })
  const endpoints = [
    { path: PAID_PACKAGES_PATH, kind: 'paid' as const, body: paidBody },
    { path: FREE_PACKAGES_PATH, kind: 'free' as const, body: freeBody }
  ]
  const settled = await Promise.allSettled(endpoints.map(async endpoint => {
    const res = await postJson(auth, endpoint.path, options, endpoint.body)
    if (!res.ok) throw new Error(`套餐接口返回 HTTP ${res.status}`)
    if (!res.body) throw new Error('套餐接口返回了无法解析的 JSON')
    if (res.body.code !== 0) throw new Error(`套餐接口错误 code=${String(res.body.code)}`)
    return parseCreditPackageResponse(res.body, endpoint.kind, now())
  }))
  const packages: CreditPackage[] = []
  const errors: string[] = []
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') packages.push(...outcome.value)
    else errors.push(outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason))
  }
  if (errors.length === settled.length) throw new Error(errors.join('；'))
  return {
    packages: summarizeCreditPackages(packages, now()).packages,
    errors
  }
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

  let packages: CreditPackage[] | undefined
  let packagesError: string | undefined
  if (options.includePackages) {
    try {
      const details = await fetchCreditPackages(auth, options)
      packages = details.packages
      if (details.errors.length > 0) packagesError = details.errors.join('；').slice(0, 240)
    } catch (error) {
      packagesError = (error instanceof Error ? error.message : String(error)).slice(0, 240)
    }
  }

  return {
    credits,
    formatted: formatCredit(credits),
    ...(packages ? { packages } : {}),
    ...(packagesError ? { packagesError } : {})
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
