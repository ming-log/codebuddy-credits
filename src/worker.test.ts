import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing'
import type { execFile as ExecFileFn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  AuthRejectedError,
  SessionRevokedError,
  buildUserAgent,
  CODEBUDDY_LOGIN_ACCOUNT_PENDING_CODE,
  CODEBUDDY_LOGIN_PENDING_CODE,
  claimTravelReward,
  departTravel,
  fetchActivityCalendar,
  fetchActivityLottery,
  fetchActivityStatus,
  fetchActivityStreak,
  fetchBuddyInfo,
  fetchCheckinStatus,
  fetchCreditBalance,
  fetchCreditUsage,
  fetchInviteInfo,
  fetchInviteRecords,
  fetchTravelConfig,
  fetchTravelStatus,
  INVITE_LINK_BASE_URL,
  drawActivityLottery,
  redeemActivityTier,
  renewAuth,
  shouldRenewAuth,
  startCodeBuddyLogin,
  submitDailyCheckin,
  useActivityMakeupCard,
  waitForCodeBuddyLogin
} from './api.ts'
import { ACTIVITY_CHAT_MODEL, ACTIVITY_CHAT_PROMPT, triggerActivityChat } from './activity.ts'
import { expandHome, getCandidateAuthPaths, getPrimaryCodeBuddyAuthPath, parseAuthSession, readCodeBuddyAuth, sanitizeDomain } from './auth.ts'
import {
  ACCOUNT_IDS_KEY, ACCOUNT_META_KEY, WORKBUDDY_DESKTOP_DOMAIN, buildWorkBuddyDesktopSession,
  clearCliSession, getWorkBuddyDesktopAuthPath, syncWorkBuddyDesktopSession, writeCliSession
} from './accounts.ts'
import type { AuthInfo } from './auth.ts'
import { parseCreditPackageResponse, parsePlanInfo, resolvePlanInfo, summarizeCreditPackages, type CreditPackage } from './packages.ts'
import {
  buildTooltip,
  formatCredit,
  formatStatusText,
  getBeijingDateString,
  parseActivityCache,
  parseBalanceCache,
  parseConfig,
  parseRedeemCache,
  parseTravelCache,
  resolveTone,
  STATUS_BAR_ITEM_ID,
  STORAGE_CACHE_KEY,
  STORAGE_CHECKIN_KEY,
  truncateTooltip
} from './config.ts'
import type { ActivityLottery, ActivityRedemptionStatus, CreditUsagePage, TravelBuddy, TravelLocation, TravelStatus } from './protocol.ts'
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

const ACTIVE_ACTIVITY_STATUS = {
  date: MOCK_TODAY,
  active: true,
  score: 2,
  statusText: '今日已活跃，继续点亮成长热力墙'
}

const SAMPLE_REDEMPTION_STATUS: ActivityRedemptionStatus = {
  tiers: [
    { tier: '7d', name: '入门档', days: 7, credit: 0, energy: 2, cards: 1, chances: 1, status: 'locked', count: 0 },
    { tier: '14d', name: '进阶档', days: 14, credit: 50, energy: 3, cards: 1, chances: 1, status: 'locked', count: 0 },
    { tier: '28d', name: '巅峰档', days: 28, credit: 150, energy: 5, cards: 1, chances: 1, status: 'locked', count: 0 }
  ],
  monthRedeemedCount: 0,
  remainingDays: 2
}

const SAMPLE_ACTIVITY_CALENDAR = {
  cells: [
    { date: '2026-12-16', score: 0, hasNewBuddy: false },
    { date: '2026-12-17', score: 32, hasNewBuddy: true },
    { date: '2026-12-18', score: 2, hasNewBuddy: false }
  ],
  today: { date: MOCK_TODAY, active: true, score: 2, statusText: '今日已活跃' },
  range: { startDate: '2025-12-19', endDate: MOCK_TODAY, days: 365 },
  updatedAt: '2026-12-18T02:00:00+08:00',
  streak: { days: 2, monthTotalDays: 5, nextTier: '7d', nextTierRemaining: 5, makeupDates: [] as string[] },
  makeupCards: { balance: 1, max: 4 },
  redemption: SAMPLE_REDEMPTION_STATUS,
  launchDate: '2026-06-17',
  timezone: 'Asia/Shanghai'
}

const SAMPLE_ACTIVITY_STREAK = {
  streak: SAMPLE_ACTIVITY_CALENDAR.streak,
  makeupCards: SAMPLE_ACTIVITY_CALENDAR.makeupCards,
  redemption: SAMPLE_REDEMPTION_STATUS,
  launchDate: SAMPLE_ACTIVITY_CALENDAR.launchDate,
  timezone: SAMPLE_ACTIVITY_CALENDAR.timezone
}

const SAMPLE_ACTIVITY_LOTTERY: ActivityLottery = {
  enabled: true,
  chances: 2,
  draws: [
    {
      uuid: 'd1',
      prizeName: '10 积分',
      prizeType: 'credit',
      creditAmount: 10,
      drawAt: MOCK_NOW_MS - 60_000,
      drawAtText: '2026-12-18 10:59:00',
      status: 'credit_granted',
      rewardId: null
    },
    {
      uuid: 'd2',
      prizeName: '杯子',
      prizeType: 'physical',
      creditAmount: 0,
      drawAt: MOCK_NOW_MS - 120_000,
      drawAtText: '2026-12-18 10:58:00',
      status: 'pending',
      rewardId: 11
    }
  ],
  total: 12,
  page: 1,
  pageSize: 5
}

const SAMPLE_USAGE_PAGE: CreditUsagePage = {
  items: [
    {
      requestId: 'r1',
      credit: 0.42,
      model: 'deepseek-v4.1-flash',
      client: 'CLI',
      requestTime: MOCK_NOW_MS - 60_000,
      requestTimeText: '2026-12-18 10:59:00',
      input: '你好',
      appType: 'codebuddy',
      agentPurpose: 'conversation',
      subscribeType: 'free'
    }
  ],
  total: 12,
  page: 1,
  pageSize: 5,
  startDate: '2026-11-19',
  endDate: '2026-12-18'
}

const IDLE_TRAVEL_STATUS: TravelStatus = {
  state: 'idle',
  buddyId: 0,
  recordId: 0,
  location: null,
  departAt: null,
  arriveAt: null,
  serverNow: MOCK_NOW_MS,
  letter: null,
  useDeeplink: null,
  dailyLimitReached: true,
  durationHours: 0,
  rewardCredit: 0,
  rewardType: null,
  rewardEnergy: 0
}

const SAMPLE_BUDDY: TravelBuddy = {
  instanceId: 51473929,
  name: '星际喵',
  personality: '愿景探索者',
  rarity: 'SR',
  soulDesc: '勇于探索未知领域'
}

const SAMPLE_TRAVEL_LOCATIONS: TravelLocation[] = [
  {
    id: 11, code: 'zhichang_pengyou_v2', name: '职场的朋友演播厅', description: '跨年演讲现场',
    durationHoursMin: 1, durationHoursMax: 4, rewardCreditMin: 5, rewardCreditMax: 10,
    rewardEnergyMin: 0, rewardEnergyMax: 0, expireAt: null, sort: 0
  },
  {
    id: 1, code: 'coffee', name: '咖啡馆', description: '阳光和手冲咖啡',
    durationHoursMin: 1, durationHoursMax: 4, rewardCreditMin: 5, rewardCreditMax: 10,
    rewardEnergyMin: 0, rewardEnergyMax: 0, expireAt: null, sort: 1
  }
]

beforeEach(() => {
  workerModule.setRuntimeDepsForTest({
    installCliSession: async () => {},
    clearCliSession: async () => {},
    syncWorkBuddy: async () => {},
    fetchActivityStatus: async () => ACTIVE_ACTIVITY_STATUS,
    fetchActivityStreak: async () => SAMPLE_ACTIVITY_STREAK,
    redeemActivityTier: async () => { throw new Error('unexpected redeemActivityTier') },
    triggerActivityChat: async () => {},
    fetchActivityCalendar: async () => SAMPLE_ACTIVITY_CALENDAR,
    useActivityMakeupCard: async () => {},
    fetchTravelStatus: async () => IDLE_TRAVEL_STATUS,
    fetchBuddyInfo: async () => null,
    fetchTravelConfig: async () => ({ locations: [] }),
    departTravel: async () => { throw new Error('unexpected departTravel') },
    claimTravelReward: async () => { throw new Error('unexpected claimTravelReward') }
  })
})

afterEach(() => {
  workerModule.resetRuntimeDepsForTest()
})

function sampleAccount(uid: string, now: number, refreshed = now): AuthInfo {
  return parseAuthSession({
    account: { uid, nickname: uid },
    auth: {
      domain: 'www.codebuddy.cn', accessToken: `access-${uid}-${refreshed}`,
      refreshToken: `refresh-${uid}-${refreshed}`, lastRefreshTime: refreshed,
      expiresAt: refreshed + 28 * 86400000, refreshExpiresAt: refreshed + 30 * 86400000
    }
  }, '/mock/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info')
}

