import { afterEach, assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  AuthRejectedError,
  buildUserAgent,
  fetchCheckinStatus,
  fetchCreditBalance,
  renewAuth,
  shouldRenewAuth,
  submitDailyCheckin
} from './api.ts'
import { expandHome, getCandidateAuthPaths, parseAuthSession, readCodeBuddyAuth, sanitizeDomain } from './auth.ts'
import { ACCOUNT_IDS_KEY, ACCOUNT_META_KEY } from './accounts.ts'
import type { AuthInfo } from './auth.ts'
import { parseCreditPackageResponse, summarizeCreditPackages } from './packages.ts'
import {
  buildTooltip,
  formatCredit,
  formatStatusText,
  getBeijingDateString,
  parseConfig,
  resolveTone,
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

  test('signs each account once per Beijing day and saves rotated credentials across restart', async () => {
    let now = MOCK_NOW_MS
    let current = sampleAccount('alice', now)
    const saved = sampleAccount('bob', now, now - 86400000)
    const signins: string[] = []
    const renewals: string[] = []
    const aliceId = current.accountId!
    const bobId = saved.accountId!
    const host = mockHost({
      storage: { [ACCOUNT_IDS_KEY]: [aliceId, bobId] },
      secrets: {
        [`account:${aliceId}`]: JSON.stringify(current.session),
        [`account:${bobId}`]: JSON.stringify(saved.session)
      },
      settings: { autoCheckin: true, autoRenew: true }
    })
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false, now: () => now, readAuth: async () => current,
      replaceCurrentSession: async (_previous, next) => { current = { ...next, sourcePath: current.sourcePath } },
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
      fetchBalance: async () => ({ credits: 150, formatted: '150', packages }),
      fetchCheckinStatus: async () => CHECKED_IN_STATUS
    })
    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')
    const snapshot = await worker.request('accounts.list', {})
    const view = snapshot.accounts.find(item => item.id === account.accountId)
    assert.equal(view?.credits, 150)
    assert.equal(view?.packages.length, 2)
    assert.equal(view?.earliestExpiresAt, MOCK_NOW_MS + 2 * 86400000)
    await worker.deactivate()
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
