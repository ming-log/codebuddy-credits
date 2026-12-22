export type CreditPackageKind = 'paid' | 'free' | 'trial'

export interface CreditPackage {
  code: string
  name: string
  kind: CreditPackageKind
  remaining: number
  used: number
  total: number
  expiresAt: number | null
  cycleEndsAt: number | null
  unlimited: boolean
}

export interface CreditPackageSummary {
  packages: CreditPackage[]
  earliestExpiresAt: number | null
}

export const PAID_PACKAGE_CODES = [
  'TCACA_code_002_AkiJS3ZHF5',
  'TCACA_code_005_maRGyrHhw1',
  'TCACA_code_003_FAnt7lcmRT',
  'TCACA_code_023_4xbGhMrE6q',
  'TCACA_code_026_BaESVICNoi',
  'TCACA_code_027_0FCGVA6vSa',
  'TCACA_code_009_0XmEQc2xOf',
  'TCACA_code_038_OhvqZtiPKr',
  'TCACA_code_036_lupO5WgNdG'
] as const

export const FREE_PACKAGE_CODES = [
  'TCACA_code_001_PqouKr6QWV',
  'TCACA_code_008_cfWoLwvjU4',
  'TCACA_code_035_ArVxJcGDsm',
  'TCACA_code_006_DbXS0lrypC',
  'TCACA_code_039_KRcQj7wUat',
  'TCACA_code_040_mi9rCYg46x',
  'TCACA_code_007_nzdH5h4Nl0',
  'TCACA_code_028_NtpWi0jzXs',
  'TCACA_code_029_6wCGEWquYy',
  'TCACA_code_030_BjSt89qTvr',
  'TCACA_code_037_WxOD3MpI2o'
] as const

const REMAIN_KEYS = [
  'CycleCapacityRemainPrecise',
  'CycleCapacityRemain',
  'CapacityRemainPrecise',
  'CapacityRemain',
  'SlicePeriodCapacityRemain',
  'Remain'
]
const USED_KEYS = [
  'CycleCapacityUsedPrecise',
  'CycleCapacityUsed',
  'CapacityUsedPrecise',
  'CapacityUsed',
  'SlicePeriodCapacityUsed',
  'Used'
]
const TOTAL_KEYS = [
  'CycleCapacitySizePrecise',
  'CycleCapacitySize',
  'CapacitySizePrecise',
  'CapacitySize',
  'SlicePeriodCapacitySize',
  'Size'
]
const EXPIRY_KEYS = [
  'DeductionEndTime',
  'DeductionEnd',
  'ExpiresAt',
  'expiresAt',
  'expireTime',
  'ExpiredTime',
  'expiredTime'
]

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function firstNumber(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

function firstString(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return null
}

export function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return parseTimestamp(Number(trimmed))
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(`${trimmed}T00:00:00+08:00`)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(`${trimmed.replace(' ', 'T')}+08:00`)
    return Number.isFinite(parsed) ? parsed : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function firstTimestamp(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const parsed = parseTimestamp(source[key])
    if (parsed !== null) return parsed
  }
  return null
}

function packageAccounts(payload: Record<string, unknown>): unknown[] {
  const data = asObject(payload.data)
  if (!data) return []
  if (Array.isArray(data.Accounts)) return data.Accounts
  const response = asObject(data.Response)
  const nested = asObject(response?.Data)
  return Array.isArray(nested?.Accounts) ? nested.Accounts : []
}

function packageKind(endpointKind: 'paid' | 'free', code: string, name: string, source: Record<string, unknown>): CreditPackageKind {
  if (endpointKind === 'paid') return 'paid'
  const isTrial = source.IsTrial === true || /trial|体验/i.test(`${code} ${name}`)
  return isTrial ? 'trial' : 'free'
}