describe('multi-account management and renewal', () => {
  test('renews using the correct endpoint and rotates both tokens', async () => {
    const auth = sampleAccount('alice', MOCK_NOW_MS, MOCK_NOW_MS - 86400000)
    assert.equal(shouldRenewAuth(auth, MOCK_NOW_MS), true)
    const renewed = await renewAuth(auth, {
      now: () => MOCK_NOW_MS,
      fetchImpl: (async (url, init) => {
        assert.equal(url, 'https://www.codebuddy.cn/v2/plugin/auth/token/refresh')
        assert.equal(new Headers(init?.headers).get('X-Refresh-Token'), auth.refreshToken)
        assert.equal(new Headers(init?.headers).get('X-User-Id'), 'alice')
        assert.equal(init?.redirect, 'error')
        return new Response(JSON.stringify({ code: 0, data: {
          accessToken: 'next-access', refreshToken: 'next-refresh', expiresIn: 2419200, refreshExpiresIn: 2592000
        } }))
      }) as typeof fetch
    })
    assert.equal(renewed.accountId, auth.accountId)
    assert.equal(renewed.accessToken, 'next-access')
    assert.equal(renewed.refreshToken, 'next-refresh')
    assert.equal(renewed.expiresAt, MOCK_NOW_MS + 28 * 86400000)
    assert.equal(shouldRenewAuth(renewed, MOCK_NOW_MS), false)
  })

  test('starts a CodeBuddy login session with the CLI auth state endpoint', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    const capturedHeaders: Headers[] = []
    const result = await startCodeBuddyLogin({
      fetchImpl: (async (url, init) => {
        capturedUrl = String(url)
        capturedMethod = init?.method ?? ''
        capturedHeaders.push(new Headers(init?.headers))
        return new Response(JSON.stringify({
          code: 0,
          data: { state: 'state-1', authUrl: 'https://www.codebuddy.cn/login?platform=CLI&state=state-1' }
        }))
      }) as typeof fetch
    })
    assert.equal(capturedUrl, 'https://www.codebuddy.cn/v2/plugin/auth/state?platform=CLI')
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedHeaders[0]?.get('X-No-Authorization'), 'true')
    assert.equal(capturedHeaders[0]?.get('Authorization'), null)
    assert.deepEqual(result, {
      state: 'state-1',
      authUrl: 'https://www.codebuddy.cn/login?platform=CLI&state=state-1'
    })
  })

  test('polls a pending login, fetches the account, and builds a reusable session', async () => {
    const calls: { url: string; headers: Headers }[] = []
    let tokenCalls = 0
    let accountCalls = 0
    const fetchImpl = (async (url, init) => {
      const requestUrl = String(url)
      const headers = new Headers(init?.headers)
      calls.push({ url: requestUrl, headers })
      if (requestUrl.includes('/auth/token?state=state-1')) {
        tokenCalls++
        if (tokenCalls === 1) {
          return new Response(JSON.stringify({ code: CODEBUDDY_LOGIN_PENDING_CODE, msg: 'login ing...' }))
        }
        return new Response(JSON.stringify({
          code: 0,
          data: {
            accessToken: 'login-access',
            refreshToken: 'login-refresh',
            expiresIn: 2419200,
            refreshExpiresIn: 2592000,
            domain: 'www.codebuddy.cn'
          }
        }))
      }
      assert.equal(requestUrl, 'https://www.codebuddy.cn/v2/plugin/account')
      accountCalls++
      if (accountCalls === 1) {
        return new Response(JSON.stringify({ code: CODEBUDDY_LOGIN_ACCOUNT_PENDING_CODE }))
      }
      return new Response(JSON.stringify({
        code: 0,
        data: { uid: 'login-user', nickname: '登录用户', type: 'personal' }
      }))
    }) as typeof fetch
    const result = await waitForCodeBuddyLogin('state-1', {
      fetchImpl,
      now: () => MOCK_NOW_MS,
      waitTimeoutMs: 2000,
      pollIntervalMs: 10
    })
    assert.equal(result.status, 'success')
    if (result.status !== 'success') return
    assert.equal(result.auth.accountId, 'www.codebuddy.cn:login-user')
    assert.equal(result.auth.accountName, '登录用户')
    assert.equal(result.auth.accessToken, 'login-access')
    assert.equal(result.auth.refreshToken, 'login-refresh')
    assert.equal(result.auth.domain, 'www.codebuddy.cn')
    assert.equal(result.auth.expiresAt, MOCK_NOW_MS + 2419200 * 1000)
    assert.equal(result.auth.refreshExpiresAt, MOCK_NOW_MS + 2592000 * 1000)
    assert.equal(result.auth.lastRefreshTime, MOCK_NOW_MS)
    const tokenRequest = calls.find(call => call.url.includes('/auth/token'))
    assert.equal(tokenRequest?.headers.get('Authorization'), null)
    const accountRequest = calls.find(call => call.url.endsWith('/account'))
    assert.equal(accountRequest?.headers.get('Authorization'), 'Bearer login-access')
    assert.equal(accountRequest?.headers.get('X-Domain'), 'www.codebuddy.cn')
  })

  test('returns pending when login wait elapses and maps server errors', async () => {
    const pending = await waitForCodeBuddyLogin('state-2', {
      fetchImpl: (async () => new Response(JSON.stringify({ code: CODEBUDDY_LOGIN_PENDING_CODE }))) as typeof fetch,
      waitTimeoutMs: 1,
      pollIntervalMs: 10
    })
    assert.deepEqual(pending, { status: 'pending' })
    await assert.rejects(() => waitForCodeBuddyLogin('state-3', {
      fetchImpl: (async () => new Response(JSON.stringify({ code: 11218, msg: 'state expired' }))) as typeof fetch
    }), /state expired/)
  })

  test('signs each account once per Beijing day and saves rotated credentials across restart', async () => {
    let now = MOCK_NOW_MS
    let current = sampleAccount('alice', now)
    const saved = sampleAccount('bob', now, now - 86400000)
    const signins: string[] = []
    const renewals: string[] = []
    const syncedWorkBuddy: string[] = []
    const aliceId = current.accountId!
    const bobId = saved.accountId!
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [aliceId, bobId] },
      secrets: {
        [`account:${aliceId}`]: JSON.stringify(current.session),
        [`account:${bobId}`]: JSON.stringify(saved.session)
      },
      settings: { autoCheckin: true, autoRenew: true, syncWorkBuddyDesktop: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false, now: () => now, readAuth: async () => current,
      replaceCurrentSession: async (_previous, next) => { current = { ...next, sourcePath: current.sourcePath } },
      syncWorkBuddy: async auth => { syncedWorkBuddy.push(auth.accountId!) },
      renewAuth: async auth => {
        renewals.push(auth.accountId!)
        return sampleAccount(auth.accountName!, now)
      },
      fetchBalance: async auth => ({ credits: auth.accountId === aliceId ? 1000 : 2000, formatted: auth.accountId === aliceId ? '1000' : '2000' }),
      fetchCheckinStatus: async () => ({ ...CHECKED_IN_STATUS, todayCheckedIn: false }),
      submitDailyCheckin: async auth => {
        signins.push(auth.accountId!)
        return { status: 'checked_in', credit: 100, streakDays: auth.accountId === aliceId ? 3 : 5, message: '签到成功' }
      }
    })
    let worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    assert.deepEqual(signins.sort(), [aliceId, bobId].sort())
    assert.deepEqual(renewals, [bobId])
    const first = await worker.request('accounts.list', {})
    assert.equal(first.accounts.length, 2)
    assert.equal(first.accounts.find(account => account.current)?.id, aliceId)
    assert.equal(first.accounts.find(account => account.id === aliceId)?.streakDays, 3)
    assert.equal(first.accounts.find(account => account.id === bobId)?.streakDays, 5)
    assert.equal(updatesFor(host, STATUS_BAR_ITEM_ID).at(-1)?.text, 'CBC[alice]: 1000')
    assert.ok(!JSON.stringify(first).includes(saved.refreshToken!))
    assert.equal(JSON.parse(String(host.data().secrets[`account:${bobId}`])).auth.refreshToken, `refresh-bob-${now}`)
    await worker.request('accounts.action', { action: 'switch', id: bobId })
    assert.equal(current.accountId, bobId)
    assert.deepEqual(syncedWorkBuddy, [bobId])
    assert.equal(updatesFor(host, STATUS_BAR_ITEM_ID).at(-1)?.text, 'CBC[bob]: 2000')
    assert.equal(signins.length, 2)
    await worker.deactivate()
    worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    assert.equal(signins.length, 2)
    assert.equal(renewals.length, 1)
    now += 86400000
    await worker.command('refresh')
    assert.equal(signins.length, 4)
    assert.equal(renewals.length, 3)
    assert.ok(syncedWorkBuddy.length >= 2)
    assert.ok(syncedWorkBuddy.every(id => id === bobId))
    await worker.deactivate()
  })

  test('skips WorkBuddy desktop credential sync during background renewal and switch by default', async () => {
    let alice = sampleAccount('alice', MOCK_NOW_MS)
    const bob = sampleAccount('bob', MOCK_NOW_MS, MOCK_NOW_MS - 86400000)
    const aliceId = alice.accountId!
    const bobId = bob.accountId!
    const syncedWorkBuddy: string[] = []
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [aliceId, bobId] },
      secrets: {
        [`account:${aliceId}`]: JSON.stringify(alice.session),
        [`account:${bobId}`]: JSON.stringify(bob.session)
      },
      settings: { autoCheckin: false, autoRenew: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false, now: () => MOCK_NOW_MS,
      readAuth: async () => alice,
      replaceCurrentSession: async (_previous, next) => { alice = { ...next, sourcePath: alice.sourcePath } },
      syncWorkBuddy: async auth => { syncedWorkBuddy.push(auth.accountId!) },
      renewAuth: async auth => sampleAccount(auth.accountName!, MOCK_NOW_MS),
      fetchBalance: async () => ({ credits: 100, formatted: '100' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    await worker.request('accounts.action', { action: 'switch', id: bobId })
    assert.deepEqual(syncedWorkBuddy, [])
    assert.equal((await worker.request('accounts.list', {})).message, '已切换账号')
    await worker.deactivate()
  })

  test('renews an account rejected before expiry and continues when another account cannot renew', async () => {
    const alice = sampleAccount('alice', MOCK_NOW_MS, MOCK_NOW_MS - 86400000)
    const bob = sampleAccount('bob', MOCK_NOW_MS, MOCK_NOW_MS - 1000)
    const savedAccounts = [alice, bob]
    const updatedBob = sampleAccount('bob', MOCK_NOW_MS)
    const checked: string[] = []
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: savedAccounts.map(auth => auth.accountId!) },
      secrets: Object.fromEntries(savedAccounts.map(auth => [`account:${auth.accountId}`, JSON.stringify(auth.session)]))
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false, now: () => MOCK_NOW_MS,
      readAuth: async () => { throw new Error('未登录 CLI') },
      renewAuth: async auth => {
        if (auth.accountId === alice.accountId) throw new Error('刷新凭证已失效')
        return updatedBob
      },
      fetchBalance: async auth => {
        if (auth.accessToken !== updatedBob.accessToken) throw new AuthRejectedError('访问凭证已失效')
        return { credits: 2000, formatted: '2000' }
      },
      fetchCheckinStatus: async auth => {
        if (auth.accessToken !== updatedBob.accessToken) throw new AuthRejectedError('访问凭证已失效')
        checked.push(auth.accountId!)
        return CHECKED_IN_STATUS
      }
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const snapshot = await worker.request('accounts.list', {})
    assert.equal(snapshot.accounts.find(account => account.id === alice.accountId)?.error, '刷新凭证已失效')
    assert.equal(snapshot.accounts.find(account => account.id === bob.accountId)?.balance, '2000')
    assert.deepEqual(checked, [bob.accountId])
    await worker.deactivate()
  })

  test('removes a current CLI account with invalid refresh token and allows switching afterwards', async () => {
    let liveCli: AuthInfo | null = sampleAccount('expired-cli', MOCK_NOW_MS, MOCK_NOW_MS - 86400000)
    const healthy = sampleAccount('healthy-bob', MOCK_NOW_MS)
    const expiredId = liveCli.accountId!
    const healthyId = healthy.accountId!
    const cleared: string[] = []
    const installed: string[] = []
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [expiredId, healthyId] },
      secrets: {
        [`account:${expiredId}`]: JSON.stringify(liveCli.session),
        [`account:${healthyId}`]: JSON.stringify(healthy.session)
      },
      settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => {
        if (!liveCli) throw new Error('未找到 CodeBuddy 凭证文件')
        return liveCli
      },
      clearCliSession: async current => {
        cleared.push(current.sourcePath)
        liveCli = null
      },
      installCliSession: async (auth, destination) => {
        installed.push(auth.accountId!)
        liveCli = { ...auth, sourcePath: destination }
      },
      renewAuth: async auth => {
        if (auth.accountId === expiredId) throw new Error('刷新凭证已失效，请重新登录并保存账号')
        return auth
      },
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const before = await worker.request('accounts.list', {})
    const expiredView = before.accounts.find(account => account.id === expiredId)
    assert.equal(expiredView?.current, true)
    assert.equal(expiredView?.canRemove, true)
    assert.equal(expiredView?.canClearCli, true)
    assert.equal(expiredView?.error, '刷新凭证已失效，请重新登录并保存账号')

    const afterRemove = await worker.request('accounts.action', { action: 'remove', id: expiredId })
    assert.equal(cleared.length, 1)
    assert.equal(afterRemove.accounts.some(account => account.id === expiredId), false)
    assert.equal(afterRemove.message, '已移除账号并清除本机 CLI 凭证')

    const afterSwitch = await worker.request('accounts.action', { action: 'switch', id: healthyId })
    assert.deepEqual(installed, [healthyId])
    assert.equal(afterSwitch.accounts.find(account => account.id === healthyId)?.current, true)
    await worker.deactivate()
  })

  test('allows removing an unsaved current CLI account and clears its CLI credential file', async () => {
    let liveCli: AuthInfo | null = sampleAccount('unsaved-cli', MOCK_NOW_MS)
    const unsavedId = liveCli.accountId!
    let clearedCount = 0
    const host = mockHost({
      settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: false }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => {
        if (!liveCli) throw new Error('未找到 CodeBuddy 凭证文件')
        return liveCli
      },
      clearCliSession: async () => {
        clearedCount++
        liveCli = null
      },
      fetchBalance: async () => ({ credits: 100, formatted: '100' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const before = await worker.request('accounts.list', {})
    assert.equal(before.accounts.length, 1)
    assert.equal(before.accounts[0].saved, false)
    assert.equal(before.accounts[0].current, true)
    assert.equal(before.accounts[0].canRemove, true)
    assert.equal(before.accounts[0].canClearCli, true)

    const after = await worker.request('accounts.action', { action: 'remove', id: unsavedId })
    assert.equal(clearedCount, 1)
    assert.equal(after.accounts.length, 0)
    assert.equal(after.message, '已清除本机 CLI 凭证')
    await worker.deactivate()
  })

  test('clears stale renewError when removing a saved account backed by a non-CLI auth file', async () => {
    const customAuth = parseAuthSession(
      sampleAccount('custom-user', MOCK_NOW_MS, MOCK_NOW_MS - 86400000).session,
      '/custom/path/workbuddy-desktop.info'
    )
    const id = customAuth.accountId!
    let clearedCount = 0
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [id] },
      secrets: { [`account:${id}`]: JSON.stringify(customAuth.session) },
      settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => customAuth,
      clearCliSession: async () => { clearedCount++ },
      renewAuth: async () => { throw new Error('刷新凭证已失效，请重新登录并保存账号') },
      fetchBalance: async () => ({ credits: 100, formatted: '100' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const before = await worker.request('accounts.list', {})
    assert.equal(before.accounts[0].error, '刷新凭证已失效，请重新登录并保存账号')
    assert.equal(before.accounts[0].canRemove, true)
    assert.equal(before.accounts[0].canClearCli, false)

    const after = await worker.request('accounts.action', { action: 'remove', id })
    assert.equal(clearedCount, 0)
    assert.equal(after.accounts[0].saved, false)
    assert.equal(after.accounts[0].error, null)
    await worker.deactivate()
  })

  test('clearCliSession removes CLI credential and logged-out marker while refusing non-CLI paths', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-clear-cli-'))
    try {
      const cliDir = path.join(dir, 'CodeBuddyExtension', 'Data', 'Public', 'auth')
      await mkdir(cliDir, { recursive: true })
      const cliFile = path.join(cliDir, 'Tencent-Cloud.coding-copilot.info')
      const auth = parseAuthSession(sampleAccount('clear-user', MOCK_NOW_MS).session, cliFile)
      await writeCliSession(auth, cliFile)
      await writeFile(`${cliFile}.logged-out`, '1')

      await clearCliSession(auth)
      await assert.rejects(() => readFile(cliFile, 'utf8'))
      await assert.rejects(() => readFile(`${cliFile}.logged-out`, 'utf8'))

      const nonCliAuth = parseAuthSession(auth.session, path.join(dir, 'workbuddy-desktop.info'))
      await assert.rejects(() => clearCliSession(nonCliAuth), /仅支持清除本机 CodeBuddy CLI 凭证文件/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('adopts a fresher CLI token from disk before calling renewAuth to avoid refresh token reuse revocation', async () => {
    const stale = sampleAccount('race-user', MOCK_NOW_MS, MOCK_NOW_MS - 1000)
    const fresh = sampleAccount('race-user', MOCK_NOW_MS, MOCK_NOW_MS)
    const id = stale.accountId!
    let diskAuth = stale
    let renewCalls = 0
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [id] },
      secrets: { [`account:${id}`]: JSON.stringify(stale.session) },
      settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => diskAuth,
      renewAuth: async () => {
        renewCalls++
        throw new Error('should not renew with stale refresh token')
      },
      fetchBalance: async auth => {
        if (auth.accessToken === stale.accessToken) {
          // Simulate CodeBuddy CLI rotating the token on disk while the plugin request was in flight.
          diskAuth = fresh
          throw new AuthRejectedError('登录凭证已过期或无权限，请重新登录 CodeBuddy')
        }
        return { credits: 888, formatted: '888' }
      },
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const snapshot = await worker.request('accounts.list', {})
    assert.equal(renewCalls, 0)
    assert.equal(snapshot.accounts[0].balance, '888')
    assert.equal(snapshot.accounts[0].error, null)
    await worker.deactivate()
  })

  test('detects server-revoked sessions (WWW-Authenticate & code 12153) and skips pointless refresh retry', async () => {
    const auth = sampleAccount('revoked-user', MOCK_NOW_MS)
    await assert.rejects(
      () => fetchCreditBalance(auth, {
        fetchImpl: async () => new Response('<html>401</html>', {
          status: 401,
          headers: { 'www-authenticate': 'Bearer realm="copilot", error="invalid_token", error_description="Session has been revoked, please login again"' }
        })
      }),
      error => error instanceof SessionRevokedError && /会话已被服务端吊销/.test(error.message)
    )
    await assert.rejects(
      () => renewAuth(auth, {
        now: () => MOCK_NOW_MS,
        fetchImpl: async () => new Response(JSON.stringify({
          code: 12153,
          msg: '12153:refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)'
        }), { status: 401, headers: { 'content-type': 'application/json' } })
      }),
      error => error instanceof SessionRevokedError && /会话已被服务端吊销/.test(error.message)
    )

    const id = auth.accountId!
    let renewCalls = 0
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [id] },
      secrets: { [`account:${id}`]: JSON.stringify(auth.session) },
      settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => auth,
      renewAuth: async () => { renewCalls++; return auth },
      fetchBalance: async () => { throw new SessionRevokedError('会话已被服务端吊销，请重新登录 CodeBuddy（避免多进程/多端同时刷新同一账号）') },
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const snapshot = await worker.request('accounts.list', {})
    assert.equal(renewCalls, 0)
    assert.match(snapshot.accounts[0].error ?? '', /会话已被服务端吊销/)
    await worker.deactivate()
  })

  test('returns a saved account invite link through the panel bridge', async () => {
    const saved = sampleAccount('invite-user', MOCK_NOW_MS)
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [saved.accountId!] },
      secrets: { [`account:${saved.accountId}`]: JSON.stringify(saved.session) },
      settings: { autoCheckin: false, autoRenew: false }
    })
    const requestedFor: string[] = []
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => saved,
      fetchBalance: async () => ({ credits: 10, formatted: '10' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchInvite: async auth => {
        requestedFor.push(auth.accountId!)
        return { inviteCode: 'code-1', inviteUrl: 'https://www.workbuddy.cn/events/invite?inviteCode=code-1', expiresAt: null }
      }
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const invite = await worker.request('accounts.invite', { id: saved.accountId! })
    assert.equal(invite.inviteCode, 'code-1')
    assert.equal(invite.inviteUrl, 'https://www.workbuddy.cn/events/invite?inviteCode=code-1')
    assert.deepEqual(requestedFor, [saved.accountId])
    await assert.rejects(
      worker.request('accounts.invite', { id: 'www.codebuddy.cn:missing' }),
      /账号凭证不可用/
    )
    await worker.deactivate()
  })

  test('returns invite records through the panel bridge', async () => {
    const saved = sampleAccount('records-user', MOCK_NOW_MS)
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [saved.accountId!] },
      secrets: { [`account:${saved.accountId}`]: JSON.stringify(saved.session) },
      settings: { autoCheckin: false, autoRenew: false }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => saved,
      fetchBalance: async () => ({ credits: 10, formatted: '10' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchInviteRecords: async () => ({
        friends: [{
          userId: 'u1', userName: '好友', email: 'friend@example.com',
          registeredAt: '2026-12-20T10:30:00+08:00', activated: true, creditsTags: [5],
          grantedCredits: 5, rewardDisplay: '+5', note: ''
        }],
        totalInvited: 1,
        totalUsed: 1,
        totalCredits: 5
      })
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const records = await worker.request('accounts.inviteRecords', { id: saved.accountId! })
    assert.equal(records.totalInvited, 1)
    assert.equal(records.totalUsed, 1)
    assert.equal(records.totalCredits, 5)
    assert.equal(records.friends[0].userName, '好友')
    await assert.rejects(
      worker.request('accounts.inviteRecords', { id: 'www.codebuddy.cn:missing' }),
      /账号凭证不可用/
    )
    await worker.deactivate()
  })

  test('automatically imports account backups from the profiles folder on plugin startup', async () => {
    const current = sampleAccount('active-user', MOCK_NOW_MS)
    const first = sampleAccount('backup-one', MOCK_NOW_MS)
    const second = sampleAccount('backup-two', MOCK_NOW_MS)
    const backups = new Map([
      ['/profiles/one/Tencent-Cloud.coding-copilot.info', first],
      ['/profiles/two/Tencent-Cloud.coding-copilot.info', second]
    ])
    const host = mockHost({ settings: { autoCheckin: false, autoRenew: false } })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      readAuth: async options => options?.customPath ? backups.get(options.customPath)! : current,
      previousBackupPaths: async () => [...backups.keys()],
      fetchBalance: async () => ({ credits: 20, formatted: '20' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const snapshot = await worker.request('accounts.list', {})
    assert.deepEqual(snapshot.accounts.map(account => account.id).sort(), [
      current.accountId, first.accountId, second.accountId
    ].sort())
    assert.ok(host.data().secrets[`account:${first.accountId}`])
    await worker.deactivate()
  })

  test('exports a saved credential and imports the selected file contents', async () => {
    const saved = sampleAccount('portable-user', MOCK_NOW_MS)
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [saved.accountId!] },
      secrets: { [`account:${saved.accountId}`]: JSON.stringify(saved.session) },
      settings: { autoCheckin: false, autoRenew: false }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      readAuth: async () => saved,
      fetchBalance: async () => ({ credits: 30, formatted: '30' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    const exported = await worker.request('accounts.export', { id: saved.accountId! })
    assert.equal(exported.fileName, 'codebuddy-portable-user.info')
    assert.deepEqual(JSON.parse(exported.data), saved.session)
    const all = await worker.request('accounts.exportAll', {})
    const bundle = JSON.parse(all.data) as { format: string; version: number; accounts: unknown[] }
    assert.equal(bundle.format, 'codebuddy-account-backup')
    assert.equal(bundle.accounts.length, 1)
    const result = await worker.request('accounts.importFile', { data: all.data })
    assert.equal(result.accounts[0].id, saved.accountId)
    await assert.rejects(worker.request('accounts.importFile', { data: '{invalid' }))
    await assert.rejects(worker.request('accounts.importFile', { data: JSON.stringify({
      format: 'codebuddy-account-backup', version: 1,
      accounts: [saved.session, { auth: { accessToken: 'not-saved', domain: 'example.org' } }]
    }) }))
    assert.equal(JSON.parse(String(host.data().secrets[`account:${saved.accountId}`])).account.uid, 'portable-user')
    await worker.deactivate()
  })

  test('stores account aliases, groups and notes across restart and backups', async () => {
    const saved = sampleAccount('meta-user', MOCK_NOW_MS)
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [saved.accountId!] },
      secrets: { [`account:${saved.accountId}`]: JSON.stringify(saved.session) },
      settings: { autoCheckin: false, autoRenew: false }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => saved,
      fetchBalance: async () => ({ credits: 100, formatted: '100' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    let worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const updated = await worker.request('accounts.updateMeta', {
      id: saved.accountId!,
      alias: ' 主力 ',
      group: '工作',
      note: '第一行\n第二行'
    })
    const view = updated.accounts.find(account => account.id === saved.accountId)
    assert.equal(view?.alias, '主力')
    assert.equal(view?.group, '工作')
    assert.equal(view?.note, '第一行\n第二行')
    assert.equal(updatesFor(host, STATUS_BAR_ITEM_ID).at(-1)?.text, 'CBC[主力]: 100')
    assert.equal((host.data().storage[ACCOUNT_META_KEY] as Record<string, unknown>)[saved.accountId!] !== undefined, true)

    const exported = await worker.request('accounts.exportAll', {})
    const bundle = JSON.parse(exported.data) as { metadata?: Record<string, { alias?: string; group?: string; note?: string }> }
    assert.equal(bundle.metadata?.[saved.accountId!]?.alias, '主力')
    assert.equal(bundle.metadata?.[saved.accountId!]?.group, '工作')

    await worker.request('accounts.updateMeta', { id: saved.accountId!, alias: '', group: '', note: '' })
    assert.equal((await worker.request('accounts.list', {})).accounts[0].alias, null)
    const imported = await worker.request('accounts.importFile', { data: exported.data })
    assert.equal(imported.accounts.find(account => account.id === saved.accountId)?.alias, '主力')

    await worker.deactivate()
    worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const restarted = await worker.request('accounts.list', {})
    assert.equal(restarted.accounts.find(account => account.id === saved.accountId)?.group, '工作')
    assert.equal(restarted.accounts.find(account => account.id === saved.accountId)?.note, '第一行\n第二行')
    await worker.deactivate()
  })

  test('exposes package details and earliest expiry in account snapshots', async () => {
    const account = sampleAccount('package-user', MOCK_NOW_MS)
    const packages = summarizeCreditPackages([
      { code: 'paid-1', name: '付费包', kind: 'paid', remaining: 100, used: 0, total: 100, expiresAt: MOCK_NOW_MS + 5 * 86400000, cycleEndsAt: null, unlimited: false },
      { code: 'free-1', name: '赠送包', kind: 'free', remaining: 50, used: 0, total: 50, expiresAt: MOCK_NOW_MS + 2 * 86400000, cycleEndsAt: null, unlimited: false }
    ], MOCK_NOW_MS).packages
    const host = mockHost({ settings: { autoCheckin: false, autoRenew: false } })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => account,
      fetchBalance: async () => ({ credits: 150, formatted: '150', plan: { type: 'advanced', label: '高级版' }, packages }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const snapshot = await worker.request('accounts.list', {})
    const view = snapshot.accounts.find(item => item.id === account.accountId)
    assert.equal(view?.credits, 150)
    assert.deepEqual(view?.plan, { type: 'advanced', label: '高级版' })
    assert.equal(view?.packages.length, 2)
    assert.equal(view?.earliestExpiresAt, MOCK_NOW_MS + 2 * 86400000)
    await worker.deactivate()
  })

  test('logs in through the panel bridge and syncs WorkBuddy only when opted in', async () => {
    const loginAuth = parseAuthSession({
      account: { uid: 'login-user', nickname: '登录用户' },
      auth: {
        domain: 'www.codebuddy.cn',
        accessToken: 'login-access',
        refreshToken: 'login-refresh',
        expiresAt: MOCK_NOW_MS + 28 * 86400000,
        refreshExpiresAt: MOCK_NOW_MS + 30 * 86400000,
        lastRefreshTime: MOCK_NOW_MS
      }
    }, '插件登录')
    for (const syncWorkBuddyDesktop of [false, true]) {
      const host = mockHost({ settings: { autoCheckin: false, autoRenew: false, syncWorkBuddyDesktop } })
      let pollCount = 0
      const installed: Array<{ accountId?: string; destination: string }> = []
      const syncedWorkBuddy: string[] = []
      workerModule.setRuntimeDepsForTest({
        schedulePoll: false,
        now: () => MOCK_NOW_MS,
        readAuth: async () => { throw new Error('未登录 CLI') },
        startLogin: async () => ({
          state: 'state-1',
          authUrl: 'https://www.codebuddy.cn/login?platform=CLI&state=state-1'
        }),
        waitLogin: async state => {
          assert.equal(state, 'state-1')
          pollCount++
          return pollCount === 1 ? { status: 'pending' } : { status: 'success', auth: loginAuth }
        },
        fetchBalance: async () => ({ credits: 432.1, formatted: '432.1' }),
        fetchCheckinStatus: async () => CHECKED_IN_STATUS,
        installCliSession: async (auth, destination) => {
          installed.push({ accountId: auth.accountId, destination })
        },
        syncWorkBuddy: async auth => { syncedWorkBuddy.push(auth.accountId!) }
      })
      const worker = await mountWorker(workerModule, { host })
      const started = await worker.request('accounts.loginStart', {})
      assert.equal(started.state, 'state-1')
      assert.deepEqual(await worker.request('accounts.loginPoll', { state: 'state-1' }), { status: 'pending' })
      const saved = await worker.request('accounts.loginPoll', { state: 'state-1' })
      assert.equal(saved.status, 'saved')
      if (saved.status !== 'saved') return
      assert.equal(saved.accountId, loginAuth.accountId)
      assert.equal(saved.accountName, '登录用户')
      const view = saved.snapshot.accounts.find(account => account.id === loginAuth.accountId)
      assert.equal(view?.saved, true)
      assert.equal(view?.current, true)
      assert.equal(view?.name, '登录用户')
      assert.equal(view?.balance, '432.1')
      assert.equal(
        saved.snapshot.message,
        syncWorkBuddyDesktop ? '已登录并同步两端账号：登录用户' : '已登录账号：登录用户'
      )
      assert.equal(installed.length, 1)
      assert.equal(installed[0].accountId, loginAuth.accountId)
      assert.ok(installed[0].destination.endsWith('Tencent-Cloud.coding-copilot.info'))
      assert.deepEqual(syncedWorkBuddy, syncWorkBuddyDesktop ? [loginAuth.accountId] : [])
      assert.deepEqual(host.data().storage[ACCOUNT_IDS_KEY], [loginAuth.accountId])
      assert.equal(
        JSON.parse(String(host.data().secrets[`account:${loginAuth.accountId}`])).auth.accessToken,
        'login-access'
      )
      await worker.deactivate()
    }
  })
})

describe('credential synchronization', () => {
  test('builds a WorkBuddy desktop session from a CodeBuddy account without a refresh token', () => {
    const auth = sampleAccount('sync-user', MOCK_NOW_MS)
    const session = buildWorkBuddyDesktopSession(auth)
    const sessionAuth = session.auth as Record<string, unknown>
    assert.equal(sessionAuth.accessToken, auth.accessToken)
    assert.equal(sessionAuth.domain, WORKBUDDY_DESKTOP_DOMAIN)
    assert.equal('refreshToken' in sessionAuth, false)
    assert.equal('refreshExpiresAt' in sessionAuth, false)
    assert.equal((session.account as Record<string, unknown>).uid, 'sync-user')
    assert.equal((session.accounts as unknown[]).length, 1)
    assert.equal((session.allAccounts as unknown[]).length, 1)
    assert.equal((auth.session?.auth as Record<string, unknown>).domain, 'www.codebuddy.cn')
  })

  test('resolves the WorkBuddy desktop credential path across platforms', () => {
    assert.equal(
      getWorkBuddyDesktopAuthPath({ homeDir: '/home/ming', platform: 'linux', env: {} }),
      '/home/ming/.workbuddy/auth/workbuddy-desktop.info'
    )
    assert.equal(
      getWorkBuddyDesktopAuthPath({ homeDir: 'C:\\Users\\ming', platform: 'win32', env: {} }),
      'C:\\Users\\ming\\.workbuddy\\auth\\workbuddy-desktop.info'
    )
    assert.equal(
      getWorkBuddyDesktopAuthPath({ homeDir: '/home/ming', platform: 'linux', env: { WORKBUDDY_CONFIG_DIR: '/tmp/wb' } }),
      '/tmp/wb/auth/workbuddy-desktop.info'
    )
  })

  test('writes both credential files atomically and clears logout markers', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-credits-sync-'))
    try {
      const cliFile = path.join(tempDir, 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info')
      const workbuddyFile = path.join(tempDir, '.workbuddy', 'auth', 'workbuddy-desktop.info')
      await mkdir(path.dirname(cliFile), { recursive: true })
      await mkdir(path.dirname(workbuddyFile), { recursive: true })
      await writeFile(`${cliFile}.logged-out`, '1')
      await writeFile(`${workbuddyFile}.logged-out`, '1')
      const auth = sampleAccount('file-sync', MOCK_NOW_MS)
      await writeCliSession(auth, cliFile)
      await syncWorkBuddyDesktopSession(auth, { filePath: workbuddyFile })
      const cli = JSON.parse(await readFile(cliFile, 'utf8')) as { auth: Record<string, unknown> }
      const workbuddy = JSON.parse(await readFile(workbuddyFile, 'utf8')) as { auth: Record<string, unknown> }
      assert.equal(cli.auth.accessToken, auth.accessToken)
      assert.equal(cli.auth.domain, 'www.codebuddy.cn')
      assert.equal(workbuddy.auth.accessToken, auth.accessToken)
      assert.equal(workbuddy.auth.domain, WORKBUDDY_DESKTOP_DOMAIN)
      assert.equal('refreshToken' in workbuddy.auth, false)
      await assert.rejects(() => readFile(`${cliFile}.logged-out`, 'utf8'))
      await assert.rejects(() => readFile(`${workbuddyFile}.logged-out`, 'utf8'))
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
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

  test('parses cached account plan information', () => {
    const parsed = parseBalanceCache({
      credits: 100,
      formatted: '100',
      updatedAt: MOCK_NOW_MS,
      plan: { type: 'advanced', label: '高级版' }
    })
    assert.deepEqual(parsed?.plan, { type: 'advanced', label: '高级版' })
    assert.equal(parseBalanceCache({
      credits: 100,
      formatted: '100',
      updatedAt: MOCK_NOW_MS,
      plan: { type: 'not-a-plan', label: 'x' }
    })?.plan, undefined)
  })

  test('parses cached activity state safely', () => {
    const parsed = parseActivityCache({
      date: MOCK_TODAY,
      active: false,
      triggered: true,
      score: 0,
      triggerAttempts: 2,
      lastTriggerAt: MOCK_NOW_MS - 60_000,
      updatedAt: MOCK_NOW_MS
    })
    assert.deepEqual(parsed, {
      date: MOCK_TODAY,
      active: false,
      triggered: true,
      score: 0,
      triggerAttempts: 2,
      lastTriggerAt: MOCK_NOW_MS - 60_000,
      updatedAt: MOCK_NOW_MS
    })
    assert.deepEqual(parseActivityCache({
      date: MOCK_TODAY,
      active: false,
      triggered: false,
      triggerAttempts: -1,
      lastTriggerAt: 'bad',
      updatedAt: MOCK_NOW_MS
    }), {
      date: MOCK_TODAY,
      active: false,
      triggered: false,
      updatedAt: MOCK_NOW_MS
    })
    assert.equal(parseActivityCache({ date: 'bad', active: true, triggered: false, updatedAt: 1 }), null)
    assert.equal(parseActivityCache(null), null)
  })

  test('parses cached buddy travel state safely', () => {
    const parsed = parseTravelCache({
      date: MOCK_TODAY,
      state: 'traveling',
      dailyLimitReached: true,
      noBuddy: false,
      locationId: 1,
      locationName: '咖啡馆',
      departAt: MOCK_NOW_MS,
      arriveAt: MOCK_NOW_MS + 3600000,
      updatedAt: MOCK_NOW_MS
    })
    assert.deepEqual(parsed, {
      date: MOCK_TODAY,
      state: 'traveling',
      dailyLimitReached: true,
      noBuddy: false,
      locationId: 1,
      locationName: '咖啡馆',
      departAt: MOCK_NOW_MS,
      arriveAt: MOCK_NOW_MS + 3600000,
      updatedAt: MOCK_NOW_MS
    })
    assert.equal(parseTravelCache({ date: 'bad', state: 'idle', dailyLimitReached: false, noBuddy: false, updatedAt: 1 }), null)
    assert.equal(parseTravelCache({ date: MOCK_TODAY, state: 'weird', dailyLimitReached: false, noBuddy: false, updatedAt: 1 }), null)
    assert.equal(parseTravelCache(null), null)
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

  test('parses and clamps settings safely including checkin options', () => {
    const defaults = parseConfig(undefined)
    assert.equal(defaults.refreshIntervalSeconds, 60)
    assert.equal(defaults.warningThreshold, 100)
    assert.equal(defaults.dangerThreshold, 20)
    assert.equal(defaults.labelPrefix, 'CBC:')
    assert.equal(parseConfig({ labelPrefix: 'CB:' }).labelPrefix, 'CBC:')
    assert.equal(defaults.autoCheckin, true)
    assert.equal(defaults.autoActivity, true)
    assert.equal(defaults.autoTravel, true)
    assert.equal(defaults.syncWorkBuddyDesktop, false)
    assert.equal(defaults.notifyOnCheckin, true)
    assert.equal(defaults.authFilePath, '')

    const custom = parseConfig({
      refreshIntervalSeconds: 5,
      warningThreshold: -10,
      dangerThreshold: 50,
      labelPrefix: '',
      autoCheckin: false,
      autoActivity: false,
      autoTravel: false,
      syncWorkBuddyDesktop: true,
      notifyOnCheckin: false,
      authFilePath: '  ~/custom.info  '
    })
    assert.equal(custom.refreshIntervalSeconds, 15)
    assert.equal(custom.warningThreshold, 100)
    assert.equal(custom.dangerThreshold, 50)
    assert.equal(custom.labelPrefix, '')
    assert.equal(custom.autoCheckin, false)
    assert.equal(custom.autoActivity, false)
    assert.equal(custom.autoTravel, false)
    assert.equal(custom.syncWorkBuddyDesktop, true)
    assert.equal(custom.notifyOnCheckin, false)
    assert.equal(custom.authFilePath, '~/custom.info')
  })

  test('formats status text with and without prefix', () => {
    assert.equal(formatStatusText('CBC:', '2077.83'), 'CBC: 2077.83')
    assert.equal(formatStatusText('CB', '2077.83'), 'CB 2077.83')
    assert.equal(formatStatusText('', '2077.83', 'ming'), '2077.83')
    assert.equal(formatStatusText('CBC:', '2077.83', 'ming'), 'CBC[ming]: 2077.83')
    assert.equal(formatStatusText('积分：', '--', ' 账号\nA '), '积分[账号 A]： --')
    const longText = formatStatusText('CBC:', '2077.83', '🦊'.repeat(40))
    assert.ok(longText.length <= 64)
    assert.ok(longText.endsWith('…]: 2077.83'))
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
      activity: {
        date: MOCK_TODAY,
        active: true,
        triggered: true,
        score: 2,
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
    assert.ok(tooltip.includes('今日活跃: 已点亮'))
    assert.ok(tooltip.includes('危险阈值'))
    assert.ok(tooltip.includes('最近刷新失败: 网络超时'))
  })

  test('includes travel, redeemable tiers, and truncates long tooltip with ellipsis', () => {
    const tooltip = buildTooltip({
      cache: { credits: 200, formatted: '200', updatedAt: MOCK_NOW_MS, accountName: 'ming' },
      travel: {
        date: MOCK_TODAY,
        state: 'arrived',
        dailyLimitReached: false,
        noBuddy: false,
        locationName: '咖啡馆',
        updatedAt: MOCK_NOW_MS
      },
      redeemableTiers: ['7d', '14d'],
      todayDate: MOCK_TODAY,
      lastError: null,
      refreshing: false,
      config: parseConfig({})
    })
    assert.ok(tooltip.includes('猫猫旅行: 已到达（咖啡馆），待领取奖励'))
    assert.ok(tooltip.includes('连登奖励: 可兑换 7天 / 14天'))
    const truncated = truncateTooltip('a'.repeat(300), 256)
    assert.equal(truncated.length, 256)
    assert.ok(truncated.endsWith('…'))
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

  test('resolves the primary CodeBuddy CLI credential path and honors custom paths', () => {
    assert.equal(getPrimaryCodeBuddyAuthPath({
      platform: 'win32',
      env: { LOCALAPPDATA: 'D:\\Users\\ming\\AppData\\Local' },
      homeDir: 'C:\\Users\\ming'
    }), 'D:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info')
    assert.equal(getPrimaryCodeBuddyAuthPath({
      platform: 'linux',
      env: {},
      homeDir: '/home/ming',
      customPath: '~/custom/Tencent-Cloud.coding-copilot.info'
    }), '/home/ming/custom/Tencent-Cloud.coding-copilot.info')
    assert.equal(getPrimaryCodeBuddyAuthPath({
      platform: 'linux',
      env: {},
      homeDir: '/home/ming',
      customPath: '~/not-cli.info'
    }), '/home/ming/not-cli.info')
  })

  test('sanitizes domain safely', () => {
    assert.equal(sanitizeDomain('www.codebuddy.cn'), 'www.codebuddy.cn')
    assert.equal(sanitizeDomain('https://WWW.CODEBUDDY.CN/foo'), 'www.codebuddy.cn')
    assert.equal(sanitizeDomain('codebuddy.cn'), 'codebuddy.cn')
    assert.equal(sanitizeDomain('www.workbuddy.cn'), 'www.workbuddy.cn')
    assert.equal(sanitizeDomain('www.workbuddy.ai'), 'www.workbuddy.ai')
    assert.equal(sanitizeDomain(null), 'www.codebuddy.cn')
    for (const domain of ['example.org', 'www.codebuddy.cn.example.org', 'www.codebuddy.cn.',
      'https://www.codebuddy.cn@example.org', 'www.codebuddy.cn:443', 'www.workbuddy.cn\\example.org',
      'invalid host/../../x', '']) {
      assert.throws(() => sanitizeDomain(domain), /凭证域名不在支持列表/)
    }
  })

  test('rejects an untrusted domain when reading a custom credential file', async () => {
    await assert.rejects(readCodeBuddyAuth({
      customPath: '/fixture/credentials.info',
      readFile: async () => JSON.stringify({ auth: { accessToken: 'fixture-token', domain: 'example.org' } })
    }), /凭证域名不在支持列表/)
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
  test('rejects untrusted billing and checkin destinations before calling fetch', async () => {
    const auth = { accessToken: 'fixture-token', domain: 'www.codebuddy.cn.example.org', expiresAt: null }
    let fetchCalls = 0
    const fetchImpl: typeof fetch = async () => {
      fetchCalls++
      return new Response('{}')
    }
    for (const request of [fetchCreditBalance, fetchCheckinStatus, submitDailyCheckin]) {
      await assert.rejects(request(auth, { fetchImpl }), /凭证域名不在支持列表/)
    }
    assert.equal(fetchCalls, 0)
  })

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

  test('parses account plan labels and types from summary fields and package codes', () => {
    const pkg = (code: string): CreditPackage => ({
      code, name: code, kind: 'paid', remaining: 1, used: 0, total: 1,
      expiresAt: null, cycleEndsAt: null, unlimited: false
    })
    assert.deepEqual(resolvePlanInfo('体验版', '', [], false), { type: 'free', label: '体验版' })
    assert.deepEqual(resolvePlanInfo('标准版', '', []), { type: 'pro', label: '标准版' })
    assert.deepEqual(resolvePlanInfo('高级版', '', []), { type: 'advanced', label: '高级版' })
    assert.deepEqual(resolvePlanInfo('Buddy One VIP', '', []), { type: 'buddyonevip', label: 'Buddy One VIP' })
    assert.deepEqual(resolvePlanInfo('', 'TCACA_code_026_BaESVICNoi', []), { type: 'advanced', label: '高级版' })
    assert.deepEqual(resolvePlanInfo('', '', [pkg('TCACA_code_005_maRGyrHhw1')]), { type: 'pro', label: '标准版' })
    assert.equal(resolvePlanInfo('', '', [], undefined), null)
    assert.deepEqual(parsePlanInfo({ type: 'pro', label: '标准版' }), { type: 'pro', label: '标准版' })
    assert.equal(parsePlanInfo({ type: 'unknown-type', label: 'x' }), null)
  })

  test('returns the account plan from the billing summary', async () => {
    const result = await fetchCreditBalance(
      { accessToken: 'tok_plan', domain: 'www.codebuddy.cn', expiresAt: null },
      {
        fetchImpl: (async () =>
          new Response(JSON.stringify({
            code: 0,
            data: { TotalCredits: '1463.07', SubscriptionPackageName: '高级版', SubscriptionPackageCode: '', IsPaidUser: true }
          }), { status: 200 })) as typeof fetch
      }
    )
    assert.deepEqual(result.plan, { type: 'advanced', label: '高级版' })
  })

  test('parses paid and free credit packages with cycle remaining and expiry', async () => {
    const requests: { url: string; body: string }[] = []
    const result = await fetchCreditBalance(
      { accessToken: 'tok_pkg', domain: 'www.codebuddy.cn', expiresAt: null },
      {
        includePackages: true,
        now: () => MOCK_NOW_MS,
        platform: 'win32',
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input)
          const body = String(init?.body ?? '{}')
          requests.push({ url, body })
          if (url.endsWith('/billing/meter/get-user-resource-summary')) {
            return new Response(JSON.stringify({ code: 0, data: { TotalCredits: '1658.35' } }), { status: 200 })
          }
          if (url.endsWith('/billing/meter/get-user-resource-paid-packages')) {
            return new Response(JSON.stringify({ code: 0, data: { Accounts: [{
              PackageName: 'Pro 月卡', PackageCode: 'TCACA_code_002_AkiJS3ZHF5',
              CapacityRemainPrecise: '500', CapacityRemain: 500, CapacitySizePrecise: '500',
              DeductionEndTime: MOCK_NOW_MS + 5 * 86400000, Status: 0
            }] } }), { status: 200 })
          }
          if (url.endsWith('/billing/meter/get-user-resource-free-packages')) {
            return new Response(JSON.stringify({ code: 0, data: { Accounts: [{
              PackageName: 'Buddy AI个人体验版', PackageCode: 'TCACA_code_008_cfWoLwvjU4',
              CapacityRemainPrecise: '500', CapacityRemain: 500, CapacitySizePrecise: '500',
              CycleCapacityRemainPrecise: '58.35', CycleCapacityUsedPrecise: '441.65', CycleCapacitySizePrecise: '500',
              CycleEndTime: '2026-12-31 23:59:59', DeductionEndTime: MOCK_NOW_MS + 20 * 86400000, Status: 0
            }] } }), { status: 200 })
          }
          throw new Error(`unexpected url: ${url}`)
        }) as typeof fetch
      }
    )

    assert.equal(requests.length, 3)
    assert.equal(result.credits, 1658.35)
    assert.equal(result.packages?.length, 2)
    const paid = result.packages?.find(pkg => pkg.kind === 'paid')
    const trial = result.packages?.find(pkg => pkg.kind === 'trial')
    assert.equal(paid?.remaining, 500)
    assert.equal(paid?.expiresAt, MOCK_NOW_MS + 5 * 86400000)
    assert.equal(trial?.remaining, 58.35)
    assert.equal(trial?.total, 500)
    assert.equal(trial?.cycleEndsAt, Date.UTC(2026, 11, 31, 15, 59, 59))
    assert.equal(result.packages?.[0].kind, 'paid')
    assert.ok(requests.some(request => request.url.endsWith('paid-packages') && request.body.includes('TCACA_code_002_AkiJS3ZHF5')))
    assert.ok(requests.some(request => request.url.endsWith('free-packages') && request.body.includes('2026-12-18 00:00:00')))
  })

  test('keeps balance when package detail fetch fails and merges duplicates', async () => {
    const packages = summarizeCreditPackages([
      ...parseCreditPackageResponse({ data: { Accounts: [{
        PackageName: '重复包', PackageCode: 'TCACA_code_006_DbXS0lrypC',
        CycleCapacityRemainPrecise: '10', CycleCapacitySizePrecise: '20',
        DeductionEndTime: MOCK_NOW_MS + 86400000
      }] } }, 'free', MOCK_NOW_MS),
      ...parseCreditPackageResponse({ data: { Accounts: [{
        PackageName: '重复包', PackageCode: 'TCACA_code_006_DbXS0lrypC',
        CycleCapacityRemainPrecise: '5', CycleCapacitySizePrecise: '10',
        DeductionEndTime: MOCK_NOW_MS + 86400000
      }, {
        PackageName: '已用完', PackageCode: 'TCACA_code_001_PqouKr6QWV',
        CycleCapacityRemainPrecise: '0', CycleCapacitySizePrecise: '100',
        DeductionEndTime: MOCK_NOW_MS + 86400000
      }] } }, 'free', MOCK_NOW_MS)
    ], MOCK_NOW_MS)
    assert.equal(packages.packages.length, 1)
    assert.equal(packages.packages[0].remaining, 15)

    const result = await fetchCreditBalance(
      { accessToken: 'tok_pkg', domain: 'www.codebuddy.cn', expiresAt: null },
      {
        includePackages: true,
        now: () => MOCK_NOW_MS,
        fetchImpl: (async (input: string | URL | Request) => {
          const url = String(input)
          if (url.endsWith('/billing/meter/get-user-resource-summary')) {
            return new Response(JSON.stringify({ code: 0, data: { TotalCredits: 100 } }), { status: 200 })
          }
          if (url.endsWith('/billing/meter/get-user-resource-paid-packages')) {
            return new Response(JSON.stringify({ code: 0, data: { Accounts: [] } }), { status: 200 })
          }
          return new Response('failed', { status: 500 })
        }) as typeof fetch
      }
    )
    assert.equal(result.credits, 100)
    assert.deepEqual(result.packages, [])
    assert.ok(result.packagesError?.includes('HTTP 500'))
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

  test('fetches the account invite code with a GET request and builds the share link', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: unknown = 'unset'
    const invite = await fetchInviteInfo(
      { accessToken: 'tok_invite', domain: 'www.codebuddy.cn', expiresAt: null },
      {
        platform: 'win32',
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          capturedUrl = String(input)
          capturedMethod = init?.method ?? ''
          capturedHeaders = (init?.headers ?? {}) as Record<string, string>
          capturedBody = init?.body
          return new Response(
            JSON.stringify({ code: 0, data: { invite_code: 'ab+c123', expires_at: 'never' } }),
            { status: 200 }
          )
        }) as typeof fetch
      }
    )

    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/workbuddy/invitation/v2/my-code')
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedHeaders.Authorization, 'Bearer tok_invite')
    assert.equal(capturedBody, undefined)
    assert.equal(invite.inviteCode, 'ab+c123')
    assert.equal(invite.inviteUrl, `${INVITE_LINK_BASE_URL}?inviteCode=ab%2Bc123`)
    assert.equal(invite.expiresAt, null)
  })

  test('reads today activity status from the growth heatmap endpoint', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    const status = await fetchActivityStatus(DEFAULT_MOCK_AUTH, {
      now: () => MOCK_NOW_MS,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedMethod = init?.method ?? ''
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              today: {
                date: '2026-12-23',
                score: 0,
                is_active: false,
                status_text: '开始使用以点亮今日热力墙'
              }
            }
          }),
          { status: 200 }
        )
      }) as typeof fetch
    })

    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/growth/heatmap')
    assert.equal(capturedMethod, 'GET')
    assert.equal(status.date, '2026-12-23')
    assert.equal(status.active, false)
    assert.equal(status.score, 0)
    assert.equal(status.statusText, '开始使用以点亮今日热力墙')

    const active = await fetchActivityStatus(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            code: 0,
            data: { today: { date: '2026-12-23', score: 2, is_active: false, status_text: '' } }
          }),
          { status: 200 }
        )) as typeof fetch
    })
    assert.equal(active.active, true)
    assert.equal(active.score, 2)
    assert.equal(active.statusText, null)

    await assert.rejects(
      () => fetchActivityStatus(DEFAULT_MOCK_AUTH, {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })) as typeof fetch
      }),
      /缺少 today/
    )
  })

  test('fetches and parses the activity calendar with streak and makeup cards', async () => {
    const urls: string[] = []
    const calendar = await fetchActivityCalendar(DEFAULT_MOCK_AUTH, {
      now: () => MOCK_NOW_MS,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input)
        urls.push(url)
        if (url.endsWith('/activity/growth/heatmap')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                cells: [
                  { date: MOCK_TODAY, score: 2, has_new_buddy: false },
                  { date: '2026-12-17', score: 0, has_new_buddy: false },
                  { date: '2026-12-16', score: 12, has_new_buddy: true },
                  { date: 'bad-date', score: 99, has_new_buddy: false }
                ],
                today: { date: MOCK_TODAY, score: 2, is_active: true, status_text: '今日已活跃' },
                range: { start_date: '2025-12-19', end_date: MOCK_TODAY, days: 365 },
                updated_at: '2026-12-18T02:00:00+08:00'
              }
            }),
            { status: 200 }
          )
        }
        if (url.endsWith('/activity/growth/streak')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                streak: {
                  days: 2,
                  month_total_days: 5,
                  next_tier: '7d',
                  next_tier_remaining: 5,
                  makeup_dates: ['2026-12-17', 'bad-date', '2026-12-17']
                },
                makeup_cards: { balance: 1, max: 4 },
                timezone: 'Asia/Shanghai',
                launch_date: '2026-06-17'
              }
            }),
            { status: 200 }
          )
        }
        return new Response('{}', { status: 404 })
      }) as typeof fetch
    })

    assert.deepEqual(urls.sort(), [
      'https://www.codebuddy.cn/activity/growth/heatmap',
      'https://www.codebuddy.cn/activity/growth/streak'
    ])
    assert.deepEqual(calendar.cells, [
      { date: '2026-12-16', score: 12, hasNewBuddy: true },
      { date: '2026-12-17', score: 0, hasNewBuddy: false },
      { date: MOCK_TODAY, score: 2, hasNewBuddy: false }
    ])
    assert.equal(calendar.today.active, true)
    assert.equal(calendar.today.score, 2)
    assert.deepEqual(calendar.range, { startDate: '2025-12-19', endDate: MOCK_TODAY, days: 365 })
    assert.equal(calendar.updatedAt, '2026-12-18T02:00:00+08:00')
    assert.deepEqual(calendar.streak, {
      days: 2,
      monthTotalDays: 5,
      nextTier: '7d',
      nextTierRemaining: 5,
      makeupDates: ['2026-12-17']
    })
    assert.deepEqual(calendar.makeupCards, { balance: 1, max: 4 })
    assert.equal(calendar.launchDate, '2026-06-17')
    assert.equal(calendar.timezone, 'Asia/Shanghai')
  })

  test('fetches activity lottery status, draws and physical reward statuses', async () => {
    const urls: string[] = []
    const lottery = await fetchActivityLottery(DEFAULT_MOCK_AUTH, 2, 5, {
      now: () => MOCK_NOW_MS,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input)
        urls.push(url)
        if (url.endsWith('/activity/growth/lottery/summary')) {
          return new Response(JSON.stringify({
            code: 0,
            data: { chances: 2, module: { enabled: true } }
          }), { status: 200 })
        }
        if (url.includes('/activity/growth/lottery/draws')) {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              items: [
                {
                  draw_uuid: 'd1', prize_name: '10 积分', prize_type: 'credit',
                  credit_amount: 10, draw_at: '2026-12-18 10:00:00'
                },
                {
                  draw_uuid: 'd2', prize_name: '杯子', prize_type: 'physical',
                  credit_amount: 0, draw_at: '2026-12-17 09:30:00'
                },
                {
                  draw_uuid: 'd3', prize_name: '胸针', prize_type: 'physical',
                  credit_amount: 0, draw_at: '2026-12-16 09:30:00'
                }
              ],
              total: 12,
              page: 2,
              page_size: 5
            }
          }), { status: 200 })
        }
        if (url.includes('/activity/growth/lottery/rewards')) {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              items: [
                { id: 11, draw_uuid: 'd2', status: 'pending' },
                { id: 12, draw_uuid: 'd3', status: 'claimed' }
              ],
              total: 2
            }
          }), { status: 200 })
        }
        throw new Error(`unexpected url: ${url}`)
      }) as typeof fetch
    })

    assert.deepEqual(urls.sort(), [
      'https://www.codebuddy.cn/activity/growth/lottery/draws?page=2&page_size=5',
      'https://www.codebuddy.cn/activity/growth/lottery/rewards?page=1&page_size=50',
      'https://www.codebuddy.cn/activity/growth/lottery/summary'
    ])
    assert.equal(lottery.enabled, true)
    assert.equal(lottery.chances, 2)
    assert.equal(lottery.total, 12)
    assert.equal(lottery.page, 2)
    assert.equal(lottery.pageSize, 5)
    assert.equal(lottery.draws[0].prizeName, '10 积分')
    assert.equal(lottery.draws[0].status, 'credit_granted')
    assert.equal(lottery.draws[0].drawAt, Date.UTC(2026, 11, 18, 2, 0, 0))
    assert.equal(lottery.draws[1].status, 'pending')
    assert.equal(lottery.draws[1].rewardId, 11)
    assert.equal(lottery.draws[2].status, 'claimed')
  })

  test('draws activity lottery with a client token and maps business errors', async () => {
    let method = ''
    let body = ''
    const result = await drawActivityLottery(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        method = String(init?.method ?? '')
        body = String(init?.body ?? '')
        return new Response(JSON.stringify({
          code: 0,
          data: { prize: { prize_name: '100 积分', prize_type: 'credit', credit_amount: 100 } }
        }), { status: 200 })
      }) as typeof fetch
    })
    assert.equal(method, 'POST')
    assert.match(body, /"client_token":"[^"]+"/)
    assert.deepEqual(result, {
      prizeName: '100 积分',
      prizeType: 'credit',
      creditAmount: 100,
      message: '抽中 100 积分'
    })

    await assert.rejects(
      () => drawActivityLottery(DEFAULT_MOCK_AUTH, {
        fetchImpl: (async () => new Response(JSON.stringify({
          code: 40001,
          msg: 'insufficient lottery chance balance'
        }), { status: 400 })) as typeof fetch
      }),
      /抽奖次数不足/
    )
    await assert.rejects(
      () => drawActivityLottery(DEFAULT_MOCK_AUTH, {
        fetchImpl: (async () => new Response(JSON.stringify({
          code: 40002,
          msg: 'lottery disabled'
        }), { status: 400 })) as typeof fetch
      }),
      /未开启/
    )
  })

  test('fetches recent credit usage with pagination and Beijing date range', async () => {
    let capturedBody = ''
    let languageHeader = ''
    const page = await fetchCreditUsage(DEFAULT_MOCK_AUTH, 2, 5, {
      now: () => MOCK_NOW_MS,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        assert.equal(String(input), 'https://www.codebuddy.cn/billing/meter/get-user-request-usage')
        assert.equal(init?.method, 'POST')
        capturedBody = String(init?.body ?? '')
        languageHeader = new Headers(init?.headers).get('Language') ?? ''
        return new Response(JSON.stringify({
          code: 0,
          data: {
            total: 42,
            data: [
              {
                requestId: 'r1', credit: 0.42, model: 'deepseek-v4.1-flash', client: 'CLI',
                requestTime: '2026-12-18 10:17:00', inputTrunc: '你好',
                agentPurpose: 'conversation', appType: 'codebuddy', subscribeType: 'free'
              },
              {
                requestId: 'r2', credit: '1.5', model: 'gpt', client: 'Desktop',
                requestTime: '2026-12-17 09:00:00', input: 'long', inputTrunc: 'long'
              }
            ]
          }
        }), { status: 200 })
      }) as typeof fetch
    })

    const parsed = JSON.parse(capturedBody) as Record<string, unknown>
    assert.equal(parsed.pageNum, 2)
    assert.equal(parsed.pageSize, 5)
    assert.equal(parsed.startTime, '2026-11-19 00:00:00')
    assert.equal(parsed.endTime, '2026-12-18 23:59:59')
    assert.equal(languageHeader, 'zh')
    assert.equal(page.items.length, 2)
    assert.equal(page.total, 42)
    assert.equal(page.page, 2)
    assert.equal(page.pageSize, 5)
    assert.equal(page.startDate, '2026-11-19')
    assert.equal(page.endDate, '2026-12-18')
    assert.equal(page.items[0].input, '你好')
    assert.equal(page.items[0].credit, 0.42)
    assert.equal(page.items[0].requestTime, Date.UTC(2026, 11, 18, 2, 17, 0))
    assert.equal(page.items[1].credit, 1.5)
  })

  test('uses a makeup card and maps makeup business errors', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    let capturedBody = ''
    await useActivityMakeupCard(
      { accessToken: 'tok_makeup', domain: 'www.codebuddy.cn', expiresAt: null },
      '2026-12-17',
      {
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          capturedUrl = String(input)
          capturedMethod = init?.method ?? ''
          capturedBody = typeof init?.body === 'string' ? init.body : ''
          return new Response(JSON.stringify({ code: 0, msg: 'OK' }), { status: 200 })
        }) as typeof fetch
      }
    )
    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/growth/makeup-cards/use')
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedBody, '{"target_date":"2026-12-17"}')

    await assert.rejects(
      () => useActivityMakeupCard(DEFAULT_MOCK_AUTH, '2026-12-17', {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ code: 403, msg: 'no makeup card balance' }), { status: 403 })) as typeof fetch
      }),
      /补签卡不足/
    )
    await assert.rejects(
      () => useActivityMakeupCard(DEFAULT_MOCK_AUTH, '2026-12-17', {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ code: 400, msg: 'date is not broken, no makeup needed' }), { status: 400 })) as typeof fetch
      }),
      /无需补签/
    )
    await assert.rejects(
      () => useActivityMakeupCard(DEFAULT_MOCK_AUTH, 'bad-date', {
        fetchImpl: (async () => {
          throw new Error('should not fetch')
        }) as typeof fetch
      }),
      /日期格式无效/
    )
  })

  test('rejects invite responses without an invite code', async () => {
    await assert.rejects(
      () => fetchInviteInfo(DEFAULT_MOCK_AUTH, {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ code: 0, data: { invite_code: '  ' } }), { status: 200 })) as typeof fetch
      }),
      /未返回邀请码/
    )
  })

  test('fetches and parses invite records sorted by registration time', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    const records = await fetchInviteRecords(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedMethod = init?.method ?? ''
        return new Response(JSON.stringify({
          code: 0,
          data: {
            friends: [
              {
                user_id: 'u-old', user_name: '老朋友', email: 'old@example.com',
                registered_at: '2026-12-01 08:00:00', activated: true,
                credits_tags: [5, '10', 'bad'], granted_credits: 15,
                reward_display: '+15 积分', note: '首邀奖励'
              },
              {
                user_id: 'u-new', user_name: '新朋友', email: '',
                registered_at: '2026-12-20T10:30:00+08:00', activated: false,
                credits_tags: [], granted_credits: 0, reward_display: '', note: ''
              }
            ],
            total_invited: 2,
            total_used: 1,
            total_credits: 15
          }
        }), { status: 200 })
      }) as typeof fetch
    })
    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/workbuddy/invitation/v2/invite-records')
    assert.equal(capturedMethod, 'GET')
    assert.equal(records.totalInvited, 2)
    assert.equal(records.totalUsed, 1)
    assert.equal(records.totalCredits, 15)
    assert.deepEqual(records.friends.map(friend => friend.userId), ['u-new', 'u-old'])
    assert.equal(records.friends[1].email, 'old@example.com')
    assert.equal(records.friends[1].activated, true)
    assert.deepEqual(records.friends[1].creditsTags, [5, 10])
    assert.equal(records.friends[1].grantedCredits, 15)
    assert.equal(records.friends[1].rewardDisplay, '+15 积分')
    assert.equal(records.friends[1].note, '首邀奖励')
    assert.equal(records.friends[0].registeredAt, '2026-12-20T10:30:00+08:00')
    assert.equal(records.friends[0].registeredAt !== null, true)
  })
})

