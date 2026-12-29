import { DEFAULT_DOMAIN, parseAuthSession, sanitizeDomain, type AuthInfo } from './auth.ts'
import { formatCredit, getBeijingDateString } from './config.ts'
import { randomUUID } from 'node:crypto'
import { request as httpsRequest } from 'node:https'
import {
  FREE_PACKAGE_CODES,
  PAID_PACKAGE_CODES,
  parseCreditPackageResponse,
  parseTimestamp,
  resolvePlanInfo,
  summarizeCreditPackages,
  type CreditPackage,
  type PlanInfo
} from './packages.ts'
import type {
  AccountInvite,
  ActivityCalendar,
  ActivityCalendarCell,
  ActivityCalendarToday,
  ActivityLottery,
  ActivityLotteryDraw,
  ActivityLotteryDrawResult,
  ActivityLotteryDrawStatus,
  ActivityRedeemResult,
  ActivityRedeemTier,
  ActivityRedeemTierKey,
  ActivityRedeemTierStatus,
  ActivityRedemptionStatus,
  CodeBuddyLoginStart,
  CreditUsagePage,
  CreditUsageRecord,
  InviteRecord,
  InviteRecords,
  TravelBuddy,
  TravelLetter,
  TravelLocation,
  TravelStatus
} from './protocol.ts'

const BILLING_PATH = '/billing/meter/get-user-resource-summary'
const PAID_PACKAGES_PATH = '/billing/meter/get-user-resource-paid-packages'
const FREE_PACKAGES_PATH = '/billing/meter/get-user-resource-free-packages'
const CHECKIN_STATUS_PATH = '/v2/billing/meter/checkin-activity-status'
const DAILY_CHECKIN_PATH = '/v2/billing/meter/daily-checkin'
const INVITE_CODE_PATH = '/activity/workbuddy/invitation/v2/my-code'
const INVITE_RECORDS_PATH = '/activity/workbuddy/invitation/v2/invite-records'
const ACTIVITY_STATUS_PATH = '/activity/growth/heatmap'
const ACTIVITY_STREAK_PATH = '/activity/growth/streak'
const ACTIVITY_REDEEM_PATH = '/activity/growth/redeem'
const ACTIVITY_MAKEUP_PATH = '/activity/growth/makeup-cards/use'
const ACTIVITY_LOTTERY_SUMMARY_PATH = '/activity/growth/lottery/summary'
const ACTIVITY_LOTTERY_DRAWS_PATH = '/activity/growth/lottery/draws'
const ACTIVITY_LOTTERY_REWARDS_PATH = '/activity/growth/lottery/rewards'
const ACTIVITY_LOTTERY_DRAW_PATH = '/activity/growth/lottery/draw'
const CREDIT_USAGE_PATH = '/billing/meter/get-user-request-usage'
const CREDIT_USAGE_DAYS = 30
const LOTTERY_PAGE_SIZE = 5
const BUDDY_INFO_PATH = '/activity/growth/buddy/info'
const TRAVEL_STATUS_PATH = '/activity/growth/buddy/travel/status'
const TRAVEL_CONFIG_PATH = '/activity/growth/buddy/travel/config'
const TRAVEL_DEPART_PATH = '/activity/growth/buddy/travel/depart'
const TRAVEL_CLAIM_PATH = '/activity/growth/buddy/travel/claim'
const CODEBUDDY_LOGIN_ORIGIN = 'https://www.codebuddy.cn'
const CODEBUDDY_LOGIN_PREFIX = '/v2/plugin'
const CODEBUDDY_LOGIN_PLATFORM = 'CLI'
const CODEBUDDY_LOGIN_WAIT_MS = 20_000
const CODEBUDDY_LOGIN_POLL_MS = 1_000
const CODEBUDDY_LOGIN_REQUEST_TIMEOUT_MS = 8_000
const CODEBUDDY_LOGIN_ACCOUNT_RETRIES = 5
export const INVITE_LINK_BASE_URL = 'https://www.workbuddy.cn/events/invite'
export const ALREADY_CHECKED_IN_CODE = 10001
export const CODEBUDDY_LOGIN_PENDING_CODE = 11217
export const CODEBUDDY_LOGIN_ACCOUNT_PENDING_CODE = 12151
export const DEFAULT_TIMEOUT_MS = 8000
export class AuthRejectedError extends Error {}
export class SessionRevokedError extends AuthRejectedError {}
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
      'User-Agent': buildUserAgent(options.platform ?? process.platform),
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
    const rawMsg = typeof response.body?.msg === 'string' ? response.body.msg : ''
    const isRevoked =
      response.body?.code === 12153 ||
      /revoked/i.test(rawMsg) ||
      /session has been revoked/i.test(response.wwwAuthenticate ?? '')
    if (isRevoked) {
      throw new SessionRevokedError('会话已被服务端吊销，请重新登录并保存账号（避免多进程/多端同时刷新同一账号）')
    }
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

export interface CodeBuddyLoginWaitOptions extends ApiRequestOptions {
  waitTimeoutMs?: number
  pollIntervalMs?: number
}

export type CodeBuddyLoginWaitResult =
  | { status: 'pending' }
  | { status: 'success'; auth: AuthInfo }

function loginHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Accept: 'application/json',
    'Accept-Language': 'zh',
    'User-Agent': 'CodeBuddy-CLI/1.0.0',
    Origin: CODEBUDDY_LOGIN_ORIGIN,
    Referer: `${CODEBUDDY_LOGIN_ORIGIN}/`,
    'X-No-Authorization': 'true',
    'X-No-User-Id': 'true',
    'X-No-Enterprise-Id': 'true',
    'X-No-Department-Info': 'true',
    'X-No-Tenant-Id': 'true',
    ...extra
  }
}

function loginCode(body: Record<string, unknown> | null): number | null {
  const raw = body?.code
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function loginError(body: Record<string, unknown> | null, fallback: string): Error {
  const code = loginCode(body)
  const message = typeof body?.msg === 'string'
    ? body.msg.trim()
    : typeof body?.message === 'string'
      ? body.message.trim()
      : ''
  const detail = [code !== null ? `code=${code}` : '', message].filter(Boolean).join('，')
  return new Error(detail ? `${fallback}（${detail}）` : fallback)
}

function validateLoginAuthUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('登录接口返回了无效的登录地址')
  }
  if (url.protocol !== 'https:' || !(url.hostname === 'codebuddy.cn' || url.hostname.endsWith('.codebuddy.cn'))) {
    throw new Error('登录地址域名不受支持')
  }
  return url.toString()
}

