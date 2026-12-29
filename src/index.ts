import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import {
  AuthRejectedError, SessionRevokedError, canRenewAuth, claimTravelReward, departTravel, fetchActivityCalendar, fetchActivityStatus,
  fetchActivityStreak, fetchActivityLottery, drawActivityLottery, fetchBuddyInfo, fetchCheckinStatus, fetchCreditBalance, fetchCreditUsage,
  fetchInviteInfo, fetchInviteRecords, fetchTravelConfig, fetchTravelStatus,
  redeemActivityTier, renewAuth, shouldRenewAuth, submitDailyCheckin, useActivityMakeupCard,
  type ActivityStatusResult, type ActivityStreakData,
  startCodeBuddyLogin, waitForCodeBuddyLogin,
  type ApiRequestOptions, type CheckinStatusResult, type CodeBuddyLoginWaitOptions, type CodeBuddyLoginWaitResult,
  type DailyCheckinResult, type FetchBalanceOptions,
  type FetchBalanceResult, type TravelClaimResult, type TravelConfigResult
} from './api.ts'
import { triggerActivityChat } from './activity.ts'
import { getPrimaryCodeBuddyAuthPath, parseAuthSession, readCodeBuddyAuth, type AuthInfo, type ReadAuthOptions } from './auth.ts'
import {
  AccountVault, accountKey, assertNotLoggedOut, clearCliSession, CURRENT_ACCOUNT_KEY, isCliSessionPath, previousBackupPaths,
  replaceCurrentSession, syncWorkBuddyDesktopSession, writeCliSession, type AccountMeta
} from './accounts.ts'
import { openAccountsPanel } from './open-panel.ts'
import { parseStoredCreditPackages, resolvePlanInfo, summarizeCreditPackages, type CreditPackage } from './packages.ts'
import type {
  AccountAction, AccountInvite, AccountMetaInput, AccountSnapshot, AccountView, ActivityCalendar,
  ActivityLottery, ActivityLotteryDrawResult, ActivityRedeemResult, ActivityRedeemTierKey,
  ActivityRedemptionStatus, CodeBuddyLoginStart, CreditUsagePage, InviteRecords,
  TravelBuddy, TravelLocation, TravelStatus, TravelView
} from './protocol.ts'
import {
  buildTooltip, CHECKIN_COMMAND_ID,
  DEFAULT_CONFIG, formatCredit, formatStatusText, getBeijingDateString, parseBalanceCache,
  parseActivityCache, parseCheckinCache, parseConfig, parseRedeemCache, parseTravelCache, REFRESH_COMMAND_ID, resolveTone,
  STATUS_BAR_ITEM_ID, STORAGE_CACHE_KEY, STORAGE_CHECKIN_KEY, truncateTooltip,
  type ActivityCache, type BalanceCache, type CheckinCache, type PluginConfig, type RedeemCache, type TravelCache
} from './config.ts'

const ERROR_COOLDOWN_MS = 10 * 60 * 1000
const ACTIVITY_RECHECK_FIRST_MS = 60 * 1000
const ACTIVITY_RETRIGGER_COOLDOWN_MS = 5 * 60 * 1000
const ACTIVITY_MAX_TRIGGER_ATTEMPTS = 4
const TRAVEL_ARRIVE_BUFFER_MS = 15 * 1000
const TRAVEL_RECHECK_MS = 60 * 1000
const TRAVEL_NO_BUDDY_COOLDOWN_MS = 10 * 60 * 1000
const ACCOUNT_STATE_KEY = 'accountStates'
const PACKAGE_DETAIL_REFRESH_MS = 30 * 60 * 1000
const LOTTERY_PAGE_SIZE = 5
const USAGE_PAGE_SIZE = 5

export interface RuntimeDeps {
  readAuth: (options?: ReadAuthOptions) => Promise<AuthInfo>
  fetchBalance: (auth: AuthInfo, options?: FetchBalanceOptions) => Promise<FetchBalanceResult>
  fetchCheckinStatus: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<CheckinStatusResult>
  submitDailyCheckin: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<DailyCheckinResult>
  fetchActivityStatus: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<ActivityStatusResult>
  fetchActivityStreak: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<ActivityStreakData>
  redeemActivityTier: (auth: AuthInfo, tier: ActivityRedeemTierKey, options?: ApiRequestOptions) => Promise<ActivityRedeemResult>
  triggerActivityChat: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<void>
  fetchActivityCalendar: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<ActivityCalendar>
  fetchActivityLottery: (auth: AuthInfo, page: number, pageSize: number, options?: ApiRequestOptions) => Promise<ActivityLottery>
  drawActivityLottery: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<ActivityLotteryDrawResult>
  useActivityMakeupCard: (auth: AuthInfo, targetDate: string, options?: ApiRequestOptions) => Promise<void>
  fetchCreditUsage: (auth: AuthInfo, page: number, pageSize: number, options?: ApiRequestOptions) => Promise<CreditUsagePage>
  fetchTravelStatus: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<TravelStatus>
  fetchBuddyInfo: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<TravelBuddy | null>
  fetchTravelConfig: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<TravelConfigResult>
  departTravel: (auth: AuthInfo, locationId: number, options?: ApiRequestOptions) => Promise<TravelStatus>
  claimTravelReward: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<TravelClaimResult>
  fetchInvite: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<AccountInvite>
  fetchInviteRecords: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<InviteRecords>
  renewAuth: (auth: AuthInfo, options?: ApiRequestOptions) => Promise<AuthInfo>
  startLogin: (options?: ApiRequestOptions) => Promise<CodeBuddyLoginStart>
  waitLogin: (state: string, options?: CodeBuddyLoginWaitOptions) => Promise<CodeBuddyLoginWaitResult>
  replaceCurrentSession: (current: AuthInfo, next: AuthInfo) => Promise<void>
  installCliSession: (auth: AuthInfo, destination: string) => Promise<void>
  clearCliSession: (current: AuthInfo) => Promise<void>
  syncWorkBuddy: (auth: AuthInfo) => Promise<void>
  previousBackupPaths: () => Promise<string[]>
  openPanel: (signal: AbortSignal) => Promise<void>
  now: () => number
  schedulePoll: boolean
}

const DEFAULT_RUNTIME_DEPS: RuntimeDeps = {
  readAuth: async options => {
    const auth = await readCodeBuddyAuth(options)
    await assertNotLoggedOut(auth.sourcePath)
    return auth
  },
  fetchBalance: fetchCreditBalance,
  fetchCheckinStatus,
  submitDailyCheckin,
  fetchActivityStatus,
  fetchActivityStreak,
  redeemActivityTier,
  triggerActivityChat,
  fetchActivityCalendar,
  fetchActivityLottery,
  drawActivityLottery,
  useActivityMakeupCard,
  fetchCreditUsage,
  fetchTravelStatus,
  fetchBuddyInfo,
  fetchTravelConfig,
  departTravel,
  claimTravelReward,
  fetchInvite: fetchInviteInfo,
  fetchInviteRecords,
  renewAuth,
  startLogin: startCodeBuddyLogin,
  waitLogin: waitForCodeBuddyLogin,
  replaceCurrentSession,
  installCliSession: writeCliSession,
  clearCliSession,
  syncWorkBuddy: syncWorkBuddyDesktopSession,
  previousBackupPaths,
  openPanel: openAccountsPanel,
  now: () => Date.now(),
  schedulePoll: true
}

let runtimeDeps = { ...DEFAULT_RUNTIME_DEPS }
let activeSession: { dispose: () => Promise<void> } | null = null

export function setRuntimeDepsForTest(overrides: Partial<RuntimeDeps>): void {
  runtimeDeps = { ...runtimeDeps, ...overrides }
}

export function resetRuntimeDepsForTest(): void {
  runtimeDeps = { ...DEFAULT_RUNTIME_DEPS }
}