describe('buddy travel api', () => {
  test('fetches travel status with server timestamps in milliseconds', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    const status = await fetchTravelStatus(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedMethod = init?.method ?? ''
        return new Response(JSON.stringify({
          code: 0,
          data: {
            state: 'traveling',
            buddy_id: 51473929,
            record_id: 123999523,
            location: { id: 1, code: 'coffee', name: '咖啡馆' },
            depart_at: 1798016036,
            arrive_at: 1798019636,
            server_now: 1798017000,
            letter: null,
            use_deeplink: '',
            daily_limit_reached: true,
            duration_hours: 2,
            reward_credit: 0,
            reward_type: '',
            reward_energy: 0
          }
        }), { status: 200 })
      }) as typeof fetch
    })
    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/growth/buddy/travel/status')
    assert.equal(capturedMethod, 'GET')
    assert.equal(status.state, 'traveling')
    assert.equal(status.buddyId, 51473929)
    assert.equal(status.recordId, 123999523)
    assert.deepEqual(status.location, { id: 1, code: 'coffee', name: '咖啡馆' })
    assert.equal(status.departAt, 1798016036000)
    assert.equal(status.arriveAt, 1798019636000)
    assert.equal(status.serverNow, 1798017000000)
    assert.equal(status.dailyLimitReached, true)
    assert.equal(status.durationHours, 2)
    assert.equal(status.rewardType, null)
    assert.equal(status.useDeeplink, null)

    const withLetter = await fetchTravelStatus(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () => new Response(JSON.stringify({
        code: 0,
        data: {
          state: 'arrived',
          location: { id: 11, name: '职场的朋友演播厅' },
          letter: { id: 25, text: '亲爱的铲屎官', guide_text: '听听 Buddy 的故事' },
          use_deeplink: 'workbuddy://expert?id=1',
          reward_type: 'credit',
          reward_credit: 10,
          daily_limit_reached: false
        }
      }), { status: 200 })) as typeof fetch
    })
    assert.equal(withLetter.state, 'arrived')
    assert.equal(withLetter.letter?.text, '亲爱的铲屎官')
    assert.equal(withLetter.letter?.guideText, '听听 Buddy 的故事')
    assert.equal(withLetter.useDeeplink, 'workbuddy://expert?id=1')
    assert.equal(withLetter.rewardType, 'credit')
    assert.equal(withLetter.rewardCredit, 10)

    await assert.rejects(() => fetchTravelStatus(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () => new Response(JSON.stringify({ code: 0, data: null }), { status: 200 })) as typeof fetch
    }), /缺少 data/)
  })

  test('fetches buddy info and sorts travel locations', async () => {
    const buddy = await fetchBuddyInfo(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () => new Response(JSON.stringify({ code: 0, data: { buddy: {
        instance_id: 51473929, name: '星际喵', personality: '愿景探索者', rarity: 'SR', soul_desc: '勇于探索'
      } } }), { status: 200 })) as typeof fetch
    })
    assert.equal(buddy?.name, '星际喵')
    assert.equal(buddy?.rarity, 'SR')
    assert.equal(buddy?.personality, '愿景探索者')

    const none = await fetchBuddyInfo(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () => new Response(JSON.stringify({ code: 0, data: { buddy: null } }), { status: 200 })) as typeof fetch
    })
    assert.equal(none, null)

    let capturedUrl = ''
    const config = await fetchTravelConfig(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async (input: string | URL | Request) => {
        capturedUrl = String(input)
        return new Response(JSON.stringify({ code: 0, data: { locations: [
          { id: 1, code: 'coffee', name: '咖啡馆', description: '手冲咖啡', duration_hours_min: 1, duration_hours_max: 4,
            reward_credit_min: 5, reward_credit_max: 10, reward_energy_min: 0, reward_energy_max: 0, expire_at: '', sort: 1 },
          { id: 11, code: 'zhichang', name: '职场的朋友演播厅', description: '跨年演讲', duration_hours_min: 1, duration_hours_max: 4,
            reward_credit_min: 5, reward_credit_max: 10, reward_energy_min: 0, reward_energy_max: 0,
            expire_at: '2027-01-01T00:00:00+08:00', sort: 0 }
        ] } }), { status: 200 })
      }) as typeof fetch
    })
    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/growth/buddy/travel/config')
    assert.deepEqual(config.locations.map(location => location.id), [11, 1])
    assert.equal(config.locations[0].description, '跨年演讲')
    assert.equal(config.locations[0].expireAt, '2027-01-01T00:00:00+08:00')
    assert.equal(config.locations[1].expireAt, null)
  })

  test('departs to a chosen location and maps depart errors', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    let capturedBody = ''
    const status = await departTravel(DEFAULT_MOCK_AUTH, 1, {
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedMethod = init?.method ?? ''
        capturedBody = typeof init?.body === 'string' ? init.body : ''
        return new Response(JSON.stringify({ code: 0, data: {
          state: 'traveling',
          location: { id: 1, code: 'coffee', name: '咖啡馆' },
          depart_at: 1798016036,
          arrive_at: 1798019636,
          daily_limit_reached: true
        } }), { status: 200 })
      }) as typeof fetch
    })
    assert.equal(capturedUrl, 'https://www.codebuddy.cn/activity/growth/buddy/travel/depart')
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedBody, '{"location_id":1}')
    assert.equal(status.state, 'traveling')
    assert.equal(status.location?.name, '咖啡馆')
    assert.equal(status.arriveAt, 1798019636000)

    const cases: Array<[number, string, RegExp]> = [
      [429, 'daily limit reached', /今日已旅行过/],
      [400, 'no active buddy', /还没有领养 Buddy/],
      [400, 'already traveling', /已经在旅行中/],
      [400, 'location not available', /地点当前不可用/]
    ]
    for (const [statusCode, message, pattern] of cases) {
      await assert.rejects(() => departTravel(DEFAULT_MOCK_AUTH, 1, {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ code: statusCode, msg: message }), { status: statusCode })) as typeof fetch
      }), pattern)
    }
    await assert.rejects(() => departTravel(DEFAULT_MOCK_AUTH, 0, {
      fetchImpl: (async () => { throw new Error('should not fetch') }) as typeof fetch
    }), /地点无效/)
  })

  test('claims travel rewards and maps claim errors', async () => {
    let capturedBody = ''
    const claim = await claimTravelReward(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        capturedBody = typeof init?.body === 'string' ? init.body : ''
        return new Response(JSON.stringify({ code: 0, data: {
          state: 'idle',
          daily_limit_reached: true,
          reward_type: 'credit',
          reward_credit: 9,
          reward_energy: 0,
          letter: { id: 1, text: '亲爱的铲屎官', guide_text: '快来看' },
          use_deeplink: 'workbuddy://discover'
        } }), { status: 200 })
      }) as typeof fetch
    })
    assert.equal(capturedBody, '{}')
    assert.equal(claim.status?.state, 'idle')
    assert.equal(claim.rewardType, 'credit')
    assert.equal(claim.rewardAmount, 9)
    assert.equal(claim.letter?.text, '亲爱的铲屎官')
    assert.equal(claim.letter?.guideText, '快来看')
    assert.equal(claim.message, '旅行奖励已领取：+9 积分')

    const energy = await claimTravelReward(DEFAULT_MOCK_AUTH, {
      fetchImpl: (async () => new Response(JSON.stringify({ code: 0, data: {
        state: 'idle', reward_type: 'energy', reward_credit: 0, reward_energy: 3
      } }), { status: 200 })) as typeof fetch
    })
    assert.equal(energy.rewardType, 'energy')
    assert.equal(energy.rewardAmount, 3)
    assert.ok(energy.message.includes('能量'))

    const cases: Array<[number, string, RegExp]> = [
      [400, 'not arrived yet', /还未到达/],
      [400, 'no unclaimed travel', /没有可领取/],
      [500, 'grant credits failed', /发放失败/]
    ]
    for (const [statusCode, message, pattern] of cases) {
      await assert.rejects(() => claimTravelReward(DEFAULT_MOCK_AUTH, {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ code: statusCode, msg: message }), { status: statusCode })) as typeof fetch
      }), pattern)
    }
  })
})