function normalizeLoginDomain(raw: unknown): string {
  const domain = sanitizeDomain(raw == null || raw === '' ? DEFAULT_DOMAIN : raw)
  if (domain !== DEFAULT_DOMAIN && domain !== 'codebuddy.cn') {
    throw new Error('登录返回了不支持的账号域名')
  }
  return DEFAULT_DOMAIN
}

function buildLoginAuth(
  token: Record<string, unknown>,
  account: Record<string, unknown>,
  options: ApiRequestOptions
): AuthInfo {
  const now = options.now ?? Date.now
  const issuedAt = now()
  const domain = normalizeLoginDomain(token.domain)
  const expiresIn = toFiniteNumber(token.expiresIn)
  const refreshExpiresIn = toFiniteNumber(token.refreshExpiresIn)
  const expiresAt = toFiniteNumber(token.expiresAt) || (expiresIn > 0 ? issuedAt + expiresIn * 1000 : 0)
  const refreshExpiresAt = toFiniteNumber(token.refreshExpiresAt) || (refreshExpiresIn > 0 ? issuedAt + refreshExpiresIn * 1000 : 0)
  const auth = {
    ...token,
    domain,
    lastRefreshTime: issuedAt,
    ...(expiresAt > 0 ? { expiresAt } : {}),
    ...(refreshExpiresAt > 0 ? { refreshExpiresAt } : {})
  }
  const parsed = parseAuthSession({
    auth,
    account,
    accounts: [account],
    allAccounts: [account]
  }, '插件登录')
  if (parsed.domain !== DEFAULT_DOMAIN || !parsed.accountId) {
    throw new Error('登录返回的账号凭证无效')
  }
  return parsed
}

async function loginRequest(
  method: HttpMethod,
  endpointPath: string,
  headers: Record<string, string>,
  body: string | undefined,
  options: ApiRequestOptions
): Promise<JsonResponse> {
  return requestRaw(method, `${CODEBUDDY_LOGIN_ORIGIN}${CODEBUDDY_LOGIN_PREFIX}${endpointPath}`, headers, body, {
    ...options,
    timeoutMs: options.timeoutMs ?? CODEBUDDY_LOGIN_REQUEST_TIMEOUT_MS
  })
}

