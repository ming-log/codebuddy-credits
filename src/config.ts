import { parsePlanInfo, type PlanInfo } from './packages.ts'
import type { ActivityRedeemTierKey } from './protocol.ts'

export const STATUS_BAR_ITEM_ID = 'balance'
export const REFRESH_COMMAND_ID = 'refresh'
export const CHECKIN_COMMAND_ID = 'checkin'
export const STORAGE_CACHE_KEY = 'lastBalance'
export const STORAGE_CHECKIN_KEY = 'checkinState'

export type StatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export interface PluginConfig {
  refreshIntervalSeconds: number
  warningThreshold: number
  dangerThreshold: number
  labelPrefix: string
  autoCheckin: boolean
  autoActivity: boolean
  autoRedeem: boolean
  autoTravel: boolean
  autoRenew: boolean
  syncWorkBuddyDesktop: boolean
  notifyOnCheckin: boolean
  authFilePath: string
}

export interface BalanceCache {
  credits: number
  formatted: string
  updatedAt: number
  accountName?: string
  plan?: PlanInfo
}

export interface CheckinCache {
  /** Beijing (UTC+8) date string: YYYY-MM-DD */
  date: string
  checkedIn: boolean
  active: boolean
  credit?: number
  streakDays?: number
  updatedAt: number
}

export interface ActivityCache {
  /** Beijing (UTC+8) date string: YYYY-MM-DD */
  date: string
  active: boolean
  triggered: boolean
  score?: number
  /** Number of activity chat attempts made for this date */
  triggerAttempts?: number
  /** Timestamp of the latest activity chat attempt */
  lastTriggerAt?: number
  updatedAt: number
}

export type TravelState = 'unknown' | 'idle' | 'traveling' | 'arrived'

export interface TravelCache {
  /** Beijing (UTC+8) date string when the status was observed */
  date: string
  state: TravelState
  dailyLimitReached: boolean
  noBuddy: boolean
  locationId?: number
  locationName?: string
  departAt?: number
  arriveAt?: number
  /** Beijing date on which today's trip is complete and no more travel is possible */
  doneDate?: string
  rewardCredit?: number
  rewardType?: string
  updatedAt: number
}

export interface RedeemCache {
  /** Beijing (UTC+8) date string: YYYY-MM-DD */
  date: string
  streakDays: number
  availableTiers: ActivityRedeemTierKey[]
  claimedTiers: ActivityRedeemTierKey[]
  /** Whether streak redemption was checked after today's activity became active */
  checkedActive: boolean
  updatedAt: number
}

export const DEFAULT_CONFIG: PluginConfig = {
  refreshIntervalSeconds: 60,
  warningThreshold: 100,
  dangerThreshold: 20,
  labelPrefix: 'CBC:',
  autoCheckin: true,
  autoActivity: true,
  autoRedeem: true,
  autoTravel: true,
  autoRenew: true,
  syncWorkBuddyDesktop: false,
  notifyOnCheckin: true,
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

  const savedLabelPrefix =
    typeof source.labelPrefix === 'string'
      ? source.labelPrefix.trim().slice(0, 16)
      : DEFAULT_CONFIG.labelPrefix
  const labelPrefix = savedLabelPrefix === 'CB:' ? DEFAULT_CONFIG.labelPrefix : savedLabelPrefix

  const autoCheckin =
    typeof source.autoCheckin === 'boolean' ? source.autoCheckin : DEFAULT_CONFIG.autoCheckin

  const autoActivity =
    typeof source.autoActivity === 'boolean' ? source.autoActivity : DEFAULT_CONFIG.autoActivity

  const autoRedeem =
    typeof source.autoRedeem === 'boolean' ? source.autoRedeem : DEFAULT_CONFIG.autoRedeem

  const autoTravel =
    typeof source.autoTravel === 'boolean' ? source.autoTravel : DEFAULT_CONFIG.autoTravel

  const notifyOnCheckin =
    typeof source.notifyOnCheckin === 'boolean'
      ? source.notifyOnCheckin
      : DEFAULT_CONFIG.notifyOnCheckin

  const syncWorkBuddyDesktop =
    typeof source.syncWorkBuddyDesktop === 'boolean'
      ? source.syncWorkBuddyDesktop
      : DEFAULT_CONFIG.syncWorkBuddyDesktop

  const authFilePath =
    typeof source.authFilePath === 'string' ? source.authFilePath.trim() : DEFAULT_CONFIG.authFilePath

  return {
    refreshIntervalSeconds,
    warningThreshold,
    dangerThreshold,
    labelPrefix,
    autoCheckin,
    autoActivity,
    autoRedeem,
    autoTravel,
    autoRenew: typeof source.autoRenew === 'boolean' ? source.autoRenew : DEFAULT_CONFIG.autoRenew,
    syncWorkBuddyDesktop,
    notifyOnCheckin,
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
  const plan = parsePlanInfo(candidate.plan) ?? undefined

  return {
    credits,
    formatted,
    updatedAt,
    ...(accountName ? { accountName } : {}),
    ...(plan ? { plan } : {})
  }
}

export function parseCheckinCache(raw: unknown): CheckinCache | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(candidate.date) ||
    typeof candidate.checkedIn !== 'boolean' ||
    typeof candidate.active !== 'boolean' ||
    typeof candidate.updatedAt !== 'number' ||
    !Number.isFinite(candidate.updatedAt)
  ) {
    return null
  }

  const credit =
    typeof candidate.credit === 'number' && Number.isFinite(candidate.credit)
      ? candidate.credit
      : undefined
  const streakDays =
    typeof candidate.streakDays === 'number' && Number.isFinite(candidate.streakDays)
      ? candidate.streakDays
      : undefined

  return {
    date: candidate.date,
    checkedIn: candidate.checkedIn,
    active: candidate.active,
    ...(credit !== undefined ? { credit } : {}),
    ...(streakDays !== undefined ? { streakDays } : {}),
    updatedAt: candidate.updatedAt
  }
}

