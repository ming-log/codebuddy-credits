import type { CreditPackage, PlanInfo } from './packages.ts'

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
  balanceTone?: 'neutral' | 'warning' | 'danger'
  plan: PlanInfo | null
  packages: CreditPackage[]
  earliestExpiresAt: number | null
  checkin: 'unknown' | 'checked' | 'pending' | 'inactive'
  activity: 'unknown' | 'active' | 'pending' | 'triggered'
  streakDays: number | null
  expiresAt: number | null
  refreshExpiresAt: number | null
  lastRefreshTime: number | null
  canRenew: boolean
  canRemove?: boolean
  canClearCli?: boolean
  travel: 'unknown' | 'idle' | 'traveling' | 'arrived' | 'done' | 'noBuddy'
  travelLocationName: string | null
  travelArriveAt: number | null
  travelError: string | null
  redeemableTiers: ActivityRedeemTierKey[]
  error: string | null
}

export type AccountSnapshot = {
  accounts: AccountView[]
  busy: boolean
  message: string | null
}

export type CodeBuddyLoginStart = {
  state: string
  authUrl: string
}

export type CodeBuddyLoginPollResult =
  | { status: 'pending' }
  | { status: 'saved'; snapshot: AccountSnapshot; accountId: string; accountName: string }

export type AccountAction = {
  action: 'refresh' | 'save' | 'import' | 'importBackups' | 'switch' | 'remove' | 'checkin' | 'activity' | 'renew' | 'travel'
  id?: string
  path?: string
  locationId?: number
}

export type AccountMetaInput = {
  id: string
  alias?: string
  group?: string
  note?: string
}

export type AccountInvite = {
  inviteCode: string
  inviteUrl: string
  expiresAt: string | null
}

export type InviteRecord = {
  userId: string
  userName: string
  email: string
  registeredAt: string | null
  activated: boolean
  creditsTags: number[]
  grantedCredits: number
  rewardDisplay: string
  note: string
}

export type InviteRecords = {
  friends: InviteRecord[]
  totalInvited: number
  totalUsed: number
  totalCredits: number
}

export type ActivityCalendarCell = {
  date: string
  score: number
  hasNewBuddy: boolean
}

export type ActivityCalendarToday = {
  date: string
  active: boolean
  score: number
  statusText: string | null
}

export type ActivityRedeemTierKey = '7d' | '14d' | '28d'

export type ActivityRedeemTierStatus = 'available' | 'claimed' | 'locked'

export type ActivityRedeemTier = {
  tier: ActivityRedeemTierKey
  name: string
  days: number
  credit: number
  energy: number
  cards: number
  chances: number
  status: ActivityRedeemTierStatus
  count: number
}

export type ActivityRedemptionStatus = {
  tiers: ActivityRedeemTier[]
  monthRedeemedCount: number
  remainingDays: number
}

export type ActivityRedeemResult = {
  tier: ActivityRedeemTierKey
  cardsGranted: number
  cardsOverflow: number
  creditGranted: number
  energyGranted: number
  chancesGranted: number
  duplicate: boolean
  message: string
}

export type ActivityCalendar = {
  cells: ActivityCalendarCell[]
  today: ActivityCalendarToday
  range: { startDate: string; endDate: string; days: number } | null
  updatedAt: string | null
  streak: {
    days: number
    monthTotalDays: number
    nextTier: string | null
    nextTierRemaining: number
    makeupDates: string[]
  }
  makeupCards: { balance: number; max: number }
  redemption?: ActivityRedemptionStatus
  autoRedeem?: boolean
  launchDate: string | null
  timezone: string | null
}

export type ActivityLotteryDrawStatus = 'credit_granted' | 'pending' | 'claimed' | null

export type ActivityLotteryDraw = {
  uuid: string
  prizeName: string
  prizeType: 'credit' | 'physical' | 'unknown'
  creditAmount: number
  drawAt: number | null
  drawAtText: string | null
  status: ActivityLotteryDrawStatus
  rewardId: number | null
}

export type ActivityLottery = {
  enabled: boolean | null
  chances: number
  draws: ActivityLotteryDraw[]
  total: number
  page: number
  pageSize: number
}

export type ActivityLotteryDrawResult = {
  prizeName: string
  prizeType: 'credit' | 'physical' | 'unknown'
  creditAmount: number
  message: string
}

export type CreditUsageRecord = {
  requestId: string
  credit: number
  model: string
  client: string
  requestTime: number | null
  requestTimeText: string | null
  input: string
  appType: string
  agentPurpose: string
  subscribeType: string
}

export type CreditUsagePage = {
  items: CreditUsageRecord[]
  total: number
  page: number
  pageSize: number
  startDate: string
  endDate: string
}

export type TravelLocation = {
  id: number
  code: string
  name: string
  description: string
  durationHoursMin: number
  durationHoursMax: number
  rewardCreditMin: number
  rewardCreditMax: number
  rewardEnergyMin: number
  rewardEnergyMax: number
  expireAt: string | null
  sort: number
}

export type TravelBuddy = {
  instanceId: number
  name: string
  personality: string | null
  rarity: string | null
  soulDesc: string | null
}

export type TravelLetter = {
  id: number | null
  text: string
  guideText: string | null
}

export type TravelStatus = {
  state: 'unknown' | 'idle' | 'traveling' | 'arrived'
  buddyId: number
  recordId: number
  location: { id: number; code: string; name: string } | null
  departAt: number | null
  arriveAt: number | null
  serverNow: number | null
  letter: TravelLetter | null
  useDeeplink: string | null
  dailyLimitReached: boolean
  durationHours: number
  rewardCredit: number
  rewardType: 'credit' | 'energy' | null
  rewardEnergy: number
}

export type TravelView = {
  status: TravelStatus
  locations: TravelLocation[]
  buddy: TravelBuddy | null
  autoTravel: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'accounts.list': { input: Record<string, never>; output: AccountSnapshot }
    'accounts.action': { input: AccountAction; output: AccountSnapshot }
    'accounts.loginStart': { input: Record<string, never>; output: CodeBuddyLoginStart }
    'accounts.loginPoll': { input: { state: string }; output: CodeBuddyLoginPollResult }
    'accounts.updateMeta': { input: AccountMetaInput; output: AccountSnapshot }
    'accounts.invite': { input: { id: string }; output: AccountInvite }
    'accounts.inviteRecords': { input: { id: string }; output: InviteRecords }
    'accounts.calendar': { input: { id: string }; output: ActivityCalendar }
    'accounts.makeup': { input: { id: string; date: string }; output: { calendar: ActivityCalendar | null; message: string } }
    'accounts.redeem': { input: { id: string; tier: ActivityRedeemTierKey }; output: { message: string; result: ActivityRedeemResult; calendar: ActivityCalendar | null; lottery: ActivityLottery | null } }
    'accounts.lottery': { input: { id: string; page?: number }; output: ActivityLottery }
    'accounts.lotteryDraw': { input: { id: string }; output: { message: string; lottery: ActivityLottery | null } }
    'accounts.usage': { input: { id: string; page?: number }; output: CreditUsagePage }
    'accounts.travel': { input: { id: string }; output: TravelView }
    'accounts.export': { input: { id: string }; output: { fileName: string; data: string } }
    'accounts.exportAll': { input: Record<string, never>; output: { fileName: string; data: string } }
    'accounts.importFile': { input: { data: string }; output: AccountSnapshot }
  }
  interface PluginPanelEvents {
    'accounts.changed': AccountSnapshot
  }
}