function waitForLoginPoll(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('登录已取消'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal?.aborted) {
      clearTimeout(timer)
      reject(new Error('登录已取消'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function startCodeBuddyLogin(options: ApiRequestOptions = {}): Promise<CodeBuddyLoginStart> {
  const response = await loginRequest(
    'POST',
    `/auth/state?platform=${CODEBUDDY_LOGIN_PLATFORM}`,
    { ...loginHeaders(), 'Content-Type': 'application/json' },
    '{}',
    options
  )
  if (!response.ok) throw new Error(`创建登录会话失败 (HTTP ${response.status})`)
  if (!response.body) throw new Error('登录接口返回了无法解析的 JSON')
  if (loginCode(response.body) !== 0) throw loginError(response.body, '创建登录会话失败')
  const data = asObject(response.body.data)
  const state = typeof data?.state === 'string' ? data.state.trim() : ''
  const authUrl = typeof data?.authUrl === 'string' ? data.authUrl.trim() : ''
  if (!state || !authUrl) throw new Error('登录接口返回的登录信息不完整')
  return { state, authUrl: validateLoginAuthUrl(authUrl) }
}

export async function waitForCodeBuddyLogin(
  state: string,
  options: CodeBuddyLoginWaitOptions = {}
): Promise<CodeBuddyLoginWaitResult> {
  const sessionState = state.trim()
  if (!sessionState || sessionState.length > 256) throw new Error('登录会话无效')
  const deadline = Date.now() + Math.max(0, options.waitTimeoutMs ?? CODEBUDDY_LOGIN_WAIT_MS)
  const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? CODEBUDDY_LOGIN_POLL_MS)
  let token: Record<string, unknown> | null = null
  let accountFailures = 0

  while (true) {
    if (options.signal?.aborted) throw new Error('登录已取消')
    if (!token) {
      const response = await loginRequest(
        'GET',
        `/auth/token?state=${encodeURIComponent(sessionState)}`,
        loginHeaders(),
        undefined,
        options
      )
      if (response.status === 401 || response.status === 403) throw new Error('登录会话已过期，请重新登录')
      if (!response.ok) throw new Error(`登录接口返回 HTTP ${response.status}`)
      if (!response.body) throw new Error('登录接口返回了无法解析的 JSON')
      const code = loginCode(response.body)
      if (code !== CODEBUDDY_LOGIN_PENDING_CODE) {
        const data = asObject(response.body.data)
        const accessToken = typeof data?.accessToken === 'string' ? data.accessToken.trim() : ''
        if (code === 0 && data && accessToken) token = data
        else throw loginError(response.body, '获取登录凭证失败')
      }
    } else {
      const domain = normalizeLoginDomain(token.domain)
      const response = await loginRequest(
        'GET',
        '/account',
        loginHeaders({
          Authorization: `Bearer ${String(token.accessToken)}`,
          'X-Domain': domain
        }),
        undefined,
        options
      )
      if (response.status === 401 || response.status === 403) {
        accountFailures++
        if (accountFailures > CODEBUDDY_LOGIN_ACCOUNT_RETRIES) throw new Error('登录成功但获取账号信息失败，请重试')
      } else if (!response.ok) {
        throw new Error(`账号信息接口返回 HTTP ${response.status}`)
      } else if (!response.body) {
        throw new Error('账号信息接口返回了无法解析的 JSON')
      } else {
        const code = loginCode(response.body)
        if (code !== CODEBUDDY_LOGIN_ACCOUNT_PENDING_CODE) {
          const account = asObject(response.body.data)
          const uid = typeof account?.uid === 'string' ? account.uid.trim() : ''
          if (code === 0 && account && uid) {
            return { status: 'success', auth: buildLoginAuth(token, account, options) }
          }
          throw loginError(response.body, '获取账号信息失败')
        }
      }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await waitForLoginPoll(Math.min(pollIntervalMs, remaining), options.signal)
  }
  return { status: 'pending' }
}

export interface FetchBalanceResult {
  credits: number
  formatted: string
  plan?: PlanInfo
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

export type ActivityStatusResult = ActivityCalendarToday

export interface TravelConfigResult {
  locations: TravelLocation[]
}

export interface TravelClaimResult {
  status: TravelStatus | null
  rewardType: 'credit' | 'energy' | null
  rewardAmount: number
  letter: TravelLetter | null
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

interface JsonResponse {
  status: number
  ok: boolean
  body: Record<string, unknown> | null
  wwwAuthenticate?: string | null
}

type HttpMethod = 'GET' | 'POST'

async function requestJson(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  method: HttpMethod,
  endpointPath: string,
  options: ApiRequestOptions = {},
  body?: string,
  allowForbidden = false,
  extraHeaders: Record<string, string> = {}
): Promise<JsonResponse> {
  const origin = `https://${sanitizeDomain(auth.domain)}`
  const url = `${origin}${endpointPath}`
  const platform = options.platform ?? process.platform
  const response = await requestRaw(method, url, {
    Authorization: `Bearer ${auth.accessToken}`,
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    Accept: 'application/json',
    'Accept-Language': 'zh',
    'User-Agent': buildUserAgent(platform),
    Origin: origin,
    Referer: `${origin}/`,
    ...extraHeaders
  }, body, options)
  if (response.status === 401 || (response.status === 403 && !allowForbidden)) {
    if (/session has been revoked/i.test(response.wwwAuthenticate ?? '')) {
      throw new SessionRevokedError('会话已被服务端吊销，请重新登录 CodeBuddy（避免多进程/多端同时刷新同一账号）')
    }
    throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
  }
  return response
}

function postJson(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  endpointPath: string,
  options: ApiRequestOptions = {},
  body = '{}',
  allowForbidden = false,
  extraHeaders: Record<string, string> = {}
): Promise<JsonResponse> {
  return requestJson(auth, 'POST', endpointPath, options, body, allowForbidden, extraHeaders)
}

function getJson(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  endpointPath: string,
  options: ApiRequestOptions = {}
): Promise<JsonResponse> {
  return requestJson(auth, 'GET', endpointPath, options)
}

function parseJsonBody(raw: string): Record<string, unknown> | null {
  if (!raw) return null
  try {
    return asObject(JSON.parse(raw))
  } catch {
    return null
  }
}

async function fetchRequest(
  method: HttpMethod,
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
  fetchImpl: typeof fetch,
  options: ApiRequestOptions,
  timeoutMs: number
): Promise<JsonResponse> {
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
      method,
      redirect: 'error',
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: controller.signal
    })
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asObject(await response.json())
    } catch {
      parsed = null
    }
    return {
      status: response.status,
      ok: response.ok,
      body: parsed,
      wwwAuthenticate: response.headers?.get?.('www-authenticate') ?? null
    }
  } catch (err) {
    if (timedOut) throw new Error(`请求接口超时 (${Math.round(timeoutMs / 1000)}s)`)
    if (err instanceof Error) throw err
    throw new Error(String(err))
  } finally {
    clearTimeout(timer)
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort)
  }
}

function httpsRequestRaw(
  method: HttpMethod,
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
  options: ApiRequestOptions,
  timeoutMs: number
): Promise<JsonResponse> {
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
        method,
        headers: { ...headers, Connection: 'close' },
        timeout: timeoutMs
      }, response => {
        const status = response.statusCode ?? 0
        let raw = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { raw += chunk })
        response.on('end', () => {
          const rawAuth = response.headers['www-authenticate']
          const wwwAuthenticate = Array.isArray(rawAuth) ? rawAuth.join(', ') : (rawAuth ?? null)
          finish(() => resolve({ status, ok: status >= 200 && status < 300, body: parseJsonBody(raw), wwwAuthenticate }))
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

function requestRaw(
  method: HttpMethod,
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
  options: ApiRequestOptions
): Promise<JsonResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return options.fetchImpl
    ? fetchRequest(method, url, headers, body, options.fetchImpl, options, timeoutMs)
    : httpsRequestRaw(method, url, headers, body, options, timeoutMs)
}

function postRaw(
  url: string,
  headers: Record<string, string>,
  body: string,
  options: ApiRequestOptions
): Promise<JsonResponse> {
  return requestRaw('POST', url, headers, body, options)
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

  const plan = resolvePlanInfo(
    data?.SubscriptionPackageName,
    data?.SubscriptionPackageCode,
    packages,
    data?.IsPaidUser
  )

  return {
    credits,
    formatted: formatCredit(credits),
    ...(plan ? { plan } : {}),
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

export async function fetchInviteInfo(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<AccountInvite> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, INVITE_CODE_PATH, options)

  if (!res.ok) {
    throw new Error(`邀请链接接口返回 HTTP ${res.status}`)
  }
  if (!res.body) {
    throw new Error('邀请链接接口返回了无法解析的 JSON')
  }
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`邀请链接接口错误 code=${String(res.body.code)}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  const inviteCode = typeof data?.invite_code === 'string' ? data.invite_code.trim() : ''
  if (!inviteCode) throw new Error('邀请链接接口未返回邀请码')

  const rawExpiresAt = typeof data?.expires_at === 'string' ? data.expires_at.trim() : ''
  const expiresAt = rawExpiresAt && rawExpiresAt.toLowerCase() !== 'never' ? rawExpiresAt : null

  return {
    inviteCode,
    inviteUrl: `${INVITE_LINK_BASE_URL}?inviteCode=${encodeURIComponent(inviteCode)}`,
    expiresAt
  }
}

function parseInviteRegisteredAt(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function inviteRegisteredMs(value: string | null): number {
  if (!value) return 0
  const normalized = value.includes('T') ? value : value.replace(' ', 'T')
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : 0
}

export async function fetchInviteRecords(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<InviteRecords> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, INVITE_RECORDS_PATH, options)
  if (!res.ok) throw new Error(`邀请记录接口返回 HTTP ${res.status}`)
  if (!res.body) throw new Error('邀请记录接口返回了无法解析的 JSON')
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`邀请记录接口错误 code=${String(res.body.code)}${expiredHint}`)
  }
  const data = asObject(res.body.data)
  const friends: InviteRecord[] = []
  if (Array.isArray(data?.friends)) {
    for (const item of data.friends) {
      const friend = asObject(item)
      if (!friend) continue
      const creditsTags: number[] = []
      if (Array.isArray(friend.credits_tags)) {
        for (const tag of friend.credits_tags) {
          const num = toFiniteNumber(tag, Number.NaN)
          if (Number.isFinite(num)) creditsTags.push(num)
        }
      }
      friends.push({
        userId: trimmedString(friend.user_id) ?? '',
        userName: trimmedString(friend.user_name) ?? '',
        email: trimmedString(friend.email) ?? '',
        registeredAt: parseInviteRegisteredAt(friend.registered_at),
        activated: friend.activated === true,
        creditsTags,
        grantedCredits: Math.max(0, toFiniteNumber(friend.granted_credits, 0)),
        rewardDisplay: trimmedString(friend.reward_display) ?? '',
        note: trimmedString(friend.note) ?? ''
      })
    }
  }
  friends.sort((left, right) => inviteRegisteredMs(right.registeredAt) - inviteRegisteredMs(left.registeredAt))
  return {
    friends,
    totalInvited: Math.max(0, Math.round(toFiniteNumber(data?.total_invited, 0))),
    totalUsed: Math.max(0, Math.round(toFiniteNumber(data?.total_used, 0))),
    totalCredits: Math.max(0, toFiniteNumber(data?.total_credits, 0))
  }
}

const ACTIVITY_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

interface ActivityHeatmapData {
  cells: ActivityCalendarCell[]
  today: ActivityStatusResult
  range: ActivityCalendar['range']
  updatedAt: string | null
}

export interface ActivityStreakData {
  streak: ActivityCalendar['streak']
  makeupCards: ActivityCalendar['makeupCards']
  redemption: ActivityRedemptionStatus
  launchDate: string | null
  timezone: string | null
}

const ACTIVITY_REDEEM_TIER_ORDER: ActivityRedeemTierKey[] = ['7d', '14d', '28d']

const ACTIVITY_REDEEM_TIER_DEFAULTS: Record<ActivityRedeemTierKey, {
  name: string
  days: number
  credit: number
  energy: number
  cards: number
  chances: number
}> = {
  '7d': { name: '入门档', days: 7, credit: 0, energy: 2, cards: 1, chances: 1 },
  '14d': { name: '进阶档', days: 14, credit: 50, energy: 3, cards: 1, chances: 1 },
  '28d': { name: '巅峰档', days: 28, credit: 150, energy: 5, cards: 1, chances: 1 }
}

function parseRedeemTierStatus(value: unknown): ActivityRedeemTierStatus {
  const normalized = trimmedString(value)?.toLowerCase()
  if (normalized === 'available' || normalized === 'claimed' || normalized === 'locked') {
    return normalized
  }
  return 'locked'
}

function parseRedemptionStatus(raw: unknown): ActivityRedemptionStatus {
  const source = asObject(raw)
  const rawTierMap = new Map<ActivityRedeemTierKey, Record<string, unknown>>()
  if (Array.isArray(source?.tiers)) {
    for (const item of source.tiers) {
      const entry = asObject(item)
      const tier = trimmedString(entry?.tier) as ActivityRedeemTierKey | null
      if (entry && tier && ACTIVITY_REDEEM_TIER_ORDER.includes(tier)) {
        rawTierMap.set(tier, entry)
      }
    }
  }
  let countSum = 0
  let claimedCount = 0
  const tiers: ActivityRedeemTier[] = ACTIVITY_REDEEM_TIER_ORDER.map(tier => {
    const fallback = ACTIVITY_REDEEM_TIER_DEFAULTS[tier]
    const rawTier = rawTierMap.get(tier)
    const status = parseRedeemTierStatus(source?.[`tier_${tier}_status`])
    const count = Math.max(0, Math.round(toFiniteNumber(source?.[`tier_${tier}_count`], 0)))
    countSum += count
    if (status === 'claimed') claimedCount += 1
    return {
      tier,
      name: fallback.name,
      days: Math.max(1, Math.round(toFiniteNumber(rawTier?.days, fallback.days))),
      credit: Math.max(0, toFiniteNumber(rawTier?.credit, fallback.credit)),
      energy: Math.max(0, Math.round(toFiniteNumber(rawTier?.energy, fallback.energy))),
      cards: Math.max(0, Math.round(toFiniteNumber(rawTier?.cards, fallback.cards))),
      chances: Math.max(0, Math.round(toFiniteNumber(rawTier?.chances, fallback.chances))),
      status,
      count
    }
  })
  return {
    tiers,
    monthRedeemedCount: Math.max(countSum, claimedCount),
    remainingDays: Math.max(0, Math.round(toFiniteNumber(source?.remaining_days, 0)))
  }
}

function parseActivityDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return ACTIVITY_DATE_PATTERN.test(trimmed) ? trimmed : null
}

function parseActivityToday(raw: unknown, nowMs: number): ActivityStatusResult | null {
  const today = asObject(raw)
  if (!today) return null
  const date = parseActivityDate(today.date) ?? getBeijingDateString(nowMs)
  const score = Math.max(0, toFiniteNumber(today.score, 0))
  const statusText =
    typeof today.status_text === 'string' && today.status_text.trim().length > 0
      ? today.status_text.trim()
      : null
  return {
    date,
    active: today.is_active === true || score > 0,
    score,
    statusText
  }
}

async function fetchActivityHeatmap(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<ActivityHeatmapData> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, ACTIVITY_STATUS_PATH, options)

  if (!res.ok) {
    throw new Error(`活跃状态接口返回 HTTP ${res.status}`)
  }
  if (!res.body) {
    throw new Error('活跃状态接口返回了无法解析的 JSON')
  }
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`活跃状态接口错误 code=${String(res.body.code)}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  const today = parseActivityToday(data?.today, now())
  if (!today) {
    throw new Error('活跃状态接口缺少 today 字段')
  }

  const cells: ActivityCalendarCell[] = []
  if (Array.isArray(data?.cells)) {
    for (const item of data.cells) {
      const cell = asObject(item)
      const date = parseActivityDate(cell?.date)
      if (!cell || !date) continue
      cells.push({
        date,
        score: Math.max(0, toFiniteNumber(cell.score, 0)),
        hasNewBuddy: Boolean(cell.has_new_buddy)
      })
    }
  }
  cells.sort((left, right) => left.date.localeCompare(right.date))

  const rangeObj = asObject(data?.range)
  const startDate = parseActivityDate(rangeObj?.start_date)
  const endDate = parseActivityDate(rangeObj?.end_date)
  const range = startDate && endDate
    ? { startDate, endDate, days: Math.max(0, Math.round(toFiniteNumber(rangeObj?.days, 0))) }
    : null
  const updatedAt =
    typeof data?.updated_at === 'string' && data.updated_at.trim().length > 0
      ? data.updated_at.trim()
      : null

  return { cells, today, range, updatedAt }
}

export async function fetchActivityStatus(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<ActivityStatusResult> {
  return (await fetchActivityHeatmap(auth, options)).today
}

export async function fetchActivityStreak(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<ActivityStreakData> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, ACTIVITY_STREAK_PATH, options)

  if (!res.ok) {
    throw new Error(`连签状态接口返回 HTTP ${res.status}`)
  }
  if (!res.body) {
    throw new Error('连签状态接口返回了无法解析的 JSON')
  }
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`连签状态接口错误 code=${String(res.body.code)}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  const streakObj = asObject(data?.streak)
  const cardsObj = asObject(data?.makeup_cards)
  const makeupDates: string[] = []
  if (Array.isArray(streakObj?.makeup_dates)) {
    for (const item of streakObj.makeup_dates) {
      const date = parseActivityDate(item)
      if (date && !makeupDates.includes(date)) makeupDates.push(date)
    }
  }
  makeupDates.sort()

  const nextTier =
    typeof streakObj?.next_tier === 'string' && streakObj.next_tier.trim().length > 0
      ? streakObj.next_tier.trim()
      : null
  const timezone =
    typeof data?.timezone === 'string' && data.timezone.trim().length > 0
      ? data.timezone.trim()
      : null

  return {
    streak: {
      days: Math.max(0, Math.round(toFiniteNumber(streakObj?.days, 0))),
      monthTotalDays: Math.max(0, Math.round(toFiniteNumber(streakObj?.month_total_days, 0))),
      nextTier,
      nextTierRemaining: Math.max(0, Math.round(toFiniteNumber(streakObj?.next_tier_remaining, 0))),
      makeupDates
    },
    makeupCards: {
      balance: Math.max(0, Math.round(toFiniteNumber(cardsObj?.balance, 0))),
      max: Math.max(0, Math.round(toFiniteNumber(cardsObj?.max, 4)))
    },
    redemption: parseRedemptionStatus(data?.redemption_status),
    launchDate: parseActivityDate(data?.launch_date),
    timezone
  }
}

export async function redeemActivityTier(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  tier: ActivityRedeemTierKey,
  options: ApiRequestOptions = {}
): Promise<ActivityRedeemResult> {
  if (!ACTIVITY_REDEEM_TIER_ORDER.includes(tier)) {
    throw new Error('连登奖励档位无效')
  }
  const tierMeta = ACTIVITY_REDEEM_TIER_DEFAULTS[tier]
  const tierLabel = `${tierMeta.name}（${tierMeta.days}天）`
  const res = await postJson(
    auth,
    ACTIVITY_REDEEM_PATH,
    options,
    JSON.stringify({ tier, client_token: randomUUID() }),
    true
  )
  if (res.ok && res.body?.code === 0) {
    const data = asObject(res.body.data)
    const creditGranted = Math.max(0, toFiniteNumber(data?.credit_granted ?? data?.creditGranted, 0))
    const energyGranted = Math.max(0, Math.round(toFiniteNumber(data?.energy_granted ?? data?.energyGranted, 0)))
    const cardsGranted = Math.max(0, Math.round(toFiniteNumber(data?.cards_granted ?? data?.cardsGranted, 0)))
    const cardsOverflow = Math.max(0, Math.round(toFiniteNumber(data?.cards_overflow ?? data?.cardsOverflow, 0)))
    const chancesGranted = Math.max(0, Math.round(toFiniteNumber(data?.chances_granted ?? data?.chancesGranted, 0)))
    const granted: string[] = []
    if (creditGranted > 0) granted.push(`+${formatCredit(creditGranted)} 积分`)
    if (energyGranted > 0) granted.push(`+${energyGranted} 能量`)
    if (cardsGranted > 0) granted.push(`+${cardsGranted} 张补登卡`)
    if (chancesGranted > 0) granted.push(`+${chancesGranted} 次抽奖`)
    const overflowNote = cardsOverflow > 0 ? `（补登卡已满，${cardsOverflow} 张未发放）` : ''
    const detail = granted.length > 0 ? `：${granted.join(' · ')}` : ''
    return {
      tier,
      cardsGranted,
      cardsOverflow,
      creditGranted,
      energyGranted,
      chancesGranted,
      duplicate: false,
      message: `已兑换${tierLabel}${detail}${overflowNote}`
    }
  }

  const rawMessage = trimmedString(res.body?.msg) ?? ''
  const lower = rawMessage.toLowerCase()
  if (res.status === 409) {
    if (lower.includes('duplicate')) {
      return {
        tier,
        cardsGranted: 0,
        cardsOverflow: 0,
        creditGranted: 0,
        energyGranted: 0,
        chancesGranted: 0,
        duplicate: true,
        message: `${tierLabel}已兑换`
      }
    }
    throw new Error(`本月已领取${tierLabel}奖励`)
  }
  if (res.status === 403) {
    if (!rawMessage) throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
    throw new Error('连续登录天数不足，暂不可兑换该档奖励')
  }
  if (rawMessage) throw new Error(`兑换失败：${rawMessage}`)
  throw new Error(`兑换奖励接口返回 HTTP ${res.status}`)
}

export async function fetchActivityCalendar(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<ActivityCalendar> {
  const [heatmap, streak] = await Promise.all([
    fetchActivityHeatmap(auth, options),
    fetchActivityStreak(auth, options)
  ])
  return {
    cells: heatmap.cells,
    today: heatmap.today,
    range: heatmap.range,
    updatedAt: heatmap.updatedAt,
    streak: streak.streak,
    makeupCards: streak.makeupCards,
    redemption: streak.redemption,
    launchDate: streak.launchDate,
    timezone: streak.timezone
  }
}

function parseLotteryRewards(raw: unknown): Map<string, { id: number | null; status: string }> {
  const rewards = new Map<string, { id: number | null; status: string }>()
  const data = asObject(raw)
  const items = Array.isArray(data?.items) ? data.items : []
  for (const item of items) {
    const source = asObject(item)
    if (!source) continue
    const uuid = trimmedString(source.draw_uuid) ?? trimmedString(source.drawUuid)
    if (!uuid) continue
    const id = Math.max(0, Math.round(toFiniteNumber(source.id, 0)))
    rewards.set(uuid, {
      id: id > 0 ? id : null,
      status: (trimmedString(source.status) ?? '').toLowerCase()
    })
  }
  return rewards
}

function parseActivityLotteryDraw(
  raw: unknown,
  rewards: Map<string, { id: number | null; status: string }>
): ActivityLotteryDraw | null {
  const source = asObject(raw)
  if (!source) return null
  const prizeName =
    trimmedString(source.prize_name) ?? trimmedString(source.prizeName) ?? trimmedString(source.name) ?? '奖励'
  const rawType = (trimmedString(source.prize_type) ?? trimmedString(source.prizeType) ?? '').toLowerCase()
  const creditAmount = Math.max(0, toFiniteNumber(source.credit_amount ?? source.creditAmount ?? source.credit, 0))
  const prizeType: ActivityLotteryDraw['prizeType'] =
    rawType === 'physical' ? 'physical' : rawType === 'credit' || creditAmount > 0 ? 'credit' : 'unknown'
  const drawAtRaw = source.draw_at ?? source.drawAt ?? source.created_at ?? source.createdAt
  const drawAt = parseTimestamp(drawAtRaw)
  const drawAtText = trimmedString(drawAtRaw)
  const uuid = trimmedString(source.draw_uuid) ?? trimmedString(source.drawUuid) ?? trimmedString(source.uuid)
  const reward = uuid ? rewards.get(uuid) : undefined
  const rewardStatus = reward?.status ?? (trimmedString(source.status) ?? '').toLowerCase()
  let status: ActivityLotteryDrawStatus = null
  if (prizeType === 'physical') {
    if (rewardStatus === 'claimed') status = 'claimed'
    else if (rewardStatus === 'pending' || reward) status = 'pending'
  } else if (prizeType === 'credit') {
    status = 'credit_granted'
  }
  const explicitRewardId = Math.max(0, Math.round(toFiniteNumber(source.reward_id ?? source.rewardId, 0)))
  return {
    uuid: uuid ?? `${drawAt ?? 0}-${prizeName}`,
    prizeName,
    prizeType,
    creditAmount,
    drawAt,
    drawAtText,
    status,
    rewardId: reward?.id ?? (explicitRewardId > 0 ? explicitRewardId : null)
  }
}

export async function fetchActivityLottery(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  page = 1,
  pageSize = LOTTERY_PAGE_SIZE,
  options: ApiRequestOptions = {}
): Promise<ActivityLottery> {
  const now = options.now ?? Date.now
  const safePage = Math.max(1, Math.floor(toFiniteNumber(page, 1)))
  const safePageSize = Math.min(50, Math.max(1, Math.floor(toFiniteNumber(pageSize, LOTTERY_PAGE_SIZE))))
  const drawsPath = `${ACTIVITY_LOTTERY_DRAWS_PATH}?page=${safePage}&page_size=${safePageSize}`
  const [summaryRes, drawsRes] = await Promise.all([
    getJson(auth, ACTIVITY_LOTTERY_SUMMARY_PATH, options),
    getJson(auth, drawsPath, options)
  ])
  if (!summaryRes.ok) throw new Error(`抽奖状态接口返回 HTTP ${summaryRes.status}`)
  if (!summaryRes.body) throw new Error('抽奖状态接口返回了无法解析的 JSON')
  if (summaryRes.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`抽奖状态接口错误 code=${String(summaryRes.body.code)}${expiredHint}`)
  }
  if (!drawsRes.ok) throw new Error(`抽奖记录接口返回 HTTP ${drawsRes.status}`)
  if (!drawsRes.body) throw new Error('抽奖记录接口返回了无法解析的 JSON')
  if (drawsRes.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`抽奖记录接口错误 code=${String(drawsRes.body.code)}${expiredHint}`)
  }

  const summaryData = asObject(summaryRes.body.data)
  const module = asObject(summaryData?.module)
  const enabled = summaryData?.module === null
    ? null
    : module?.enabled === true
      ? true
      : module?.enabled === false
        ? false
        : null
  const chances = Math.max(0, Math.round(toFiniteNumber(summaryData?.chances ?? summaryData?.balance, 0)))
  const drawsData = asObject(drawsRes.body.data)

  let rewards = new Map<string, { id: number | null; status: string }>()
  try {
    const rewardsRes = await getJson(
      auth,
      `${ACTIVITY_LOTTERY_REWARDS_PATH}?page=1&page_size=50`,
      options
    )
    if (rewardsRes.ok && rewardsRes.body?.code === 0) {
      rewards = parseLotteryRewards(rewardsRes.body.data)
    }
  } catch {
    // Draw history still works when reward shipping details are unavailable.
  }

  const rawItems = Array.isArray(drawsData?.items) ? drawsData.items : []
  const draws: ActivityLotteryDraw[] = []
  for (const raw of rawItems) {
    const draw = parseActivityLotteryDraw(raw, rewards)
    if (draw) draws.push(draw)
  }
  return {
    enabled,
    chances,
    draws,
    total: Math.max(0, Math.round(toFiniteNumber(drawsData?.total, draws.length))),
    page: Math.max(1, Math.round(toFiniteNumber(drawsData?.page, safePage))),
    pageSize: safePageSize
  }
}

export async function drawActivityLottery(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<ActivityLotteryDrawResult> {
  const res = await postJson(
    auth,
    ACTIVITY_LOTTERY_DRAW_PATH,
    options,
    JSON.stringify({ client_token: randomUUID() }),
    true
  )
  if (res.ok && res.body?.code === 0) {
    const data = asObject(res.body.data)
    const prize =
      asObject(data?.prize) ?? asObject(data?.draw) ?? asObject(data?.result) ?? asObject(data?.reward) ?? data
    const prizeName =
      trimmedString(prize?.prize_name) ?? trimmedString(prize?.prizeName) ?? trimmedString(prize?.name) ?? '奖励'
    const creditAmount = Math.max(0, toFiniteNumber(prize?.credit_amount ?? prize?.creditAmount ?? prize?.credit, 0))
    const rawType = (trimmedString(prize?.prize_type) ?? trimmedString(prize?.prizeType) ?? '').toLowerCase()
    const prizeType: ActivityLotteryDrawResult['prizeType'] =
      rawType === 'physical' ? 'physical' : rawType === 'credit' || creditAmount > 0 ? 'credit' : 'unknown'
    return { prizeName, prizeType, creditAmount, message: `抽中 ${prizeName}` }
  }

  const rawMessage = trimmedString(res.body?.msg) ?? ''
  const lower = rawMessage.toLowerCase()
  if (lower.includes('lottery disabled')) throw new Error('抽奖活动当前未开启')
  if (lower.includes('insufficient lottery chance') || lower.includes('no lottery chance')) {
    throw new Error('抽奖次数不足，兑换连登奖励可获得抽奖次数')
  }
  if (res.status === 503) throw new Error('奖池暂时不可用，请稍后重试')
  if (rawMessage) throw new Error(`抽奖失败：${rawMessage}`)
  throw new Error(`抽奖接口返回 HTTP ${res.status}`)
}

function parseCreditUsageRecord(raw: unknown): CreditUsageRecord | null {
  const source = asObject(raw)
  if (!source) return null
  const requestTimeRaw = source.requestTime ?? source.request_time ?? source.createdAt ?? source.created_at
  const requestTimeText = trimmedString(requestTimeRaw)
  return {
    requestId: trimmedString(source.requestId) ?? trimmedString(source.request_id) ?? '',
    credit: Math.max(0, toFiniteNumber(source.credit, 0)),
    model: trimmedString(source.model) ?? '',
    client: trimmedString(source.client) ?? '',
    requestTime: parseTimestamp(requestTimeRaw),
    requestTimeText,
    input: trimmedString(source.inputTrunc) ?? trimmedString(source.input) ?? '',
    appType: trimmedString(source.appType) ?? '',
    agentPurpose: trimmedString(source.agentPurpose) ?? '',
    subscribeType: trimmedString(source.subscribeType) ?? ''
  }
}

export async function fetchCreditUsage(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  page = 1,
  pageSize = 5,
  options: ApiRequestOptions = {}
): Promise<CreditUsagePage> {
  const now = options.now ?? Date.now
  const nowMs = now()
  const safePage = Math.max(1, Math.floor(toFiniteNumber(page, 1)))
  const safePageSize = Math.min(100, Math.max(1, Math.floor(toFiniteNumber(pageSize, 5))))
  const endDate = getBeijingDateString(nowMs)
  const startDate = getBeijingDateString(nowMs - (CREDIT_USAGE_DAYS - 1) * 24 * 60 * 60 * 1000)
  const res = await postJson(
    auth,
    CREDIT_USAGE_PATH,
    options,
    JSON.stringify({
      startTime: `${startDate} 00:00:00`,
      endTime: `${endDate} 23:59:59`,
      pageNum: safePage,
      pageSize: safePageSize
    }),
    true,
    { Language: 'zh' }
  )
  if (!res.ok) throw new Error(`消耗明细接口返回 HTTP ${res.status}`)
  if (!res.body) throw new Error('消耗明细接口返回了无法解析的 JSON')
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < nowMs ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`消耗明细接口错误 code=${String(res.body.code)}${expiredHint}`)
  }

  const data = asObject(res.body.data)
  const rawItems = Array.isArray(data?.data) ? data.data : []
  const items: CreditUsageRecord[] = []
  for (const raw of rawItems) {
    const item = parseCreditUsageRecord(raw)
    if (item) items.push(item)
  }
  return {
    items,
    total: Math.max(0, Math.round(toFiniteNumber(data?.total, items.length))),
    page: safePage,
    pageSize: safePageSize,
    startDate,
    endDate
  }
}

export async function useActivityMakeupCard(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  targetDate: string,
  options: ApiRequestOptions = {}
): Promise<void> {
  const date = parseActivityDate(targetDate)
  if (!date) throw new Error('补签日期格式无效')

  const res = await postJson(
    auth,
    ACTIVITY_MAKEUP_PATH,
    options,
    JSON.stringify({ target_date: date }),
    true
  )
  if (res.ok && res.body && res.body.code === 0) return

  const rawMessage = typeof res.body?.msg === 'string' ? res.body.msg.trim() : ''
  const lower = rawMessage.toLowerCase()
  if (lower.includes('no makeup card balance')) {
    throw new Error('补签卡不足，连签 7 / 14 / 28 天并兑换奖励可获得补签卡')
  }
  if (lower.includes('date is not broken')) {
    throw new Error('该日期不是断签日，无需补签')
  }
  if (lower.includes('already made up') || lower.includes('already makeup')) {
    throw new Error('该日期已补签')
  }
  if (lower.includes('current month') || lower.includes('historical') || lower.includes('current natural month')) {
    throw new Error('只能补签当前自然月内的断签')
  }
  if (rawMessage) throw new Error(`补签失败：${rawMessage}`)
  throw new Error(`补签接口返回 HTTP ${res.status}`)
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseTravelTimestampMs(value: unknown): number | null {
  const n = toFiniteNumber(value, 0)
  if (!(n > 0)) return null
  return Math.round(n >= 1e12 ? n : n * 1000)
}

function parseTravelLetter(value: unknown): TravelLetter | null {
  const textOnly = trimmedString(value)
  if (textOnly) return { id: null, text: textOnly, guideText: null }
  const obj = asObject(value)
  if (!obj) return null
  const text = trimmedString(obj.text)
  if (!text) return null
  const id = toFiniteNumber(obj.id, 0)
  return {
    id: id > 0 ? Math.round(id) : null,
    text,
    guideText: trimmedString(obj.guide_text)
  }
}

function parseTravelStatusData(raw: unknown): TravelStatus | null {
  const data = asObject(raw)
  if (!data) return null
  const rawState = trimmedString(data.state)?.toLowerCase() ?? ''
  const state: TravelStatus['state'] =
    rawState === 'idle' || rawState === 'traveling' || rawState === 'arrived' ? rawState : 'unknown'
  const locationObj = asObject(data.location)
  const locationId = toFiniteNumber(locationObj?.id, 0)
  const location = locationId > 0
    ? {
        id: Math.round(locationId),
        code: trimmedString(locationObj?.code) ?? '',
        name: trimmedString(locationObj?.name) ?? `地点 #${Math.round(locationId)}`
      }
    : null
  const rawRewardType = trimmedString(data.reward_type)?.toLowerCase() ?? ''
  const rewardType: TravelStatus['rewardType'] =
    rawRewardType === 'credit' || rawRewardType === 'energy' ? rawRewardType : null
  return {
    state,
    buddyId: Math.max(0, Math.round(toFiniteNumber(data.buddy_id, 0))),
    recordId: Math.max(0, Math.round(toFiniteNumber(data.record_id, 0))),
    location,
    departAt: parseTravelTimestampMs(data.depart_at),
    arriveAt: parseTravelTimestampMs(data.arrive_at),
    serverNow: parseTravelTimestampMs(data.server_now),
    letter: parseTravelLetter(data.letter),
    useDeeplink: trimmedString(data.use_deeplink),
    dailyLimitReached: Boolean(data.daily_limit_reached),
    durationHours: Math.max(0, toFiniteNumber(data.duration_hours, 0)),
    rewardCredit: Math.max(0, toFiniteNumber(data.reward_credit, 0)),
    rewardType,
    rewardEnergy: Math.max(0, toFiniteNumber(data.reward_energy, 0))
  }
}

export async function fetchTravelStatus(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<TravelStatus> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, TRAVEL_STATUS_PATH, options)
  if (!res.ok) throw new Error(`旅行状态接口返回 HTTP ${res.status}`)
  if (!res.body) throw new Error('旅行状态接口返回了无法解析的 JSON')
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`旅行状态接口错误 code=${String(res.body.code)}${expiredHint}`)
  }
  const status = parseTravelStatusData(res.body.data)
  if (!status) throw new Error('旅行状态接口缺少 data 字段')
  return status
}

