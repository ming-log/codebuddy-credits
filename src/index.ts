import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import {
  fetchCheckinStatus,
  fetchCreditBalance,
  submitDailyCheckin,
  type ApiRequestOptions,
  type CheckinStatusResult,
  type DailyCheckinResult,
  type FetchBalanceResult
} from './api.ts'
import { readCodeBuddyAuth, type AuthInfo, type ReadAuthOptions } from './auth.ts'
import {
  buildCheckinTooltip,
  buildTooltip,
  CHECKIN_COMMAND_ID,
  CHECKIN_STATUS_BAR_ITEM_ID,
  DEFAULT_CONFIG,
  formatCredit,
  formatStatusText,
  getBeijingDateString,
  parseBalanceCache,
  parseCheckinCache,
  parseConfig,
  REFRESH_COMMAND_ID,
  resolveTone,
  shouldShowCheckinButton,
  STATUS_BAR_ITEM_ID,
  STORAGE_CACHE_KEY,
  STORAGE_CHECKIN_KEY,
  type BalanceCache,
  type CheckinCache,
  type PluginConfig
} from './config.ts'

const CHECKIN_ERROR_COOLDOWN_MS = 10 * 60 * 1000

export interface RuntimeDeps {
  readAuth: (options?: ReadAuthOptions) => Promise<AuthInfo>
  fetchBalance: (
    auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
    options?: ApiRequestOptions
  ) => Promise<FetchBalanceResult>
  fetchCheckinStatus: (
    auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
    options?: ApiRequestOptions
  ) => Promise<CheckinStatusResult>
  submitDailyCheckin: (
    auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
    options?: ApiRequestOptions
  ) => Promise<DailyCheckinResult>
  now: () => number
  schedulePoll: boolean
}

const DEFAULT_RUNTIME_DEPS: RuntimeDeps = {
  readAuth: readCodeBuddyAuth,
  fetchBalance: fetchCreditBalance,
  fetchCheckinStatus,
  submitDailyCheckin,
  now: () => Date.now(),
  schedulePoll: true
}

let runtimeDeps: RuntimeDeps = { ...DEFAULT_RUNTIME_DEPS }

export function setRuntimeDepsForTest(overrides: Partial<RuntimeDeps>): void {
  runtimeDeps = { ...DEFAULT_RUNTIME_DEPS, ...overrides }
}

export function resetRuntimeDepsForTest(): void {
  runtimeDeps = { ...DEFAULT_RUNTIME_DEPS }
}

interface ActiveSession {
  dispose: () => void
}

