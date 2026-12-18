import { afterEach, assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { buildUserAgent, fetchCreditBalance } from './api.ts'
import { expandHome, getCandidateAuthPaths, readCodeBuddyAuth, sanitizeDomain } from './auth.ts'
import {
  buildTooltip,
  formatCredit,
  formatStatusText,
  parseConfig,
  resolveTone,
  STORAGE_CACHE_KEY
} from './config.ts'
import * as workerModule from './index.ts'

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
    // Danger takes precedence even if misconfigured higher than warning
    assert.equal(resolveTone(80, { warningThreshold: 50, dangerThreshold: 100 }), 'danger')
    // Zero disables thresholds
    assert.equal(resolveTone(5, { warningThreshold: 0, dangerThreshold: 0 }), 'neutral')
    assert.equal(resolveTone(5, { warningThreshold: 100, dangerThreshold: 0 }), 'warning')
  })

  test('parses and clamps settings safely', () => {
    const defaults = parseConfig(undefined)
    assert.equal(defaults.refreshIntervalSeconds, 60)
    assert.equal(defaults.warningThreshold, 100)
    assert.equal(defaults.dangerThreshold, 20)
    assert.equal(defaults.labelPrefix, 'CB:')
    assert.equal(defaults.authFilePath, '')

    const custom = parseConfig({
      refreshIntervalSeconds: 5,
      warningThreshold: -10,
      dangerThreshold: 50,
      labelPrefix: '',
      authFilePath: '  ~/custom.info  '
    })
    assert.equal(custom.refreshIntervalSeconds, 15)
    assert.equal(custom.warningThreshold, 100)
    assert.equal(custom.dangerThreshold, 50)
    assert.equal(custom.labelPrefix, '')
    assert.equal(custom.authFilePath, '~/custom.info')
  })

  test('formats status text with and without prefix', () => {
    assert.equal(formatStatusText('CB:', '2077.83'), 'CB: 2077.83')
    assert.equal(formatStatusText('CB', '2077.83'), 'CB 2077.83')
    assert.equal(formatStatusText('', '2077.83'), '2077.83')
  })

  test('builds tooltip with account, alert, and error info', () => {
    const tooltip = buildTooltip({
      cache: {
        credits: 15,
        formatted: '15',
        updatedAt: Date.UTC(2026, 0, 1, 12, 0, 0),
        accountName: 'ming'
      },
      lastError: '网络超时',
      refreshing: false,
      config: parseConfig({ refreshIntervalSeconds: 60, warningThreshold: 100, dangerThreshold: 20 })
    })
    assert.ok(tooltip.includes('CodeBuddy 积分余额: 15'))
    assert.ok(tooltip.includes('账号: ming'))
    assert.ok(tooltip.includes('危险阈值'))
    assert.ok(tooltip.includes('最近刷新失败: 网络超时'))
  })
})

