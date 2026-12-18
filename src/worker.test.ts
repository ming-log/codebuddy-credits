import { afterEach, assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildUserAgent,
  fetchCheckinStatus,
  fetchCreditBalance,
  submitDailyCheckin
} from './api.ts'
import { expandHome, getCandidateAuthPaths, readCodeBuddyAuth, sanitizeDomain } from './auth.ts'
import {
  buildTooltip,
  CHECKIN_STATUS_BAR_ITEM_ID,
  formatCredit,
  formatStatusText,
  getBeijingDateString,
  parseConfig,
  resolveTone,
  shouldShowCheckinButton,
  STATUS_BAR_ITEM_ID,
  STORAGE_CACHE_KEY,
  STORAGE_CHECKIN_KEY
} from './config.ts'
import * as workerModule from './index.ts'

const MOCK_NOW_MS = Date.UTC(2026, 11, 18, 3, 0, 0) // 2026-12-18 11:00:00 Beijing
const MOCK_TODAY = '2026-12-18'

const DEFAULT_MOCK_AUTH = {
  accessToken: 'tok_mock',
  domain: 'www.codebuddy.cn',
  expiresAt: null,
  accountName: 'ming',
  sourcePath: '/mock/auth.info'
}

const CHECKED_IN_STATUS = {
  active: true,
  todayCheckedIn: true,
  dailyCredit: 100,
  todayCredit: 100,
  streakDays: 2,
  cumulativeDays: 5,
  themeName: 'Buddy加油站'
}

afterEach(() => {
  workerModule.resetRuntimeDepsForTest()
})

describe('config helpers', () => {
  test('formats credit numbers without trailing zeros', () => {
    assert.equal(formatCredit(2077.83), '2077.83')
    assert.equal(formatCredit(2077.8), '2077.8')
    assert.equal(formatCredit(100.0), '100')
    assert.equal(formatCredit(0), '0')
    assert.equal(formatCredit(-0), '0')
    assert.equal(formatCredit(12.345), '12.35')
  })

  test('resolves warning and danger tones with threshold disabling', () => {
    assert.equal(resolveTone(200, { warningThreshold: 100, dangerThreshold: 20 }), 'neutral')
    assert.equal(resolveTone(100, { warningThreshold: 100, dangerThreshold: 20 }), 'warning')
    assert.equal(resolveTone(50, { warningThreshold: 100, dangerThreshold: 20 }), 'warning')
    assert.equal(resolveTone(20, { warningThreshold: 100, dangerThreshold: 20 }), 'danger')
    assert.equal(resolveTone(5, { warningThreshold: 100, dangerThreshold: 20 }), 'danger')
    assert.equal(resolveTone(80, { warningThreshold: 50, dangerThreshold: 100 }), 'danger')
    assert.equal(resolveTone(5, { warningThreshold: 0, dangerThreshold: 0 }), 'neutral')
    assert.equal(resolveTone(5, { warningThreshold: 100, dangerThreshold: 0 }), 'warning')
  })

  test('computes Beijing (UTC+8) date across midnight boundary', () => {
    assert.equal(getBeijingDateString(Date.UTC(2026, 11, 17, 15, 59, 59)), '2026-12-17')
    assert.equal(getBeijingDateString(Date.UTC(2026, 11, 17, 16, 0, 0)), '2026-12-18')
    assert.equal(getBeijingDateString(Date.UTC(2026, 11, 18, 3, 0, 0)), '2026-12-18')
  })

  test('decides checkin button visibility accurately', () => {
    assert.equal(shouldShowCheckinButton(null, MOCK_TODAY), false)
    assert.equal(
      shouldShowCheckinButton(
        { date: MOCK_TODAY, active: true, checkedIn: false, updatedAt: MOCK_NOW_MS },
        MOCK_TODAY
      ),
      true
    )
    assert.equal(
      shouldShowCheckinButton(
        { date: MOCK_TODAY, active: true, checkedIn: true, updatedAt: MOCK_NOW_MS },
        MOCK_TODAY
      ),
      false
    )
    assert.equal(
      shouldShowCheckinButton(
        { date: '2026-12-17', active: true, checkedIn: false, updatedAt: MOCK_NOW_MS },
        MOCK_TODAY
      ),
      false
    )
  })

  test('parses and clamps settings safely including checkin options', () => {
    const defaults = parseConfig(undefined)
    assert.equal(defaults.refreshIntervalSeconds, 60)
    assert.equal(defaults.warningThreshold, 100)
    assert.equal(defaults.dangerThreshold, 20)
    assert.equal(defaults.labelPrefix, 'CB:')
    assert.equal(defaults.autoCheckin, true)
    assert.equal(defaults.notifyOnCheckin, true)
    assert.equal(defaults.authFilePath, '')

    const custom = parseConfig({
      refreshIntervalSeconds: 5,
      warningThreshold: -10,
      dangerThreshold: 50,
      labelPrefix: '',
      autoCheckin: false,
      notifyOnCheckin: false,
      authFilePath: '  ~/custom.info  '
    })
    assert.equal(custom.refreshIntervalSeconds, 15)
    assert.equal(custom.warningThreshold, 100)
    assert.equal(custom.dangerThreshold, 50)
    assert.equal(custom.labelPrefix, '')
    assert.equal(custom.autoCheckin, false)
    assert.equal(custom.notifyOnCheckin, false)
    assert.equal(custom.authFilePath, '~/custom.info')
  })

  test('formats status text with and without prefix', () => {
    assert.equal(formatStatusText('CB:', '2077.83'), 'CB: 2077.83')
    assert.equal(formatStatusText('CB', '2077.83'), 'CB 2077.83')
    assert.equal(formatStatusText('', '2077.83'), '2077.83')
  })

  test('builds tooltip with account, checkin status, alert, and error info', () => {
    const tooltip = buildTooltip({
      cache: {
        credits: 15,
        formatted: '15',
        updatedAt: MOCK_NOW_MS,
        accountName: 'ming'
      },
      checkin: {
        date: MOCK_TODAY,
        active: true,
        checkedIn: true,
        credit: 100,
        streakDays: 3,
        updatedAt: MOCK_NOW_MS
      },
      todayDate: MOCK_TODAY,
      lastError: '网络超时',
      refreshing: false,
      config: parseConfig({ refreshIntervalSeconds: 60, warningThreshold: 100, dangerThreshold: 20 })
    })
    assert.ok(tooltip.includes('CodeBuddy 积分余额: 15'))
    assert.ok(tooltip.includes('账号: ming'))
    assert.ok(tooltip.includes('今日签到: 已签 (+100 积分 · 连签 3 天)'))
    assert.ok(tooltip.includes('危险阈值'))
    assert.ok(tooltip.includes('最近刷新失败: 网络超时'))
  })
})