describe('activity chat trigger', () => {
  test('runs the cheapest model with the account token in an isolated config dir', async () => {
    let capturedCommand = ''
    let capturedArgs: string[] = []
    let capturedOptions: Record<string, unknown> = {}
    await triggerActivityChat(
      { accessToken: 'tok_activity', domain: 'www.codebuddy.cn' },
      {
        platform: 'win32',
        env: { PATH: 'C:\\tools', TEMP: 'C:\\temp', CODEBUDDY_API_KEY: 'should-not-leak' },
        cliCommand: 'codebuddy-test',
        execFileImpl: ((file: string, args: string[], options: Record<string, unknown>, callback: (error: null, stdout: string, stderr: string) => void) => {
          capturedCommand = file
          capturedArgs = args
          capturedOptions = options
          callback(null, JSON.stringify([{ type: 'result', subtype: 'success', is_error: false, result: '你好！' }]), '')
        }) as unknown as typeof ExecFileFn
      }
    )

    assert.equal(capturedCommand, 'codebuddy-test')
    assert.equal(capturedArgs[0], '-p')
    assert.equal(capturedArgs[1], ACTIVITY_CHAT_PROMPT)
    assert.equal(capturedArgs[capturedArgs.indexOf('--model') + 1], ACTIVITY_CHAT_MODEL)
    assert.equal(capturedArgs[capturedArgs.indexOf('--output-format') + 1], 'json')
    const env = capturedOptions.env as Record<string, string | undefined>
    assert.equal(env.CODEBUDDY_AUTH_TOKEN, 'tok_activity')
    assert.equal(env.CODEBUDDY_API_KEY_DISABLED, '1')
    assert.equal(env.CODEBUDDY_API_KEY, undefined)
    assert.ok(String(env.CODEBUDDY_CONFIG_DIR).startsWith('C:\\temp\\codebuddy-activity-'))
    assert.equal(capturedOptions.cwd, env.CODEBUDDY_CONFIG_DIR)
    assert.equal(capturedOptions.windowsHide, true)
  })

  test('turns CLI errors into failures without leaking the account token', async () => {
    let failure = ''
    try {
      await triggerActivityChat(
        { accessToken: 'tok_secret_activity', domain: 'www.codebuddy.cn' },
        {
          platform: 'win32',
          env: { PATH: '', TEMP: 'C:\\temp' },
          cliCommand: 'codebuddy-test',
          execFileImpl: ((_file: string, _args: string[], _options: Record<string, unknown>, callback: (error: null, stdout: string, stderr: string) => void) => {
            callback(null, '400 model not allowed tok_secret_activity', '')
          }) as unknown as typeof ExecFileFn
        }
      )
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    assert.ok(failure.includes('[redacted]'))
    assert.ok(!failure.includes('tok_secret_activity'))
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
    assert.equal(balanceUpdates[0].text, 'CBC[ming]: 1500')
    const lastBalance = balanceUpdates[balanceUpdates.length - 1]
    assert.equal(lastBalance.text, 'CBC[ming]: 2077.83')
    assert.equal(lastBalance.tone, 'neutral')
    assert.ok(String(lastBalance.tooltip).includes('账号: ming'))

    assert.ok(String(lastBalance.tooltip).includes('点击打开账号管理'))

    await worker.deactivate()
  })

  test('auto-checks in when enabled, refreshes balance, and notifies', async () => {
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

    assert.equal((await worker.request('accounts.list', {})).accounts[0].checkin, 'checked')

    const balanceUpdates = updatesFor(host, STATUS_BAR_ITEM_ID)
    assert.equal(balanceUpdates[balanceUpdates.length - 1].text, 'CBC[ming]: 2165.78')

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

  test('allows checkin from the account list when automatic checkin is disabled', async () => {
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

    assert.equal(submitted, false)
    const account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.checkin, 'pending')

    const result = await worker.request('accounts.action', { action: 'checkin', id: account.id })
    assert.equal(submitted, true)
    assert.ok(result.message?.includes('签到成功'))
    assert.equal(result.accounts[0].balance, '2165.78')
    assert.equal(result.accounts[0].checkin, 'checked')
    assert.equal(host.callsOf('notifications.show').length, 0)
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('auto-triggers the cheapest activity chat once per Beijing day when inactive', async () => {
    let now = MOCK_NOW_MS
    let active = false
    let activityFetches = 0
    let chats = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => now,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => {
        activityFetches += 1
        return { date: getBeijingDateString(now), active, score: active ? 2 : 0, statusText: null }
      },
      triggerActivityChat: async () => {
        chats += 1
        active = true
      }
    })

    const host = mockHost({
      settings: { autoActivity: true, autoCheckin: true, refreshIntervalSeconds: 60 }
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    assert.equal(chats, 1)
    assert.equal(activityFetches, 2)
    assert.equal((await worker.request('accounts.list', {})).accounts[0].activity, 'active')

    await worker.command('refresh')
    assert.equal(chats, 1)
    assert.equal(activityFetches, 2)

    now += 24 * 60 * 60 * 1000
    active = false
    await worker.command('refresh')
    assert.equal(chats, 2)
    assert.equal(activityFetches, 4)
    assert.equal((await worker.request('accounts.list', {})).accounts[0].activity, 'active')
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('keeps activity pending without an error while the server catches up', async () => {
    let now = MOCK_NOW_MS
    let active = false
    let chats = 0
    let activityFetches = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => now,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => {
        activityFetches += 1
        return { date: MOCK_TODAY, active, score: active ? 2 : 0, statusText: null }
      },
      triggerActivityChat: async () => {
        chats += 1
      }
    })

    const host = mockHost({ settings: { autoActivity: true, autoCheckin: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(chats, 1)
    assert.equal(activityFetches, 2)
    assert.equal(account.activity, 'triggered')
    assert.equal(account.error, null)

    await worker.command('refresh')
    assert.equal(activityFetches, 2)

    now += 61 * 1000
    active = true
    await worker.command('refresh')
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.activity, 'active')
    assert.equal(account.error, null)
    assert.equal(chats, 1)
    assert.equal(activityFetches, 3)
    await worker.deactivate()
  })

  test('waits for the server activity date to roll over before triggering', async () => {
    let now = Date.UTC(2026, 11, 17, 16, 0, 30) // 2026-12-18 00:00:30 Beijing
    let serverDate = '2026-12-17'
    let serverActive = true
    let chats = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => now,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => ({
        date: serverDate,
        active: serverActive,
        score: serverActive ? 3 : 0,
        statusText: null
      }),
      triggerActivityChat: async () => {
        chats += 1
        serverActive = true
      }
    })

    const host = mockHost({ settings: { autoActivity: true, autoCheckin: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(chats, 0)
    assert.equal(account.activity, 'unknown')
    assert.equal(account.error, null)

    now += 61 * 1000
    serverDate = MOCK_TODAY
    serverActive = false
    await worker.command('refresh')
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(chats, 1)
    assert.equal(account.activity, 'active')
    assert.equal(account.error, null)
    await worker.deactivate()
  })

  test('retries the activity chat when the server stays inactive and caps daily attempts', async () => {
    let now = MOCK_NOW_MS
    let activityFetches = 0
    let chats = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => now,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => {
        activityFetches += 1
        return { date: MOCK_TODAY, active: false, score: 0, statusText: null }
      },
      triggerActivityChat: async () => {
        chats += 1
      }
    })

    const host = mockHost({ settings: { autoActivity: true, autoCheckin: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(chats, 1)
    assert.equal(activityFetches, 2)
    assert.equal(account.activity, 'triggered')

    now += 61 * 1000
    await worker.command('refresh')
    assert.equal(chats, 1)
    assert.equal(activityFetches, 3)

    now += 5 * 60 * 1000
    await worker.command('refresh')
    assert.equal(chats, 2)
    assert.equal(activityFetches, 5)

    for (let attempt = 3; attempt <= 4; attempt++) {
      now += 5 * 60 * 1000
      await worker.command('refresh')
      assert.equal(chats, attempt)
    }

    now += 5 * 60 * 1000
    await worker.command('refresh')
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(chats, 4)
    assert.equal(account.activity, 'triggered')
    assert.equal(account.error, null)
    await worker.deactivate()
  })

  test('skips the activity chat when the account is already active today', async () => {
    let activityFetches = 0
    let chats = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => {
        activityFetches += 1
        return { date: MOCK_TODAY, active: true, score: 3, statusText: null }
      },
      triggerActivityChat: async () => {
        chats += 1
      }
    })

    const host = mockHost({ settings: { autoActivity: true, autoCheckin: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    assert.equal(chats, 0)
    assert.equal(activityFetches, 1)
    assert.equal((await worker.request('accounts.list', {})).accounts[0].activity, 'active')

    await worker.command('refresh')
    assert.equal(chats, 0)
    assert.equal(activityFetches, 1)
    await worker.deactivate()
  })

  test('allows manual activity trigger when automatic activity is disabled', async () => {
    let active = false
    let activityFetches = 0
    let chats = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => {
        activityFetches += 1
        return { date: MOCK_TODAY, active, score: active ? 2 : 0, statusText: null }
      },
      triggerActivityChat: async () => {
        chats += 1
        active = true
      }
    })

    const host = mockHost({ settings: { autoActivity: false, autoCheckin: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    const account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(chats, 0)
    assert.ok(activityFetches >= 1)
    assert.equal(account.activity, 'pending')

    const result = await worker.request('accounts.action', { action: 'activity', id: account.id })
    assert.equal(chats, 1)
    assert.equal(result.accounts[0].activity, 'active')
    assert.ok(result.message?.includes('点亮'))
    await worker.deactivate()
  })

  test('cools down after an activity chat failure before retrying', async () => {
    let now = MOCK_NOW_MS
    let activityFetches = 0
    let chats = 0

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => now,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => {
        activityFetches += 1
        return { date: MOCK_TODAY, active: false, score: 0, statusText: null }
      },
      triggerActivityChat: async () => {
        chats += 1
        throw new Error('CLI failed')
      }
    })

    const host = mockHost({ settings: { autoActivity: true, autoCheckin: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    assert.equal(chats, 1)
    assert.equal(activityFetches, 1)
    const failed = await worker.request('accounts.list', {})
    assert.ok(failed.accounts[0].error?.includes('CLI failed'))

    await worker.command('refresh')
    assert.equal(chats, 1)
    assert.equal(activityFetches, 1)

    now += 11 * 60 * 1000
    await worker.command('refresh')
    assert.equal(chats, 2)
    assert.equal(activityFetches, 2)
    await worker.deactivate()
  })

  test('returns the activity calendar through the panel bridge', async () => {
    let calendarCalls = 0
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityCalendar: async () => {
        calendarCalls += 1
        return SAMPLE_ACTIVITY_CALENDAR
      }
    })
    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]
    const calendar = await worker.request('accounts.calendar', { id: account.id })
    assert.equal(calendarCalls, 1)
    assert.equal(calendar.streak.days, 2)
    assert.equal(calendar.cells[1].score, 32)
    assert.equal(calendar.makeupCards.balance, 1)
    await worker.deactivate()
  })

  test('returns activity lottery and draw history through the panel bridge', async () => {
    const requestedPages: number[] = []
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityLottery: async (_auth, page, pageSize) => {
        requestedPages.push(page)
        assert.equal(pageSize, 5)
        return { ...SAMPLE_ACTIVITY_LOTTERY, page }
      }
    })
    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]

    const first = await worker.request('accounts.lottery', { id: account.id, page: 1 })
    assert.equal(first.chances, 2)
    assert.equal(first.draws.length, 2)
    assert.equal(first.total, 12)
    assert.equal(first.draws[1].status, 'pending')

    const second = await worker.request('accounts.lottery', { id: account.id, page: 2 })
    assert.equal(second.page, 2)
    assert.deepEqual(requestedPages, [1, 2])
    await worker.deactivate()
  })

  test('draws the activity lottery, refreshes balance, and returns updated lottery', async () => {
    let draws = 0
    let balanceCalls = 0
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => {
        balanceCalls += 1
        const credits = draws > 0 ? 510 : 500
        return { credits, formatted: String(credits) }
      },
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      drawActivityLottery: async () => {
        draws += 1
        return { prizeName: '10 积分', prizeType: 'credit', creditAmount: 10, message: '抽中 10 积分' }
      },
      fetchActivityLottery: async () => ({ ...SAMPLE_ACTIVITY_LOTTERY, chances: 1, total: 13 })
    })
    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(balanceCalls, 1)
    assert.equal(account.credits, 500)

    const result = await worker.request('accounts.lotteryDraw', { id: account.id })
    assert.equal(draws, 1)
    assert.equal(result.message, '抽中 10 积分')
    assert.equal(result.lottery?.chances, 1)
    assert.equal(result.lottery?.total, 13)
    assert.equal(balanceCalls, 2)
    const updated = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(updated.credits, 510)
    await worker.deactivate()
  })

  test('returns recent credit usage through the panel bridge', async () => {
    const requested: Array<[number, number]> = []
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchCreditUsage: async (_auth, page, pageSize) => {
        requested.push([page, pageSize])
        return { ...SAMPLE_USAGE_PAGE, page }
      }
    })
    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]

    const usage = await worker.request('accounts.usage', { id: account.id, page: 2 })
    assert.deepEqual(requested, [[2, 5]])
    assert.equal(usage.page, 2)
    assert.equal(usage.total, 12)
    assert.equal(usage.items[0].input, '你好')
    assert.equal(usage.items[0].credit, 0.42)
    assert.equal(usage.startDate, '2026-11-19')
    await worker.deactivate()
  })

  test('uses a makeup card and refreshes the calendar through the panel bridge', async () => {
    const makeupCalls: string[] = []
    let balance = 1
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityCalendar: async () => ({
        ...SAMPLE_ACTIVITY_CALENDAR,
        streak: {
          ...SAMPLE_ACTIVITY_CALENDAR.streak,
          makeupDates: makeupCalls.length > 0 ? ['2026-12-16'] : []
        },
        makeupCards: { balance, max: 4 }
      }),
      useActivityMakeupCard: async (_auth, targetDate) => {
        makeupCalls.push(targetDate)
        balance = 0
      }
    })
    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]

    await assert.rejects(
      () => worker.request('accounts.makeup', { id: account.id, date: '2026/12/16' }),
      /格式无效/
    )

    const result = await worker.request('accounts.makeup', { id: account.id, date: '2026-12-16' })
    assert.deepEqual(makeupCalls, ['2026-12-16'])
    assert.equal(result.message, '已补签 2026-12-16')
    assert.deepEqual(result.calendar?.streak.makeupDates, ['2026-12-16'])
    assert.equal(result.calendar?.makeupCards.balance, 0)
    await worker.deactivate()
  })

  test('surfaces makeup API errors through the panel bridge', async () => {
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      useActivityMakeupCard: async () => {
        throw new Error('补签卡不足，连签 7 / 14 / 28 天并兑换奖励可获得补签卡')
      }
    })
    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]
    await assert.rejects(
      () => worker.request('accounts.makeup', { id: account.id, date: '2026-12-16' }),
      /补签卡不足/
    )
    await worker.deactivate()
  })

  test('opens account management from the status bar command without refreshing balances', async () => {
    let opened = false
    let refreshCount = 0
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => {
        refreshCount++
        return { credits: 500, formatted: '500' }
      },
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      openPanel: async () => { opened = true }
    })
    const worker = await mountWorker(workerModule)
    await worker.command('refresh')
    await worker.command('open-accounts')
    assert.equal(opened, true)
    assert.equal(refreshCount, 1)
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
    assert.equal(last.text, 'CBC: 18')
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

