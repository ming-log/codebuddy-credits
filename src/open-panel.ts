import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

type OpenResult = {
  ok: boolean
  error?: { code?: string; message?: string; data?: { reason?: string } }
}
type WindowListReply = {
  ok?: boolean
  result?: {
    windows?: { view?: { activeWorkspace?: unknown } | null }[]
  }
}
type WorktreeListReply = {
  ok?: boolean
  result?: {
    worktrees?: {
      hostId?: string | null
      isArchived?: boolean
      lastActivityAt?: number
      identity?: { key?: string }
    }[]
  }
}

const NO_WORKSPACE_MESSAGE =
  '当前 Orca 窗口没有可用工作区。请先打开任意工作区，或直接从右侧栏打开 CodeBuddy 账号面板。'

export async function openAccountsPanel(signal: AbortSignal): Promise<void> {
  const override = process.env.ORCA_CLI_COMMAND?.trim()
  const localAppData = process.env.LOCALAPPDATA
  const windows = process.platform === 'win32'
  const commands = override ? [override] : windows
    ? [...(localAppData ? [path.join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')] : []), 'orca.exe']
    : [process.platform === 'linux' ? 'orca-ide' : 'orca']
  const installedKey = new URL(import.meta.url).pathname.match(/\/plugins\/([\w-]+\.codebuddy-credits)\//)?.[1]
  const keys = [...new Set([installedKey, 'local.codebuddy-credits', 'ming-log.codebuddy-credits'].filter((key): key is string => Boolean(key)))]

  for (const executable of commands) {
    try {
      for (const key of keys) {
        signal.throwIfAborted()
        let result = await runOpen(executable, key, signal)
        if (result.ok) return
        if (result.error?.code === 'plugin_not_found') continue

        if (isNoWorkspace(result)) {
          await wait(250, signal)
          result = await runOpen(executable, key, signal)
          if (result.ok) return
          if (isNoWorkspace(result) && await activateRecentWorkspace(executable, signal)) {
            await wait(600, signal)
            result = await runOpen(executable, key, signal)
            if (result.ok) return
          }
          if (isNoWorkspace(result)) throw new Error(NO_WORKSPACE_MESSAGE)
        }
        throw new Error(result.error?.message ?? 'Orca 无法打开账号管理面板')
      }
      throw new Error('Orca 中没有可打开的 CodeBuddy 账号面板')
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error
    }
  }
  throw new Error('找不到 Orca CLI，请从右侧栏打开 CodeBuddy 账号面板')
}

function isNoWorkspace(result: OpenResult): boolean {
  const error = result.error
  return (
    error?.code === 'no_workspace' ||
    error?.data?.reason === 'no_workspace' ||
    /open workspace/i.test(error?.message ?? '')
  )
}

async function activateRecentWorkspace(executable: string, signal: AbortSignal): Promise<boolean> {
  try {
    const windows = await runJson(executable, ['window', 'list', '--json'], signal, 8000) as WindowListReply
    const openWindows = windows.result?.windows ?? []
    if (openWindows.length !== 1 || openWindows[0]?.view?.activeWorkspace) return false

    const worktrees = await runJson(
      executable,
      ['worktree', 'list', '--environment', 'local', '--json'],
      signal,
      12000
    ) as WorktreeListReply
    const candidates = (worktrees.result?.worktrees ?? [])
      .filter(worktree =>
        worktree.isArchived !== true &&
        (worktree.hostId === undefined || worktree.hostId === null || worktree.hostId === 'local') &&
        typeof worktree.identity?.key === 'string'
      )
      .sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0))
    const recent = candidates[0]
    if (!recent?.identity?.key) return false

    await runJson(
      executable,
      ['worktree', 'activate', '--worktree', `identity:${recent.identity.key}`, '--environment', 'local', '--json'],
      signal,
      12000
    )
    return true
  } catch (error) {
    if (signal.aborted) throw error
    return false
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('打开账号管理已取消'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('打开账号管理已取消'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function runOpen(executable: string, key: string, signal: AbortSignal): Promise<OpenResult> {
  const result = await runJson(
    executable,
    ['plugin', 'open', key, '--panel', 'accounts', '--environment', 'local', '--json'],
    signal,
    15000
  )
  if (!result || typeof result !== 'object' || typeof (result as { ok?: unknown }).ok !== 'boolean') {
    throw new Error('Orca CLI 返回了无效结果')
  }
  return result as OpenResult
}

function runJson(
  executable: string,
  args: string[],
  signal: AbortSignal,
  timeout: number
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    execFile(executable, args, {
      cwd: os.homedir(), windowsHide: true, timeout, signal, maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => {
      const output = typeof stdout === 'string' ? stdout.trim() : ''
      if (output) {
        try { resolve(JSON.parse(output)); return }
        catch { /* Fall through to the process error below. */ }
      }
      if (error) {
        if (error.code === 'ENOENT') {
          reject(error)
          return
        }
        const details = typeof stderr === 'string' ? stderr.trim() : ''
        if (signal.aborted || error.name === 'AbortError') {
          const reason = signal.reason
          reject(reason instanceof Error ? reason : new Error('打开账号管理已取消'))
          return
        }
        if (error.killed || error.signal === 'SIGTERM') {
          reject(new Error(`Orca CLI 打开面板超时 (${Date.now() - startedAt}ms)`))
          return
        }
        reject(new Error(details || error.message))
        return
      }
      reject(new Error('Orca CLI 返回了无效结果'))
    })
  })
}