export async function fetchBuddyInfo(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<TravelBuddy | null> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, BUDDY_INFO_PATH, options)
  if (!res.ok) throw new Error(`Buddy 信息接口返回 HTTP ${res.status}`)
  if (!res.body) throw new Error('Buddy 信息接口返回了无法解析的 JSON')
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`Buddy 信息接口错误 code=${String(res.body.code)}${expiredHint}`)
  }
  const data = asObject(res.body.data)
  const buddy = asObject(data?.buddy)
  if (!buddy) return null
  const name = trimmedString(buddy.name)
  if (!name) return null
  return {
    instanceId: Math.max(0, Math.round(toFiniteNumber(buddy.instance_id, 0))),
    name,
    personality: trimmedString(buddy.personality),
    rarity: trimmedString(buddy.rarity),
    soulDesc: trimmedString(buddy.soul_desc)
  }
}

export async function fetchTravelConfig(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<TravelConfigResult> {
  const now = options.now ?? Date.now
  const res = await getJson(auth, TRAVEL_CONFIG_PATH, options)
  if (!res.ok) throw new Error(`旅行地点接口返回 HTTP ${res.status}`)
  if (!res.body) throw new Error('旅行地点接口返回了无法解析的 JSON')
  if (res.body.code !== 0) {
    const expiredHint =
      auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
    throw new Error(`旅行地点接口错误 code=${String(res.body.code)}${expiredHint}`)
  }
  const data = asObject(res.body.data)
  const locations: TravelLocation[] = []
  if (Array.isArray(data?.locations)) {
    for (const item of data.locations) {
      const loc = asObject(item)
      if (!loc) continue
      const id = toFiniteNumber(loc.id, 0)
      if (!(id > 0)) continue
      locations.push({
        id: Math.round(id),
        code: trimmedString(loc.code) ?? '',
        name: trimmedString(loc.name) ?? `地点 #${Math.round(id)}`,
        description: trimmedString(loc.description) ?? '',
        durationHoursMin: Math.max(0, toFiniteNumber(loc.duration_hours_min, 0)),
        durationHoursMax: Math.max(0, toFiniteNumber(loc.duration_hours_max, 0)),
        rewardCreditMin: Math.max(0, toFiniteNumber(loc.reward_credit_min, 0)),
        rewardCreditMax: Math.max(0, toFiniteNumber(loc.reward_credit_max, 0)),
        rewardEnergyMin: Math.max(0, toFiniteNumber(loc.reward_energy_min, 0)),
        rewardEnergyMax: Math.max(0, toFiniteNumber(loc.reward_energy_max, 0)),
        expireAt: trimmedString(loc.expire_at),
        sort: toFiniteNumber(loc.sort, 0)
      })
    }
  }
  locations.sort((left, right) => left.sort - right.sort || left.id - right.id)
  return { locations }
}

export async function departTravel(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  locationId: number,
  options: ApiRequestOptions = {}
): Promise<TravelStatus> {
  const id = Math.round(Number(locationId))
  if (!Number.isFinite(id) || id <= 0) throw new Error('旅行地点无效')
  const res = await postJson(auth, TRAVEL_DEPART_PATH, options, JSON.stringify({ location_id: id }), true)
  if (res.ok && res.body && res.body.code === 0) {
    const status = parseTravelStatusData(res.body.data)
    if (status && status.state !== 'unknown') return status
    return fetchTravelStatus(auth, options)
  }
  const rawMessage = trimmedString(res.body?.msg) ?? ''
  const lower = rawMessage.toLowerCase()
  if (res.status === 429 || lower.includes('daily limit')) throw new Error('今日已旅行过，明天再来吧')
  if (lower.includes('no active buddy')) throw new Error('还没有领养 Buddy，无法派出旅行')
  if (lower.includes('already traveling')) throw new Error('Buddy 已经在旅行中')
  if (lower.includes('location not available')) throw new Error('该旅行地点当前不可用，请换一个地点')
  if (res.status === 403 && !rawMessage) throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
  if (rawMessage) throw new Error(`派出旅行失败：${rawMessage}`)
  throw new Error(`派出旅行接口返回 HTTP ${res.status}`)
}

export async function claimTravelReward(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: ApiRequestOptions = {}
): Promise<TravelClaimResult> {
  const res = await postJson(auth, TRAVEL_CLAIM_PATH, options, '{}', true)
  if (res.ok && res.body && res.body.code === 0) {
    const data = asObject(res.body.data)
    const status = parseTravelStatusData(data)
    const rawType = trimmedString(data?.reward_type)?.toLowerCase() ?? ''
    const rewardType: TravelClaimResult['rewardType'] =
      rawType === 'credit' || rawType === 'energy' ? rawType : status?.rewardType ?? null
    const rewardCredit = Math.max(0, toFiniteNumber(data?.reward_credit, 0) || (status?.rewardCredit ?? 0))
    const rewardEnergy = Math.max(0, toFiniteNumber(data?.reward_energy, 0) || (status?.rewardEnergy ?? 0))
    const rewardAmount = rewardType === 'energy' ? rewardEnergy : rewardCredit
    const letter = parseTravelLetter(data?.letter) ?? status?.letter ?? null
    const message = rewardAmount > 0
      ? `旅行奖励已领取：+${formatCredit(rewardAmount)} ${rewardType === 'energy' ? '能量' : '积分'}`
      : '旅行奖励已领取'
    return { status, rewardType, rewardAmount, letter, message }
  }
  const rawMessage = trimmedString(res.body?.msg) ?? ''
  const lower = rawMessage.toLowerCase()
  if (lower.includes('not arrived yet')) throw new Error('Buddy 还未到达，暂时不能领取奖励')
  if (lower.includes('no unclaimed travel')) throw new Error('没有可领取的旅行奖励')
  if (res.status === 500 && lower.includes('grant credits failed')) throw new Error('旅行奖励发放失败，请稍后再试')
  if (res.status === 403 && !rawMessage) throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
  if (rawMessage) throw new Error(`领取旅行奖励失败：${rawMessage}`)
  throw new Error(`领取旅行奖励接口返回 HTTP ${res.status}`)
}