interface AccountState {
  auth: AuthInfo | null
  saved: boolean
  balance: BalanceCache | null
  checkin: CheckinCache | null
  activity: ActivityCache | null
  redeem: RedeemCache | null
  travel: TravelCache | null
  packages: CreditPackage[]
  packagesUpdatedAt: number
  packagesError: string | null
  balanceError: string | null
  checkinError: string | null
  activityError: string | null
  redeemError: string | null
  travelError: string | null
  renewError: string | null
  nextCheckinAttempt: number
  nextActivityAttempt: number
  activityRecheckDelay: number
  nextRedeemAttempt: number
  nextTravelAttempt: number
  nextRenewAttempt: number
  pendingRenewal?: AuthInfo
}

function emptyState(): AccountState {
  return {
    auth: null, saved: false, balance: null, checkin: null, activity: null, redeem: null, travel: null,
    packages: [], packagesUpdatedAt: 0, packagesError: null,
    balanceError: null, checkinError: null, activityError: null, redeemError: null, travelError: null, renewError: null,
    nextCheckinAttempt: 0, nextActivityAttempt: 0, activityRecheckDelay: 0, nextRedeemAttempt: 0, nextTravelAttempt: 0, nextRenewAttempt: 0
  }
}

const VALID_REDEEM_TIERS: ActivityRedeemTierKey[] = ['7d', '14d', '28d']

function makeRedeemCache(
  streakDays: number,
  redemption: ActivityRedemptionStatus | undefined,
  today: string,
  checkedActive: boolean,
  now: number
): RedeemCache {
  const tiers = redemption?.tiers ?? []
  return {
    date: today,
    streakDays: Math.max(0, Math.round(streakDays)),
    availableTiers: tiers.filter(item => item.status === 'available').map(item => item.tier),
    claimedTiers: tiers.filter(item => item.status === 'claimed').map(item => item.tier),
    checkedActive,
    updatedAt: now
  }
}

function travelPhaseOf(travel: TravelCache | null, today: string): AccountView['travel'] {
  if (!travel) return 'unknown'
  if (travel.state === 'traveling') return 'traveling'
  if (travel.state === 'arrived') return 'arrived'
  if (travel.doneDate === today) return 'done'
  if (travel.noBuddy && travel.date === today) return 'noBuddy'
  if (travel.state === 'idle' && travel.date === today) return 'idle'
  return 'unknown'
}

function pickTravelLocation(locations: TravelLocation[], now: number): TravelLocation | null {
  for (const location of locations) {
    if (location.expireAt) {
      const expires = Date.parse(location.expireAt)
      if (Number.isFinite(expires) && expires <= now) continue
    }
    return location
  }
  return null
}

function makeTravelCache(
  status: TravelStatus,
  today: string,
  now: number,
  options: { previous?: TravelCache | null; doneDate?: string; noBuddy?: boolean } = {}
): TravelCache {
  const previous = options.previous ?? null
  const locationId = status.location?.id ?? previous?.locationId
  const locationName = status.location?.name ?? previous?.locationName
  return {
    date: today,
    state: status.state,
    dailyLimitReached: status.dailyLimitReached,
    noBuddy: options.noBuddy ?? false,
    ...(locationId !== undefined ? { locationId } : {}),
    ...(locationName ? { locationName } : {}),
    ...(status.departAt !== null ? { departAt: status.departAt } : {}),
    ...(status.arriveAt !== null ? { arriveAt: status.arriveAt } : {}),
    ...(options.doneDate ? { doneDate: options.doneDate } : {}),
    ...(status.rewardCredit > 0 ? { rewardCredit: status.rewardCredit } : {}),
    ...(status.rewardType ? { rewardType: status.rewardType } : {}),
    updatedAt: now
  }
}

function safeError(error: unknown, auth?: AuthInfo | null): string {
  let message = error instanceof Error ? error.message : String(error)
  for (const secret of [auth?.accessToken, auth?.refreshToken]) {
    if (secret) message = message.split(secret).join('[redacted]')
  }
  return message.slice(0, 500)
}