export function parseCreditPackageResponse(
  payload: Record<string, unknown>,
  endpointKind: 'paid' | 'free',
  now: number
): CreditPackage[] {
  const packages: CreditPackage[] = []
  for (const raw of packageAccounts(payload)) {
    const source = asObject(raw)
    if (!source) continue
    const fallbackName = endpointKind === 'paid' ? '付费套餐' : '赠送套餐'
    const name = firstString(source, ['PackageName', 'Name', 'packageName', 'title']) ?? fallbackName
    const code = firstString(source, ['PackageCode', 'packageCode', 'Code', 'code']) ?? `${endpointKind}:${name}`
    const unlimited = firstNumber(source, ['LimitNum']) === -1 || source.Unlimited === true
    const remaining = firstNumber(source, REMAIN_KEYS) ?? 0
    if (!unlimited && remaining <= 0) continue
    const expiresAt = firstTimestamp(source, EXPIRY_KEYS)
    if (expiresAt !== null && expiresAt <= now) continue
    const used = firstNumber(source, USED_KEYS) ?? 0
    const total = firstNumber(source, TOTAL_KEYS) ?? remaining
    packages.push({
      code,
      name,
      kind: packageKind(endpointKind, code, name, source),
      remaining: Math.max(0, remaining),
      used: Math.max(0, used),
      total: Math.max(total, remaining),
      expiresAt,
      cycleEndsAt: firstTimestamp(source, ['CycleEndTime', 'cycleEndTime', 'cycle_end']),
      unlimited
    })
  }
  return packages
}

export function summarizeCreditPackages(packages: CreditPackage[], now: number): CreditPackageSummary {
  const merged = new Map<string, CreditPackage>()
  for (const pkg of packages) {
    if (!pkg.unlimited && pkg.remaining <= 0) continue
    if (pkg.expiresAt !== null && pkg.expiresAt <= now) continue
    const key = `${pkg.kind}|${pkg.code}|${pkg.expiresAt ?? ''}`
    const existing = merged.get(key)
    if (existing) {
      existing.remaining += pkg.remaining
      existing.used += pkg.used
      existing.total += pkg.total
      existing.unlimited = existing.unlimited || pkg.unlimited
      continue
    }
    merged.set(key, { ...pkg })
  }
  const active = [...merged.values()].sort((left, right) => {
    const leftExpiry = left.expiresAt ?? Number.POSITIVE_INFINITY
    const rightExpiry = right.expiresAt ?? Number.POSITIVE_INFINITY
    return leftExpiry - rightExpiry || right.remaining - left.remaining || left.name.localeCompare(right.name, 'zh-CN')
  })
  let earliestExpiresAt: number | null = null
  for (const pkg of active) {
    if (pkg.expiresAt === null) continue
    if (earliestExpiresAt === null || pkg.expiresAt < earliestExpiresAt) earliestExpiresAt = pkg.expiresAt
  }
  return { packages: active, earliestExpiresAt }
}

export function parseStoredCreditPackages(raw: unknown): CreditPackage[] {
  if (!Array.isArray(raw)) return []
  const packages: CreditPackage[] = []
  for (const item of raw.slice(0, 50)) {
    const source = asObject(item)
    if (!source) continue
    const code = typeof source.code === 'string' ? source.code.trim() : ''
    const name = typeof source.name === 'string' ? source.name.trim() : ''
    const kind = source.kind === 'paid' || source.kind === 'free' || source.kind === 'trial' ? source.kind : null
    const remaining = typeof source.remaining === 'number' && Number.isFinite(source.remaining) ? source.remaining : null
    if (!code || !name || !kind || remaining === null) continue
    const used = typeof source.used === 'number' && Number.isFinite(source.used) ? source.used : 0
    const total = typeof source.total === 'number' && Number.isFinite(source.total) ? source.total : remaining
    const expiresAt = parseTimestamp(source.expiresAt)
    const cycleEndsAt = parseTimestamp(source.cycleEndsAt)
    packages.push({
      code,
      name,
      kind,
      remaining: Math.max(0, remaining),
      used: Math.max(0, used),
      total: Math.max(total, remaining),
      expiresAt,
      cycleEndsAt,
      unlimited: source.unlimited === true
    })
  }
  return packages
}
