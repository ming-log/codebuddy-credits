const status = document.querySelector('#status')
const statusText = document.querySelector('#status-text')
const statusClose = document.querySelector('#status-close')
const accountList = document.querySelector('#accounts')
const listHeader = document.querySelector('#list-header')
const listSummary = document.querySelector('#list-summary')
const accountCount = document.querySelector('#account-count')
const accountTotal = document.querySelector('#account-total')
const importLabel = document.querySelector('#import-label')
const importInput = document.querySelector('#import-files')
const loginButton = document.querySelector('#login-account')
const loginPanel = document.querySelector('#login-panel')
const loginText = document.querySelector('#login-text')
const loginOpenButton = document.querySelector('#login-open')
const loginCopyButton = document.querySelector('#login-copy')
const loginCancelButton = document.querySelector('#login-cancel')
const saveButton = document.querySelector('#save-current')
const exportButton = document.querySelector('#export-all')
const refreshButton = document.querySelector('#refresh')
const sortSelect = document.querySelector('#sort-by')
const groupSelect = document.querySelector('#filter-group')
const searchField = document.querySelector('#search-field')
const searchInput = document.querySelector('#search-query')
const groupOptions = document.querySelector('#group-options')

const SORT_KEY = 'codebuddy-credits.sort'
const GROUP_KEY = 'codebuddy-credits.group'
const SORT_MODES = ['expiry', 'current', 'balance', 'streak', 'group']
const LOGIN_TIMEOUT_MS = 300000
const STATUS_AUTO_HIDE_MS = 4500
const ACTION_STATUS = {
  refresh: '正在刷新账号与套餐明细…',
  save: '正在保存当前账号…',
  switch: '正在切换账号…',
  remove: '正在移除账号…',
  checkin: '正在签到…',
  activity: '正在刷活跃…',
  renew: '正在续期凭证…'
}
let accounts = []
let busy = false
let activeAction = null
let pending = null
let editingId = null
let login = null
let loginAttempt = 0
let statusTimer = null
let searchQuery = ''
const packagePanelStates = new Map()
const toolTabs = new Map()
const inviteStates = new Map()
const inviteRecordStates = new Map()
const calendarStates = new Map()
const lotteryStates = new Map()
const expandedTools = new Set()
const travelStates = new Map()
const travelCountdowns = []
let sortMode = readPreference(SORT_KEY, SORT_MODES, 'expiry')
let groupFilter = readPreference(GROUP_KEY, null, 'all')

sortSelect.value = sortMode

function readPreference(key, allowed, fallback) {
  try {
    const value = localStorage.getItem(key)
    if (value && (allowed ? allowed.includes(value) : true)) return value
  } catch {
    return fallback
  }
  return fallback
}

function savePreference(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    return
  }
}