function combineAbortSignals(first: AbortSignal, second: AbortSignal): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (first.aborted || second.aborted) {
    controller.abort()
  } else {
    first.addEventListener('abort', abort, { once: true })
    second.addEventListener('abort', abort, { once: true })
  }
  return {
    signal: controller.signal,
    dispose: () => {
      first.removeEventListener('abort', abort)
      second.removeEventListener('abort', abort)
    }
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  await deactivate()
  const deps = runtimeDeps
  const vault = new AccountVault(orca)
  const lifecycle = new AbortController()
  const requestOptions = { signal: lifecycle.signal, now: deps.now }
  const states = new Map<string, AccountState>()
  const disposables: Disposable[] = []
  let disposed = false
  let config: PluginConfig = { ...DEFAULT_CONFIG }
  let live: AuthInfo | null = null
  let currentId = CURRENT_ACCOUNT_KEY
  let liveError: string | null = null
  let message: string | null = null
  let busy = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let queue: Promise<unknown> = Promise.resolve()
  let polling: Promise<string> | null = null
  let backupsScanned = false
  let metas: Record<string, AccountMeta> = {}

  const stateFor = (id: string) => {
    let state = states.get(id)
    if (!state) {
      state = emptyState()
      states.set(id, state)
    }
    return state
  }

  const syncWorkBuddy = async (auth: AuthInfo) => {
    if (!config.syncWorkBuddyDesktop) return
    try {
      await deps.syncWorkBuddy(auth)
    } catch (error) {
      throw new Error(`同步 WorkBuddy 桌面端凭证失败：${safeError(error, auth)}`)
    }
  }

  const snapshot = (): AccountSnapshot => {
    const today = getBeijingDateString(deps.now())
    return {
      busy,
      message,
      accounts: [...states.entries()].filter(([id, state]) => state.saved || (id === currentId && live !== null))
        .map(([id, state]) => {
          const packages = summarizeCreditPackages(state.packages, deps.now())
          const meta = metas[id]
          const travel = travelPhaseOf(state.travel, today)
          const isCurrent = live !== null && id === currentId
          const canClearCli = isCurrent && isCliSessionPath(live.sourcePath)
          const canRemove = state.saved || canClearCli
          return {
            id,
            name: state.auth?.accountName ?? state.balance?.accountName ?? (id === CURRENT_ACCOUNT_KEY ? '当前账号' : id.split(':')[1].slice(0, 8)),
            alias: meta?.alias ?? null,
            group: meta?.group ?? null,
            note: meta?.note ?? null,
            current: isCurrent,
            saved: state.saved,
            balance: state.balance?.formatted ?? null,
            credits: state.balance?.credits ?? null,
            balanceTone: state.balance
              ? (resolveTone(state.balance.credits, config) === 'danger'
                  ? 'danger'
                  : resolveTone(state.balance.credits, config) === 'warning'
                    ? 'warning'
                    : 'neutral')
              : 'neutral',
            plan: state.balance?.plan ?? resolvePlanInfo(undefined, undefined, state.packages),
            packages: packages.packages,
            earliestExpiresAt: packages.earliestExpiresAt,
            checkin: state.checkin?.date !== today ? 'unknown' : state.checkin.checkedIn ? 'checked' : state.checkin.active ? 'pending' : 'inactive',
            activity: state.activity?.date !== today ? 'unknown' : state.activity.active ? 'active' : state.activity.triggered ? 'triggered' : 'pending',
            streakDays: state.checkin?.date === today ? state.checkin.streakDays ?? null : null,
            expiresAt: state.auth?.expiresAt ?? null,
            refreshExpiresAt: state.auth?.refreshExpiresAt ?? null,
            lastRefreshTime: state.auth?.lastRefreshTime ?? null,
            canRenew: state.saved && state.auth !== null && canRenewAuth(state.auth),
            canRemove,
            canClearCli,
            travel,
            travelLocationName: state.travel?.locationName ?? null,
            travelArriveAt: state.travel?.arriveAt ?? null,
            travelError: state.travelError,
            redeemableTiers: state.redeem?.date === today ? [...state.redeem.availableTiers] : [],
            error: state.renewError ?? state.checkinError ?? state.activityError ?? state.redeemError ?? state.balanceError ?? state.packagesError
          }
        })
    }
  }

  const publish = async () => {
    if (disposed) return
    const current = stateFor(currentId)
    const today = getBeijingDateString(deps.now())
    const view = snapshot()
    const balanceText = current.balance?.formatted ?? '--'
    const accountName = metas[currentId]?.alias ?? current.auth?.accountName ?? current.balance?.accountName
    const tooltip = buildTooltip({
      cache: current.balance, checkin: current.checkin, activity: current.activity,
      travel: current.travel,
      redeemableTiers: current.redeem?.date === today ? [...current.redeem.availableTiers] : [],
      todayDate: today,
      lastError: liveError ?? current.balanceError ?? current.renewError ?? current.packagesError,
      lastCheckinError: current.checkinError, lastActivityError: current.activityError, refreshing: busy, config
    })
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ITEM_ID,
        text: formatStatusText(config.labelPrefix, busy ? `${balanceText}...` : balanceText, accountName),
        tone: current.balance ? resolveTone(current.balance.credits, config) : 'neutral',
        tooltip: truncateTooltip(tooltip, 256),
        visible: true
      })
    } catch (error) {
      orca.log(`更新插件界面失败: ${safeError(error)}`)
    }
    orca.panels.post('accounts.changed', view)
  }

  const persist = async () => {
    const entries = [...states.entries()].filter(([id, state]) => id === currentId || state.saved)
    try {
      await orca.storage.set(ACCOUNT_STATE_KEY, Object.fromEntries(entries.map(([id, state]) =>
        [id, {
          balance: state.balance ? { ...state.balance } : null,
          checkin: state.checkin ? { ...state.checkin } : null,
          activity: state.activity ? { ...state.activity } : null,
          redeem: state.redeem
            ? {
                ...state.redeem,
                availableTiers: [...state.redeem.availableTiers],
                claimedTiers: [...state.redeem.claimedTiers]
              }
            : null,
          travel: state.travel ? { ...state.travel } : null,
          packages: state.packages.map(pkg => ({ ...pkg })),
          packagesUpdatedAt: state.packagesUpdatedAt
        }]
      )))
      const current = stateFor(currentId)
      await orca.storage.set(STORAGE_CACHE_KEY, current.balance ? { ...current.balance } : null)
      await orca.storage.set(STORAGE_CHECKIN_KEY, current.checkin ? { ...current.checkin } : null)
    } catch (error) {
      orca.log(`保存状态失败: ${safeError(error)}`)
    }
  }

  const scanAccounts = async () => {
    if (!backupsScanned) {
      const paths = await deps.previousBackupPaths()
      let imported = 0
      for (const file of paths) {
        try {
          const auth = await deps.readAuth({ customPath: file })
          await vault.save(auth)
          imported++
        } catch (error) {
          orca.log(`导入历史账号备份失败 (${file.split(/[\\/]/).pop()}): ${safeError(error)}`)
        }
      }
      backupsScanned = true
      if (imported > 0) message = `已自动读取 ${imported} 个历史账号凭证`
    }
    const ids = await vault.ids()
    for (const id of ids) {
      const state = stateFor(id)
      state.saved = true
      try {
        const previous = state.auth
        if (state.pendingRenewal) {
          state.auth = await vault.save(state.pendingRenewal)
          state.pendingRenewal = undefined
        } else {
          state.auth = await vault.get(id)
        }
        if (previous?.accessToken !== state.auth.accessToken) {
          state.nextRenewAttempt = 0
          state.renewError = null
        }
      } catch (error) {
        state.auth = state.pendingRenewal ?? null
        state.renewError = safeError(error)
      }
    }
    try {
      live = await deps.readAuth({ customPath: config.authFilePath })
      currentId = accountKey(live)
      liveError = null
      const state = stateFor(currentId)
      const previous = state.auth
      state.auth = live
      if (ids.includes(currentId)) {
        state.saved = true
        try {
          const newest = await vault.save(state.pendingRenewal ?? live)
          state.auth = newest
          state.pendingRenewal = undefined
          if (isCliSessionPath(live.sourcePath) && (newest.lastRefreshTime ?? 0) > (live.lastRefreshTime ?? 0)) {
            await deps.replaceCurrentSession(live, newest)
            live = { ...newest, sourcePath: live.sourcePath }
            await syncWorkBuddy(newest)
            state.renewError = null
          }
          if (previous?.accessToken !== newest.accessToken) {
            state.renewError = null
            state.balanceError = null
            state.nextRenewAttempt = 0
          }
        } catch (error) {
          state.renewError = safeError(error, live)
        }
      }
    } catch (error) {
      live = null
      currentId = CURRENT_ACCOUNT_KEY
      liveError = safeError(error)
      stateFor(currentId).auth = null
    }
    for (const [id, state] of states) {
      state.saved = ids.includes(id)
      if (!state.saved) {
        state.renewError = null
        state.nextRenewAttempt = 0
        state.pendingRenewal = undefined
      }
      if (!state.saved && id !== currentId) states.delete(id)
    }
  }

  const refreshCredentials = async (id: string, state: AccountState, force: boolean) => {
    let auth = state.auth
    if (!state.saved || !auth || state.pendingRenewal) return
    if (!force && (!config.autoRenew || !shouldRenewAuth(auth, deps.now()) || state.nextRenewAttempt > deps.now())) return
    if (live && id === currentId) {
      try {
        const disk = await deps.readAuth({ customPath: config.authFilePath })
        if (accountKey(disk) === id) {
          const diskIsFresher =
            (disk.lastRefreshTime ?? 0) > (auth.lastRefreshTime ?? 0) ||
            (disk.accessToken !== auth.accessToken && (disk.lastRefreshTime ?? 0) >= (auth.lastRefreshTime ?? 0))
          if (diskIsFresher) {
            const savedDisk = await vault.save(disk)
            live = { ...savedDisk, sourcePath: disk.sourcePath }
            state.auth = savedDisk
            state.renewError = null
            state.balanceError = null
            state.nextRenewAttempt = 0
            auth = savedDisk
            if (!force || !shouldRenewAuth(auth, deps.now())) return
          }
        }
      } catch {
        // Keep current in-memory auth when disk cannot be re-read.
      }
    }
    try {
      const renewed = await deps.renewAuth(auth, { now: deps.now })
      if (renewed.accountId !== id) throw new Error('续期后的账号身份不一致')
      state.pendingRenewal = renewed
      state.auth = renewed
      state.auth = await vault.save(renewed)
      state.pendingRenewal = undefined
      state.renewError = null
      state.nextRenewAttempt = 0
      if (live && currentId === id && isCliSessionPath(live.sourcePath)) {
        await deps.replaceCurrentSession(live, state.auth)
        live = { ...state.auth, sourcePath: live.sourcePath }
        await syncWorkBuddy(state.auth)
      }
    } catch (error) {
      state.renewError = safeError(error, auth)
      state.nextRenewAttempt = deps.now() + ERROR_COOLDOWN_MS
    }
  }

  const refreshBalance = async (state: AccountState, forcePackages = false): Promise<'ok' | 'rejected' | 'revoked'> => {
    if (!state.auth) return 'ok'
    try {
      const includePackages = forcePackages || state.packagesUpdatedAt === 0 || deps.now() - state.packagesUpdatedAt >= PACKAGE_DETAIL_REFRESH_MS
      const balance = await deps.fetchBalance(state.auth, { ...requestOptions, includePackages })
      const plan = balance.plan ?? state.balance?.plan ?? resolvePlanInfo(undefined, undefined, state.packages)
      state.balance = {
        credits: balance.credits, formatted: balance.formatted, updatedAt: deps.now(),
        ...(plan ? { plan } : {}),
        ...(state.auth.accountName ? { accountName: state.auth.accountName } : {})
      }
      if (balance.packages && (!balance.packagesError || balance.packages.length > 0)) {
        state.packages = balance.packages
        state.packagesUpdatedAt = deps.now()
        state.packagesError = null
      }
      if (balance.packagesError) state.packagesError = balance.packagesError
      state.balanceError = null
      return 'ok'
    } catch (error) {
      state.balanceError = safeError(error, state.auth)
      if (error instanceof SessionRevokedError) {
        state.nextRenewAttempt = deps.now() + ERROR_COOLDOWN_MS
        return 'revoked'
      }
      return error instanceof AuthRejectedError ? 'rejected' : 'ok'
    }
  }

  const checkinAccount = async (state: AccountState, manual: boolean): Promise<string> => {
    const auth = state.auth
    if (!auth) return '账号凭证不可用'
    const today = getBeijingDateString(deps.now())
    if (!manual && (state.nextCheckinAttempt > deps.now() ||
      (state.checkin?.date === today && (state.checkin.checkedIn || !state.checkin.active || !config.autoCheckin)))) {
      return '今日签到状态已更新'
    }
    try {
      const status = await deps.fetchCheckinStatus(auth, requestOptions)
      let credit = status.todayCredit || status.dailyCredit
      let streakDays = status.streakDays
      let checkedIn = status.todayCheckedIn
      let resultMessage = checkedIn ? '今日已签到' : status.active ? '今日未签到' : '当前无签到活动'
      let awarded = false
      if (!disposed && status.active && !checkedIn && (manual || config.autoCheckin)) {
        const result = await deps.submitDailyCheckin(auth, requestOptions)
        checkedIn = true
        awarded = result.status === 'checked_in'
        credit = result.credit || credit
        streakDays = result.streakDays || (awarded ? streakDays + 1 : streakDays)
        resultMessage = result.message
      }
      state.checkin = {
        date: today, active: status.active, checkedIn, updatedAt: deps.now(),
        ...(credit > 0 ? { credit } : {}),
        streakDays: Math.max(0, Math.round(streakDays))
      }
      state.checkinError = null
      state.nextCheckinAttempt = 0
      if (awarded) {
        await persist()
        await refreshBalance(state, true)
        if (!manual && config.notifyOnCheckin && !disposed) {
          try {
            await orca.host.call('notifications.show', {
              title: 'WorkBuddy 自动签到成功',
              body: `${auth.accountName ?? 'CodeBuddy'} · 获得 +${formatCredit(credit)} 积分，已连续签到 ${streakDays} 天${state.balance ? `，当前余额 ${state.balance.formatted}` : ''}`
            })
          } catch (error) { orca.log(`签到通知失败: ${safeError(error)}`) }
        }
        if (manual && state.balance) resultMessage += `，当前余额 ${state.balance.formatted}`
      }
      return resultMessage
    } catch (error) {
      state.checkinError = safeError(error, auth)
      state.nextCheckinAttempt = deps.now() + ERROR_COOLDOWN_MS
      return `签到失败: ${state.checkinError}`
    }
  }

  const activityAccount = async (state: AccountState, manual: boolean): Promise<string> => {
    const auth = state.auth
    if (!auth) return '账号凭证不可用'
    const startedAt = deps.now()
    const today = getBeijingDateString(startedAt)
    const cached = state.activity?.date === today ? state.activity : null
    if (!manual) {
      if (state.nextActivityAttempt > startedAt) return '今日活跃状态已更新'
      if (cached?.active) return '今日已活跃'
    }
    try {
      const status = await deps.fetchActivityStatus(auth, requestOptions)
      const checkedAt = deps.now()
      if (status.date !== today) {
        if (!manual) state.nextActivityAttempt = checkedAt + ACTIVITY_RECHECK_FIRST_MS
        state.activityError = null
        return `服务端活跃日期为 ${status.date}，等待切换至 ${today}`
      }
      const carried = {
        ...(cached?.triggerAttempts !== undefined ? { triggerAttempts: cached.triggerAttempts } : {}),
        ...(cached?.lastTriggerAt !== undefined ? { lastTriggerAt: cached.lastTriggerAt } : {})
      }
      if (status.active) {
        state.activity = {
          date: today, active: true, triggered: cached?.triggered ?? false,
          ...carried,
          ...(status.score > 0 ? { score: status.score } : {}),
          updatedAt: checkedAt
        }
        state.activityError = null
        state.nextActivityAttempt = 0
        state.activityRecheckDelay = 0
        return '今日已活跃'
      }
      if (!manual && !config.autoActivity) {
        state.activity = {
          date: today, active: false, triggered: cached?.triggered ?? false,
          ...carried,
          ...(status.score > 0 ? { score: status.score } : {}),
          updatedAt: checkedAt
        }
        state.activityError = null
        state.nextActivityAttempt = 0
        state.activityRecheckDelay = 0
        return '今日未活跃'
      }
      const attempts = cached?.triggerAttempts ?? (cached?.triggered ? 1 : 0)
      const lastTriggerAt = cached?.lastTriggerAt ?? 0
      if (!manual && cached?.triggered) {
        const retryAllowed = attempts < ACTIVITY_MAX_TRIGGER_ATTEMPTS &&
          (lastTriggerAt === 0 || checkedAt - lastTriggerAt >= ACTIVITY_RETRIGGER_COOLDOWN_MS)
        if (!retryAllowed) {
          const previousDelay = state.activityRecheckDelay > 0 ? state.activityRecheckDelay : ACTIVITY_RECHECK_FIRST_MS
          state.activityRecheckDelay = Math.min(previousDelay * 2, ERROR_COOLDOWN_MS)
          let nextAttempt = checkedAt + state.activityRecheckDelay
          if (attempts < ACTIVITY_MAX_TRIGGER_ATTEMPTS && lastTriggerAt > 0) {
            const retryAt = lastTriggerAt + ACTIVITY_RETRIGGER_COOLDOWN_MS
            if (retryAt > checkedAt && retryAt < nextAttempt) nextAttempt = retryAt
          }
          state.activity = {
            date: today, active: false, triggered: true,
            ...(cached.score !== undefined ? { score: cached.score } : {}),
            ...carried,
            updatedAt: checkedAt
          }
          state.activityError = null
          state.nextActivityAttempt = nextAttempt
          return attempts < ACTIVITY_MAX_TRIGGER_ATTEMPTS
            ? '今日已发送活跃对话，等待重试'
            : '今日活跃对话已达重试上限，等待状态更新'
        }
      }
      if (disposed) return '今日未活跃'
      await deps.triggerActivityChat(auth, requestOptions)
      const triggeredAt = deps.now()
      const nextAttempts = attempts + 1
      const triggerMeta = { triggerAttempts: nextAttempts, lastTriggerAt: triggeredAt }
      if (nextAttempts > 1) orca.log(`活跃对话未生效，已发起第 ${nextAttempts} 次尝试`)
      let confirmed = status
      try {
        confirmed = await deps.fetchActivityStatus(auth, requestOptions)
      } catch (error) {
        state.activity = {
          date: today, active: false, triggered: true,
          ...triggerMeta,
          ...(status.score > 0 ? { score: status.score } : {}),
          updatedAt: deps.now()
        }
        state.activityError = null
        state.activityRecheckDelay = ACTIVITY_RECHECK_FIRST_MS
        state.nextActivityAttempt = deps.now() + state.activityRecheckDelay
        orca.log(`活跃状态确认失败，稍后重试: ${safeError(error, auth)}`)
        return '已触发活跃对话，等待状态更新'
      }
      const confirmedActive = confirmed.date === today && confirmed.active
      const confirmedAt = deps.now()
      state.activity = {
        date: today, active: confirmedActive, triggered: true,
        ...triggerMeta,
        ...(confirmed.score > 0 ? { score: confirmed.score } : {}),
        updatedAt: confirmedAt
      }
      state.activityError = null
      state.activityRecheckDelay = confirmedActive ? 0 : ACTIVITY_RECHECK_FIRST_MS
      state.nextActivityAttempt = confirmedActive ? 0 : confirmedAt + state.activityRecheckDelay
      return confirmedActive ? '今日活跃已点亮' : '已触发活跃对话，等待状态更新'
    } catch (error) {
      state.activityError = safeError(error, auth)
      state.nextActivityAttempt = deps.now() + ERROR_COOLDOWN_MS
      state.activityRecheckDelay = 0
      return `刷活跃失败: ${state.activityError}`
    }
  }

  const redeemAccount = async (state: AccountState, manual: boolean): Promise<string> => {
    const auth = state.auth
    if (!auth) return '账号凭证不可用'
    const now = deps.now()
    const today = getBeijingDateString(now)
    const todayActive = state.activity?.date === today && state.activity.active
    const cached = state.redeem?.date === today ? state.redeem : null
    if (!manual) {
      if (state.nextRedeemAttempt > now) return '连登奖励状态已更新'
      if (cached && (cached.checkedActive || !todayActive)) {
        if (cached.availableTiers.length === 0 || !config.autoRedeem) {
          return cached.availableTiers.length > 0 ? '有可兑换的连登奖励' : '今日连登奖励状态已更新'
        }
      }
    }
    try {
      const streakData = await deps.fetchActivityStreak(auth, requestOptions)
      let cache = makeRedeemCache(streakData.streak.days, streakData.redemption, today, todayActive, deps.now())
      const available = [...cache.availableTiers]
      if (available.length === 0) {
        state.redeem = cache
        state.redeemError = null
        state.nextRedeemAttempt = 0
        return '暂无可兑换的连登奖励'
      }
      if (!manual && !config.autoRedeem) {
        state.redeem = cache
        state.redeemError = null
        state.nextRedeemAttempt = 0
        return `有 ${available.length} 档连登奖励可兑换`
      }
      const redeemedMessages: string[] = []
      let creditGrantedTotal = 0
      const remainingAvailable: ActivityRedeemTierKey[] = []
      const claimed = new Set(cache.claimedTiers)
      for (const tier of available) {
        if (disposed) {
          remainingAvailable.push(tier)
          continue
        }
        try {
          const result = await deps.redeemActivityTier(auth, tier, requestOptions)
          claimed.add(tier)
          creditGrantedTotal += result.creditGranted
          if (!result.duplicate) redeemedMessages.push(result.message)
        } catch (error) {
          const text = safeError(error, auth)
          if (text.includes('本月已领取')) {
            claimed.add(tier)
          } else {
            remainingAvailable.push(tier)
            state.redeemError = text
            state.nextRedeemAttempt = deps.now() + ERROR_COOLDOWN_MS
          }
        }
      }
      cache = {
        ...cache,
        availableTiers: remainingAvailable,
        claimedTiers: [...claimed],
        updatedAt: deps.now()
      }
      state.redeem = cache
      if (remainingAvailable.length === 0) {
        state.redeemError = null
        state.nextRedeemAttempt = 0
      }
      if (creditGrantedTotal > 0 && !disposed) {
        await refreshBalance(state, true)
      }
      if (redeemedMessages.length > 0) return redeemedMessages.join('；')
      return remainingAvailable.length > 0
        ? `连登奖励兑换失败: ${state.redeemError ?? '请稍后重试'}`
        : '连登奖励已全部领取'
    } catch (error) {
      state.redeemError = safeError(error, auth)
      state.nextRedeemAttempt = deps.now() + ERROR_COOLDOWN_MS
      return `连登奖励检查失败: ${state.redeemError}`
    }
  }

  const travelAccount = async (state: AccountState, manual: boolean, locationId?: number): Promise<string> => {
    const auth = state.auth
    if (!auth) return '账号凭证不可用'
    const now = deps.now()
    const today = getBeijingDateString(now)
    const cached = state.travel
    if (!manual) {
      if (!config.autoTravel) return '自动旅行已关闭'
      if (cached?.doneDate === today) return '今日已完成旅行'
      if (state.nextTravelAttempt > now) {
        return cached?.state === 'traveling' ? 'Buddy 正在旅行中' : '今日旅行状态已更新'
      }
    }
    try {
      const status = await deps.fetchTravelStatus(auth, requestOptions)
      if (status.state === 'arrived') {
        if (disposed) return '插件已停用'
        state.travel = makeTravelCache(status, today, now, { previous: cached })
        const claim = await deps.claimTravelReward(auth, requestOptions)
        let nextStatus = claim.status && claim.status.state !== 'unknown' && claim.status.state !== 'arrived'
          ? claim.status
          : null
        if (!nextStatus) {
          try {
            nextStatus = await deps.fetchTravelStatus(auth, requestOptions)
          } catch (error) {
            orca.log(`领取旅行奖励后刷新状态失败: ${safeError(error, auth)}`)
          }
        }
        state.travel = nextStatus
          ? makeTravelCache(nextStatus, today, now, { previous: cached, doneDate: today })
          : {
              date: today, state: 'idle', dailyLimitReached: true, noBuddy: false, doneDate: today,
              ...(cached?.locationId !== undefined ? { locationId: cached.locationId } : {}),
              ...(cached?.locationName ? { locationName: cached.locationName } : {}),
              updatedAt: now
            }
        state.travelError = null
        state.nextTravelAttempt = 0
        if (!disposed) await refreshBalance(state, true)
        const where = cached?.locationName ?? nextStatus?.location?.name
        const rewardDetail = claim.rewardAmount > 0
          ? `：+${formatCredit(claim.rewardAmount)} ${claim.rewardType === 'energy' ? '能量' : '积分'}`
          : ''
        return `已领取猫猫旅行奖励${where ? `（${where}）` : ''}${rewardDetail}`
      }
      if (status.state === 'traveling') {
        state.travel = makeTravelCache(status, today, now, { previous: cached })
        state.travelError = null
        state.nextTravelAttempt = status.arriveAt !== null && status.arriveAt > now
          ? status.arriveAt + TRAVEL_ARRIVE_BUFFER_MS
          : now + TRAVEL_RECHECK_MS
        const where = status.location?.name ?? cached?.locationName
        return `Buddy 正在${where ? `「${where}」` : ''}旅行中`
      }
      if (status.state === 'idle') {
        if (status.dailyLimitReached) {
          state.travel = makeTravelCache(status, today, now, { previous: cached, doneDate: today })
          state.travelError = null
          state.nextTravelAttempt = 0
          return '今日已旅行过'
        }
        const buddy = await deps.fetchBuddyInfo(auth, requestOptions)
        if (!buddy) {
          state.travel = makeTravelCache(status, today, now, { previous: cached, noBuddy: true })
          state.travelError = null
          state.nextTravelAttempt = now + TRAVEL_NO_BUDDY_COOLDOWN_MS
          return '还没有领养 Buddy，无法自动旅行'
        }
        let chosenId = locationId && locationId > 0 ? Math.round(locationId) : 0
        let chosenName: string | null = null
        if (!chosenId) {
          try {
            const travelConfig = await deps.fetchTravelConfig(auth, requestOptions)
            const chosen = pickTravelLocation(travelConfig.locations, now)
            if (chosen) {
              chosenId = chosen.id
              chosenName = chosen.name
            }
          } catch (error) {
            orca.log(`读取旅行地点失败: ${safeError(error, auth)}`)
          }
          if (!chosenId) chosenId = 1
        }
        if (disposed) return '插件已停用'
        const departed = await deps.departTravel(auth, chosenId, requestOptions)
        const nextStatus: TravelStatus = departed.state === 'unknown'
          ? {
              ...departed,
              state: 'traveling',
              location: departed.location ?? { id: chosenId, code: '', name: chosenName ?? `地点 #${chosenId}` }
            }
          : departed
        state.travel = makeTravelCache(nextStatus, today, now, { previous: cached })
        state.travelError = null
        const where = nextStatus.location?.name ?? chosenName
        state.nextTravelAttempt = nextStatus.arriveAt !== null && nextStatus.arriveAt > now
          ? nextStatus.arriveAt + TRAVEL_ARRIVE_BUFFER_MS
          : now + TRAVEL_RECHECK_MS
        return `已派出 Buddy 前往${where ? `「${where}」` : '旅行'}，到达后会自动领取奖励`
      }
      state.travel = makeTravelCache(status, today, now, { previous: cached })
      state.travelError = null
      state.nextTravelAttempt = now + TRAVEL_RECHECK_MS
      return '旅行状态未知，稍后再试'
    } catch (error) {
      const text = safeError(error, auth)
      if (text.includes('已经在旅行中')) {
        state.travelError = null
        state.nextTravelAttempt = now + TRAVEL_RECHECK_MS
        return 'Buddy 正在旅行中'
      }
      if (text.includes('还未到达') || text.includes('没有可领取的旅行奖励')) {
        state.travelError = null
        state.nextTravelAttempt = now + TRAVEL_RECHECK_MS
        return text
      }
      if (text.includes('今日已旅行过')) {
        state.travel = {
          date: today, state: 'idle', dailyLimitReached: true, noBuddy: false, doneDate: today,
          ...(cached?.locationId !== undefined ? { locationId: cached.locationId } : {}),
          ...(cached?.locationName ? { locationName: cached.locationName } : {}),
          updatedAt: now
        }
        state.travelError = null
        state.nextTravelAttempt = 0
        return text
      }
      if (text.includes('没有领养 Buddy')) {
        state.travel = {
          date: today, state: 'idle', dailyLimitReached: false, noBuddy: true,
          ...(cached?.locationId !== undefined ? { locationId: cached.locationId } : {}),
          ...(cached?.locationName ? { locationName: cached.locationName } : {}),
          updatedAt: now
        }
        state.travelError = null
        state.nextTravelAttempt = now + TRAVEL_NO_BUDDY_COOLDOWN_MS
        return text
      }
      state.travelError = text
      state.nextTravelAttempt = now + ERROR_COOLDOWN_MS
      return `猫猫旅行失败: ${text}`
    }
  }

  const cycle = async (forcePackages = false) => {
    await scanAccounts()
    for (const [id, state] of states) {
      if (disposed) break
      if (!state.auth) continue
      await refreshCredentials(id, state, false)
      if (disposed) break
      const balanceStatus = await refreshBalance(state, forcePackages)
      if (balanceStatus === 'rejected' && !disposed && config.autoRenew && state.saved && state.auth && canRenewAuth(state.auth) && state.nextRenewAttempt <= deps.now()) {
        await refreshCredentials(id, state, true)
        await refreshBalance(state, true)
      }
      await checkinAccount(state, false)
      await activityAccount(state, false)
      await redeemAccount(state, false)
      await travelAccount(state, false)
    }
    const current = stateFor(currentId)
    return liveError || current.balanceError
      ? `刷新失败: ${liveError ?? current.balanceError}`
      : `CodeBuddy 积分余额: ${current.balance?.formatted ?? '--'}`
  }

  const schedule = () => {
    if (timer !== null) clearTimeout(timer)
    if (disposed || !deps.schedulePoll) return
    const now = deps.now()
    let delayMs = config.refreshIntervalSeconds * 1000
    for (const state of states.values()) {
      if (!state.auth) continue
      const pending = state.nextTravelAttempt
      if (pending > now && pending - now < delayMs) delayMs = pending - now
    }
    timer = setTimeout(() => { timer = null; void runPoll() }, Math.max(1000, delayMs))
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      ;(timer as { unref?: () => void }).unref?.()
    }
  }

  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      if (disposed) throw new Error('插件已停用')
      busy = true
      await publish()
      try {
        return await task()
      } finally {
        busy = false
        if (!disposed) {
          await persist()
          await publish()
          schedule()
        }
      }
    })
    queue = run.catch(() => undefined)
    return run
  }

  const runPoll = (forcePackages = false): Promise<string> => {
    if (polling) return polling
    polling = enqueue(() => cycle(forcePackages)).catch(error => {
      message = safeError(error)
      return `刷新失败: ${message}`
    }).finally(() => { polling = null })
    return polling
  }

  const manualCheckin = (id?: string) => enqueue(async () => {
    await scanAccounts()
    const selected = states.get(id ?? currentId)
    if (!selected?.auth) return '账号凭证不可用，请先登录'
    return checkinAccount(selected, true)
  })

  const performAction = async (input: AccountAction) => {
    if (input.action === 'refresh') {
      message = null
      return cycle(true)
    }
    await scanAccounts()
    if (input.action === 'save') {
      if (!live) throw new Error('请先登录 CodeBuddy CLI')
      await vault.save(live)
      message = '已保存当前账号'
    } else if (input.action === 'import' || input.action === 'importBackups') {
      const paths = input.action === 'import' ? [input.path?.trim() ?? ''] : await deps.previousBackupPaths()
      if (!paths.length || paths.some(file => !file)) throw new Error('没有找到可导入的凭证文件')
      let imported = 0
      let failed = 0
      for (const file of paths) {
        try {
          await vault.save(await deps.readAuth({ customPath: file }))
          imported++
        } catch (error) {
          failed++
          if (input.action === 'import') throw error
        }
      }
      message = `已导入 ${imported} 个账号${failed ? `，${failed} 个文件导入失败` : ''}`
    } else {
      const id = input.id ?? ''
      const state = states.get(id)
      if (!state || (!state.saved && id !== currentId)) throw new Error('账号不存在')
      switch (input.action) {
        case 'remove': {
          const isCurrent = live !== null && id === currentId
          const canClearCli = isCurrent && isCliSessionPath(live.sourcePath)
          if (!state.saved && !canClearCli) {
            throw new Error('该账号来自自定义或桌面端凭证文件，请手动删除或修改对应凭证文件')
          }
          const wasSaved = state.saved
          if (wasSaved) {
            await vault.remove(id)
          } else if (metas[id]) {
            await vault.setMeta(id, {})
          }
          delete metas[id]
          if (canClearCli) {
            await deps.clearCliSession(live!)
            live = null
            currentId = CURRENT_ACCOUNT_KEY
            states.delete(id)
            message = wasSaved ? '已移除账号并清除本机 CLI 凭证' : '已清除本机 CLI 凭证'
          } else if (isCurrent) {
            state.saved = false
            state.renewError = null
            state.nextRenewAttempt = 0
            state.pendingRenewal = undefined
            message = '已移除保存的账号（当前仍从本地非 CLI 凭证文件读取）'
          } else {
            states.delete(id)
            message = '已移除保存的账号'
          }
          break
        }
        case 'switch':
          if (!state.saved || !state.auth) throw new Error('请先选择已保存的账号')
          if (live && !isCliSessionPath(live.sourcePath)) {
            throw new Error('请将凭证路径设为 CodeBuddy CLI 的登录文件后再切换')
          }
          if (!live || id !== currentId) {
            if (live) await vault.save(live)
            const expired = state.auth.expiresAt !== null && state.auth.expiresAt <= deps.now()
            if (expired || (config.autoRenew && shouldRenewAuth(state.auth, deps.now()))) {
              await refreshCredentials(id, state, true)
              if (state.renewError) throw new Error(state.renewError)
            }
            if (live) {
              await deps.replaceCurrentSession(live, state.auth!)
            } else {
              const destination = config.authFilePath.trim()
                ? getPrimaryCodeBuddyAuthPath({ customPath: config.authFilePath })
                : getPrimaryCodeBuddyAuthPath()
              if (!isCliSessionPath(destination)) {
                throw new Error('请将凭证路径设为 CodeBuddy CLI 的登录文件后再切换')
              }
              await deps.installCliSession(state.auth!, destination)
            }
          }
          await syncWorkBuddy(state.auth!)
          message = config.syncWorkBuddyDesktop ? '已切换账号并同步 WorkBuddy 桌面端' : '已切换账号'
          break
        case 'checkin':
          message = await checkinAccount(state, true)
          break
        case 'activity':
          message = await activityAccount(state, true)
          break
        case 'travel':
          message = await travelAccount(state, true, input.locationId)
          break
        case 'renew':
          if (!state.saved || !state.auth) throw new Error('请先保存账号')
          await refreshCredentials(id, state, true)
          message = state.renewError ?? '凭证续期成功'
          break
        default:
          throw new Error('未知账号操作')
      }
    }
    if (input.action === 'remove' || input.action === 'checkin' || input.action === 'activity' ||
      input.action === 'renew' || input.action === 'travel') {
      await scanAccounts()
    } else {
      await cycle()
    }
    return message
  }

  try { config = parseConfig(await orca.settings.get()) } catch { /* Use defaults. */ }
  try {
    const stored = await orca.storage.get(ACCOUNT_STATE_KEY)
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const [id, raw] of Object.entries(stored)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const state = stateFor(id)
        state.balance = parseBalanceCache(raw.balance)
        state.checkin = parseCheckinCache(raw.checkin)
        state.activity = parseActivityCache(raw.activity)
        state.redeem = parseRedeemCache(raw.redeem)
        state.travel = parseTravelCache(raw.travel)
        state.packages = parseStoredCreditPackages(raw.packages)
        state.packagesUpdatedAt = typeof raw.packagesUpdatedAt === 'number' && Number.isFinite(raw.packagesUpdatedAt)
          ? raw.packagesUpdatedAt
          : 0
      }
    } else {
      const legacy = stateFor(CURRENT_ACCOUNT_KEY)
      legacy.balance = parseBalanceCache(await orca.storage.get(STORAGE_CACHE_KEY))
      legacy.checkin = parseCheckinCache(await orca.storage.get(STORAGE_CHECKIN_KEY))
    }
  } catch (error) { orca.log(`读取缓存失败: ${safeError(error)}`) }
  try { metas = await vault.metaAll() } catch (error) { orca.log(`读取账号信息失败: ${safeError(error)}`) }
  try { await scanAccounts() } catch (error) { orca.log(`扫描账号失败: ${safeError(error)}`) }

  disposables.push(
    orca.settings.onDidChange(() => {
      void (async () => {
        if (disposed) return
        try { config = parseConfig(await orca.settings.get()); await runPoll() }
        catch (error) { orca.log(safeError(error)) }
      })()
    }),
    orca.commands.register(REFRESH_COMMAND_ID, () => runPoll(true)),
    orca.commands.register(CHECKIN_COMMAND_ID, () => manualCheckin()),
    orca.commands.register('open-accounts', async (_args, { signal }) => {
      try {
        await deps.openPanel(signal)
      } catch (error) {
        return `打开账号管理失败: ${safeError(error)}`
      }
    }),
    orca.panels.handle('accounts.list', () => snapshot()),
    orca.panels.handle('accounts.loginStart', async () => {
      try {
        return await deps.startLogin(requestOptions)
      } catch (error) {
        throw new Error(safeError(error))
      }
    }),
    orca.panels.handle('accounts.loginPoll', async (input, context) => {
      if (!input || typeof input.state !== 'string' || !input.state.trim()) throw new Error('登录会话无效')
      const combined = combineAbortSignals(lifecycle.signal, context.signal)
      try {
        const result = await deps.waitLogin(input.state.trim(), {
          ...requestOptions,
          signal: combined.signal,
          waitTimeoutMs: 20_000,
          timeoutMs: 8_000
        })
        if (result.status === 'pending') return { status: 'pending' as const }
        const auth = result.auth
        if (!auth.accountId) throw new Error('登录账号缺少 UID')
        return await enqueue(async () => {
          const previousLive = live
          let previousSaved: AuthInfo | null = null
          if (previousLive && previousLive.domain === 'www.codebuddy.cn' && previousLive.accountId) {
            try {
              previousSaved = await vault.save(previousLive)
            } catch (error) {
              orca.log(`保存切换前账号失败: ${safeError(error, previousLive)}`)
            }
          }
          const saved = await vault.save(auth)
          const destination = config.authFilePath.trim()
            ? getPrimaryCodeBuddyAuthPath({ customPath: config.authFilePath })
            : previousLive && isCliSessionPath(previousLive.sourcePath)
              ? previousLive.sourcePath
              : getPrimaryCodeBuddyAuthPath()
          try {
            await deps.installCliSession(saved, destination)
          } catch (error) {
            throw new Error(`写入 CodeBuddy CLI 凭证失败：${safeError(error, saved)}`)
          }
          await syncWorkBuddy(saved)
          live = { ...saved, sourcePath: destination }
          liveError = null
          currentId = accountKey(live)
          if (previousSaved && previousLive) {
            const previousId = accountKey(previousLive)
            if (previousId !== currentId) {
              const previousState = stateFor(previousId)
              previousState.saved = true
              if (!previousState.auth || (previousSaved.lastRefreshTime ?? 0) >= (previousState.auth.lastRefreshTime ?? 0)) {
                previousState.auth = previousSaved
              }
            }
          }
          const state = stateFor(currentId)
          state.saved = true
          state.auth = saved
          state.renewError = null
          state.nextRenewAttempt = 0
          await refreshBalance(state, false)
          const accountName = saved.accountName ?? currentId.split(':')[1]?.slice(0, 8) ?? 'CodeBuddy 账号'
          message = config.syncWorkBuddyDesktop ? `已登录并同步两端账号：${accountName}` : `已登录账号：${accountName}`
          return { status: 'saved' as const, snapshot: snapshot(), accountId: currentId, accountName }
        })
      } catch (error) {
        throw new Error(safeError(error))
      } finally {
        combined.dispose()
      }
    }),
    orca.panels.handle('accounts.export', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择要导出的账号')
      const auth = await vault.get(input.id)
      if (!auth.session) throw new Error('账号凭证内容为空')
      const safeName = auth.accountName?.replace(/[^\p{L}\p{N}_-]+/gu, '-') || input.id.split(':')[1]
      return {
        fileName: `codebuddy-${safeName}.info`,
        data: JSON.stringify(auth.session, null, 2)
      }
    }),
    orca.panels.handle('accounts.exportAll', async () => {
      const ids = await vault.ids()
      const accounts = []
      for (const id of ids) accounts.push((await vault.get(id)).session)
      if (accounts.length === 0) throw new Error('没有已保存的账号可导出')
      const allMeta = await vault.metaAll()
      const metadata: Record<string, AccountMeta> = {}
      for (const id of ids) if (allMeta[id]) metadata[id] = allMeta[id]
      const date = new Date(deps.now()).toISOString().slice(0, 10)
      return {
        fileName: `codebuddy-accounts-${date}.json`,
        data: JSON.stringify({
          format: 'codebuddy-account-backup',
          version: 1,
          accounts,
          ...(Object.keys(metadata).length > 0 ? { metadata } : {})
        }, null, 2)
      }
    }),
    orca.panels.handle('accounts.importFile', async input => {
      if (!input || typeof input.data !== 'string' || input.data.length > 1024 * 1024) {
        throw new Error('凭证文件无效或超过 1 MiB')
      }
      const parsed: unknown = JSON.parse(input.data)
      const object = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : null
      const sessions = object?.format === 'codebuddy-account-backup' && object.version === 1
        ? object.accounts
        : [parsed]
      if (!Array.isArray(sessions) || sessions.length === 0 || sessions.length > 50) {
        throw new Error('账号备份文件格式异常或账号数超出限制')
      }
      const imported = sessions.map(session => parseAuthSession(session, '导入的凭证文件'))
      if (imported.some(auth => auth.domain !== 'www.codebuddy.cn' || !auth.session)) {
        throw new Error('备份文件包含不支持的账号凭证')
      }
      const importedMeta = object?.format === 'codebuddy-account-backup' && object.version === 1 &&
        object.metadata && typeof object.metadata === 'object' && !Array.isArray(object.metadata)
        ? object.metadata as Record<string, unknown>
        : null
      for (const auth of imported) {
        await vault.save(auth)
        if (auth.accountId && importedMeta && Object.prototype.hasOwnProperty.call(importedMeta, auth.accountId)) {
          const savedMeta = await vault.setMeta(auth.accountId, importedMeta[auth.accountId])
          if (Object.keys(savedMeta).length > 0) metas[auth.accountId] = savedMeta
          else delete metas[auth.accountId]
        }
      }
      message = `已导入 ${imported.length} 个账号`
      await cycle()
      return snapshot()
    }),
    orca.panels.handle('accounts.updateMeta', async (input: AccountMetaInput) => {
      if (!input || typeof input.id !== 'string') throw new Error('账号不存在')
      try {
        await enqueue(async () => {
          await scanAccounts()
          const state = states.get(input.id)
          if (!state || (!state.saved && input.id !== currentId)) throw new Error('账号不存在')
          const savedMeta = await vault.setMeta(input.id, input)
          if (Object.keys(savedMeta).length > 0) metas[input.id] = savedMeta
          else delete metas[input.id]
          message = '账号信息已更新'
        })
      } catch (error) {
        message = safeError(error)
        await publish()
      }
      return snapshot()
    }),
    orca.panels.handle('accounts.invite', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      const state = states.get(input.id)
      if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
      try {
        return await deps.fetchInvite(state.auth, requestOptions)
      } catch (error) {
        throw new Error(safeError(error, state.auth))
      }
    }),
    orca.panels.handle('accounts.inviteRecords', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      const state = states.get(input.id)
      if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
      try {
        return await deps.fetchInviteRecords(state.auth, requestOptions)
      } catch (error) {
        throw new Error(safeError(error, state.auth))
      }
    }),
    orca.panels.handle('accounts.calendar', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      const state = states.get(input.id)
      if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
      try {
        const calendar = await deps.fetchActivityCalendar(state.auth, requestOptions)
        if (calendar.redemption) {
          const today = getBeijingDateString(deps.now())
          state.redeem = makeRedeemCache(
            calendar.streak.days,
            calendar.redemption,
            today,
            calendar.today.date === today && calendar.today.active,
            deps.now()
          )
        }
        return { ...calendar, autoRedeem: config.autoRedeem }
      } catch (error) {
        throw new Error(safeError(error, state.auth))
      }
    }),
    orca.panels.handle('accounts.redeem', async input => {
      if (!input || typeof input.id !== 'string' || typeof input.tier !== 'string') {
        throw new Error('兑换参数无效')
      }
      const tier = input.tier.trim() as ActivityRedeemTierKey
      if (!VALID_REDEEM_TIERS.includes(tier)) throw new Error('连登奖励档位无效')
      try {
        return await enqueue(async () => {
          await scanAccounts()
          const state = states.get(input.id)
          if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
          const result = await deps.redeemActivityTier(state.auth, tier, requestOptions)
          if (result.creditGranted > 0) await refreshBalance(state, true)
          const [calendar, lottery] = await Promise.all([
            deps.fetchActivityCalendar(state.auth, requestOptions)
              .then(data => ({ ...data, autoRedeem: config.autoRedeem }))
              .catch(error => {
                orca.log(`兑换后刷新活跃日历失败: ${safeError(error, state.auth)}`)
                return null
              }),
            deps.fetchActivityLottery(state.auth, 1, LOTTERY_PAGE_SIZE, requestOptions).catch(error => {
              orca.log(`兑换后刷新抽奖状态失败: ${safeError(error, state.auth)}`)
              return null
            })
          ])
          const today = getBeijingDateString(deps.now())
          if (calendar?.redemption) {
            state.redeem = makeRedeemCache(
              calendar.streak.days,
              calendar.redemption,
              today,
              calendar.today.date === today && calendar.today.active,
              deps.now()
            )
          } else if (state.redeem) {
            state.redeem = {
              ...state.redeem,
              availableTiers: state.redeem.availableTiers.filter(item => item !== tier),
              claimedTiers: state.redeem.claimedTiers.includes(tier)
                ? [...state.redeem.claimedTiers]
                : [...state.redeem.claimedTiers, tier],
              updatedAt: deps.now()
            }
          }
          state.redeemError = null
          state.nextRedeemAttempt = 0
          message = result.message
          return { message: result.message, result, calendar, lottery }
        })
      } catch (error) {
        throw new Error(safeError(error, states.get(input.id)?.auth))
      }
    }),
    orca.panels.handle('accounts.lottery', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      const state = states.get(input.id)
      if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
      const page = typeof input.page === 'number' && Number.isFinite(input.page)
        ? Math.max(1, Math.floor(input.page))
        : 1
      try {
        return await deps.fetchActivityLottery(state.auth, page, LOTTERY_PAGE_SIZE, requestOptions)
      } catch (error) {
        throw new Error(safeError(error, state.auth))
      }
    }),
    orca.panels.handle('accounts.lotteryDraw', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      try {
        return await enqueue(async () => {
          await scanAccounts()
          const state = states.get(input.id)
          if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
          const result = await deps.drawActivityLottery(state.auth, requestOptions)
          if (result.prizeType === 'credit' || result.creditAmount > 0) await refreshBalance(state, true)
          let lottery: ActivityLottery | null = null
          try {
            lottery = await deps.fetchActivityLottery(state.auth, 1, LOTTERY_PAGE_SIZE, requestOptions)
          } catch (error) {
            orca.log(`抽奖后刷新记录失败: ${safeError(error, state.auth)}`)
          }
          message = result.message
          return { message: result.message, lottery }
        })
      } catch (error) {
        throw new Error(safeError(error, states.get(input.id)?.auth))
      }
    }),
    orca.panels.handle('accounts.usage', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      const state = states.get(input.id)
      if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
      const page = typeof input.page === 'number' && Number.isFinite(input.page)
        ? Math.max(1, Math.floor(input.page))
        : 1
      try {
        return await deps.fetchCreditUsage(state.auth, page, USAGE_PAGE_SIZE, requestOptions)
      } catch (error) {
        throw new Error(safeError(error, state.auth))
      }
    }),
    orca.panels.handle('accounts.makeup', async input => {
      if (!input || typeof input.id !== 'string' || typeof input.date !== 'string') {
        throw new Error('补签参数无效')
      }
      const date = input.date.trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('补签日期格式无效')
      try {
        return await enqueue(async () => {
          await scanAccounts()
          const state = states.get(input.id)
          if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
          await deps.useActivityMakeupCard(state.auth, date, requestOptions)
          let calendar: ActivityCalendar | null = null
          try {
            const refreshed = await deps.fetchActivityCalendar(state.auth, requestOptions)
            calendar = { ...refreshed, autoRedeem: config.autoRedeem }
          } catch (error) {
            orca.log(`补签后刷新活跃日历失败: ${safeError(error, state.auth)}`)
          }
          if (calendar) {
            const today = getBeijingDateString(deps.now())
            state.activity = {
              date: today,
              active: calendar.today.active,
              triggered: state.activity?.date === today ? state.activity.triggered : false,
              ...(calendar.today.score > 0 ? { score: calendar.today.score } : {}),
              updatedAt: deps.now()
            }
            if (calendar.redemption) {
              state.redeem = makeRedeemCache(
                calendar.streak.days,
                calendar.redemption,
                today,
                calendar.today.date === today && calendar.today.active,
                deps.now()
              )
            }
            state.activityError = null
            state.nextActivityAttempt = 0
            state.activityRecheckDelay = 0
          }
          const resultMessage = calendar ? `已补签 ${date}` : `已补签 ${date}，但刷新日历失败`
          message = resultMessage
          return { calendar, message: resultMessage }
        })
      } catch (error) {
        throw new Error(safeError(error, states.get(input.id)?.auth))
      }
    }),
    orca.panels.handle('accounts.travel', async input => {
      if (!input || typeof input.id !== 'string') throw new Error('请选择账号')
      const state = states.get(input.id)
      if (!state?.auth) throw new Error('账号凭证不可用，请先登录或保存该账号')
      try {
        const [status, travelConfig, buddy] = await Promise.all([
          deps.fetchTravelStatus(state.auth, requestOptions),
          deps.fetchTravelConfig(state.auth, requestOptions).catch(error => {
            orca.log(`读取旅行地点失败: ${safeError(error, state.auth)}`)
            return { locations: [] } as TravelConfigResult
          }),
          deps.fetchBuddyInfo(state.auth, requestOptions).catch(error => {
            orca.log(`读取 Buddy 信息失败: ${safeError(error, state.auth)}`)
            return null
          })
        ])
        const view: TravelView = {
          status,
          locations: travelConfig.locations,
          buddy,
          autoTravel: config.autoTravel
        }
        return view
      } catch (error) {
        throw new Error(safeError(error, state.auth))
      }
    }),
    orca.panels.handle('accounts.action', async input => {
      try {
        await enqueue(() => performAction(input))
      } catch (error) {
        message = safeError(error)
        await publish()
      }
      return snapshot()
    })
  )

  activeSession = {
    dispose: async () => {
      disposed = true
      lifecycle.abort()
      if (timer !== null) clearTimeout(timer)
      for (const disposable of disposables) disposable.dispose()
      await queue
    }
  }

  await publish()
  void runPoll()
}

export async function deactivate(): Promise<void> {
  if (activeSession) {
    const previous = activeSession
    activeSession = null
    await previous.dispose()
  }
}
