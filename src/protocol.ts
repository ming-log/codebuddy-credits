import type { CreditPackage } from './packages.ts'

export type AccountView = {
  id: string
  name: string
  alias: string | null
  group: string | null
  note: string | null
  current: boolean
  saved: boolean
  balance: string | null
  credits: number | null
  packages: CreditPackage[]
  earliestExpiresAt: number | null
  checkin: 'unknown' | 'checked' | 'pending' | 'inactive'
  streakDays: number | null
  expiresAt: number | null
  refreshExpiresAt: number | null
  lastRefreshTime: number | null
  canRenew: boolean
  error: string | null
}

export type AccountSnapshot = {
  accounts: AccountView[]
  busy: boolean
  message: string | null
}

export type AccountAction = {
  action: 'refresh' | 'save' | 'import' | 'importBackups' | 'switch' | 'remove' | 'checkin' | 'renew'
  id?: string
  path?: string
}

export type AccountMetaInput = {
  id: string
  alias?: string
  group?: string
  note?: string
}

declare module 'orca' {
  interface PluginRequests {
    'accounts.list': { input: Record<string, never>; output: AccountSnapshot }
    'accounts.action': { input: AccountAction; output: AccountSnapshot }
    'accounts.updateMeta': { input: AccountMetaInput; output: AccountSnapshot }
    'accounts.export': { input: { id: string }; output: { fileName: string; data: string } }
    'accounts.exportAll': { input: Record<string, never>; output: { fileName: string; data: string } }
    'accounts.importFile': { input: { data: string }; output: AccountSnapshot }
  }
  interface PluginPanelEvents {
    'accounts.changed': AccountSnapshot
  }
}