let activeSession: ActiveSession | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (activeSession) {
    activeSession.dispose()
    activeSession = null
  }

  let disposed = false
  let config: PluginConfig = { ...DEFAULT_CONFIG }
  let cache: BalanceCache | null = null
  let checkinCache: CheckinCache | null = null
  let lastError: string | null = null
  let lastCheckinError: string | null = null
  let lastCheckinAttemptFailedAt = 0
  let refreshing = false
  let checkingIn = false
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let activeRefreshAbort: AbortController | null = null
  let activeCheckinAbort: AbortController | null = null
  let inFlightRefresh: Promise<{ ok: boolean; message: string }> | null = null
  let inFlightCheckin: Promise<{ ok: boolean; message: string }> | null = null
  let inFlightCheckinManual = false
  const disposables: Disposable[] = []

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  const persistCheckinCache = async (next: CheckinCache) => {
    checkinCache = next
    try {
      await orca.storage.set(STORAGE_CHECKIN_KEY, {
        date: next.date,
        checkedIn: next.checkedIn,
        active: next.active,
        ...(next.credit !== undefined ? { credit: next.credit } : {}),
        ...(next.streakDays !== undefined ? { streakDays: next.streakDays } : {}),
        updatedAt: next.updatedAt
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`storage.set(${STORAGE_CHECKIN_KEY}) failed: ${msg}`)
    }
  }

  const updateBalanceStatusBar = async () => {
    if (disposed) {
      return
    }
    const todayDate = getBeijingDateString(runtimeDeps.now())
    const text = refreshing
      ? formatStatusText(config.labelPrefix, cache ? `${cache.formatted}...` : '刷新中...')
      : formatStatusText(config.labelPrefix, cache ? cache.formatted : '--')

    const tone = cache ? resolveTone(cache.credits, config) : 'neutral'
    const tooltip = buildTooltip({
      cache,
      checkin: checkinCache,
      todayDate,
      lastError,
      lastCheckinError,
      refreshing,
      config
    })

    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ITEM_ID,
        text,
        tone,
        tooltip,
        visible: true
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`statusBar.update(balance) failed: ${msg}`)
    }
  }

  const updateCheckinStatusBar = async () => {
    if (disposed) {
      return
    }
    const todayDate = getBeijingDateString(runtimeDeps.now())
    const visible = shouldShowCheckinButton(checkinCache, todayDate)
    const text = checkingIn ? 'CB签到...' : 'CB签到'
    const tooltip = buildCheckinTooltip({
      checkin: checkinCache,
      lastCheckinError,
      checkingIn
    })

    try {
      await orca.host.call('statusBar.update', {
        id: CHECKIN_STATUS_BAR_ITEM_ID,
        text,
        tone: 'accent',
        tooltip,
        visible
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`statusBar.update(checkin) failed: ${msg}`)
    }
  }

  const updateAllStatusBar = async () => {
    await updateBalanceStatusBar()
    await updateCheckinStatusBar()
  }

  const scheduleNextPoll = () => {
    clearPollTimer()
    if (disposed || !runtimeDeps.schedulePoll) {
      return
    }
    const delayMs = config.refreshIntervalSeconds * 1000
    pollTimer = setTimeout(() => {
      pollTimer = null
      void runPollCycle()
    }, delayMs)
    if (typeof pollTimer === 'object' && pollTimer !== null && 'unref' in pollTimer) {
      ;(pollTimer as { unref?: () => void }).unref?.()
    }
  }

  const runRefresh = async (options: {
    manual: boolean
    force?: boolean
    signal?: AbortSignal
  }): Promise<{ ok: boolean; message: string }> => {
    if (inFlightRefresh) {
      if (!options.force) {
        return inFlightRefresh
      }
      await inFlightRefresh
    }

    const task = (async () => {
      if (disposed) {
        return { ok: false, message: '插件已停用' }
      }

      refreshing = true
      if (options.manual) {
        await updateBalanceStatusBar()
      }

      const controller = new AbortController()
      activeRefreshAbort = controller

      const onCallerAbort = () => controller.abort()
      if (options.signal) {
        if (options.signal.aborted) {
          controller.abort()
        } else {
          options.signal.addEventListener('abort', onCallerAbort, { once: true })
        }
      }

      try {
        const auth = await runtimeDeps.readAuth({ customPath: config.authFilePath })
        const result = await runtimeDeps.fetchBalance(auth, {
          signal: controller.signal,
          now: runtimeDeps.now
        })

        if (disposed) {
          return { ok: false, message: '插件已停用' }
        }

        const nextCache: BalanceCache = auth.accountName
          ? {
              credits: result.credits,
              formatted: result.formatted,
              updatedAt: runtimeDeps.now(),
              accountName: auth.accountName
            }
          : {
              credits: result.credits,
              formatted: result.formatted,
              updatedAt: runtimeDeps.now()
            }

        cache = nextCache
        lastError = null
        refreshing = false

        try {
          await orca.storage.set(STORAGE_CACHE_KEY, {
            credits: nextCache.credits,
            formatted: nextCache.formatted,
            updatedAt: nextCache.updatedAt,
            ...(nextCache.accountName ? { accountName: nextCache.accountName } : {})
          })
        } catch (storageErr) {
          const msg = storageErr instanceof Error ? storageErr.message : String(storageErr)
          orca.log(`storage.set(${STORAGE_CACHE_KEY}) failed: ${msg}`)
        }

        await updateBalanceStatusBar()
        return { ok: true, message: `CodeBuddy 积分余额: ${nextCache.formatted}` }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err)
        if (!disposed) {
          lastError = errorMessage
          refreshing = false
          orca.log(`refresh failed: ${errorMessage}`)
          await updateBalanceStatusBar()
        }
        return { ok: false, message: `刷新失败: ${errorMessage}` }
      } finally {
        if (options.signal) {
          options.signal.removeEventListener('abort', onCallerAbort)
        }
        if (activeRefreshAbort === controller) {
          activeRefreshAbort = null
        }
        inFlightRefresh = null
        scheduleNextPoll()
      }
    })()

    inFlightRefresh = task
    return task
  }

  const notifyAutoCheckinSuccess = async (credit: number, streakDays: number) => {
    if (disposed || !config.notifyOnCheckin) {
      return
    }
    const details: string[] = []
    if (credit > 0) {
      details.push(`获得 +${formatCredit(credit)} 积分`)
    }
    if (streakDays > 0) {
      details.push(`已连续签到 ${streakDays} 天`)
    }
    if (cache) {
      details.push(`当前余额 ${cache.formatted}`)
    }
    const body = details.length > 0 ? details.join('，') : '已完成今日签到。'
    try {
      await orca.host.call('notifications.show', {
        title: 'WorkBuddy 自动签到成功',
        body
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`notifications.show failed: ${msg}`)
    }
  }

  const runCheckin = async (options: {
    manual: boolean
    signal?: AbortSignal
  }): Promise<{ ok: boolean; message: string }> => {
    if (inFlightCheckin) {
      if (options.manual && !inFlightCheckinManual) {
        await inFlightCheckin
      } else {
        return inFlightCheckin
      }
    }

    inFlightCheckinManual = options.manual
    const task = (async () => {
      if (disposed) {
        return { ok: false, message: '插件已停用' }
      }

      checkingIn = true
      if (options.manual) {
        await updateCheckinStatusBar()
      }

      const controller = new AbortController()
      activeCheckinAbort = controller

      const onCallerAbort = () => controller.abort()
      if (options.signal) {
        if (options.signal.aborted) {
          controller.abort()
        } else {
          options.signal.addEventListener('abort', onCallerAbort, { once: true })
        }
      }

      try {
        const auth = await runtimeDeps.readAuth({ customPath: config.authFilePath })
        const nowMs = runtimeDeps.now()
        const todayDate = getBeijingDateString(nowMs)

        if (options.manual) {
          const result = await runtimeDeps.submitDailyCheckin(auth, {
            signal: controller.signal,
            now: runtimeDeps.now
          })
          if (disposed) {
            return { ok: false, message: '插件已停用' }
          }

          let credit = result.credit
          let streakDays = result.streakDays

          if (result.status === 'already_checked_in') {
            try {
              const status = await runtimeDeps.fetchCheckinStatus(auth, {
                signal: controller.signal,
                now: runtimeDeps.now
              })
              credit = status.todayCredit || status.dailyCredit
              streakDays = status.streakDays
            } catch {
              // Best-effort status lookup; keep existing cached details if unavailable
              credit = checkinCache?.date === todayDate ? (checkinCache.credit ?? 0) : 0
              streakDays = checkinCache?.date === todayDate ? (checkinCache.streakDays ?? 0) : 0
            }
          } else {
            if (!credit && checkinCache?.date === todayDate && checkinCache.credit) {
              credit = checkinCache.credit
            }
          }

          lastCheckinError = null
          lastCheckinAttemptFailedAt = 0
          checkingIn = false

          await persistCheckinCache({
            date: todayDate,
            checkedIn: true,
            active: true,
            ...(credit > 0 ? { credit } : {}),
            ...(streakDays > 0 ? { streakDays } : {}),
            updatedAt: runtimeDeps.now()
          })
          await updateAllStatusBar()

          if (result.status === 'checked_in') {
            await runRefresh({ manual: false, force: true })
            const balanceSuffix = cache ? `，当前余额 ${cache.formatted}` : ''
            return { ok: true, message: `${result.message}${balanceSuffix}` }
          }

          const streakSuffix = streakDays > 0 ? `（连续 ${streakDays} 天）` : ''
          return { ok: true, message: `${result.message}${streakSuffix}` }
        }

        // Background status check & optional auto check-in
        const status = await runtimeDeps.fetchCheckinStatus(auth, {
          signal: controller.signal,
          now: runtimeDeps.now
        })
        if (disposed) {
          return { ok: false, message: '插件已停用' }
        }

        if (!status.active) {
          lastCheckinError = null
          lastCheckinAttemptFailedAt = 0
          checkingIn = false
          await persistCheckinCache({
            date: todayDate,
            checkedIn: false,
            active: false,
            updatedAt: runtimeDeps.now()
          })
          await updateAllStatusBar()
          return { ok: true, message: '当前无签到活动' }
        }

        if (status.todayCheckedIn) {
          const credit = status.todayCredit || status.dailyCredit
          lastCheckinError = null
          lastCheckinAttemptFailedAt = 0
          checkingIn = false
          await persistCheckinCache({
            date: todayDate,
            checkedIn: true,
            active: true,
            ...(credit > 0 ? { credit } : {}),
            ...(status.streakDays > 0 ? { streakDays: status.streakDays } : {}),
            updatedAt: runtimeDeps.now()
          })
          await updateAllStatusBar()
          return { ok: true, message: '今日已签到' }
        }

        if (!config.autoCheckin) {
          lastCheckinError = null
          lastCheckinAttemptFailedAt = 0
          checkingIn = false
          await persistCheckinCache({
            date: todayDate,
            checkedIn: false,
            active: true,
            ...(status.dailyCredit > 0 ? { credit: status.dailyCredit } : {}),
            ...(status.streakDays > 0 ? { streakDays: status.streakDays } : {}),
            updatedAt: runtimeDeps.now()
          })
          await updateAllStatusBar()
          return { ok: true, message: '今日未签到（已显示签到按钮）' }
        }

        // Active, not yet checked in, and autoCheckin enabled -> submit automatically
        const submitResult = await runtimeDeps.submitDailyCheckin(auth, {
          signal: controller.signal,
          now: runtimeDeps.now
        })
        if (disposed) {
          return { ok: false, message: '插件已停用' }
        }

        const awardedCredit =
          submitResult.status === 'checked_in'
            ? submitResult.credit || status.dailyCredit
            : status.todayCredit || status.dailyCredit
        const streakDays =
          submitResult.status === 'checked_in'
            ? submitResult.streakDays || status.streakDays + 1
            : status.streakDays

        lastCheckinError = null
        lastCheckinAttemptFailedAt = 0
        checkingIn = false

        await persistCheckinCache({
          date: todayDate,
          checkedIn: true,
          active: true,
          ...(awardedCredit > 0 ? { credit: awardedCredit } : {}),
          ...(streakDays > 0 ? { streakDays } : {}),
          updatedAt: runtimeDeps.now()
        })
        await updateAllStatusBar()

        if (submitResult.status === 'checked_in') {
          await runRefresh({ manual: false, force: true })
          await notifyAutoCheckinSuccess(awardedCredit, streakDays)
        }

        return { ok: true, message: submitResult.message }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err)
        if (!disposed) {
          lastCheckinError = errorMessage
          if (!options.manual) {
            lastCheckinAttemptFailedAt = runtimeDeps.now()
          }
          checkingIn = false
          orca.log(`checkin failed: ${errorMessage}`)
          await updateAllStatusBar()
        }
        return { ok: false, message: `签到失败: ${errorMessage}` }
      } finally {
        if (options.signal) {
          options.signal.removeEventListener('abort', onCallerAbort)
        }
        if (activeCheckinAbort === controller) {
          activeCheckinAbort = null
        }
        inFlightCheckin = null
        inFlightCheckinManual = false
      }
    })()

    inFlightCheckin = task
    return task
  }

  const maybeSyncCheckin = () => {
    if (disposed) {
      return
    }
    const nowMs = runtimeDeps.now()
    const todayDate = getBeijingDateString(nowMs)

    if (checkinCache && checkinCache.date === todayDate) {
      if (checkinCache.checkedIn || !checkinCache.active) {
        return
      }
      if (!config.autoCheckin) {
        return
      }
    }

    if (
      lastCheckinAttemptFailedAt > 0 &&
      nowMs - lastCheckinAttemptFailedAt < CHECKIN_ERROR_COOLDOWN_MS
    ) {
      return
    }

    void runCheckin({ manual: false })
  }

  const runPollCycle = async () => {
    await runRefresh({ manual: false })
    maybeSyncCheckin()
  }

  const loadSettings = async () => {
    try {
      const raw = await orca.settings.get()
      config = parseConfig(raw)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`settings.get failed: ${msg}`)
      config = { ...DEFAULT_CONFIG }
    }
  }

  const loadCaches = async () => {
    try {
      const rawBalance = await orca.storage.get(STORAGE_CACHE_KEY)
      cache = parseBalanceCache(rawBalance)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`storage.get(${STORAGE_CACHE_KEY}) failed: ${msg}`)
      cache = null
    }

    try {
      const rawCheckin = await orca.storage.get(STORAGE_CHECKIN_KEY)
      checkinCache = parseCheckinCache(rawCheckin)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`storage.get(${STORAGE_CHECKIN_KEY}) failed: ${msg}`)
      checkinCache = null
    }
  }

  await loadSettings()
  await loadCaches()

  disposables.push(
    orca.settings.onDidChange((change) => {
      void (async () => {
        const previousAuthPath = config.authFilePath
        const previousAutoCheckin = config.autoCheckin
        await loadSettings()
        if (disposed) {
          return
        }
        await updateAllStatusBar()
        if (change.key === 'authFilePath' && config.authFilePath !== previousAuthPath) {
          lastCheckinAttemptFailedAt = 0
          void runPollCycle()
        } else if (change.key === 'autoCheckin' && config.autoCheckin && !previousAutoCheckin) {
          lastCheckinAttemptFailedAt = 0
          maybeSyncCheckin()
        } else {
          scheduleNextPoll()
        }
      })()
    })
  )

  disposables.push(
    orca.commands.register(REFRESH_COMMAND_ID, async (_args, context) => {
      const outcome = await runRefresh({ manual: true, signal: context.signal })
      return outcome.message
    })
  )

  disposables.push(
    orca.commands.register(CHECKIN_COMMAND_ID, async (_args, context) => {
      const outcome = await runCheckin({ manual: true, signal: context.signal })
      return outcome.message
    })
  )

  activeSession = {
    dispose: () => {
      disposed = true
      clearPollTimer()
      activeRefreshAbort?.abort()
      activeRefreshAbort = null
      activeCheckinAbort?.abort()
      activeCheckinAbort = null
      while (disposables.length > 0) {
        const d = disposables.pop()
        try {
          d?.dispose()
        } catch {
          // ignore cleanup errors
        }
      }
    }
  }

  await updateAllStatusBar()

  void runRefresh({ manual: false })
  maybeSyncCheckin()
}

export function deactivate(): void {
  if (activeSession) {
    activeSession.dispose()
    activeSession = null
  }
}