describe('auth path resolution and reading', () => {
  test('resolves Windows auth candidates with LOCALAPPDATA fallback', () => {
    const withEnv = getCandidateAuthPaths({
      platform: 'win32',
      env: { LOCALAPPDATA: 'D:\\Users\\ming\\AppData\\Local' },
      homeDir: 'C:\\Users\\ming'
    })
    assert.deepEqual(withEnv, [
      'D:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info',
      'C:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info'
    ])

    const withoutEnv = getCandidateAuthPaths({
      platform: 'win32',
      env: {},
      homeDir: 'C:\\Users\\ming'
    })
    assert.deepEqual(withoutEnv, [
      'C:\\Users\\ming\\AppData\\Local\\CodeBuddyExtension\\Data\\Public\\auth\\Tencent-Cloud.coding-copilot.info'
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
      '/home/ming/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info'
    ])

    const defaultLinux = getCandidateAuthPaths({
      platform: 'linux',
      env: {},
      homeDir: '/home/ming'
    })
    assert.deepEqual(defaultLinux, [
      '/home/ming/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info'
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

  test('falls back to second candidate when first file is missing', async () => {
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
    assert.equal(tried.length, 2)
    assert.equal(auth.accessToken, 'tok_ok')
  })
})

describe('billing API client', () => {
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
})

describe('worker lifecycle and status bar updates', () => {
  test('renders cached balance, refreshes via API, and persists new cache', async () => {
    let fetchCount = 0
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => 1760000000000,
      readAuth: async () => ({
        accessToken: 'tok_1',
        domain: 'www.codebuddy.cn',
        expiresAt: null,
        accountName: 'ming',
        sourcePath: '/mock/auth.info'
      }),
      fetchBalance: async () => {
        fetchCount += 1
        return { credits: 2077.83, formatted: '2077.83' }
      }
    })

    const host = mockHost({
      storage: {
        [STORAGE_CACHE_KEY]: {
          credits: 1500,
          formatted: '1500',
          updatedAt: 1759999900000
        }
      },
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const cmdResult = await worker.command('refresh')

    assert.equal(cmdResult, 'CodeBuddy 积分余额: 2077.83')
    assert.ok(fetchCount >= 1)
    assert.deepEqual(worker.refusals, [])

    const updates = host.callsOf('statusBar.update')
    assert.ok(updates.length >= 2)
    const first = updates[0] as Record<string, unknown>
    const last = updates[updates.length - 1] as Record<string, unknown>
    assert.equal(first.text, 'CB: 1500')
    assert.equal(last.id, 'balance')
    assert.equal(last.text, 'CB: 2077.83')
    assert.equal(last.tone, 'neutral')
    assert.ok(String(last.tooltip).includes('账号: ming'))

    const saved = host.data().storage[STORAGE_CACHE_KEY] as Record<string, unknown>
    assert.equal(saved.credits, 2077.83)
    assert.equal(saved.formatted, '2077.83')

    await worker.deactivate()
  })

  test('applies warning and danger tones based on configured thresholds', async () => {
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => 1760000000000,
      readAuth: async () => ({
        accessToken: 'tok_2',
        domain: 'www.codebuddy.cn',
        expiresAt: null,
        accountName: null,
        sourcePath: '/mock/auth.info'
      }),
      fetchBalance: async () => ({ credits: 18.5, formatted: '18.5' })
    })

    const host = mockHost({
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    await worker.command('refresh')

    const updates = host.callsOf('statusBar.update')
    const last = updates[updates.length - 1] as Record<string, unknown>
    assert.equal(last.text, 'CB: 18.5')
    assert.equal(last.tone, 'danger')
    assert.deepEqual(worker.refusals, [])

    await worker.deactivate()
  })

  test('keeps last cached balance and surfaces error in tooltip when refresh fails', async () => {
    workerModule.setRuntimeDepsForTest({
      schedulePoll: false,
      now: () => 1760000000000,
      readAuth: async () => {
        throw new Error('未找到 CodeBuddy 凭证文件')
      },
      fetchBalance: async () => ({ credits: 0, formatted: '0' })
    })

    const host = mockHost({
      storage: {
        [STORAGE_CACHE_KEY]: {
          credits: 85,
          formatted: '85',
          updatedAt: 1759999900000
        }
      },
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
        authFilePath: ''
      }
    })

    const worker = await mountWorker(workerModule, { host })
    const cmdResult = await worker.command('refresh')

    assert.ok(String(cmdResult).includes('刷新失败'))
    const updates = host.callsOf('statusBar.update')
    const last = updates[updates.length - 1] as Record<string, unknown>
    assert.equal(last.text, 'CB: 85')
    assert.equal(last.tone, 'warning')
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
      now: () => 1760000000000,
      readAuth: async () => ({
        accessToken: 'tok_3',
        domain: 'www.codebuddy.cn',
        expiresAt: null,
        accountName: null,
        sourcePath: '/mock/auth.info'
      }),
      fetchBalance: async () => {
        calls += 1
        await gate
        return { credits: 500, formatted: '500' }
      }
    })

    const host = mockHost({
      settings: {
        refreshIntervalSeconds: 60,
        warningThreshold: 100,
        dangerThreshold: 20,
        labelPrefix: 'CB:',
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
