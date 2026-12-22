import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

type OpenResult = { ok: boolean; error?: { code?: string; message?: string } }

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
        const result = await runOpen(executable, key, signal)
        if (result.ok) return
        if (result.error?.code !== 'plugin_not_found') {
          throw new Error(result.error?.message ?? 'Orca 无法打开账号管理面板')
        }
      }
      throw new Error('Orca 中没有可打开的 CodeBuddy 账号面板')
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error
    }
  }
  throw new Error('找不到 Orca CLI，请从右侧栏打开 CodeBuddy 账号面板')
}

function runOpen(executable: string, key: string, signal: AbortSignal): Promise<OpenResult> {
  return new Promise((resolve, reject) => {
    execFile(executable, ['plugin', 'open', key, '--panel', 'accounts', '--environment', 'local', '--json'], {
      cwd: os.homedir(), windowsHide: true, timeout: 4000, signal
    }, (error, stdout) => {
      try { resolve(JSON.parse(stdout) as OpenResult) }
      catch { reject(error ?? new Error('Orca CLI 返回了无效结果')) }
    })
  })
}
