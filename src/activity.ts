import { execFile } from 'node:child_process'
import { access, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AuthInfo } from './auth.ts'

export const ACTIVITY_CHAT_PROMPT = '你好'
export const ACTIVITY_CHAT_MODEL = 'deepseek-v4.1-flash'
export const ACTIVITY_CHAT_TIMEOUT_MS = 60_000
const ACTIVITY_TEMP_PREFIX = 'codebuddy-activity-'
const ACTIVITY_PACKAGE_ENTRY = ['node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy']

export interface TriggerActivityOptions {
  signal?: AbortSignal
  timeoutMs?: number
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  execFileImpl?: typeof execFile
  cliCommand?: string
}

interface ResolvedCli {
  command: string
  argsPrefix: string[]
  cmdShim?: string
}

interface CliRunResult {
  stdout: string
  stderr: string
}

export async function triggerActivityChat(
  auth: Pick<AuthInfo, 'accessToken' | 'domain'>,
  options: TriggerActivityOptions = {}
): Promise<void> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const execFileImpl = options.execFileImpl ?? execFile
  const timeoutMs = options.timeoutMs ?? ACTIVITY_CHAT_TIMEOUT_MS
  const cli = await resolveCli(platform, env, options.cliCommand)
  const tempRoot = env.TEMP?.trim() || env.TMP?.trim() || env.TMPDIR?.trim() || os.tmpdir()
  const configDir = path.join(tempRoot, `${ACTIVITY_TEMP_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)

  await mkdir(configDir, { recursive: true })
  try {
    const cliArgs = [
      '-p', ACTIVITY_CHAT_PROMPT,
      '--model', ACTIVITY_CHAT_MODEL,
      '--output-format', 'json',
      '--tools', '',
      '--max-turns', '1'
    ]
    const args = cli.cmdShim
      ? ['/d', '/s', '/c', `"${[cli.cmdShim, ...cliArgs].map(quoteCmdArg).join(' ')}"`]
      : [...cli.argsPrefix, ...cliArgs]
    const childEnv: Record<string, string | undefined> = {
      ...env,
      CODEBUDDY_AUTH_TOKEN: auth.accessToken,
      CODEBUDDY_API_KEY_DISABLED: '1',
      CODEBUDDY_CONFIG_DIR: configDir,
      CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: '1'
    }
    delete childEnv.CODEBUDDY_API_KEY

    let run: CliRunResult
    try {
      run = await runCli(execFileImpl, cli.command, args, {
        cwd: configDir,
        env: childEnv,
        timeoutMs,
        ...(options.signal ? { signal: options.signal } : {})
      })
    } catch (error) {
      if (options.signal?.aborted) throw new Error('刷活跃已取消')
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(redact(message, auth.accessToken))
    }
    const outcome = interpretCliOutput(run.stdout, run.stderr)
    if (!outcome.ok) {
      throw new Error(redact(outcome.error ?? '活跃对话未完成', auth.accessToken))
    }
  } finally {
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function runCli(
  execFileImpl: typeof execFile,
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number; signal?: AbortSignal }
): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    execFileImpl(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      timeout: options.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      ...(options.signal ? { signal: options.signal } : {})
    }, (error, stdout, stderr) => {
      const out = typeof stdout === 'string' ? stdout : ''
      const err = typeof stderr === 'string' ? stderr : ''
      if (!error) {
        resolve({ stdout: out, stderr: err })
        return
      }
      if (error.code === 'ENOENT') {
        reject(new Error('未找到 CodeBuddy CLI（codebuddy），请先安装并确保它在 PATH 中'))
        return
      }
      if (options.signal?.aborted || error.name === 'AbortError') {
        reject(new Error('刷活跃已取消'))
        return
      }
      if (error.killed || error.signal === 'SIGTERM') {
        reject(new Error(`活跃对话超时 (${Math.round(options.timeoutMs / 1000)}s)`))
        return
      }
      const detail = (err.trim() || out.trim() || error.message).slice(0, 300)
      reject(new Error(detail || '活跃对话执行失败'))
    })
  })
}

function interpretCliOutput(stdout: string, stderr: string): { ok: boolean; error?: string } {
  const out = stdout.trim()
  if (!out) {
    const detail = stderr.trim()
    return { ok: false, error: detail ? detail.slice(0, 300) : 'CodeBuddy CLI 未返回任何结果' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(out)
  } catch {
    return { ok: false, error: out.slice(0, 300) }
  }
  const records: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index]
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue
    const value = record as Record<string, unknown>
    if (value.type !== 'result') continue
    if (value.is_error === true || (typeof value.subtype === 'string' && value.subtype !== 'success')) {
      const message = typeof value.result === 'string' && value.result.trim()
        ? value.result.trim()
        : typeof value.error === 'string' && value.error.trim()
          ? value.error.trim()
          : 'CodeBuddy CLI 对话失败'
      return { ok: false, error: message.slice(0, 300) }
    }
    return { ok: true }
  }
  if (records.length === 1) {
    const only = records[0]
    if (only && typeof only === 'object' && typeof (only as Record<string, unknown>).result === 'string') {
      return { ok: true }
    }
  }
  return { ok: false, error: 'CodeBuddy CLI 返回了无法识别的输出' }
}

async function resolveCli(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  cliCommand?: string
): Promise<ResolvedCli> {
  const override = cliCommand?.trim()
  if (override) return { command: override, argsPrefix: [] }

  const pathValue = env.PATH ?? env.Path ?? env.path ?? ''
  const separator = platform === 'win32' ? ';' : ':'
  const dirs = pathValue
    .split(separator)
    .map(entry => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  if (platform === 'win32') {
    for (const fallback of [
      env.APPDATA ? path.join(env.APPDATA, 'npm') : '',
      env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'pnpm') : ''
    ]) {
      if (fallback && !dirs.includes(fallback)) dirs.push(fallback)
    }
  }

  if (platform === 'win32') {
    for (const dir of dirs) {
      const exe = path.join(dir, 'codebuddy.exe')
      if (await exists(exe)) return { command: exe, argsPrefix: [] }
      const entry = path.join(dir, ...ACTIVITY_PACKAGE_ENTRY)
      if (await exists(entry)) {
        const node = await resolveNode(env, platform, dir)
        return { command: node, argsPrefix: [entry] }
      }
      const shim = path.join(dir, 'codebuddy.cmd')
      if (await exists(shim)) {
        const shimEntry = path.join(dir, ...ACTIVITY_PACKAGE_ENTRY)
        if (await exists(shimEntry)) {
          const node = await resolveNode(env, platform, dir)
          return { command: node, argsPrefix: [shimEntry] }
        }
        return {
          command: env.ComSpec?.trim() || env.COMSPEC?.trim() || 'cmd.exe',
          argsPrefix: [],
          cmdShim: shim
        }
      }
    }
    throw new Error('未找到 CodeBuddy CLI（codebuddy），请先安装并确保它在 PATH 中')
  }

  for (const dir of dirs) {
    const candidate = path.join(dir, 'codebuddy')
    if (await exists(candidate)) return { command: candidate, argsPrefix: [] }
  }
  throw new Error('未找到 CodeBuddy CLI（codebuddy），请先安装并确保它在 PATH 中')
}

async function resolveNode(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  cliDir: string
): Promise<string> {
  const local = path.join(cliDir, 'node.exe')
  if (await exists(local)) return local
  const pathValue = env.PATH ?? env.Path ?? env.path ?? ''
  for (const dir of pathValue.split(platform === 'win32' ? ';' : ':').map(entry => entry.trim().replace(/^"|"$/g, ''))) {
    if (!dir) continue
    const candidate = path.join(dir, 'node.exe')
    if (await exists(candidate)) return candidate
  }
  return 'node'
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function redact(message: string, token: string): string {
  return token ? message.split(token).join('[redacted]') : message
}

function quoteCmdArg(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}