describe('buddy auto travel worker', () => {
  type TestDeps = Parameters<typeof workerModule.setRuntimeDepsForTest>[0]

  function makeDeps(overrides: TestDeps = {}): TestDeps {
    return {
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => DEFAULT_MOCK_AUTH,
      fetchBalance: async () => ({ credits: 500, formatted: '500' }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => ACTIVE_ACTIVITY_STATUS,
      ...overrides
    }
  }

  test('auto departs when idle, waits for arrival, then claims and refreshes balance', async () => {
    let now = MOCK_NOW_MS
    let phase: 'idle' | 'traveling' | 'arrived' = 'idle'
    let arriveAtMs = 0
    let statusCalls = 0
    let buddyCalls = 0
    let configCalls = 0
    const departedIds: number[] = []
    let claimCalls = 0
    let balance = 500

    const currentStatus = (): TravelStatus => {
      if (phase === 'idle') return { ...IDLE_TRAVEL_STATUS, dailyLimitReached: false, serverNow: now }
      if (phase === 'traveling') {
        return {
          ...IDLE_TRAVEL_STATUS, state: 'traveling', dailyLimitReached: true,
          location: { id: 11, code: 'zhichang_pengyou_v2', name: '职场的朋友演播厅' },
          departAt: arriveAtMs - 2 * 3600 * 1000, arriveAt: arriveAtMs, serverNow: now
        }
      }
      return {
        ...IDLE_TRAVEL_STATUS, state: 'arrived', dailyLimitReached: false,
        location: { id: 11, code: 'zhichang_pengyou_v2', name: '职场的朋友演播厅' },
        departAt: arriveAtMs - 2 * 3600 * 1000, arriveAt: arriveAtMs, serverNow: now
      }
    }

    workerModule.setRuntimeDepsForTest(makeDeps({
      now: () => now,
      fetchBalance: async () => ({ credits: balance, formatted: String(balance) }),
      fetchTravelStatus: async () => {
        statusCalls += 1
        return currentStatus()
      },
      fetchBuddyInfo: async () => {
        buddyCalls += 1
        return SAMPLE_BUDDY
      },
      fetchTravelConfig: async () => {
        configCalls += 1
        return { locations: SAMPLE_TRAVEL_LOCATIONS }
      },
      departTravel: async (_auth, locationId) => {
        departedIds.push(locationId)
        arriveAtMs = now + 2 * 3600 * 1000
        phase = 'traveling'
        return currentStatus()
      },
      claimTravelReward: async () => {
        claimCalls += 1
        balance = 509
        phase = 'idle'
        return {
          status: { ...IDLE_TRAVEL_STATUS, dailyLimitReached: true, serverNow: now },
          rewardType: 'credit', rewardAmount: 9,
          letter: { id: 1, text: '亲爱的铲屎官', guideText: null },
          message: '旅行奖励已领取：+9 积分'
        }
      }
    }))

    const host = mockHost({ settings: {
      autoCheckin: false, autoActivity: false, autoTravel: true, autoRenew: false, refreshIntervalSeconds: 60
    } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    assert.equal(statusCalls, 1)
    assert.equal(buddyCalls, 1)
    assert.equal(configCalls, 1)
    assert.deepEqual(departedIds, [11])
    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'traveling')
    assert.equal(account.travelLocationName, '职场的朋友演播厅')
    assert.equal(account.travelArriveAt, arriveAtMs)
    assert.equal(account.balance, '500')
    assert.equal(account.travelError, null)

    await worker.command('refresh')
    assert.equal(statusCalls, 1)
    assert.equal(claimCalls, 0)

    now = arriveAtMs + 20 * 1000
    phase = 'arrived'
    await worker.command('refresh')
    assert.equal(statusCalls, 2)
    assert.equal(claimCalls, 1)
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'done')
    assert.equal(account.balance, '509')
    assert.equal(account.travelError, null)

    await worker.command('refresh')
    assert.equal(statusCalls, 2)
    assert.equal(claimCalls, 1)

    now += 24 * 60 * 60 * 1000
    await worker.command('refresh')
    assert.equal(statusCalls, 3)
    assert.deepEqual(departedIds, [11, 11])
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'traveling')
    await worker.deactivate()
  })

  test('skips travel without a buddy and retries after cooldown', async () => {
    let now = MOCK_NOW_MS
    let buddy: TravelBuddy | null = null
    let statusCalls = 0
    let buddyCalls = 0
    const departed: number[] = []

    workerModule.setRuntimeDepsForTest(makeDeps({
      now: () => now,
      fetchTravelStatus: async () => {
        statusCalls += 1
        return { ...IDLE_TRAVEL_STATUS, dailyLimitReached: false }
      },
      fetchBuddyInfo: async () => {
        buddyCalls += 1
        return buddy
      },
      fetchTravelConfig: async () => ({ locations: SAMPLE_TRAVEL_LOCATIONS }),
      departTravel: async (_auth, locationId) => {
        departed.push(locationId)
        return {
          ...IDLE_TRAVEL_STATUS, state: 'traveling', dailyLimitReached: true,
          location: { id: locationId, code: 'coffee', name: '咖啡馆' },
          departAt: now, arriveAt: now + 3600000
        }
      }
    }))

    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false, autoTravel: true, autoRenew: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    assert.equal(statusCalls, 1)
    assert.equal(buddyCalls, 1)
    assert.deepEqual(departed, [])
    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'noBuddy')
    assert.equal(account.travelError, null)

    now += 5 * 60 * 1000
    await worker.command('refresh')
    assert.equal(statusCalls, 1)
    assert.equal(buddyCalls, 1)

    now += 6 * 60 * 1000
    buddy = SAMPLE_BUDDY
    await worker.command('refresh')
    assert.equal(statusCalls, 2)
    assert.equal(buddyCalls, 2)
    assert.deepEqual(departed, [11])
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'traveling')
    await worker.deactivate()
  })

  test('does not fetch travel again when today is already complete', async () => {
    let statusCalls = 0
    let buddyCalls = 0

    workerModule.setRuntimeDepsForTest(makeDeps({
      fetchTravelStatus: async () => {
        statusCalls += 1
        return IDLE_TRAVEL_STATUS
      },
      fetchBuddyInfo: async () => {
        buddyCalls += 1
        return SAMPLE_BUDDY
      }
    }))

    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false, autoTravel: true, autoRenew: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'done')
    assert.equal(statusCalls, 1)
    assert.equal(buddyCalls, 0)

    await worker.command('refresh')
    assert.equal(statusCalls, 1)
    await worker.deactivate()
  })

  test('supports manual travel and claim when automatic travel is disabled', async () => {
    let now = MOCK_NOW_MS
    let phase: 'idle' | 'arrived' = 'idle'
    const departed: number[] = []
    let claims = 0

    workerModule.setRuntimeDepsForTest(makeDeps({
      now: () => now,
      fetchBalance: async () => ({ credits: claims > 0 ? 510 : 500, formatted: claims > 0 ? '510' : '500' }),
      fetchTravelStatus: async () => phase === 'idle'
        ? { ...IDLE_TRAVEL_STATUS, dailyLimitReached: false }
        : { ...IDLE_TRAVEL_STATUS, state: 'arrived', location: { id: 1, code: 'coffee', name: '咖啡馆' }, arriveAt: now },
      fetchBuddyInfo: async () => SAMPLE_BUDDY,
      fetchTravelConfig: async () => ({ locations: SAMPLE_TRAVEL_LOCATIONS }),
      departTravel: async (_auth, locationId) => {
        departed.push(locationId)
        return {
          ...IDLE_TRAVEL_STATUS, state: 'traveling', dailyLimitReached: true,
          location: { id: locationId, code: 'coffee', name: '咖啡馆' },
          departAt: now, arriveAt: now + 3600000
        }
      },
      claimTravelReward: async () => {
        claims += 1
        phase = 'idle'
        return {
          status: { ...IDLE_TRAVEL_STATUS, dailyLimitReached: true },
          rewardType: 'credit', rewardAmount: 10, letter: null, message: '旅行奖励已领取：+10 积分'
        }
      }
    }))

    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'unknown')
    assert.deepEqual(departed, [])

    const departedSnap = await worker.request('accounts.action', { action: 'travel', id: account.id, locationId: 1 })
    assert.deepEqual(departed, [1])
    assert.ok(departedSnap.message?.includes('已派出'))
    assert.equal(departedSnap.accounts[0].travel, 'traveling')

    phase = 'arrived'
    now += 3600000 + 20000
    const claimSnap = await worker.request('accounts.action', { action: 'travel', id: account.id })
    assert.equal(claims, 1)
    assert.ok(claimSnap.message?.includes('已领取猫猫旅行奖励'))
    assert.ok(claimSnap.message?.includes('+10 积分'))
    assert.equal(claimSnap.accounts[0].balance, '510')
    assert.equal(claimSnap.accounts[0].travel, 'done')
    await worker.deactivate()
  })

  test('surfaces travel failures and cools down before retrying', async () => {
    let now = MOCK_NOW_MS
    let departAttempts = 0

    workerModule.setRuntimeDepsForTest(makeDeps({
      now: () => now,
      fetchTravelStatus: async () => ({ ...IDLE_TRAVEL_STATUS, dailyLimitReached: false }),
      fetchBuddyInfo: async () => SAMPLE_BUDDY,
      fetchTravelConfig: async () => ({ locations: SAMPLE_TRAVEL_LOCATIONS }),
      departTravel: async () => {
        departAttempts += 1
        throw new Error('该旅行地点当前不可用，请换一个地点')
      }
    }))

    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false, autoTravel: true, autoRenew: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    assert.equal(departAttempts, 1)
    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travelError, '该旅行地点当前不可用，请换一个地点')
    assert.equal(account.travel, 'unknown')

    now += 60 * 1000
    await worker.command('refresh')
    assert.equal(departAttempts, 1)

    now += 10 * 60 * 1000
    await worker.command('refresh')
    assert.equal(departAttempts, 2)
    await worker.deactivate()
  })

  test('keeps arrived state without an error when the claim is not ready yet', async () => {
    let now = MOCK_NOW_MS
    let claimAttempts = 0
    let claimReady = false

    workerModule.setRuntimeDepsForTest(makeDeps({
      now: () => now,
      fetchTravelStatus: async () => ({
        ...IDLE_TRAVEL_STATUS, state: 'arrived', dailyLimitReached: false,
        location: { id: 1, code: 'coffee', name: '咖啡馆' }, arriveAt: now
      }),
      fetchBuddyInfo: async () => SAMPLE_BUDDY,
      claimTravelReward: async () => {
        claimAttempts += 1
        if (!claimReady) throw new Error('Buddy 还未到达，暂时不能领取奖励')
        return {
          status: { ...IDLE_TRAVEL_STATUS, dailyLimitReached: true },
          rewardType: 'credit', rewardAmount: 8, letter: null, message: '旅行奖励已领取：+8 积分'
        }
      }
    }))

    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false, autoTravel: true, autoRenew: false } })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    assert.equal(claimAttempts, 1)
    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travelError, null)
    assert.equal(account.travel, 'arrived')

    now += 61 * 1000
    claimReady = true
    await worker.command('refresh')
    assert.equal(claimAttempts, 2)
    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.travel, 'done')
    assert.equal(account.travelError, null)
    await worker.deactivate()
  })

  test('returns travel view through the panel bridge', async () => {
    workerModule.setRuntimeDepsForTest(makeDeps({
      fetchTravelStatus: async () => ({ ...IDLE_TRAVEL_STATUS, dailyLimitReached: false }),
      fetchBuddyInfo: async () => SAMPLE_BUDDY,
      fetchTravelConfig: async () => ({ locations: SAMPLE_TRAVEL_LOCATIONS })
    }))

    const host = mockHost({ settings: { autoCheckin: false, autoActivity: false, autoTravel: false, autoRenew: false } })
    const worker = await mountWorker(workerModule, { host })
    const account = (await worker.request('accounts.list', {})).accounts[0]
    const view = await worker.request('accounts.travel', { id: account.id })
    assert.equal(view.status.state, 'idle')
    assert.equal(view.status.dailyLimitReached, false)
    assert.equal(view.buddy?.name, '星际喵')
    assert.deepEqual(view.locations.map(location => location.id), [11, 1])
    assert.equal(view.autoTravel, false)
    await worker.deactivate()
  })
})

