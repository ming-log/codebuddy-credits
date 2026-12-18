import type { AuthInfo } from './auth.ts'
import { formatCredit } from './config.ts'

const BILLING_PATH = '/billing/meter/get-user-resource-summary'
export const DEFAULT_TIMEOUT_MS = 8000

export interface FetchBalanceResult {
  credits: number
  formatted: string
}

export interface FetchBalanceOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
  platform?: NodeJS.Platform
  now?: () => number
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

export async function fetchCreditBalance(
  auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
  options: FetchBalanceOptions = {}
): Promise<FetchBalanceResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now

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

  const origin = `https://${auth.domain}`
  const url = `${origin}${BILLING_PATH}`

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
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
      throw new Error('登录凭证已过期或无权限，请重新登录 CodeBuddy')
    }
    if (!response.ok) {
      throw new Error(`计费接口返回 HTTP ${response.status}`)
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new Error('计费接口返回了无法解析的 JSON')
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('计费接口响应结构异常')
    }

    const body = payload as Record<string, unknown>
    if (body.code !== 0) {
      const expiredHint =
        auth.expiresAt !== null && auth.expiresAt < now() ? '（本地 token 已过期，请重新登录）' : ''
      throw new Error(`计费接口错误 code=${String(body.code)}${expiredHint}`)
    }

    const data =
      body.data && typeof body.data === 'object' && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : null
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
  } catch (err) {
    if (timedOut) {
      throw new Error(`请求计费接口超时 (${Math.round(timeoutMs / 1000)}s)`)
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
