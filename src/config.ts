export const STATUS_BAR_ITEM_ID = 'balance'
export const REFRESH_COMMAND_ID = 'refresh'
export const STORAGE_CACHE_KEY = 'lastBalance'

export type StatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export interface PluginConfig {
  refreshIntervalSeconds: number
  warningThreshold: number
  dangerThreshold: number
  labelPrefix: string
  authFilePath: string
}

export interface BalanceCache {
  credits: number
  formatted: string
  updatedAt: number
  accountName?: string
}

export const DEFAULT_CONFIG: PluginConfig = {
  refreshIntervalSeconds: 60,
  warningThreshold: 100,
  dangerThreshold: 20,
  labelPrefix: 'CB:',
  authFilePath: ''
}

export function parseConfig(raw: Record<string, unknown> | undefined | null): PluginConfig {
  const source = raw ?? {}

  const rawInterval = source.refreshIntervalSeconds
  const refreshIntervalSeconds =
    typeof rawInterval === 'number' && Number.isFinite(rawInterval)
      ? Math.min(3600, Math.max(15, Math.round(rawInterval)))
      : DEFAULT_CONFIG.refreshIntervalSeconds

  const rawWarning = source.warningThreshold
  const warningThreshold =
    typeof rawWarning === 'number' && Number.isFinite(rawWarning) && rawWarning >= 0
      ? rawWarning
      : DEFAULT_CONFIG.warningThreshold

  const rawDanger = source.dangerThreshold
  const dangerThreshold =
    typeof rawDanger === 'number' && Number.isFinite(rawDanger) && rawDanger >= 0
      ? rawDanger
      : DEFAULT_CONFIG.dangerThreshold

  const labelPrefix =
    typeof source.labelPrefix === 'string'
      ? source.labelPrefix.trim().slice(0, 16)
      : DEFAULT_CONFIG.labelPrefix

  const authFilePath =
    typeof source.authFilePath === 'string' ? source.authFilePath.trim() : DEFAULT_CONFIG.authFilePath

  return {
    refreshIntervalSeconds,
    warningThreshold,
    dangerThreshold,
    labelPrefix,
    authFilePath
  }
}

export function parseBalanceCache(raw: unknown): BalanceCache | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Record<string, unknown>
  const credits = candidate.credits
  const updatedAt = candidate.updatedAt
  if (
    typeof credits !== 'number' ||
    !Number.isFinite(credits) ||
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt)
  ) {
    return null
  }

  const formatted =
    typeof candidate.formatted === 'string' && candidate.formatted.trim().length > 0
      ? candidate.formatted.trim()
      : formatCredit(credits)

  const accountName =
    typeof candidate.accountName === 'string' && candidate.accountName.trim().length > 0
      ? candidate.accountName.trim()
      : undefined

  return accountName
    ? { credits, formatted, updatedAt, accountName }
    : { credits, formatted, updatedAt }
}

export function formatCredit(value: number): string {
  const rounded = Math.round(value * 100) / 100
  const normalized = Object.is(rounded, -0) ? 0 : rounded
  if (Number.isInteger(normalized)) {
    return String(normalized)
  }
  return normalized.toFixed(2).replace(/\.?0+$/, '')
}

export function resolveTone(
  credits: number,
  config: Pick<PluginConfig, 'warningThreshold' | 'dangerThreshold'>
): StatusTone {
  if (config.dangerThreshold > 0 && credits <= config.dangerThreshold) {
    return 'danger'
  }
  if (config.warningThreshold > 0 && credits <= config.warningThreshold) {
    return 'warning'
  }
  return 'neutral'
}

export function formatStatusText(prefix: string, valueText: string): string {
  const trimmed = prefix.trim()
  return trimmed.length > 0 ? `${trimmed} ${valueText}` : valueText
}

export function formatTimestamp(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export interface TooltipOptions {
  cache: BalanceCache | null
  lastError: string | null
  refreshing: boolean
  config: PluginConfig
}

export function buildTooltip(options: TooltipOptions): string {
  const { cache, lastError, refreshing, config } = options
  const lines: string[] = []

  if (cache) {
    lines.push(`CodeBuddy 积分余额: ${cache.formatted}`)
    if (cache.accountName) {
      lines.push(`账号: ${cache.accountName}`)
    }
    const tone = resolveTone(cache.credits, config)
    if (tone === 'danger') {
      lines.push(`告警: 积分已低于危险阈值 (${formatCredit(config.dangerThreshold)})`)
    } else if (tone === 'warning') {
      lines.push(`提醒: 积分已低于警告阈值 (${formatCredit(config.warningThreshold)})`)
    }
    lines.push(`上次更新: ${formatTimestamp(cache.updatedAt)}`)
  } else {
    lines.push('CodeBuddy 积分余额: 暂无数据')
  }

  if (lastError) {
    lines.push(`最近刷新失败: ${lastError}`)
  }

  lines.push(
    refreshing
      ? '正在刷新积分余额...'
      : `自动刷新: 每 ${config.refreshIntervalSeconds} 秒 · 点击立即刷新`
  )

  return lines.join('\n')
}