describe('auth path resolution and reading', () => {
  test('resolves Windows auth candidates with LOCALAPPDATA and WorkBuddy fallback', () => {
    const withEnv = getCandidateAuthPaths({
      platform: 'win32',
      env: { LOCALAPPDATA: 'D:\\Users\\ming\\AppData\\Local' },
      homeDir: 'C:\\Users\\ming'
    })
    assert.deepEqual(withEnv, [
      'D:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info',
      'D:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\workbuddy-desktop.info',
      'C:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info',
      'C:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\workbuddy-desktop.info'
    ])

    const withoutEnv = getCandidateAuthPaths({
      platform: 'win32',
      env: {},
      homeDir: 'C:\\Users\\ming'
    })
    assert.deepEqual(withoutEnv, [
      'C:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info',
      'C:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\workbuddy-desktop.info'
    ])
  })

  test('resolves Linux/Ubuntu auth candidates with XDG_DATA_HOME fallback', () => {
    const withXdg = getCandidateAuthPaths({
      platform: 'linux',
      env: { XDG_DATA_HOME: '/custom/share' },
      homeDir: '/home/ming'
    })
    assert.deepEqual(withXdg, [
      '/custom/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info',
      '/custom/share/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info',
      '/home/ming/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info',
      '/home/ming/.local/share/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info'
    ])

    const defaultLinux = getCandidateAuthPaths({
      platform: 'linux',
      env: {},
      homeDir: '/home/ming'
    })
    assert.deepEqual(defaultLinux, [
      '/home/ming/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info',
      '/home/ming/.local/share/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info'
    ])
  })

  test('expands tilde in custom authFilePath across platforms', () => {
    assert.equal(expandHome('~/auth.info', '/home/ming', 'linux'), '/home/ming/auth.info')
    assert.equal(expandHome('~\\auth.info', 'C:\\Users\\ming', 'win32'), 'C:\\Users\\ming\\auth.info')
  })

  test('sanitizes domain safely', () => {
    assert.equal(sanitizeDomain('www.codebuddy.cn'), 'www.codebuddy.cn')
    assert.equal(sanitizeDomain('https://www.codebuddy.cn/foo'), 'www.codebuddy.cn')
    assert.equal(sanitizeDomain('invalid host/../../x'), 'www.codebuddy.cn')
    assert.equal(sanitizeDomain(null), 'www.codebuddy.cn')
  })

  test('reads accessToken, domain, and account nickname from auth JSON', async () => {
    const auth = await readCodeBuddyAuth({
      platform: 'linux',
      env: {},
      homeDir: '/home/ming',
      readFile: async () =>
        JSON.stringify({
          auth: {
            accessToken: 'tok_secret_123',
            domain: 'www.codebuddy.cn',
            expiresAt: 1900000000000
          },
          account: {
            nickname: 'ming'
          }
        })
    })
    assert.equal(auth.accessToken, 'tok_secret_123')
    assert.equal(auth.domain, 'www.codebuddy.cn')
    assert.equal(auth.accountName, 'ming')
    assert.equal(auth.expiresAt, 1900000000000)
  })

  test('falls back to next candidate when earlier files are missing', async () => {
    const tried: string[] = []
    const auth = await readCodeBuddyAuth({
      platform: 'linux',
      env: { XDG_DATA_HOME: '/missing/share' },
      homeDir: '/home/ming',
      readFile: async (filePath) => {
        tried.push(filePath)
        if (filePath.startsWith('/missing')) {
          const err = new Error('not found') as Error & { code?: string }
          err.code = 'ENOENT'
          throw err
        }
        return JSON.stringify({ auth: { accessToken: 'tok_ok' } })
      }
    })
    assert.equal(tried.length, 3)
    assert.equal(auth.accessToken, 'tok_ok')
  })
})