function setStatus(message, { persist = false } = {}) {
  if (statusTimer) {
    clearTimeout(statusTimer)
    statusTimer = null
  }
  const text = message ?? ''
  statusText.textContent = text
  status.hidden = !text
  const isError = /失败|错误|无效|不存在/.test(text)
  const isProgress = /^正在|…$/.test(text)
  status.classList.toggle('is-error', isError)
  if (text && !persist && !isError && !isProgress) {
    statusTimer = setTimeout(() => {
      statusTimer = null
      status.hidden = true
      statusText.textContent = ''
    }, STATUS_AUTO_HIDE_MS)
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

function button(label, action, className = 'btn small') {
  const node = element('button', label, className)
  node.type = 'button'
  node.disabled = busy
  node.addEventListener('click', action)
  return node
}

function checkinLabel(account) {
  return { checked: '已签到', pending: '未签到', inactive: '无活动', unknown: '待查询' }[account.checkin]
}

function activityLabel(account) {
  return { active: '今日已活跃', pending: '今日未活跃', triggered: '活跃处理中', unknown: '活跃待查询' }[account.activity]
}

const CALENDAR_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

function padTwo(value) {
  return String(value).padStart(2, '0')
}

function beijingNowParts() {
  const shifted = new Date(Date.now() + BEIJING_OFFSET_MS)
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth(), day: shifted.getUTCDate() }
}

function beijingTodayString() {
  const { year, month, day } = beijingNowParts()
  return `${year}-${padTwo(month + 1)}-${padTwo(day)}`
}

function calendarStateFor(account) {
  let state = calendarStates.get(account.id)
  if (!state) {
    const now = beijingNowParts()
    state = {
      loading: false,
      error: null,
      data: null,
      year: now.year,
      month: now.month,
      makeupPending: null,
      makeupBusy: false,
      note: null,
      redeemBusy: null,
      redeemOverflowPending: null,
      redeemNote: null,
      redeemNoteError: false
    }
    calendarStates.set(account.id, state)
  }
  return state
}

function lotteryStateFor(account) {
  let state = lotteryStates.get(account.id)
  if (!state) {
    state = {
      loading: false,
      error: null,
      data: null,
      page: 1,
      drawBusy: false,
      note: null,
      noteError: false
    }
    lotteryStates.set(account.id, state)
  }
  return state
}

function packagePanelStateFor(account) {
  let state = packagePanelStates.get(account.id)
  if (!state) {
    state = {
      view: null,
      packagePage: 1,
      usagePage: 1,
      usage: null,
      usageLoading: false,
      usageError: null
    }
    packagePanelStates.set(account.id, state)
  }
  return state
}

function availableToolTabs(account) {
  const tabs = [
    { key: 'calendar', label: '活跃日历' },
    { key: 'travel', label: '猫猫旅行' }
  ]
  if (/^www\.codebuddy\.cn:.+/.test(account.id)) {
    tabs.push({ key: 'invite', label: '邀请' })
  }
  return tabs
}

function activeToolTab(account) {
  const tabs = availableToolTabs(account)
  const stored = toolTabs.get(account.id)
  if (stored && tabs.some(tab => tab.key === stored)) return stored
  return tabs[0]?.key ?? null
}

function isToolTab(accountId, tab) {
  if (!expandedTools.has(accountId)) return false
  const account = accounts.find(entry => entry.id === accountId)
  return Boolean(account) && activeToolTab(account) === tab
}

function selectToolTab(account, tab) {
  if (activeToolTab(account) === tab) return
  toolTabs.set(account.id, tab)
  if (tab === 'calendar') {
    let loading = false
    if (!calendarStates.get(account.id)?.data) {
      void loadCalendar(account, { resetMonth: true })
      loading = true
    }
    const lottery = lotteryStates.get(account.id)
    if (!lottery?.data && !lottery?.loading) {
      void loadLottery(account, { page: 1 })
      loading = true
    }
    if (!loading) render()
    return
  }
  if (tab === 'travel') {
    void loadTravel(account)
    return
  }
  if (tab === 'invite') {
    const invite = inviteStates.get(account.id)
    const records = inviteRecordStates.get(account.id)
    const needInvite = !invite
    const needRecords = !records || (!records.data && !records.loading && !records.error)
    if (needInvite) void loadInvite(account)
    if (needRecords) void loadInviteRecords(account)
    if (!needInvite && !needRecords) render()
    return
  }
  render()
}

async function loadCalendar(account, options = {}) {
  const state = calendarStateFor(account)
  if (options.resetMonth) {
    const now = beijingNowParts()
    state.year = now.year
    state.month = now.month
  }
  state.loading = true
  state.error = null
  state.makeupPending = null
  state.redeemOverflowPending = null
  if (!options.keepNote) {
    state.note = null
    state.redeemNote = null
    state.redeemNoteError = false
  }
  render()
  try {
    const data = await orca.plugin.request('accounts.calendar', { id: account.id }, { timeoutMs: 30000 })
    const current = calendarStates.get(account.id)
    if (!current) return
    current.data = data
    current.loading = false
    current.error = null
    const lottery = lotteryStates.get(account.id)
    if (!lottery?.data && !lottery?.loading) void loadLottery(account, { page: 1 })
    if (isToolTab(account.id, 'calendar')) render()
  } catch (error) {
    const current = calendarStates.get(account.id)
    if (!current) return
    current.loading = false
    current.error = error?.message ?? String(error)
    if (isToolTab(account.id, 'calendar')) render()
  }
}

async function loadLottery(account, { page = 1, keepNote = false } = {}) {
  const state = lotteryStateFor(account)
  if (state.loading) return
  state.loading = true
  state.error = null
  if (!keepNote) {
    state.note = null
    state.noteError = false
  }
  if (isToolTab(account.id, 'calendar')) render()
  try {
    const data = await orca.plugin.request('accounts.lottery', { id: account.id, page }, { timeoutMs: 30000 })
    const current = lotteryStates.get(account.id)
    if (!current) return
    current.data = data
    current.page = data.page ?? page
    current.loading = false
    current.error = null
  } catch (error) {
    const current = lotteryStates.get(account.id)
    if (!current) return
    current.loading = false
    current.error = error?.message ?? String(error)
  }
  if (isToolTab(account.id, 'calendar')) render()
}

async function drawLottery(account) {
  const state = lotteryStateFor(account)
  if (state.drawBusy) return
  state.drawBusy = true
  state.note = null
  state.noteError = false
  render()
  try {
    const result = await orca.plugin.request('accounts.lotteryDraw', { id: account.id }, { timeoutMs: 30000 })
    const current = lotteryStates.get(account.id)
    if (!current) return
    if (result?.lottery) {
      current.data = result.lottery
      current.page = result.lottery.page ?? 1
    }
    current.note = result?.message ?? '抽奖完成'
    current.noteError = false
  } catch (error) {
    const current = lotteryStates.get(account.id)
    if (!current) return
    current.note = error?.message ? `抽奖失败：${error.message}` : '抽奖失败'
    current.noteError = true
  } finally {
    const current = lotteryStates.get(account.id)
    if (current) current.drawBusy = false
    render()
  }
}

function refreshCalendarTab(account) {
  void loadCalendar(account, { keepNote: true })
  void loadLottery(account, { page: 1 })
}

function shiftCalendarMonth(state, delta) {
  const shifted = new Date(Date.UTC(state.year, state.month + delta, 1))
  state.year = shifted.getUTCFullYear()
  state.month = shifted.getUTCMonth()
  state.makeupPending = null
  state.note = null
  state.error = null
}

function buildCalendarCells(data, year, month) {
  const today = data?.today?.date || beijingTodayString()
  const scoreMap = new Map()
  for (const cell of data?.cells ?? []) {
    if (cell && typeof cell.date === 'string') scoreMap.set(cell.date, Number(cell.score) || 0)
  }
  const madeUpDates = new Set(Array.isArray(data?.streak?.makeupDates) ? data.streak.makeupDates : [])
  const launchDate = data?.launchDate || data?.range?.startDate || ''
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay()
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const previousMonthDays = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const currentMonthKey = today.slice(0, 7)
  const cells = []
  for (let index = 0; index < firstWeekday; index += 1) {
    cells.push({
      day: previousMonthDays - firstWeekday + 1 + index,
      date: null,
      state: 'other',
      score: 0,
      madeUp: false,
      canMakeup: false
    })
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${year}-${padTwo(month + 1)}-${padTwo(day)}`
    const rawScore = scoreMap.get(date) ?? 0
    const score = launchDate && date < launchDate ? 0 : rawScore
    let cellState
    if (launchDate && date < launchDate) cellState = 'other'
    else if (date === today) cellState = 'today'
    else if (score > 0) cellState = 'checked'
    else if (date < today) cellState = 'broken'
    else cellState = 'todo'
    const isMadeUp = madeUpDates.has(date)
    const canMakeup = cellState === 'broken' && date < today && date.startsWith(currentMonthKey) && !isMadeUp
    cells.push({ day, date, state: cellState, score, madeUp: isMadeUp, canMakeup })
  }
  let tail = 1
  while (cells.length % 7 !== 0) {
    cells.push({ day: tail, date: null, state: 'other', score: 0, madeUp: false, canMakeup: false })
    tail += 1
  }
  return { cells, currentMonthKey }
}

function handleMakeupCellClick(account, date) {
  const state = calendarStateFor(account)
  if (!date || state.makeupBusy) return
  const cards = state.data?.makeupCards ?? { balance: 0, max: 0 }
  if (cards.balance <= 0) {
    state.note = '补签卡不足：连签 7 / 14 / 28 天并兑换奖励可获得补签卡。'
    state.error = null
    state.makeupPending = null
    render()
    return
  }
  state.makeupPending = date
  state.note = null
  state.error = null
  render()
}

async function confirmMakeup(account, date) {
  const state = calendarStateFor(account)
  if (state.makeupBusy) return
  state.makeupBusy = true
  state.error = null
  state.note = null
  render()
  try {
    const result = await orca.plugin.request('accounts.makeup', { id: account.id, date }, { timeoutMs: 30000 })
    const current = calendarStates.get(account.id)
    if (!current) return
    if (result?.calendar) current.data = result.calendar
    current.makeupPending = null
    current.makeupBusy = false
    current.note = result?.message ?? `已补签 ${date}`
    current.error = null
    render()
  } catch (error) {
    const current = calendarStates.get(account.id)
    if (!current) return
    current.makeupBusy = false
    current.makeupPending = null
    current.error = error?.message ?? String(error)
    render()
  }
}

function calendarBlock(account) {
  const state = calendarStateFor(account)
  const panel = element('div', undefined, 'calendar-panel')

  if (state.loading && !state.data) {
    panel.append(element('div', '正在加载活跃日历…', 'calendar-loading'))
    return panel
  }
  if (state.error && !state.data) {
    const row = element('div', undefined, 'panel-error-row')
    row.append(element('div', state.error, 'calendar-note is-error'))
    const retry = button('重试', () => void loadCalendar(account), 'btn small')
    retry.disabled = state.loading || busy
    row.append(retry)
    panel.append(row)
    return panel
  }
  const data = state.data
  if (!data) {
    panel.append(element('div', '暂无活跃数据', 'calendar-empty'))
    return panel
  }

  const streak = data.streak ?? {}
  const cards = data.makeupCards ?? { balance: 0, max: 4 }
  const stats = element('div', undefined, 'calendar-stats')
  stats.append(element('span', `连签 ${streak.days ?? 0} 天`, 'badge streak'))
  if (streak.nextTier) {
    const tierDays = String(streak.nextTier).replace(/d$/i, '')
    stats.append(element('span', `距 ${tierDays} 天还差 ${streak.nextTierRemaining ?? 0} 天`, 'calendar-hint'))
  } else {
    stats.append(element('span', '已达最高档 28 天', 'calendar-hint'))
  }
  if (typeof streak.monthTotalDays === 'number') {
    stats.append(element('span', `本月活跃 ${streak.monthTotalDays} 天`, 'calendar-hint'))
  }
  stats.append(element('span', `补签卡 ${cards.balance}/${cards.max}`, `badge makeup-cards${cards.balance > 0 ? ' has' : ''}`))
  panel.append(stats)

  const todayDate = data.today?.date || beijingTodayString()
  const nowYear = Number(todayDate.slice(0, 4))
  const nowMonth = Number(todayDate.slice(5, 7)) - 1
  const isCurrentMonth = state.year === nowYear && state.month === nowMonth

  const toolbar = element('div', undefined, 'calendar-toolbar')
  const nav = element('div', undefined, 'calendar-nav')
  nav.append(button('‹', () => {
    shiftCalendarMonth(state, -1)
    render()
  }, 'btn small ghost'))
  nav.append(element('span', `${state.year}年${state.month + 1}月`, 'calendar-month'))
  nav.append(button('›', () => {
    shiftCalendarMonth(state, 1)
    render()
  }, 'btn small ghost'))
  if (!isCurrentMonth) {
    nav.append(button('本月', () => {
      state.year = nowYear
      state.month = nowMonth
      state.makeupPending = null
      state.note = null
      state.error = null
      render()
    }, 'btn small ghost'))
  }
  toolbar.append(nav)
  toolbar.append(element('span', data.today?.active ? '今日已活跃' : '今日未活跃', `calendar-today-state${data.today?.active ? ' is-active' : ''}`))
  panel.append(toolbar)

  const weekdays = element('div', undefined, 'calendar-weekdays')
  for (const label of CALENDAR_WEEKDAYS) weekdays.append(element('span', label))
  panel.append(weekdays)

  const grid = element('div', undefined, 'calendar-grid')
  const { cells } = buildCalendarCells(data, state.year, state.month)
  for (const cell of cells) {
    const isChecked = cell.madeUp || cell.score > 0 || (cell.state === 'today' && data.today?.active === true)
    const classes = ['calendar-cell', `is-${cell.state}`]
    if (isChecked && cell.state !== 'checked') classes.push('is-checked')
    if (cell.madeUp) classes.push('is-madeup')
    if (cell.canMakeup) classes.push('is-makeup-clickable')
    if (cell.canMakeup && cards.balance <= 0) classes.push('is-no-card')
    const label = cell.state === 'today' ? '今' : String(cell.day)
    const titleParts = []
    if (cell.date) {
      titleParts.push(cell.date)
      if (cell.state === 'today') titleParts.push('今天')
      if (cell.madeUp) titleParts.push('已补签')
      else if (cell.state === 'checked') titleParts.push(`活跃分 ${cell.score}`)
      else if (cell.canMakeup) titleParts.push('未打卡（可补签）')
    }
    const title = titleParts.join(' · ')
    if (cell.canMakeup && cell.date) {
      const node = button(label, () => handleMakeupCellClick(account, cell.date), classes.join(' '))
      if (state.makeupBusy) node.disabled = true
      if (title) node.title = title
      grid.append(node)
    } else {
      const node = element('div', label, classes.join(' '))
      if (title) node.title = title
      grid.append(node)
    }
  }
  panel.append(grid)

  const legend = element('div', undefined, 'calendar-legend')
  const legendItems = element('div', undefined, 'calendar-legend-items')
  legendItems.append(element('span', '已打卡', 'calendar-legend-checked'))
  legendItems.append(element('span', '未打卡', 'calendar-legend-empty'))
  legendItems.append(element('span', '虚线可补签', 'calendar-legend-hint'))
  legend.append(legendItems)
  panel.append(legend)

  if (state.makeupPending) {
    const confirm = element('div', undefined, 'calendar-confirm')
    confirm.append(element('p', `使用 1 张补签卡补签 ${state.makeupPending}？当前剩余 ${cards.balance} 张。`))
    const actions = element('div', undefined, 'calendar-actions')
    const yes = button(state.makeupBusy ? '补签中…' : '确认补签', () => void confirmMakeup(account, state.makeupPending), 'btn small primary')
    yes.disabled = state.makeupBusy || busy
    const no = button('取消', () => {
      state.makeupPending = null
      render()
    }, 'btn small ghost')
    no.disabled = state.makeupBusy
    actions.append(yes, no)
    confirm.append(actions)
    panel.append(confirm)
  }
  if (state.note) panel.append(element('div', state.note, 'calendar-note'))
  if (state.error) panel.append(element('div', state.error, 'calendar-note is-error'))

  if (!isCurrentMonth) {
    panel.append(element('div', '历史月份仅可查看，补签仅支持当前自然月内的断签。', 'calendar-footer'))
  } else if (cards.balance > 0) {
    panel.append(element('div', '点击虚线断签日期使用 1 张补签卡；补签后连签会重新计算。', 'calendar-footer'))
  } else {
    panel.append(element('div', `补签卡 ${cards.balance}/${cards.max}：连签 7 / 14 / 28 天并兑换奖励可获得，仅可补签当前自然月断签。`, 'calendar-footer'))
  }
  panel.append(redeemBlock(account, data))
  panel.append(lotteryBlock(account))
  return panel
}

function formatRedeemRewards(tier) {
  const parts = []
  if (tier.credit > 0) parts.push(`+${formatNumber(tier.credit)} 积分`)
  if (tier.energy > 0) parts.push(`+${tier.energy} 能量`)
  if (tier.cards > 0) parts.push(`+${tier.cards} 补登卡`)
  if (tier.chances > 0) parts.push(`+${tier.chances} 抽奖`)
  return parts.join(' · ') || '连登奖励'
}

function handleRedeemClick(account, tier, cards) {
  const state = calendarStateFor(account)
  if (state.redeemBusy) return
  if (tier.cards > 0 && cards.balance >= cards.max) {
    state.redeemOverflowPending = tier.tier
    state.redeemNote = null
    state.redeemNoteError = false
    render()
    return
  }
  void submitRedeem(account, tier.tier)
}

async function submitRedeem(account, tierKey) {
  const state = calendarStateFor(account)
  if (state.redeemBusy) return
  state.redeemBusy = tierKey
  state.redeemOverflowPending = null
  state.redeemNote = null
  state.redeemNoteError = false
  render()
  try {
    const result = await orca.plugin.request('accounts.redeem', { id: account.id, tier: tierKey }, { timeoutMs: 30000 })
    const current = calendarStates.get(account.id)
    if (!current) return
    if (result?.calendar) current.data = result.calendar
    if (result?.lottery) {
      const lottery = lotteryStateFor(account)
      lottery.data = result.lottery
      lottery.page = result.lottery.page ?? 1
      lottery.loading = false
      lottery.error = null
    }
    current.redeemNote = result?.message ?? '连登奖励兑换成功'
    current.redeemNoteError = false
  } catch (error) {
    const current = calendarStates.get(account.id)
    if (!current) return
    current.redeemNote = error?.message ?? String(error)
    current.redeemNoteError = true
  } finally {
    const current = calendarStates.get(account.id)
    if (current) current.redeemBusy = null
    render()
  }
}

function redeemBlock(account, data) {
  const state = calendarStateFor(account)
  const block = element('div', undefined, 'calendar-redeem')
  const redemption = data.redemption ?? {
    tiers: [
      { tier: '7d', name: '入门档', days: 7, credit: 0, energy: 2, cards: 1, chances: 1, status: 'locked', count: 0 },
      { tier: '14d', name: '进阶档', days: 14, credit: 50, energy: 3, cards: 1, chances: 1, status: 'locked', count: 0 },
      { tier: '28d', name: '巅峰档', days: 28, credit: 150, energy: 5, cards: 1, chances: 1, status: 'locked', count: 0 }
    ],
    monthRedeemedCount: 0,
    remainingDays: data.streak?.days ?? 0
  }
  const cards = data.makeupCards ?? { balance: 0, max: 4 }
  const streakDays = data.streak?.days ?? 0
  const availableCount = redemption.tiers.filter(tier => tier.status === 'available').length

  const head = element('div', undefined, 'redeem-head')
  const titleWrap = element('div', undefined, 'redeem-title-wrap')
  titleWrap.append(element('span', '连登奖励', 'redeem-title'))
  titleWrap.append(element('span', `本月已兑 ${redemption.monthRedeemedCount ?? 0} 次`, 'badge redeem-count'))
  if (availableCount > 0) {
    titleWrap.append(element('span', `可兑 ${availableCount} 档`, 'badge redeem-available'))
  }
  head.append(titleWrap)
  if (typeof data.autoRedeem === 'boolean') {
    head.append(element(
      'span',
      data.autoRedeem ? '自动兑换已开启' : '自动兑换已关闭',
      `redeem-auto${data.autoRedeem ? ' is-on' : ''}`
    ))
  }
  block.append(head)

  const list = element('div', undefined, 'redeem-list')
  for (const tier of redemption.tiers) {
    const row = element('div', undefined, `redeem-item is-${tier.status}`)
    const main = element('div', undefined, 'redeem-main')
    const tierLine = element('div', undefined, 'redeem-tier-line')
    tierLine.append(element('span', tier.name, 'redeem-tier-name'))
    tierLine.append(element('span', `${tier.days}天`, 'redeem-tier-days'))
    main.append(tierLine)
    main.append(element('div', formatRedeemRewards(tier), 'redeem-rewards'))
    row.append(main)

    if (tier.status === 'available') {
      const btn = button(
        state.redeemBusy === tier.tier ? '兑换中…' : '兑换',
        () => handleRedeemClick(account, tier, cards),
        'btn small primary'
      )
      btn.disabled = busy || state.loading || Boolean(state.redeemBusy)
      row.append(btn)
    } else if (tier.status === 'claimed') {
      row.append(element('span', '已兑换', 'redeem-state is-claimed'))
    } else {
      const remaining = Math.max(1, tier.days - streakDays)
      const locked = element('span', `差 ${remaining} 天`, 'redeem-state is-locked')
      locked.title = `连登 ${tier.days} 天解锁奖励`
      row.append(locked)
    }
    list.append(row)
  }
  block.append(list)

  if (state.redeemOverflowPending) {
    const confirm = element('div', undefined, 'calendar-confirm')
    confirm.append(element(
      'p',
      `补登卡已达上限（${cards.balance}/${cards.max}），继续兑换不会发放本次补登卡，积分、能量与抽奖次数仍正常发放。`
    ))
    const actions = element('div', undefined, 'calendar-actions')
    const yes = button(
      state.redeemBusy ? '兑换中…' : '继续兑换',
      () => void submitRedeem(account, state.redeemOverflowPending),
      'btn small primary'
    )
    yes.disabled = Boolean(state.redeemBusy) || busy
    const no = button('取消', () => {
      state.redeemOverflowPending = null
      render()
    }, 'btn small ghost')
    no.disabled = Boolean(state.redeemBusy)
    actions.append(yes, no)
    confirm.append(actions)
    block.append(confirm)
  }

  if (state.redeemNote) {
    block.append(element('div', state.redeemNote, `redeem-note${state.redeemNoteError ? ' is-error' : ''}`))
  }
  block.append(element('div', '兑换不扣减连登天数，每档每月限兑 1 次。', 'redeem-footer'))
  return block
}

function lotteryDrawStatusLabel(draw) {
  if (draw.prizeType === 'credit') return '积分已发放'
  if (draw.prizeType === 'physical') return draw.status === 'claimed' ? '已填写领奖信息' : '待填写地址'
  return ''
}

function lotteryBlock(account) {
  const state = lotteryStateFor(account)
  const data = state.data
  const block = element('div', undefined, 'calendar-lottery')
  const head = element('div', undefined, 'lottery-head')
  const titleWrap = element('div', undefined, 'lottery-title-wrap')
  titleWrap.append(element('span', '连登抽奖', 'lottery-title'))
  if (data) {
    titleWrap.append(element('span', `抽奖卡 ${data.chances}`, `badge lottery-chances${data.chances > 0 ? ' has' : ''}`))
  }
  head.append(titleWrap)
  if (data) {
    const drawBtn = button(state.drawBusy ? '抽奖中…' : '抽奖', () => void drawLottery(account), 'btn small primary')
    drawBtn.disabled = busy || state.loading || state.drawBusy || data.enabled === false || data.chances <= 0
    if (data.chances <= 0) drawBtn.title = '抽奖卡不足，兑换连登奖励可获得抽奖次数'
    head.append(drawBtn)
  }
  block.append(head)

  if (state.loading && !data) {
    block.append(element('div', '正在读取连登抽奖…', 'lottery-empty'))
    return block
  }
  if (state.error && !data) {
    const row = element('div', undefined, 'lottery-error-row')
    row.append(element('span', `抽奖信息加载失败：${state.error}`, 'lottery-empty is-error'))
    const retry = button('重试', () => void loadLottery(account, { page: 1, keepNote: true }), 'btn small ghost')
    retry.disabled = busy || state.loading
    row.append(retry)
    block.append(row)
    return block
  }
  if (!data) return block

  if (data.enabled === false) block.append(element('div', '抽奖活动当前未开启', 'lottery-hint'))
  else if (data.chances <= 0) block.append(element('div', '兑换连登奖励可获得抽奖次数', 'lottery-hint'))
  if (state.note) block.append(element('div', state.note, `lottery-note${state.noteError ? ' is-error' : ''}`))

  const historyHead = element('div', undefined, 'lottery-history-head')
  historyHead.append(element('span', '中奖记录', 'lottery-history-title'))
  historyHead.append(element('span', `共 ${data.total ?? 0} 条`, 'lottery-history-count'))
  block.append(historyHead)
  const draws = (data.draws ?? []).slice(0, data.pageSize || 5)
  if (!draws.length) {
    block.append(element('div', '暂无中奖记录', 'lottery-empty'))
  } else {
    const list = element('ul', undefined, 'lottery-history-list')
    for (const draw of draws) {
      const item = element('li', undefined, 'lottery-history-item')
      const main = element('div', undefined, 'lottery-history-main')
      main.append(element('span', draw.prizeName, 'lottery-prize-name'))
      const time = typeof draw.drawAt === 'number' ? formatDateTime(draw.drawAt) : draw.drawAtText
      const metaParts = [lotteryDrawStatusLabel(draw), time].filter(Boolean)
      if (metaParts.length) main.append(element('span', metaParts.join(' · '), 'lottery-history-meta'))
      item.append(main)
      list.append(item)
    }
    block.append(list)
    const pager = listPager({
      page: data.page ?? state.page,
      total: data.total ?? draws.length,
      pageSize: data.pageSize || 5,
      disabled: state.loading,
      onPage: next => void loadLottery(account, { page: next, keepNote: true })
    })
    if (pager) block.append(pager)
  }
  block.append(element('div', '抽奖次数每日刷新，奖励以实际到账为准。', 'lottery-footer'))
  return block
}

function beijingDateString(ms) {
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${padTwo(shifted.getUTCMonth() + 1)}-${padTwo(shifted.getUTCDate())}`
}

function beijingClock(ms) {
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  return `${padTwo(shifted.getUTCHours())}:${padTwo(shifted.getUTCMinutes())}`
}

function formatArriveTime(ms) {
  const date = beijingDateString(ms)
  if (date === beijingTodayString()) return beijingClock(ms)
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日 ${beijingClock(ms)}`
}

function travelCountdownText(arriveAt) {
  const remaining = arriveAt - Date.now()
  if (!(remaining > 0)) return '即将到达'
  const totalMinutes = Math.ceil(remaining / 60000)
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    return minutes > 0 ? `还有 ${hours} 小时 ${minutes} 分` : `还有 ${hours} 小时`
  }
  return `还有 ${totalMinutes} 分钟`
}

function travelStateFor(account) {
  let state = travelStates.get(account.id)
  if (!state) {
    state = { loading: false, error: null, data: null, busy: false, note: null, locationId: null, arrivalCheckAt: 0 }
    travelStates.set(account.id, state)
  }
  return state
}

async function loadTravel(account) {
  const state = travelStateFor(account)
  if (state.loading) return
  state.loading = true
  state.error = null
  if (isToolTab(account.id, 'travel')) render()
  try {
    const data = await orca.plugin.request('accounts.travel', { id: account.id }, { timeoutMs: 30000 })
    const current = travelStates.get(account.id)
    if (current !== state) return
    current.loading = false
    current.error = null
    current.data = data
    const locations = data.locations ?? []
    if (current.locationId === null || !locations.some(location => location.id === current.locationId)) {
      current.locationId = locations[0]?.id ?? null
    }
  } catch (error) {
    const current = travelStates.get(account.id)
    if (current !== state) return
    current.loading = false
    current.error = error.message
  }
  if (isToolTab(account.id, 'travel')) render()
}

async function runTravelAction(account, extra, statusText) {
  const state = travelStateFor(account)
  if (state.busy) return
  state.busy = true
  state.note = null
  state.error = null
  setStatus(statusText)
  render()
  try {
    const snapshot = await orca.plugin.request('accounts.action',
      { action: 'travel', id: account.id, ...extra }, { timeoutMs: 120000 })
    accounts = snapshot.accounts
    const current = travelStates.get(account.id)
    if (current === state) {
      current.busy = false
      current.note = snapshot.message ?? null
    }
    setStatus(snapshot.message ?? '账号状态已更新')
    if (isToolTab(account.id, 'travel')) {
      await loadTravel(accounts.find(item => item.id === account.id) ?? account)
    } else if (!editingId) {
      render()
    }
  } catch (error) {
    const current = travelStates.get(account.id)
    if (current === state) {
      current.busy = false
      current.error = error.message
    }
    setStatus(`操作失败：${error.message}`)
    if (!editingId) render()
  }
}

function travelBlock(account) {
  const state = travelStateFor(account)
  const panel = element('div', undefined, 'travel-panel')

  if (state.loading && !state.data) {
    panel.append(element('div', '正在查看猫猫旅行状态…', 'travel-loading'))
    return panel
  }
  if (state.error && !state.data) {
    const row = element('div', undefined, 'panel-error-row')
    row.append(element('div', `读取旅行状态失败：${state.error}`, 'travel-note is-error'))
    const retry = button('重试', () => void loadTravel(account), 'btn small')
    retry.disabled = state.loading || state.busy || busy
    row.append(retry)
    panel.append(row)
    return panel
  }
  const data = state.data
  if (!data) {
    panel.append(element('div', '暂无旅行数据', 'travel-empty'))
    return panel
  }
  const status = data.status ?? { state: 'unknown' }
  const buddy = data.buddy
  const locations = (data.locations ?? []).filter(location => {
    if (!location.expireAt) return true
    const expires = Date.parse(location.expireAt)
    return !Number.isFinite(expires) || expires > Date.now()
  })

  const buddyRow = element('div', undefined, 'travel-buddy')
  if (buddy) {
    buddyRow.append(element('span', buddy.name, 'travel-buddy-name'))
    if (buddy.rarity) {
      const rarity = String(buddy.rarity).toLowerCase()
      buddyRow.append(element('span', buddy.rarity, `badge travel-rarity ${rarity}`))
    }
    if (buddy.personality) buddyRow.append(element('span', buddy.personality, 'travel-buddy-desc'))
  } else {
    buddyRow.append(element('span', '尚未领养 Buddy', 'travel-buddy-name'))
  }
  buddyRow.append(element('span', data.autoTravel ? '自动旅行已开启' : '自动旅行已关闭',
    `travel-auto${data.autoTravel ? ' is-on' : ''}`))
  panel.append(buddyRow)

  const statusRow = element('div', undefined, 'travel-status')
  if (!buddy) {
    statusRow.append(element('span', '还没有领养 Buddy，暂时无法派出旅行。', 'travel-hint travel-hint-standalone'))
  } else if (status.state === 'traveling') {
    const where = status.location?.name ?? '目的地'
    statusRow.append(element('span', `正在「${where}」旅行`, 'travel-state is-traveling'))
    if (typeof status.arriveAt === 'number') {
      statusRow.append(element('span', `预计 ${formatArriveTime(status.arriveAt)} 回来 · `, 'travel-hint'))
      const countdown = element('span', travelCountdownText(status.arriveAt), 'travel-hint travel-countdown')
      statusRow.append(countdown)
      travelCountdowns.push({ accountId: account.id, node: countdown, arriveAt: status.arriveAt, state })
    }
  } else if (status.state === 'arrived') {
    const where = status.location?.name ?? '目的地'
    statusRow.append(element('span', `已到达「${where}」，可以领取奖励`, 'travel-state is-arrived'))
    if (status.arriveAt) statusRow.append(element('span', `到达时间 ${formatArriveTime(status.arriveAt)}`, 'travel-hint'))
  } else if (status.dailyLimitReached) {
    statusRow.append(element('span', '今日已旅行过，明天再来吧', 'travel-state is-done'))
  } else if (status.state === 'idle') {
    statusRow.append(element('span', '猫猫在家，随时可以出发', 'travel-state'))
  } else {
    statusRow.append(element('span', '暂未获取到旅行状态', 'travel-state is-done'))
  }
  panel.append(statusRow)

  if (status.letter?.text) {
    panel.append(element('div', status.letter.text, 'travel-letter'))
  }

  if (buddy) {
    const controls = element('div', undefined, 'travel-controls')
    const controlsDisabled = busy || state.busy || state.loading
    if (status.state === 'idle' && !status.dailyLimitReached) {
      let hint = null
      const locationHintText = location => {
        if (!location) return ''
        const parts = []
        if (location.description) parts.push(location.description)
        const duration = location.durationHoursMax > 0
          ? `约 ${location.durationHoursMin}–${location.durationHoursMax} 小时`
          : ''
        const reward = location.rewardCreditMax > 0
          ? `奖励 ${location.rewardCreditMin}–${location.rewardCreditMax} 积分`
          : ''
        const meta = [duration, reward].filter(Boolean).join(' · ')
        if (meta) parts.push(meta)
        return parts.join(' · ')
      }
      if (locations.length > 0) {
        const select = document.createElement('select')
        select.className = 'travel-location'
        select.setAttribute('aria-label', '旅行地点')
        select.disabled = controlsDisabled
        const selectedId = state.locationId ?? locations[0].id
        for (const location of locations) {
          const option = document.createElement('option')
          option.value = String(location.id)
          option.textContent = location.name
          if (location.id === selectedId) option.selected = true
          select.append(option)
        }
        hint = element('div', locationHintText(locations.find(location => location.id === selectedId)),
          'travel-location-hint')
        select.addEventListener('change', () => {
          state.locationId = Number(select.value)
          hint.textContent = locationHintText(locations.find(location => location.id === state.locationId))
        })
        controls.append(select)
      }
      const depart = button('派猫去旅行', () => void runTravelAction(account,
        state.locationId !== null ? { locationId: state.locationId } : {}, '正在派出猫猫旅行…'), 'btn small primary')
      depart.disabled = controlsDisabled
      controls.append(depart)
      panel.append(controls)
      if (hint) panel.append(hint)
    } else if (status.state === 'arrived') {
      const claim = button('领取奖励', () => void runTravelAction(account, {}, '正在领取旅行奖励…'), 'btn small primary')
      claim.disabled = controlsDisabled
      controls.append(claim)
      controls.append(element('span', '也将在后台自动领取', 'travel-hint'))
      panel.append(controls)
    } else if (status.state === 'traveling') {
      controls.append(element('span', '到达后会自动领取奖励', 'travel-hint'))
      panel.append(controls)
    }
  }

  if (state.note) panel.append(element('div', state.note, 'travel-note'))
  if (state.error) panel.append(element('div', `旅行状态刷新失败：${state.error}`, 'travel-note is-error'))
  return panel
}

function displayName(account) {
  return account.alias || account.name || '未命名账号'
}

function avatarText(account) {
  const chars = Array.from(displayName(account).trim())
  return (chars[0] ?? '?').toUpperCase()
}

function formatNumber(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  return number.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

function formatDate(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '未知'
  const date = new Date(ms)
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`
}

function formatDateTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '未知'
  const date = new Date(ms)
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`
}

function daysLeft(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  return Math.ceil((ms - Date.now()) / 86400000)
}

function packageKindLabel(kind) {
  return { paid: '付费', trial: '体验', free: '赠送' }[kind] || '套餐'
}

function packageListElement(packages) {
  const list = element('ul', undefined, 'package-list')
  for (const pkg of packages) {
    const item = element('li', undefined, 'package-item')
    const row = element('div', undefined, 'package-row')
    const info = element('div', undefined, 'package-info')
    info.append(element('span', pkg.name, 'package-name'))
    info.append(element('span', packageKindLabel(pkg.kind), `package-kind ${pkg.kind}`))
    row.append(info)
    const remaining = element('span', undefined, 'package-remaining')
    if (pkg.unlimited) {
      remaining.append(element('strong', '无限'))
    } else {
      remaining.append(document.createTextNode('余 '))
      remaining.append(element('strong', formatNumber(pkg.remaining)))
      remaining.append(document.createTextNode(` / ${formatNumber(pkg.total)}`))
    }
    row.append(remaining)
    item.append(row)
    const total = Number(pkg.total)
    const remain = Number(pkg.remaining)
    if (!pkg.unlimited && Number.isFinite(total) && total > 0 && Number.isFinite(remain)) {
      const percent = Math.max(0, Math.min(100, (remain / total) * 100))
      const tone = percent <= 10 ? 'danger' : percent <= 30 ? 'warn' : ''
      const track = element('div', undefined, 'package-track')
      const fill = element('span', undefined, `package-fill ${tone}`)
      fill.style.width = `${percent.toFixed(1)}%`
      track.append(fill)
      item.append(track)
    }
    const meta = element('div', undefined, 'package-meta')
    if (typeof pkg.expiresAt === 'number') {
      meta.append(element('span', `${formatDate(pkg.expiresAt)} 到期`))
    } else {
      meta.append(element('span', '长期有效'))
    }
    if (typeof pkg.cycleEndsAt === 'number' &&
      (typeof pkg.expiresAt !== 'number' || formatDate(pkg.cycleEndsAt) !== formatDate(pkg.expiresAt))) {
      meta.append(element('span', `周期至 ${formatDate(pkg.cycleEndsAt)}`))
    }
    item.append(meta)
    list.append(item)
  }
  return list
}

function listPager({ page, total, pageSize, onPage, disabled = false }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1) return null
  const safePage = Math.min(Math.max(1, page), pages)
  const pager = element('div', undefined, 'list-pager')
  pager.append(element('span', `第 ${safePage} / ${pages} 页 · 共 ${total} 条`, 'list-pager-info'))
  const actions = element('div', undefined, 'list-pager-actions')
  const prev = button('上一页', () => onPage(safePage - 1), 'btn small ghost')
  prev.disabled = disabled || busy || safePage <= 1
  const next = button('下一页', () => onPage(safePage + 1), 'btn small ghost')
  next.disabled = disabled || busy || safePage >= pages
  actions.append(prev, next)
  pager.append(actions)
  return pager
}

async function loadUsage(account, page = 1) {
  const state = packagePanelStateFor(account)
  if (state.usageLoading) return
  state.usagePage = page
  state.usageLoading = true
  state.usageError = null
  render()
  try {
    const data = await orca.plugin.request('accounts.usage', { id: account.id, page }, { timeoutMs: 30000 })
    const current = packagePanelStates.get(account.id)
    if (!current) return
    current.usage = data
    current.usagePage = data.page ?? page
    current.usageLoading = false
    current.usageError = null
  } catch (error) {
    const current = packagePanelStates.get(account.id)
    if (!current) return
    current.usageLoading = false
    current.usageError = error?.message ?? String(error)
  }
  if (packagePanelStates.get(account.id)?.view === 'usage') render()
}

function packageListPanel(packages, state) {
  if (!packages.length) return element('div', '暂无有效积分套餐', 'package-empty')
  const pageSize = 5
  const pages = Math.max(1, Math.ceil(packages.length / pageSize))
  const page = Math.min(Math.max(1, state.packagePage), pages)
  state.packagePage = page
  const panel = element('div', undefined, 'package-panel')
  panel.append(packageListElement(packages.slice((page - 1) * pageSize, page * pageSize)))
  const pager = listPager({
    page,
    total: packages.length,
    pageSize,
    onPage: next => {
      state.packagePage = next
      render()
    }
  })
  if (pager) panel.append(pager)
  return panel
}

function usageListElement(items) {
  const list = element('ul', undefined, 'usage-list')
  for (const item of items) {
    const row = element('li', undefined, 'usage-item')
    const main = element('div', undefined, 'usage-main')
    const titleText = item.input || item.agentPurpose || '请求消耗'
    const title = element('span', titleText, 'usage-title')
    title.title = titleText
    main.append(title)
    const time = typeof item.requestTime === 'number' ? formatDateTime(item.requestTime) : item.requestTimeText
    const meta = [item.model, item.client, time].filter(Boolean).join(' · ')
    if (meta) main.append(element('span', meta, 'usage-meta'))
    row.append(main)
    row.append(element('span', item.credit > 0 ? `-${formatNumber(item.credit)}` : '0', 'usage-credit'))
    list.append(row)
  }
  return list
}

function usagePanel(account, state) {
  const panel = element('div', undefined, 'package-panel usage-panel')
  if (state.usageLoading) {
    panel.append(element('div', '正在加载消耗明细…', 'usage-empty'))
    return panel
  }
  if (state.usageError) {
    const row = element('div', undefined, 'usage-error-row')
    row.append(element('span', `消耗明细加载失败：${state.usageError}`, 'usage-empty is-error'))
    const retry = button('重试', () => void loadUsage(account, state.usagePage || 1), 'btn small ghost')
    retry.disabled = busy || state.usageLoading
    row.append(retry)
    panel.append(row)
    return panel
  }
  const data = state.usage
  if (!data) {
    panel.append(element('div', '暂无消耗明细', 'usage-empty'))
    return panel
  }
  if (!data.items?.length) {
    panel.append(element('div', '该时间范围内暂无消耗明细', 'usage-empty'))
  } else {
    panel.append(usageListElement(data.items))
    const pager = listPager({
      page: data.page ?? state.usagePage,
      total: data.total ?? data.items.length,
      pageSize: data.pageSize || 5,
      onPage: next => void loadUsage(account, next)
    })
    if (pager) panel.append(pager)
  }
  panel.append(element('div', `统计区间 ${data.startDate} ~ ${data.endDate}`, 'usage-note'))
  return panel
}

function packageDetails(account) {
  const packages = account.packages ?? []
  if (!packages.length && account.credits === null) return null
  const state = packagePanelStateFor(account)
  const section = element('div', undefined, 'packages package-browser')
  const toolbar = element('div', undefined, 'package-toolbar')
  const tabs = element('div', undefined, 'package-tabs')
  tabs.setAttribute('role', 'tablist')
  const toggleView = view => {
    const current = packagePanelStateFor(account)
    const next = current.view === view ? null : view
    current.view = next
    if (next !== null) expandedTools.delete(account.id)
    if (next === 'usage' && !current.usage && !current.usageLoading) {
      void loadUsage(account, 1)
      return
    }
    render()
  }
  const makeTab = (label, view, count) => {
    const active = state.view === view
    const tab = element('button', undefined, `package-tab${active ? ' is-active' : ''}`)
    tab.type = 'button'
    tab.disabled = busy
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
    tab.setAttribute('aria-expanded', active ? 'true' : 'false')
    tab.append(document.createTextNode(label))
    if (typeof count === 'number') tab.append(element('span', String(count), 'count'))
    tab.append(element('span', '▾', 'tab-chevron'))
    tab.addEventListener('click', () => toggleView(view))
    return tab
  }
  tabs.append(
    makeTab('积分套餐', 'packages', packages.length),
    makeTab('消耗明细', 'usage', typeof state.usage?.total === 'number' ? state.usage.total : undefined)
  )
  toolbar.append(tabs)
  if (packages.length > 0) {
    const side = element('div', undefined, 'package-summary-side')
    const days = daysLeft(account.earliestExpiresAt)
    if (typeof account.earliestExpiresAt === 'number') {
      side.append(element('span', '最近到期'))
      const tone = days !== null && days <= 3 ? 'urgent' : days !== null && days <= 7 ? 'soon' : ''
      const hint = days === null
        ? formatDate(account.earliestExpiresAt)
        : `${formatDate(account.earliestExpiresAt)} · ${days} 天`
      side.append(element('span', hint, `package-hint ${tone}`))
    } else {
      side.append(element('span', '长期有效', 'package-hint'))
    }
    toolbar.append(side)
  }
  section.append(toolbar)
  if (state.view === 'packages') section.append(packageListPanel(packages, state))
  else if (state.view === 'usage') section.append(usagePanel(account, state))
  return section
}

function compareExpiry(left, right) {
  const leftExpiry = typeof left.earliestExpiresAt === 'number' ? left.earliestExpiresAt : Number.POSITIVE_INFINITY
  const rightExpiry = typeof right.earliestExpiresAt === 'number' ? right.earliestExpiresAt : Number.POSITIVE_INFINITY
  if (leftExpiry !== rightExpiry) return leftExpiry < rightExpiry ? -1 : 1
  if (left.current !== right.current) return Number(right.current) - Number(left.current)
  return (right.credits ?? -1) - (left.credits ?? -1) || displayName(left).localeCompare(displayName(right), 'zh-CN')
}

function sortAccounts(list) {
  const sorted = [...list]
  sorted.sort((left, right) => {
    if (sortMode === 'current') {
      if (left.current !== right.current) return Number(right.current) - Number(left.current)
      return compareExpiry(left, right)
    }
    if (sortMode === 'balance') {
      return (right.credits ?? -1) - (left.credits ?? -1) || compareExpiry(left, right)
    }
    if (sortMode === 'streak') {
      return (right.streakDays ?? -1) - (left.streakDays ?? -1) || compareExpiry(left, right)
    }
    if (sortMode === 'group') {
      if (left.group !== right.group) {
        if (!left.group) return 1
        if (!right.group) return -1
        return left.group.localeCompare(right.group, 'zh-CN')
      }
      return compareExpiry(left, right)
    }
    return compareExpiry(left, right)
  })
  return sorted
}

function renderGroupControls() {
  const counts = new Map()
  let ungrouped = 0
  for (const account of accounts) {
    if (account.group) counts.set(account.group, (counts.get(account.group) ?? 0) + 1)
    else ungrouped++
  }
  const groups = [...counts.keys()].sort((left, right) => left.localeCompare(right, 'zh-CN'))
  const options = [['all', '全部分组']]
  if (ungrouped > 0) options.push(['__none__', `未分组 (${ungrouped})`])
  for (const group of groups) options.push([group, `${group} (${counts.get(group)})`])
  groupSelect.replaceChildren()
  for (const [value, label] of options) {
    const option = element('option', label)
    option.value = value
    groupSelect.append(option)
  }
  if (![...groupSelect.options].some(option => option.value === groupFilter)) {
    groupFilter = 'all'
    savePreference(GROUP_KEY, groupFilter)
  }
  groupSelect.value = groupFilter
  groupOptions.replaceChildren(...groups.map(group => {
    const option = element('option')
    option.value = group
    return option
  }))
}

function editorField(labelText, input) {
  const label = element('label')
  label.append(element('span', labelText))
  label.append(input)
  return label
}

function accountEditor(account) {
  const form = element('form', undefined, 'account-editor')
  const aliasInput = document.createElement('input')
  aliasInput.type = 'text'
  aliasInput.maxLength = 40
  aliasInput.value = account.alias ?? ''
  aliasInput.placeholder = '例如：主力账号'

  const groupInput = document.createElement('input')
  groupInput.type = 'text'
  groupInput.maxLength = 40
  groupInput.value = account.group ?? ''
  groupInput.placeholder = '例如：工作'
  groupInput.setAttribute('list', 'group-options')

  const noteInput = document.createElement('textarea')
  noteInput.rows = 2
  noteInput.maxLength = 500
  noteInput.value = account.note ?? ''
  noteInput.placeholder = '备注（不要填写密码或 Token）'

  const grid = element('div', undefined, 'editor-grid')
  grid.append(editorField('别名', aliasInput))
  grid.append(editorField('分组', groupInput))
  form.append(grid)
  form.append(editorField('备注', noteInput))

  const actions = element('div', undefined, 'editor-actions')
  const save = element('button', '保存', 'btn small primary')
  save.type = 'submit'
  save.disabled = busy
  actions.append(save)
  actions.append(button('取消', () => {
    editingId = null
    render()
  }))
  form.append(actions)
  form.addEventListener('submit', event => {
    event.preventDefault()
    void saveMeta(account.id, {
      alias: aliasInput.value,
      group: groupInput.value,
      note: noteInput.value
    })
  })
  return form
}

function confirmationBlock(action, account) {
  const box = element('div', undefined, 'confirmation')
  const promptText = action.action === 'switch'
    ? '请先退出正在运行的 CodeBuddy CLI 会话并关闭 WorkBuddy 桌面端，再确认切换；切换会替换 CodeBuddy CLI 凭证，若已在设置中开启 WorkBuddy 桌面端同步，也会同时更新两端。'
    : account?.canClearCli
      ? account.saved
        ? '该账号是当前 CLI 账号。移除后将删除插件中保存的记录，并清除本机 CodeBuddy CLI 凭证文件（下次使用需重新登录或切换其他账号）。'
        : '该账号来自本机 CodeBuddy CLI 凭证。移除后将清除本机 CodeBuddy CLI 凭证文件，卡片将不再显示。'
      : '移除后将停止管理这个账号的签到和凭证续期。'
  box.append(element('p', promptText))
  const actions = element('div', undefined, 'confirmation-actions')
  actions.append(button(action.action === 'switch' ? '确认切换' : '确认移除',
    () => runAction(action),
    action.action === 'switch' ? 'btn small primary' : 'btn small danger-solid'))
  actions.append(button('取消', () => {
    pending = null
    render()
  }))
  box.append(actions)
  return box
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {}
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '-1000px'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  area.remove()
  return copied
}

async function loadInvite(account) {
  if (inviteStates.get(account.id)?.status === 'loading') return
  const state = { status: 'loading' }
  inviteStates.set(account.id, state)
  if (isToolTab(account.id, 'invite')) render()
  try {
    const data = await orca.plugin.request('accounts.invite', { id: account.id }, { timeoutMs: 30000 })
    if (inviteStates.get(account.id) !== state) return
    inviteStates.set(account.id, { status: 'ready', data })
  } catch (error) {
    if (inviteStates.get(account.id) !== state) return
    inviteStates.set(account.id, { status: 'error', error: error.message })
  }
  if (isToolTab(account.id, 'invite')) render()
}

function inviteBlock(account) {
  const box = element('div', undefined, 'invite-panel')
  const state = inviteStates.get(account.id)
  if (!state || state.status === 'loading') {
    box.append(element('div', '正在获取邀请链接…', 'invite-loading'))
    return box
  }
  if (state.status === 'error') {
    const row = element('div', undefined, 'panel-error-row')
    row.append(element('div', `获取邀请链接失败：${state.error}`, 'error'))
    row.append(button('重试', () => void loadInvite(account)))
    box.append(row)
    return box
  }
  const url = state.data.inviteUrl
  const header = element('div', undefined, 'invite-header')
  header.append(element('span', '邀请链接', 'invite-title'))
  const headerMeta = element('div', undefined, 'invite-head-meta')
  headerMeta.append(element('span', state.data.expiresAt ? `有效期至 ${state.data.expiresAt}` : '长期有效', 'invite-expiry'))
  header.append(headerMeta)
  box.append(header)
  const row = element('div', undefined, 'invite-row')
  const input = document.createElement('input')
  input.type = 'text'
  input.readOnly = true
  input.className = 'invite-url'
  input.value = url
  input.setAttribute('aria-label', '邀请链接')
  input.addEventListener('focus', () => input.select())
  row.append(input)
  const copyButton = button('复制链接', async () => {
    const ok = await copyText(url)
    setStatus(ok ? '邀请链接已复制' : '复制失败，请手动复制')
    if (ok) {
      copyButton.textContent = '已复制'
      copyButton.disabled = true
      setTimeout(() => {
        if (!copyButton.isConnected) return
        copyButton.textContent = '复制链接'
        copyButton.disabled = busy
      }, 1500)
    }
  }, 'btn small primary')
  row.append(copyButton)
  box.append(row)
  box.append(element('div', '好友打开链接注册后会自动绑定邀请码。', 'invite-hint'))
  return box
}

function inviteRecordStateFor(account) {
  let state = inviteRecordStates.get(account.id)
  if (!state) {
    state = { loading: false, error: null, data: null }
    inviteRecordStates.set(account.id, state)
  }
  return state
}

function inviteRecordTime(value) {
  if (!value) return null
  const normalized = value.includes('T') ? value : value.replace(' ', 'T')
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

function formatInviteTime(value) {
  const ms = inviteRecordTime(value)
  return ms !== null ? formatDate(ms) : value
}

function inviteRecordReward(friend) {
  if (friend.rewardDisplay) return friend.rewardDisplay
  if (friend.activated && friend.grantedCredits > 0) return `+${formatNumber(friend.grantedCredits)}`
  return '0'
}

async function loadInviteRecords(account) {
  const state = inviteRecordStateFor(account)
  if (state.loading) return
  state.loading = true
  state.error = null
  if (isToolTab(account.id, 'invite')) render()
  try {
    const data = await orca.plugin.request('accounts.inviteRecords', { id: account.id }, { timeoutMs: 30000 })
    if (inviteRecordStates.get(account.id) !== state) return
    state.loading = false
    state.error = null
    state.data = data
  } catch (error) {
    if (inviteRecordStates.get(account.id) !== state) return
    state.loading = false
    state.error = error.message
  }
  if (isToolTab(account.id, 'invite')) render()
}

function inviteRecordsBlock(account) {
  const state = inviteRecordStateFor(account)
  const panel = element('div', undefined, 'invite-records-panel')
  const head = element('div', undefined, 'invite-records-head')
  head.append(element('span', '邀请记录', 'invite-records-title'))
  panel.append(head)

  if (state.loading && !state.data) {
    panel.append(element('div', '正在加载邀请记录…', 'invite-records-loading'))
    return panel
  }
  if (state.error && !state.data) {
    const row = element('div', undefined, 'panel-error-row')
    row.append(element('div', `获取邀请记录失败：${state.error}`, 'invite-records-note is-error'))
    const retry = button('重试', () => void loadInviteRecords(account), 'btn small')
    retry.disabled = state.loading || busy
    row.append(retry)
    panel.append(row)
    return panel
  }
  const data = state.data
  if (!data) {
    panel.append(element('div', '暂无邀请记录', 'invite-records-empty'))
    return panel
  }

  const stats = element('div', undefined, 'invite-records-stats')
  const addStat = (label, value) => {
    const stat = element('div', undefined, 'invite-record-stat')
    stat.append(element('span', label, 'invite-record-stat-label'))
    stat.append(element('strong', value, 'invite-record-stat-value'))
    stats.append(stat)
  }
  addStat('成功邀请', String(data.totalUsed ?? 0))
  addStat('累计获得', `${formatNumber(data.totalCredits ?? 0)} 积分`)
  addStat('累计邀请', String(data.totalInvited ?? 0))
  panel.append(stats)

  const friends = [...(data.friends ?? [])].sort((left, right) =>
    (inviteRecordTime(right.registeredAt) ?? 0) - (inviteRecordTime(left.registeredAt) ?? 0))
  if (!friends.length) {
    panel.append(element('div', '还没有邀请记录', 'invite-records-empty'))
    panel.append(element('div', '好友通过上方邀请链接注册后，会显示在这里。', 'invite-records-footer'))
    if (state.error) panel.append(element('div', `刷新邀请记录失败：${state.error}`, 'invite-records-note is-error'))
    return panel
  }

  const list = element('div', undefined, 'invite-records-list')
  for (const friend of friends) {
    const row = element('div', undefined, 'invite-record')
    const main = element('div', undefined, 'invite-record-main')
    const name = friend.email || friend.userName || friend.userId || '—'
    const nameEl = element('span', name, 'invite-record-name')
    nameEl.title = name
    main.append(nameEl)
    if (friend.registeredAt) {
      main.append(element('span', `注册于 ${formatInviteTime(friend.registeredAt)}`, 'invite-record-time'))
    }
    row.append(main)
    row.append(element('span', friend.activated ? '已激活' : '未激活',
      `badge invite-record-status${friend.activated ? ' is-active' : ''}`))
    const reward = element('span', inviteRecordReward(friend), 'invite-record-credits')
    if (friend.note) reward.title = friend.note
    if (friend.grantedCredits > 0) {
      reward.title = [reward.title, `累计 ${formatNumber(friend.grantedCredits)} 积分`].filter(Boolean).join(' · ')
    }
    row.append(reward)
    list.append(row)
  }
  panel.append(list)
  if (state.error) panel.append(element('div', `刷新邀请记录失败：${state.error}`, 'invite-records-note is-error'))
  return panel
}

function inviteTabBlock(account) {
  const wrap = element('div', undefined, 'invite-tab')
  wrap.append(inviteBlock(account))
  wrap.append(inviteRecordsBlock(account))
  return wrap
}

function accountCard(account, recommendedId) {
  const card = element('article', undefined,
    `account${account.current ? ' is-current' : ''}${editingId === account.id ? ' is-editing' : ''}`)
  card.setAttribute('aria-label', displayName(account))

  const head = element('div', undefined, 'account-head')
  head.append(element('div', avatarText(account), 'avatar'))
  const identity = element('div', undefined, 'identity')
  const titleRow = element('div', undefined, 'title-row')
  titleRow.append(element('span', displayName(account), 'account-name'))
  if (account.current) titleRow.append(element('span', '当前 CLI', 'badge current'))
  if (account.group) titleRow.append(element('span', account.group, 'badge group'))
  identity.append(titleRow)
  const subline = element('div', undefined, 'subline')
  if (account.alias && account.name && account.alias !== account.name) {
    subline.append(element('span', account.name, 'subline-name'))
  }
  const plan = account.plan
  if (plan && typeof plan.label === 'string' && plan.label.trim()) {
    const planType = typeof plan.type === 'string' && /^[a-z_]+$/.test(plan.type) ? plan.type : 'other'
    const tag = element('span', plan.label, `badge plan ${planType}`)
    tag.title = '账号当前套餐'
    subline.append(tag)
  } else {
    subline.append(element('span', '套餐未知', 'badge plan unknown'))
  }
  identity.append(subline)
  head.append(identity)
  if (recommendedId === account.id) head.append(element('span', '建议优先', 'badge recommended card-recommended'))
  card.append(head)

  const metrics = element('div', undefined, 'metrics')
  const balanceWrap = element('div', undefined, 'balance-wrap')
  const balanceDisplay = typeof account.credits === 'number' && Number.isFinite(account.credits)
    ? formatNumber(account.credits)
    : (account.balance ?? '—')
  const balanceToneClass = account.balanceTone === 'danger'
    ? ' is-danger'
    : account.balanceTone === 'warning'
      ? ' is-warning'
      : ''
  const balanceEl = element('span', balanceDisplay, `balance${balanceToneClass}`)
  if (account.balanceTone === 'danger') balanceEl.title = '积分低于危险告警阈值'
  else if (account.balanceTone === 'warning') balanceEl.title = '积分低于警告阈值'
  balanceWrap.append(balanceEl)
  balanceWrap.append(element('span', '积分', 'balance-unit'))
  metrics.append(balanceWrap)
  const statuses = element('div', undefined, 'statuses')
  statuses.append(element('span', checkinLabel(account), `badge checkin ${account.checkin}`))
  statuses.append(element('span', activityLabel(account), `badge activity ${account.activity}`))
  if (account.travel === 'traveling') {
    const travelBadge = element('span', '猫猫旅行中', 'badge travel traveling')
    travelBadge.title = account.travelLocationName ? `正在「${account.travelLocationName}」旅行` : '猫猫正在旅行'
    statuses.append(travelBadge)
  } else if (account.travel === 'arrived') {
    const travelBadge = element('span', '旅行待领取', 'badge travel arrived')
    travelBadge.title = account.travelLocationName ? `已到达「${account.travelLocationName}」` : '猫猫已到达，等待领取奖励'
    statuses.append(travelBadge)
  }
  if (Array.isArray(account.redeemableTiers) && account.redeemableTiers.length > 0) {
    const tierNames = { '7d': '7天', '14d': '14天', '28d': '28天' }
    const redeemBadge = element('span', '连登可兑', 'badge redeem available')
    redeemBadge.title = `可兑换连登奖励：${account.redeemableTiers.map(tier => tierNames[tier] || tier).join(' / ')}`
    statuses.append(redeemBadge)
  }
  if (typeof account.streakDays === 'number') {
    statuses.append(element('span', `连签 ${account.streakDays} 天`, 'badge streak'))
  }
  metrics.append(statuses)
  card.append(metrics)

  if (account.note) card.append(element('div', `备注：${account.note}`, 'note'))
  const packages = packageDetails(account)
  if (packages) card.append(packages)

  const accessDate = account.expiresAt ? formatDate(account.expiresAt) : '未知'
  const accessDays = daysLeft(account.expiresAt)
  const accessSuffix = accessDays !== null && accessDays <= 0
    ? '（已过期）'
    : accessDays !== null && accessDays <= 3
      ? `（剩 ${accessDays} 天）`
      : ''
  const refreshDate = account.saved && account.refreshExpiresAt ? ` · 续期至 ${formatDate(account.refreshExpiresAt)}` : ''
  const credentialTone = accessDays !== null && accessDays <= 0
    ? ' is-expired'
    : accessDays !== null && accessDays <= 3
      ? ' is-soon'
      : ''
  const credential = element('div', `凭证到期 ${accessDate}${accessSuffix}${refreshDate}`, `credential-line${credentialTone}`)
  credential.title = [
    account.expiresAt ? `访问凭证：${formatDateTime(account.expiresAt)}` : '访问凭证有效期未知',
    account.saved && account.refreshExpiresAt ? `续期凭证：${formatDateTime(account.refreshExpiresAt)}` : ''
  ].filter(Boolean).join('\n')
  card.append(credential)
  if (account.error) card.append(element('div', account.error, 'error'))

  const isRunning = kind => activeAction?.id === account.id && activeAction?.action === kind
  const actions = element('div', undefined, 'account-actions')
  const primaryActions = element('div', undefined, 'action-group')
  if (account.checkin !== 'checked' && account.checkin !== 'inactive') {
    primaryActions.append(button(isRunning('checkin') ? '签到中…' : '签到', () => runAction({ action: 'checkin', id: account.id })))
  }
  if (account.activity !== 'active') {
    primaryActions.append(button(isRunning('activity') ? '刷活跃中…' : '刷活跃', () => runAction({ action: 'activity', id: account.id })))
  }
  if (account.canRenew) {
    primaryActions.append(button(isRunning('renew') ? '续期中…' : '续期', () => runAction({ action: 'renew', id: account.id })))
  }
  if (account.saved && !account.current) {
    primaryActions.append(button(isRunning('switch') ? '切换中…' : '切换', () => askConfirm('switch', account.id), 'btn small primary'))
  }
  const secondaryActions = element('div', undefined, 'action-group')
  if (/^www\.codebuddy\.cn:.+/.test(account.id)) {
    secondaryActions.append(button(editingId === account.id ? '收起编辑' : '编辑', () => {
      pending = null
      editingId = editingId === account.id ? null : account.id
      render()
    }, 'btn small ghost'))
  }
  if (account.canRemove ?? account.saved) {
    secondaryActions.append(button('移除', () => askConfirm('remove', account.id), 'btn small ghost danger'))
  }
  if (primaryActions.childElementCount > 0) actions.append(primaryActions)
  if (secondaryActions.childElementCount > 0) actions.append(secondaryActions)
  if (actions.childElementCount > 0) card.append(actions)

  if (pending?.id === account.id) card.append(confirmationBlock(pending, account))
  if (editingId === account.id) card.append(accountEditor(account))

  const tabs = availableToolTabs(account)
  const toolsExpanded = expandedTools.has(account.id)
  const toolsToggle = element('button', undefined, 'tools-toggle')
  toolsToggle.type = 'button'
  toolsToggle.setAttribute('aria-expanded', toolsExpanded ? 'true' : 'false')
  toolsToggle.append(
    element('span', '扩展功能', 'tools-toggle-label'),
    element('span', tabs.map(tab => tab.label).join(' · '), 'tools-toggle-hint'),
    element('span', '▾', 'chevron')
  )
  toolsToggle.addEventListener('click', () => {
    if (expandedTools.has(account.id)) {
      expandedTools.delete(account.id)
    } else {
      expandedTools.add(account.id)
      const pkgState = packagePanelStates.get(account.id)
      if (pkgState) pkgState.view = null
      const hasRedeemable = Array.isArray(account.redeemableTiers) && account.redeemableTiers.length > 0
      const stored = toolTabs.get(account.id)
      const preferred = account.travel === 'arrived'
        ? 'travel'
        : hasRedeemable
          ? 'calendar'
          : stored && tabs.some(item => item.key === stored)
            ? stored
            : account.travel === 'traveling'
              ? 'travel'
              : 'calendar'
      const tab = tabs.some(item => item.key === preferred) ? preferred : tabs[0]?.key
      if (tab) toolTabs.set(account.id, tab)
      if (tab === 'calendar') {
        if (!calendarStates.get(account.id)?.data) void loadCalendar(account, { resetMonth: true })
        const lottery = lotteryStates.get(account.id)
        if (!lottery?.data && !lottery?.loading) void loadLottery(account, { page: 1 })
      } else if (tab === 'travel') {
        if (!travelStates.get(account.id)?.data) void loadTravel(account)
      } else if (tab === 'invite') {
        if (!inviteStates.get(account.id)) void loadInvite(account)
        const records = inviteRecordStates.get(account.id)
        if (!records || (!records.data && !records.loading && !records.error)) void loadInviteRecords(account)
      }
    }
    render()
  })
  card.append(toolsToggle)

  if (toolsExpanded) {
    const activeTab = activeToolTab(account)
    if (activeTab) toolTabs.set(account.id, activeTab)
    const tools = element('div', undefined, 'tools-panel')
    const bar = element('div', undefined, 'tools-bar')
    const tabList = element('div', undefined, 'tools-tabs')
    tabList.setAttribute('role', 'tablist')
    for (const tab of tabs) {
      const tabButton = element('button', tab.label, `tools-tab${tab.key === activeTab ? ' is-active' : ''}`)
      tabButton.type = 'button'
      tabButton.setAttribute('role', 'tab')
      tabButton.setAttribute('aria-selected', tab.key === activeTab ? 'true' : 'false')
      tabButton.addEventListener('click', () => selectToolTab(account, tab.key))
      tabList.append(tabButton)
    }
    bar.append(tabList)
    if (activeTab) {
      const tabLoading = activeTab === 'calendar'
        ? Boolean(calendarStates.get(account.id)?.loading || lotteryStates.get(account.id)?.loading)
        : activeTab === 'travel'
          ? Boolean(travelStates.get(account.id)?.loading || travelStates.get(account.id)?.busy)
          : Boolean(inviteStates.get(account.id)?.status === 'loading' || inviteRecordStates.get(account.id)?.loading)
      const refreshTabBtn = button(tabLoading ? '刷新中…' : '刷新', () => {
        if (activeTab === 'calendar') refreshCalendarTab(account)
        else if (activeTab === 'travel') void loadTravel(account)
        else if (activeTab === 'invite') {
          void loadInvite(account)
          void loadInviteRecords(account)
        }
      }, 'btn small ghost tools-refresh')
      refreshTabBtn.disabled = busy || tabLoading
      bar.append(refreshTabBtn)
    }
    tools.append(bar)

    const content = element('div', undefined, `tools-content${activeTab === 'invite' ? ' is-frameless' : ''}`)
    content.setAttribute('role', 'tabpanel')
    if (activeTab === 'calendar') content.append(calendarBlock(account))
    else if (activeTab === 'travel') content.append(travelBlock(account))
    else if (activeTab === 'invite') content.append(inviteTabBlock(account))
    else content.append(element('div', '暂无可用扩展功能', 'tools-empty'))
    tools.append(content)
    card.append(tools)
  }

  return card
}

function render() {
  accountList.replaceChildren()
  travelCountdowns.length = 0
  const knownIds = new Set(accounts.map(account => account.id))
  for (const id of [...packagePanelStates.keys()]) {
    if (!knownIds.has(id)) packagePanelStates.delete(id)
  }
  for (const id of [...lotteryStates.keys()]) {
    if (!knownIds.has(id)) lotteryStates.delete(id)
  }
  for (const id of [...toolTabs.keys()]) {
    if (!knownIds.has(id)) {
      toolTabs.delete(id)
      calendarStates.delete(id)
      travelStates.delete(id)
      inviteStates.delete(id)
      inviteRecordStates.delete(id)
    }
  }
  for (const id of [...expandedTools]) {
    if (!knownIds.has(id)) expandedTools.delete(id)
  }
  if (editingId && !knownIds.has(editingId)) editingId = null
  if (pending && !knownIds.has(pending.id)) pending = null
  loginButton.disabled = busy || login !== null
  saveButton.disabled = busy
  importInput.disabled = busy
  importLabel.classList.toggle('is-disabled', busy)
  exportButton.disabled = busy || accounts.filter(account => account.saved).length === 0
  refreshButton.disabled = busy
  refreshButton.classList.toggle('is-spinning', busy)
  sortSelect.disabled = busy
  groupSelect.disabled = busy
  searchField.hidden = accounts.length < 3 && !searchQuery
  searchInput.disabled = busy
  sortSelect.value = sortMode
  renderGroupControls()

  const keyword = searchQuery.trim().toLowerCase()
  const filtered = accounts.filter(account => {
    if (groupFilter === '__none__' && account.group) return false
    if (groupFilter !== 'all' && groupFilter !== '__none__' && account.group !== groupFilter) return false
    if (!keyword) return true
    return [account.alias, account.name, account.group, account.note]
      .some(field => typeof field === 'string' && field.toLowerCase().includes(keyword))
  })
  const sorted = sortAccounts(filtered)
  const recommendedId = sortMode === 'expiry'
    ? sorted.find(account => typeof account.earliestExpiresAt === 'number')?.id ?? null
    : null

  if (!sorted.length) {
    listHeader.hidden = true
    const empty = element('div', undefined, 'empty')
    if (accounts.length > 0) {
      empty.append(element('strong', keyword ? '没有匹配的账号' : '当前分组暂无账号'))
      empty.append(element('p', keyword ? '尝试清空关键词或切换分组筛选。' : '切换分组筛选可查看其他账号。'))
      empty.append(button('显示全部', () => {
        groupFilter = 'all'
        searchQuery = ''
        searchInput.value = ''
        savePreference(GROUP_KEY, groupFilter)
        render()
      }))
    } else {
      empty.append(element('strong', '还没有保存的账号'))
      empty.append(element('p', '点击上方「登录账号」直接登录 CodeBuddy 并保存凭证；若已在插件设置中开启 WorkBuddy 桌面端同步，登录和切换时会同时更新两端。或登录 CLI 后点击「保存当前」、导入已有凭证文件。'))
    }
    accountList.append(empty)
    return
  }

  listHeader.hidden = false
  accountCount.textContent = String(sorted.length)
  const pendingCheckin = sorted.filter(account => account.checkin === 'pending').length
  const pendingActivity = sorted.filter(account => account.activity === 'pending').length
  const pendingRewards = sorted.filter(account =>
    account.travel === 'arrived' || (Array.isArray(account.redeemableTiers) && account.redeemableTiers.length > 0)).length
  const expiringSoon = sorted.filter(account => {
    const left = daysLeft(account.earliestExpiresAt)
    return left !== null && left <= 3
  }).length
  listSummary.replaceChildren()
  if (pendingCheckin > 0) listSummary.append(element('span', `待签到 ${pendingCheckin}`, 'summary-pill'))
  if (pendingActivity > 0) listSummary.append(element('span', `待活跃 ${pendingActivity}`, 'summary-pill'))
  if (pendingRewards > 0) listSummary.append(element('span', `待领奖 ${pendingRewards}`, 'summary-pill'))
  if (expiringSoon > 0) listSummary.append(element('span', `临期 ${expiringSoon}`, 'summary-pill is-urgent'))
  listSummary.hidden = listSummary.childElementCount === 0
  const totalCredits = sorted.reduce((sum, account) => {
    const value = Number(account.credits)
    return Number.isFinite(value) ? sum + value : sum
  }, 0)
  accountTotal.textContent = formatNumber(totalCredits)

  if (sortMode === 'group' && groupFilter === 'all') {
    const groups = new Map()
    for (const account of sorted) {
      const key = account.group || '未分组'
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(account)
    }
    for (const [group, items] of groups) {
      const heading = element('div', undefined, 'group-heading')
      heading.append(element('span', group))
      heading.append(element('span', String(items.length), 'count'))
      accountList.append(heading)
      for (const account of items) accountList.append(accountCard(account, recommendedId))
    }
    return
  }

  for (const account of sorted) accountList.append(accountCard(account, recommendedId))
}

function askConfirm(action, id) {
  editingId = null
  pending = { action, id }
  render()
}

async function runAction(action) {
  busy = true
  activeAction = action
  pending = null
  setStatus(ACTION_STATUS[action.action] ?? '正在处理…')
  render()
  try {
    const snapshot = await orca.plugin.request('accounts.action', action, { timeoutMs: 120000 })
    accounts = snapshot.accounts
    setStatus(snapshot.message ?? '账号状态已更新')
  } catch (error) {
    setStatus(`操作失败：${error.message}`)
  } finally {
    busy = false
    activeAction = null
    render()
  }
}

function renderLoginPanel() {
  loginPanel.hidden = login === null
  if (!login) return
  const starting = login.phase === 'starting'
  loginText.textContent = starting
    ? '正在创建 CodeBuddy 登录会话…'
    : login.note ?? '请在浏览器完成 CodeBuddy 登录，完成后会自动获取凭证并保存。'
  loginOpenButton.disabled = starting || !login.authUrl
  loginCopyButton.disabled = starting || !login.authUrl
  loginCancelButton.disabled = false
}

async function tryOpenLoginUrl(attempt, manual = false) {
  if (!attempt?.authUrl || login !== attempt) return
  if (!orca.shell?.openExternal) {
    attempt.note = '当前环境无法自动打开浏览器，请复制登录链接后在浏览器中打开。'
    renderLoginPanel()
    if (manual) setStatus('当前环境无法自动打开浏览器，请复制登录链接')
    return
  }
  try {
    const result = await orca.shell.openExternal(attempt.authUrl)
    if (login !== attempt) return
    if (result?.opened === false) {
      attempt.note = result.reason === 'cancelled'
        ? '已取消打开浏览器，可点击「打开登录页面」重试。'
        : '浏览器未打开，请点击「打开登录页面」或复制链接。'
      renderLoginPanel()
      if (manual) setStatus('浏览器未打开，请重试或复制登录链接')
    } else if (manual) {
      attempt.note = '已重新打开登录页面，请完成登录；完成后会自动保存凭证。'
      renderLoginPanel()
    }
  } catch {
    if (login !== attempt) return
    attempt.note = '打开浏览器失败，请点击「打开登录页面」或复制链接。'
    renderLoginPanel()
    if (manual) setStatus('打开浏览器失败，请重试或复制登录链接')
  }
}

async function pollLogin(attempt) {
  while (login === attempt && attempt.phase === 'waiting') {
    if (Date.now() - attempt.startedAt >= LOGIN_TIMEOUT_MS) {
      login = null
      renderLoginPanel()
      render()
      setStatus('登录超时，请重新点击「登录账号」')
      return
    }
    try {
      const result = await orca.plugin.request('accounts.loginPoll', { state: attempt.state }, {
        timeoutMs: 120000,
        signal: attempt.controller.signal
      })
      if (login !== attempt) return
      if (result.status === 'pending') continue
      accounts = result.snapshot.accounts
      login = null
      renderLoginPanel()
      render()
      setStatus(result.snapshot.message ?? `已登录账号：${result.accountName}`)
      return
    } catch (error) {
      if (login !== attempt || attempt.controller.signal.aborted) return
      login = null
      renderLoginPanel()
      render()
      setStatus(`登录失败：${error.message}`)
      return
    }
  }
}

async function startLogin() {
  if (login) return
  const attempt = {
    id: ++loginAttempt,
    phase: 'starting',
    state: '',
    authUrl: '',
    startedAt: 0,
    controller: new AbortController(),
    note: null
  }
  login = attempt
  setStatus('')
  renderLoginPanel()
  render()
  try {
    const started = await orca.plugin.request('accounts.loginStart', {}, {
      timeoutMs: 30000,
      signal: attempt.controller.signal
    })
    if (login !== attempt) return
    attempt.state = started.state
    attempt.authUrl = started.authUrl
    attempt.phase = 'waiting'
    attempt.startedAt = Date.now()
    renderLoginPanel()
    void tryOpenLoginUrl(attempt)
    void pollLogin(attempt)
  } catch (error) {
    if (login !== attempt) return
    login = null
    renderLoginPanel()
    render()
    setStatus(`登录失败：${error.message}`)
  }
}

function cancelLogin() {
  if (!login) return
  const attempt = login
  login = null
  attempt.controller.abort()
  renderLoginPanel()
  render()
  setStatus('已取消登录')
}

async function saveMeta(id, values) {
  busy = true
  setStatus('正在保存账号信息…')
  let saved = false
  try {
    const snapshot = await orca.plugin.request('accounts.updateMeta', { id, ...values }, { timeoutMs: 120000 })
    accounts = snapshot.accounts
    if (snapshot.message === '账号信息已更新') editingId = null
    setStatus(snapshot.message ?? '账号信息已更新')
    saved = true
  } catch (error) {
    setStatus(`保存失败：${error.message}`)
  } finally {
    busy = false
    if (saved) render()
  }
}

async function loadAccounts() {
  try {
    const snapshot = await orca.plugin.request('accounts.list', {})
    accounts = snapshot.accounts
    render()
  } catch (error) {
    setStatus(`读取账号失败：${error.message}`)
  }
}

statusClose.addEventListener('click', () => setStatus(''))
loginButton.addEventListener('click', () => void startLogin())
loginOpenButton.addEventListener('click', () => {
  if (login) void tryOpenLoginUrl(login, true)
})
loginCopyButton.addEventListener('click', async () => {
  if (!login?.authUrl) return
  const ok = await copyText(login.authUrl)
  setStatus(ok ? '登录链接已复制' : '复制失败，请手动复制')
})
loginCancelButton.addEventListener('click', cancelLogin)
saveButton.addEventListener('click', () => runAction({ action: 'save' }))
refreshButton.addEventListener('click', () => runAction({ action: 'refresh' }))
sortSelect.addEventListener('change', () => {
  sortMode = sortSelect.value
  savePreference(SORT_KEY, sortMode)
  render()
})
groupSelect.addEventListener('change', () => {
  groupFilter = groupSelect.value
  savePreference(GROUP_KEY, groupFilter)
  render()
})
searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value
  render()
})

exportButton.addEventListener('click', async () => {
  busy = true
  render()
  setStatus('正在准备全部账号的凭证…')
  try {
    const backup = await orca.plugin.request('accounts.exportAll', {})
    const result = await orca.files?.saveAs({ suggestedName: backup.fileName, mimeType: 'application/json', data: backup.data })
    setStatus(result?.status === 'saved' ? '全部账号凭证已导出' : '已取消导出')
  } catch (error) {
    setStatus(`导出失败：${error.message}`)
  } finally {
    busy = false
    render()
  }
})

importInput.addEventListener('change', async () => {
  const files = [...(importInput.files ?? [])]
  if (!files.length) return
  busy = true
  setStatus('正在导入凭证文件…')
  render()
  let imported = 0
  const errors = []
  for (const file of files) {
    try {
      if (file.size > 1024 * 1024) throw new Error('文件超过 1 MiB')
      const snapshot = await orca.plugin.request('accounts.importFile', { data: await file.text() }, { timeoutMs: 120000 })
      accounts = snapshot.accounts
      imported++
    } catch (error) {
      errors.push(`${file.name}：${error.message}`)
    }
  }
  busy = false
  render()
  importInput.value = ''
  setStatus(errors.length ? `成功导入 ${imported} 个文件；${errors.join('；')}` : `已导入 ${imported} 个凭证文件`)
})

orca.plugin.on('accounts.changed', snapshot => {
  const changed = JSON.stringify(snapshot.accounts) !== JSON.stringify(accounts)
  accounts = snapshot.accounts
  if (!editingId && changed) render()
  for (const [id, tab] of [...toolTabs]) {
    const account = accounts.find(entry => entry.id === id)
    if (!account) continue
    if (tab === 'calendar') {
      const state = calendarStates.get(id)
      if (!state?.data || state.loading || state.redeemBusy) continue
      const uiAvailable = (state.data.redemption?.tiers ?? [])
        .filter(tier => tier.status === 'available')
        .map(tier => tier.tier)
        .join(',')
      const serverAvailable = (account.redeemableTiers ?? []).join(',')
      if (uiAvailable !== serverAvailable) {
        void loadCalendar(account, { keepNote: true })
        void loadLottery(account, { page: 1, keepNote: true })
      }
      continue
    }
    if (tab !== 'travel') continue
    const state = travelStates.get(id)
    if (!state?.data || state.loading) continue
    const status = state.data.status
    const stale = (account.travel === 'done' && status.state !== 'idle')
      || (account.travel === 'arrived' && status.state !== 'arrived')
      || (account.travel === 'traveling' && status.state !== 'traveling')
    if (stale) void loadTravel(account)
  }
})

setInterval(() => {
  if (!travelCountdowns.length) return
  const now = Date.now()
  for (const item of [...travelCountdowns]) {
    if (!item.node.isConnected) continue
    if (now >= item.arriveAt + 10000) {
      if (item.state.arrivalCheckAt && now - item.state.arrivalCheckAt < 60000) continue
      item.state.arrivalCheckAt = now
      const account = accounts.find(entry => entry.id === item.accountId)
      if (account) void loadTravel(account)
    } else {
      item.node.textContent = travelCountdownText(item.arriveAt)
    }
  }
}, 15000)

void loadAccounts()
