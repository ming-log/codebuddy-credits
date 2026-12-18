import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { fetchCreditBalance, type FetchBalanceOptions, type FetchBalanceResult } from './api.ts'
import { readCodeBuddyAuth, type AuthInfo, type ReadAuthOptions } from './auth.ts'
import {
  buildTooltip,
  DEFAULT_CONFIG,
  formatStatusText,
  parseBalanceCache,
  parseConfig,
  REFRESH_COMMAND_ID,
  resolveTone,
  STATUS_BAR_ITEM_ID,
  STORAGE_CACHE_KEY,
  type BalanceCache,
  type PluginConfig
} from './config.ts'

export interface RuntimeDeps {
  readAuth: (options?: ReadAuthOptions) => Promise<AuthInfo>
  fetchBalance: (
    auth: Pick<AuthInfo, 'accessToken' | 'domain' | 'expiresAt'>,
    options?: FetchBalanceOptions
  ) => Promise<FetchBalanceResult>
  now: () => number
  schedulePoll: boolean
}

const DEFAULT_RUNTIME_DEPS: RuntimeDeps = {
  readAuth: readCodeBuddyAuth,
  fetchBalance: fetchCreditBalance,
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
  let lastError: string | null = null
  let refreshing = false
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let activeAbort: AbortController | null = null
  let inFlight: Promise<{ ok: boolean; message: string }> | null = null
  const disposables: Disposable[] = []

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  const updateStatusBar = async () => {
    if (disposed) {
      return
    }
    const text = refreshing
      ? formatStatusText(config.labelPrefix, cache ? `${cache.formatted}...` : '刷新中...')
      : formatStatusText(config.labelPrefix, cache ? cache.formatted : '--')

    const tone = cache ? resolveTone(cache.credits, config) : 'neutral'
    const tooltip = buildTooltip({ cache, lastError, refreshing, config })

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
      orca.log(`statusBar.update failed: ${msg}`)
    }
  }

  const scheduleNextPoll = () => {
    clearPollTimer()
    if (disposed || !runtimeDeps.schedulePoll) {
      return
    }
    const delayMs = config.refreshIntervalSeconds * 1000
    pollTimer = setTimeout(() => {
      pollTimer = null
      void runRefresh({ manual: false })
    }, delayMs)
    if (typeof pollTimer === 'object' && pollTimer !== null && 'unref' in pollTimer) {
      ;(pollTimer as { unref?: () => void }).unref?.()
    }
  }

  const runRefresh = (options: {
    manual: boolean
    signal?: AbortSignal
  }): Promise<{ ok: boolean; message: string }> => {
    if (inFlight) {
      return inFlight
    }

    const task = (async () => {
      if (disposed) {
        return { ok: false, message: '插件已停用' }
      }

      refreshing = true
      if (options.manual) {
        await updateStatusBar()
      }

      const controller = new AbortController()
      activeAbort = controller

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
          orca.log(`storage.set failed: ${msg}`)
        }

        await updateStatusBar()
        return { ok: true, message: `CodeBuddy 积分余额: ${nextCache.formatted}` }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err)
        if (!disposed) {
          lastError = errorMessage
          refreshing = false
          orca.log(`refresh failed: ${errorMessage}`)
          await updateStatusBar()
        }
        return { ok: false, message: `刷新失败: ${errorMessage}` }
      } finally {
        if (options.signal) {
          options.signal.removeEventListener('abort', onCallerAbort)
        }
        if (activeAbort === controller) {
          activeAbort = null
        }
        inFlight = null
        scheduleNextPoll()
      }
    })()

    inFlight = task
    return task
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

  const loadCache = async () => {
    try {
      const raw = await orca.storage.get(STORAGE_CACHE_KEY)
      cache = parseBalanceCache(raw)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      orca.log(`storage.get failed: ${msg}`)
      cache = null
    }
  }

  await loadSettings()
  await loadCache()

  disposables.push(
    orca.settings.onDidChange((change) => {
      void (async () => {
        const previousAuthPath = config.authFilePath
        await loadSettings()
        if (disposed) {
          return
        }
        await updateStatusBar()
        if (change.key === 'authFilePath' && config.authFilePath !== previousAuthPath) {
          void runRefresh({ manual: false })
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

  activeSession = {
    dispose: () => {
      disposed = true
      clearPollTimer()
      activeAbort?.abort()
      activeAbort = null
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

  await updateStatusBar()

  void runRefresh({ manual: false })
}

export function deactivate(): void {
  if (activeSession) {
    activeSession.dispose()
    activeSession = null
  }
}