describe('billing & checkin API client', () => {
  test('parses TotalCredits from valid response and sets expected headers', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}

    const result = await fetchCreditBalance(
      { accessToken: 'tok_abc', domain: 'www.codebuddy.cn', expiresAt: null },
      {
        platform: 'win32',
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          capturedUrl = String(input)
          capturedHeaders = (init?.headers ?? {}) as Record<string, string>
          return new Response(
            JSON.stringify({ code: 0, data: { TotalCredits: 2077.83 } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }) as typeof fetch
      }
    )

    assert.equal(capturedUrl, 'https://www.codebuddy.cn/billing/meter/get-user-resource-summary')
    assert.equal(capturedHeaders.Authorization, 'Bearer tok_abc')
    assert.equal(capturedHeaders['User-Agent'], buildUserAgent('win32'))
    assert.equal(result.credits, 2077.83)
    assert.equal(result.formatted, '2077.83')
  })

  test('throws clear message on expired token or non-zero code', async () => {
    await assert.rejects(
      () =>
        fetchCreditBalance(
          { accessToken: 'tok_expired', domain: 'www.codebuddy.cn', expiresAt: 1000 },
          {
            now: () => 2000,
            fetchImpl: (async () =>
              new Response(JSON.stringify({ code: 40101, msg: 'unauthorized' }), {
                status: 200
              })) as typeof fetch
          }
        ),
      /已过期/
    )
  })

  test('parses checkin-activity-status response', async () => {
    const status = await fetchCheckinStatus(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              active: true,
              today_checked_in: false,
              daily_credit: 100,
              today_credit: 0,
              streak_days: 4,
              cumulative_days: 10,
              theme_name: 'Buddy加油站'
            }
          }),
          { status: 200 }
        )) as typeof fetch
    })

    assert.equal(status.active, true)
    assert.equal(status.todayCheckedIn, false)
    assert.equal(status.dailyCredit, 100)
    assert.equal(status.streakDays, 4)
    assert.equal(status.themeName, 'Buddy加油站')
  })

  test('submits daily-checkin and handles HTTP 400 code=10001 idempotently', async () => {
    const okResult = await submitDailyCheckin(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            code: 0,
            msg: 'OK',
            data: { credit: 100, streak_days: 3 }
          }),
          { status: 200 }
        )) as typeof fetch
    })
    assert.equal(okResult.status, 'checked_in')
    assert.equal(okResult.credit, 100)
    assert.equal(okResult.streakDays, 3)
    assert.ok(okResult.message.includes('+100 积分'))

    const alreadyResult = await submitDailyCheckin(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            code: 10001,
            msg: '今天已签到，请明天再来'
          }),
          { status: 400 }
        )) as typeof fetch
    })
    assert.equal(alreadyResult.status, 'already_checked_in')
    assert.equal(alreadyResult.message, '今天已签到，请明天再来')
  })
})