describe('streak reward redemption', () => {
  test('parses redemption_status from streak API and handles redeem responses and errors', async () => {
    const streak = await fetchActivityStreak(DEFAULT_MOCK_AUTH, {
      now: () => MOCK_NOW_MS,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              streak: { days: 14, month_total_days: 14, next_tier: '28d', next_tier_remaining: 14, makeup_dates: [] },
              makeup_cards: { balance: 4, max: 4 },
              redemption_status: {
                tier_7d_count: 1,
                tier_14d_count: 0,
                tier_28d_count: 0,
                tier_7d_status: 'claimed',
                tier_14d_status: 'available',
                tier_28d_status: 'locked',
                remaining_days: 14,
                tiers: [
                  { tier: '7d', days: 7, credit: 0, energy: 2, cards: 1, chances: 1 },
                  { tier: '14d', days: 14, credit: 50, energy: 3, cards: 1, chances: 1 },
                  { tier: '28d', days: 28, credit: 150, energy: 5, cards: 1, chances: 1 }
                ]
              },
              launch_date: '2026-06-17',
              timezone: 'Asia/Shanghai'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as unknown as typeof fetch
    })

    assert.equal(streak.redemption.monthRedeemedCount, 1)
    assert.equal(streak.redemption.remainingDays, 14)
    assert.equal(streak.redemption.tiers[0].status, 'claimed')
    assert.equal(streak.redemption.tiers[1].status, 'available')
    assert.equal(streak.redemption.tiers[1].credit, 50)
    assert.equal(streak.redemption.tiers[2].status, 'locked')

    let capturedBody: Record<string, unknown> | null = null
    const redeemed = await redeemActivityTier(DEFAULT_MOCK_AUTH, '14d', {
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'))
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              credit_granted: 50,
              energy_granted: 3,
              cards_granted: 0,
              cards_overflow: 1,
              chances_granted: 1
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }) as unknown as typeof fetch
    })

    assert.equal(capturedBody?.['tier'], '14d')
    assert.equal(typeof capturedBody?.['client_token'], 'string')
    assert.equal(redeemed.creditGranted, 50)
    assert.equal(redeemed.cardsOverflow, 1)
    assert.equal(redeemed.duplicate, false)
    assert.match(redeemed.message, /\+50 积分/)
    assert.match(redeemed.message, /补登卡已满/)

    const duplicate = await redeemActivityTier(DEFAULT_MOCK_AUTH, '14d', {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ code: 409, msg: 'duplicate client_token' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' }
        })) as unknown as typeof fetch
    })
    assert.equal(duplicate.duplicate, true)

    await assert.rejects(
      () =>
        redeemActivityTier(DEFAULT_MOCK_AUTH, '14d', {
          fetchImpl: (async () =>
            new Response(JSON.stringify({ code: 409, msg: 'already redeemed' }), {
              status: 409,
              headers: { 'Content-Type': 'application/json' }
            })) as unknown as typeof fetch
        }),
      /本月已领取/
    )

    await assert.rejects(
      () =>
        redeemActivityTier(DEFAULT_MOCK_AUTH, '28d', {
          fetchImpl: (async () =>
            new Response(JSON.stringify({ code: 403, msg: 'streak not enough' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' }
            })) as unknown as typeof fetch
        }),
      /连续登录天数不足/
    )
  })

  test('parses cached redeem state safely', () => {
    assert.equal(parseRedeemCache(null), null)
    assert.equal(parseRedeemCache({ date: 'bad', updatedAt: 1 }), null)
    const parsed = parseRedeemCache({
      date: MOCK_TODAY,
      streakDays: 14,
      availableTiers: ['7d', '14d', 'invalid', '7d'],
      claimedTiers: ['28d'],
      checkedActive: true,
      updatedAt: MOCK_NOW_MS
    })
    assert.deepEqual(parsed, {
      date: MOCK_TODAY,
      streakDays: 14,
      availableTiers: ['7d', '14d'],
      claimedTiers: ['28d'],
      checkedActive: true,
      updatedAt: MOCK_NOW_MS
    })
  })

  test('auto-redeems available streak tiers, refreshes balance, and skips repeat checks today', async () => {
    let streakCalls = 0
    const redeemedTiers: string[] = []
    let credits = 500
    let activeToday = false

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => sampleAccount('alice', MOCK_NOW_MS),
      fetchBalance: async () => ({ credits, formatted: String(credits) }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStatus: async () => ({ ...ACTIVE_ACTIVITY_STATUS, active: activeToday, score: activeToday ? 2 : 0 }),
      triggerActivityChat: async () => {
        activeToday = true
      },
      fetchActivityStreak: async () => {
        streakCalls += 1
        return {
          ...SAMPLE_ACTIVITY_STREAK,
          streak: { ...SAMPLE_ACTIVITY_STREAK.streak, days: activeToday ? 14 : 13 },
          redemption: {
            tiers: [
              {
                tier: '7d', name: '入门档', days: 7, credit: 0, energy: 2, cards: 1, chances: 1,
                status: redeemedTiers.includes('7d') ? 'claimed' : 'available',
                count: redeemedTiers.includes('7d') ? 1 : 0
              },
              {
                tier: '14d', name: '进阶档', days: 14, credit: 50, energy: 3, cards: 1, chances: 1,
                status: !activeToday ? 'locked' : redeemedTiers.includes('14d') ? 'claimed' : 'available',
                count: redeemedTiers.includes('14d') ? 1 : 0
              },
              {
                tier: '28d', name: '巅峰档', days: 28, credit: 150, energy: 5, cards: 1, chances: 1,
                status: 'locked', count: 0
              }
            ],
            monthRedeemedCount: redeemedTiers.length,
            remainingDays: activeToday ? 14 : 13
          }
        }
      },
      redeemActivityTier: async (_auth, tier) => {
        redeemedTiers.push(tier)
        const creditGranted = tier === '14d' ? 50 : 0
        credits += creditGranted
        return {
          tier,
          cardsGranted: 1,
          cardsOverflow: 0,
          creditGranted,
          energyGranted: tier === '14d' ? 3 : 2,
          chancesGranted: 1,
          duplicate: false,
          message: `已兑换 ${tier}`
        }
      }
    })

    const host = mockHost({
      settings: { autoCheckin: false, autoActivity: true, autoRedeem: true, autoTravel: false, autoRenew: false }
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    assert.equal(activeToday, true)
    assert.deepEqual(redeemedTiers, ['7d', '14d'])
    assert.equal(streakCalls, 1)
    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.credits, 550)
    assert.deepEqual(account.redeemableTiers, [])

    await worker.command('refresh')
    assert.equal(streakCalls, 1)
    await worker.deactivate()
  })

  test('exposes redeemable tiers when autoRedeem is off and supports manual panel redemption', async () => {
    let redeemed = false
    let credits = 500
    let chances = 0

    const currentRedemption = (): ActivityRedemptionStatus => ({
      tiers: [
        {
          tier: '7d', name: '入门档', days: 7, credit: 0, energy: 2, cards: 1, chances: 1,
          status: 'claimed', count: 1
        },
        {
          tier: '14d', name: '进阶档', days: 14, credit: 50, energy: 3, cards: 1, chances: 1,
          status: redeemed ? 'claimed' : 'available',
          count: redeemed ? 1 : 0
        },
        {
          tier: '28d', name: '巅峰档', days: 28, credit: 150, energy: 5, cards: 1, chances: 1,
          status: 'locked', count: 0
        }
      ],
      monthRedeemedCount: redeemed ? 2 : 1,
      remainingDays: 14
    })

    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => MOCK_NOW_MS,
      readAuth: async () => sampleAccount('alice', MOCK_NOW_MS),
      fetchBalance: async () => ({ credits, formatted: String(credits) }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS,
      fetchActivityStreak: async () => ({
        ...SAMPLE_ACTIVITY_STREAK,
        streak: { ...SAMPLE_ACTIVITY_STREAK.streak, days: 14 },
        redemption: currentRedemption()
      }),
      fetchActivityCalendar: async () => ({
        ...SAMPLE_ACTIVITY_CALENDAR,
        streak: { ...SAMPLE_ACTIVITY_CALENDAR.streak, days: 14 },
        makeupCards: { balance: redeemed ? 2 : 1, max: 4 },
        redemption: currentRedemption()
      }),
      fetchActivityLottery: async () => ({ ...SAMPLE_ACTIVITY_LOTTERY, chances }),
      redeemActivityTier: async (_auth, tier) => {
        assert.equal(tier, '14d')
        redeemed = true
        credits += 50
        chances += 1
        return {
          tier,
          cardsGranted: 1,
          cardsOverflow: 0,
          creditGranted: 50,
          energyGranted: 3,
          chancesGranted: 1,
          duplicate: false,
          message: '已兑换进阶档（14天）：+50 积分 · +3 能量 · +1 张补登卡 · +1 次抽奖'
        }
      }
    })

    const host = mockHost({
      settings: { autoCheckin: false, autoActivity: false, autoRedeem: false, autoTravel: false, autoRenew: false }
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    let account = (await worker.request('accounts.list', {})).accounts[0]
    assert.deepEqual(account.redeemableTiers, ['14d'])
    assert.equal(account.credits, 500)

    const calendarBefore = await worker.request('accounts.calendar', { id: account.id })
    assert.equal(calendarBefore.autoRedeem, false)
    assert.equal(calendarBefore.redemption?.tiers[1].status, 'available')

    const response = await worker.request('accounts.redeem', { id: account.id, tier: '14d' })
    assert.match(response.message, /已兑换进阶档/)
    assert.equal(response.calendar?.redemption?.tiers[1].status, 'claimed')
    assert.equal(response.calendar?.makeupCards.balance, 2)
    assert.equal(response.lottery?.chances, 1)

    account = (await worker.request('accounts.list', {})).accounts[0]
    assert.equal(account.credits, 550)
    assert.deepEqual(account.redeemableTiers, [])
    await worker.deactivate()
  })
})