export function parseActivityCache(raw: unknown): ActivityCache | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(candidate.date) ||
    typeof candidate.active !== 'boolean' ||
    typeof candidate.triggered !== 'boolean' ||
    typeof candidate.updatedAt !== 'number' ||
    !Number.isFinite(candidate.updatedAt)
  ) {
    return null
  }

  const score =
    typeof candidate.score === 'number' && Number.isFinite(candidate.score)
      ? candidate.score
      : undefined
  const triggerAttempts =
    typeof candidate.triggerAttempts === 'number' &&
    Number.isFinite(candidate.triggerAttempts) &&
    candidate.triggerAttempts >= 0
      ? Math.floor(candidate.triggerAttempts)
      : undefined
  const lastTriggerAt =
    typeof candidate.lastTriggerAt === 'number' &&
    Number.isFinite(candidate.lastTriggerAt) &&
    candidate.lastTriggerAt >= 0
      ? candidate.lastTriggerAt
      : undefined

  return {
    date: candidate.date,
    active: candidate.active,
    triggered: candidate.triggered,
    ...(score !== undefined ? { score } : {}),
    ...(triggerAttempts !== undefined ? { triggerAttempts } : {}),
    ...(lastTriggerAt !== undefined ? { lastTriggerAt } : {}),
    updatedAt: candidate.updatedAt
  }
}

export function parseTravelCache(raw: unknown): TravelCache | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(candidate.date) ||
    typeof candidate.state !== 'string' ||
    !['unknown', 'idle', 'traveling', 'arrived'].includes(candidate.state) ||
    typeof candidate.dailyLimitReached !== 'boolean' ||
    typeof candidate.noBuddy !== 'boolean' ||
    typeof candidate.updatedAt !== 'number' ||
    !Number.isFinite(candidate.updatedAt)
  ) {
    return null
  }

  const optionalNumber = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const optionalString = (value: unknown) =>
    typeof value === 'string' && value.length > 0 ? value : undefined
  const locationId = optionalNumber(candidate.locationId)
  const locationName = optionalString(candidate.locationName)
  const departAt = optionalNumber(candidate.departAt)
  const arriveAt = optionalNumber(candidate.arriveAt)
  const doneDate = optionalString(candidate.doneDate)
  const rewardCredit = optionalNumber(candidate.rewardCredit)
  const rewardType = optionalString(candidate.rewardType)

  return {
    date: candidate.date,
    state: candidate.state as TravelState,
    dailyLimitReached: candidate.dailyLimitReached,
    noBuddy: candidate.noBuddy,
    ...(locationId !== undefined ? { locationId } : {}),
    ...(locationName ? { locationName } : {}),
    ...(departAt !== undefined ? { departAt } : {}),
    ...(arriveAt !== undefined ? { arriveAt } : {}),
    ...(doneDate ? { doneDate } : {}),
    ...(rewardCredit !== undefined ? { rewardCredit } : {}),
    ...(rewardType ? { rewardType } : {}),
    updatedAt: candidate.updatedAt
  }
}

const VALID_REDEEM_TIERS = new Set<ActivityRedeemTierKey>(['7d', '14d', '28d'])

function parseRedeemTierList(value: unknown): ActivityRedeemTierKey[] {
  if (!Array.isArray(value)) return []
  const result: ActivityRedeemTierKey[] = []
  for (const item of value) {
    if (typeof item === 'string' && VALID_REDEEM_TIERS.has(item as ActivityRedeemTierKey)) {
      const tier = item as ActivityRedeemTierKey
      if (!result.includes(tier)) result.push(tier)
    }
  }
  return result
}