function updatesFor(host: ReturnType<typeof mockHost>, itemId: string): Record<string, unknown>[] {
  return host
    .callsOf('statusBar.update')
    .map((p) => p as Record<string, unknown>)
    .filter((p) => p.id === itemId)
}

describe('worker lifecycle, status bar, and WorkBuddy checkin', () => {
  test('renders cached balance, refreshes via API, and persists new cache', async () => {
    let fetchCount = 0
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => {
        fetchCount += 1
        return { credits: 2077.83, formatted: '2077.83' }
      },
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })

    const host = mockHost({
      storage: {
        [STORAGE_CACHE_KEY]: {
          credits: 1500,
          formatted: '1500',
          updatedAt: MOCK_NOW_MS - 60000
        }
      },
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        autoCheckin: true,
        notifyOnCheckin: true,
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const cmdResult = await worker.command('refresh')

    assert.equal(cmdResult, 'CodeBuddy 积分余额: 2077.83')
    assert.ok(fetchCount >= 1)
    assert.deepEqual(worker.refusals, [])

    const balanceUpdates = updatesFor(host, STATUS_BAR_ITEM_ID)
    assert.ok(balanceUpdates.length >= 2)
    assert.equal(balanceUpdates[0].text, 'CB: 1500')
    const lastBalance = balanceUpdates[balanceUpdates.length - 1]
    assert.equal(lastBalance.text, 'CB: 2077.83')
    assert.equal(lastBalance.tone, 'neutral')
    assert.ok(String(lastBalance.tooltip).includes('账号: ming'))

    const checkinUpdates = updatesFor(host, CHECKIN_STATUS_BAR_ITEM_ID)
    assert.ok(checkinUpdates.length >= 1)
    assert.equal(checkinUpdates[checkinUpdates.length - 1].visible, false)

    await worker.deactivate()
  })

  test('auto-checks in when enabled, hides checkin button, refreshes balance, and notifies', async () => {
    let balanceCalls = 0
    let checkinSubmitCalls = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => {
        balanceCalls += 1
        const credits = checkinSubmitCalls > 0 ? 2165.78 : 2065.78
        return { credits, formatted: formatCredit(credits) }
      },
      fetchCheckinStatus: async () => ({
        active: true,
        todayCheckedIn: false,
        dailyCredit: 100,
        todayCredit: 0,
        streakDays: 1,
        cumulativeDays: 1,
        themeName: 'Buddy加油站'
      }),
      submitDailyCheckin: async () => {
        checkinSubmitCalls += 1
        return {
          status: 'checked_in',
          credit: 100,
          streakDays: 2,
          message: '签到成功：+100 积分，连续 2 天'
        }
      }
    })

    const host = mockHost({
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        autoCheckin: true,
        notifyOnCheckin: true,
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    // Wait for background auto-checkin & balance refresh to settle
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(checkinSubmitCalls, 1)
    assert.ok(balanceCalls >= 2)
    assert.deepEqual(worker.refusals, [])

    const checkinUpdates = updatesFor(host, CHECKIN_STATUS_BAR_ITEM_ID)
    assert.equal(checkinUpdates[checkinUpdates.length - 1].visible, false)

    const balanceUpdates = updatesFor(host, STATUS_BAR_ITEM_ID)
    assert.equal(balanceUpdates[balanceUpdates.length - 1].text, 'CB: 2165.78')

    const notifs = host.callsOf('notifications.show')
    assert.equal(notifs.length, 1)
    const notif = notifs[0] as Record<string, unknown>
    assert.equal(notif.title, 'WorkBuddy 自动签到成功')
    assert.ok(String(notif.body).includes('+100 积分'))
    assert.ok(String(notif.body).includes('2165.78'))

    const savedCheckin = host.data().storage[STORAGE_CHECKIN_KEY] as Record<string, unknown>
    assert.equal(savedCheckin.date, MOCK_TODAY)
    assert.equal(savedCheckin.checkedIn, true)

    await worker.deactivate()
  })

  test('shows CB签到 button when autoCheckin is disabled, then hides after manual checkin', async () => {
    let submitted = false

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => {
        const credits = submitted ? 2165.78 : 2065.78
        return { credits, formatted: formatCredit(credits) }
      },
      fetchCheckinStatus: async () => ({
        active: true,
        todayCheckedIn: submitted,
        dailyCredit: 100,
        todayCredit: submitted ? 100 : 0,
        streakDays: submitted ? 2 : 1,
        cumulativeDays: 1,
        themeName: 'Buddy加油站'
      }),
      submitDailyCheckin: async () => {
        submitted = true
        return {
          status: 'checked_in',
          credit: 100,
          streakDays: 2,
          message: '签到成功：+100 积分，连续 2 天'
        }
      }
    })

    const host = mockHost({
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        autoCheckin: false,
        notifyOnCheckin: true,
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    await new Promise((resolve) => setTimeout(resolve, 25))

    // Before clicking: button is visible, no auto-submit happened
    assert.equal(submitted, false)
    const beforeCheckinUpdates = updatesFor(host, CHECKIN_STATUS_BAR_ITEM_ID)
    assert.equal(beforeCheckinUpdates[beforeCheckinUpdates.length - 1].visible, true)
    assert.equal(beforeCheckinUpdates[beforeCheckinUpdates.length - 1].text, 'CB签到')

    // User clicks CB签到 button -> triggers checkin command
    const toastResult = await worker.command('checkin')
    assert.equal(submitted, true)
    assert.ok(String(toastResult).includes('签到成功'))
    assert.ok(String(toastResult).includes('2165.78'))

    // After clicking: button auto-hides, balance updated, no duplicate OS notification on manual click
    const afterCheckinUpdates = updatesFor(host, CHECKIN_STATUS_BAR_ITEM_ID)
    assert.equal(afterCheckinUpdates[afterCheckinUpdates.length - 1].visible, false)
    assert.equal(host.callsOf('notifications.show').length, 0)
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('applies danger tone and keeps cached balance on refresh error', async () => {
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => {
        throw new Error('未找到 CodeBuddy 凭证文件')
      },
      fetchBalance: async () => ({ credits: 0, formatted: '0' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })

    const host = mockHost({
      storage: {
        [STORAGE_CACHE_KEY]: {
          credits: 18,
          formatted: '18',
          updatedAt: MOCK_NOW_MS - 60000
        },
        [STORAGE_CHECKIN_KEY]: {
          date: MOCK_TODAY,
          active: true,
          checkedIn: true,
          credit: 100,
          streakDays: 2,
          updatedAt: MOCK_NOW_MS - 60000
        }
      },
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        autoCheckin: true,
        notifyOnCheckin: true,
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const cmdResult = await worker.command('refresh')

    assert.ok(String(cmdResult).includes('刷新失败'))
    const balanceUpdates = updatesFor(host, STATUS_BAR_ITEM_ID)
    const last = balanceUpdates[balanceUpdates.length - 1]
    assert.equal(last.text, 'CB: 18')
    assert.equal(last.tone, 'danger')
    assert.ok(String(last.tooltip).includes('未找到 CodeBuddy 凭证文件'))
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('deduplicates concurrent refresh invocations', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => {
        calls += 1
        await gate
        return { credits: 500, formatted: '500' }
      },
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })

    const host = mockHost({
      storage: {
        [STORAGE_CHECKIN_KEY]: {
          date: MOCK_TODAY,
          active: true,
          checkedIn: true,
          updatedAt: MOCK_NOW_MS
        }
      },
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        autoCheckin: true,
        notifyOnCheckin: true,
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const p1 = worker.command('refresh')
    const p2 = worker.command('refresh')
    release()
    const [r1, r2] = await Promise.all([p1, p2])

    assert.equal(calls, 1)
    assert.equal(r1, 'CodeBuddy 积分余额: 500')
    assert.equal(r2, 'CodeBuddy 积分余额: 500')

    await worker.deactivate()
  })
})