export function parseRedeemCache(raw: unknown): RedeemCache | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(candidate.date) ||
    typeof candidate.updatedAt !== 'number' ||
    !Number.isFinite(candidate.updatedAt)
  ) {
    return null
  }
  const streakDays =
    typeof candidate.streakDays === 'number' && Number.isFinite(candidate.streakDays) && candidate.streakDays >= 0
      ? Math.round(candidate.streakDays)
      : 0
  return {
    date: candidate.date,
    streakDays,
    availableTiers: parseRedeemTierList(candidate.availableTiers),
    claimedTiers: parseRedeemTierList(candidate.claimedTiers),
    checkedActive: candidate.checkedActive === true,
    updatedAt: candidate.updatedAt
  }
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

export function formatStatusText(prefix: string, valueText: string, accountName?: string | null): string {
  const trimmed = prefix.trim()
  const name = accountName?.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim()
  if (!trimmed || !name) return trimmed ? `${trimmed} ${valueText}` : valueText

  const label = trimmed.replace(/[:：]$/, '').trimEnd()
  const separator = trimmed.endsWith('：') ? '：' : ':'
  const nameLimit = 64 - `${label}[]${separator} ${valueText}`.length
  if (nameLimit < 2) return `${trimmed} ${valueText}`
  const shortName = name.length > nameLimit
    ? `${name.slice(0, nameLimit - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
    : name
  return `${label}[${shortName}]${separator} ${valueText}`
}

export function formatTimestamp(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

/** Returns YYYY-MM-DD in Asia/Shanghai (UTC+8), independent of host OS timezone. */
export function getBeijingDateString(ms: number): string {
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
}

export interface TooltipOptions {
  cache: BalanceCache | null
  checkin?: CheckinCache | null
  activity?: ActivityCache | null
  travel?: TravelCache | null
  redeemableTiers?: ActivityRedeemTierKey[]
  todayDate?: string
  lastError: string | null
  lastCheckinError?: string | null
  lastActivityError?: string | null
  refreshing: boolean
  config: PluginConfig
}

export function truncateTooltip(text: string, maxLength = 256): string {
  if (text.length <= maxLength) return text
  if (maxLength <= 1) return text.slice(0, maxLength)
  return `${text.slice(0, maxLength - 1).trimEnd()}…`
}

export function buildTooltip(options: TooltipOptions): string {
  const {
    cache, checkin, activity, travel, redeemableTiers, todayDate,
    lastError, lastCheckinError, lastActivityError, refreshing, config
  } = options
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

  if (checkin && (!todayDate || checkin.date === todayDate)) {
    if (checkin.checkedIn) {
      const details: string[] = []
      if (checkin.credit && checkin.credit > 0) {
        details.push(`+${formatCredit(checkin.credit)} 积分`)
      }
      if (checkin.streakDays && checkin.streakDays > 0) {
        details.push(`连签 ${checkin.streakDays} 天`)
      }
      const suffix = details.length > 0 ? ` (${details.join(' · ')})` : ''
      lines.push(`今日签到: 已签${suffix}`)
    } else if (checkin.active) {
      const creditHint =
        checkin.credit && checkin.credit > 0 ? `（可领 +${formatCredit(checkin.credit)} 积分）` : ''
      lines.push(`今日签到: 未签${creditHint}`)
    }
  }

  if (activity && (!todayDate || activity.date === todayDate)) {
    if (activity.active) {
      lines.push('今日活跃: 已点亮')
    } else if (activity.triggered) {
      lines.push('今日活跃: 已发送对话，等待状态更新')
    } else {
      lines.push('今日活跃: 未点亮')
    }
  }

  if (travel && (!todayDate || travel.date === todayDate)) {
    const place = travel.locationName ? `（${travel.locationName}）` : ''
    if (travel.state === 'arrived') {
      lines.push(`猫猫旅行: 已到达${place}，待领取奖励`)
    } else if (travel.state === 'traveling') {
      lines.push(`猫猫旅行: 正在旅行中${place}`)
    }
  }

  if (redeemableTiers && redeemableTiers.length > 0) {
    const tierNames: Record<ActivityRedeemTierKey, string> = { '7d': '7天', '14d': '14天', '28d': '28天' }
    lines.push(`连登奖励: 可兑换 ${redeemableTiers.map(tier => tierNames[tier] ?? tier).join(' / ')}`)
  }

  if (lastError) {
    lines.push(`最近刷新失败: ${lastError}`)
  }

  if (lastCheckinError) {
    lines.push(`最近签到失败: ${lastCheckinError}`)
  }

  if (lastActivityError) {
    lines.push(`最近刷活跃失败: ${lastActivityError}`)
  }

  lines.push(
    refreshing
      ? '正在刷新积分余额...'
      : `自动刷新: 每 ${config.refreshIntervalSeconds} 秒 · 点击打开账号管理`
  )

  return lines.join('\n')
}
