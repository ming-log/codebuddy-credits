const status = document.querySelector('#status')
const accountList = document.querySelector('#accounts')
const listHeader = document.querySelector('#list-header')
const accountCount = document.querySelector('#account-count')
const accountTotal = document.querySelector('#account-total')
const importInput = document.querySelector('#import-files')
const saveButton = document.querySelector('#save-current')
const exportButton = document.querySelector('#export-all')
const refreshButton = document.querySelector('#refresh')
const sortSelect = document.querySelector('#sort-by')
const groupSelect = document.querySelector('#filter-group')
const groupOptions = document.querySelector('#group-options')

const SORT_KEY = 'codebuddy-credits.sort'
const GROUP_KEY = 'codebuddy-credits.group'
const SORT_MODES = ['expiry', 'current', 'balance', 'streak', 'group']
const ACTION_STATUS = {
  refresh: '正在刷新账号与套餐明细…',
  save: '正在保存当前账号…',
  switch: '正在切换账号…',
  remove: '正在移除账号…',
  checkin: '正在签到…',
  renew: '正在续期凭证…'
}
let accounts = []
let busy = false
let pending = null
let editingId = null
const openPackages = new Set()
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

function setStatus(message) {
  const text = message ?? ''
  status.textContent = text
  status.hidden = !text
  status.classList.toggle('is-error', /失败|错误|无效|不存在/.test(text))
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
  return new Date(ms).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function formatDateTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '未知'
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

function daysLeft(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  return Math.ceil((ms - Date.now()) / 86400000)
}

function packageKindLabel(kind) {
  return { paid: '付费', trial: '体验', free: '赠送' }[kind] || '套餐'
}

function expiryBadge(expiresAt) {
  const days = daysLeft(expiresAt)
  if (days === null) return null
  const label = days <= 0 ? '已到期' : days === 1 ? '明天到期' : `${days} 天后到期`
  const tone = days <= 3 ? 'urgent' : days <= 7 ? 'soon' : 'normal'
  const badge = element('span', label, `badge package-expiry ${tone}`)
  badge.title = `最早套餐到期：${formatDate(expiresAt)}`
  return badge
}

function packageDetails(account) {
  const packages = account.packages ?? []
  if (!packages.length) return null
  const details = element('details', undefined, 'packages')
  details.open = openPackages.has(account.id)
  details.addEventListener('toggle', () => {
    if (details.open) openPackages.add(account.id)
    else openPackages.delete(account.id)
  })
  const summary = element('summary')
  const main = element('div', undefined, 'package-summary-main')
  main.append(element('span', '积分套餐'))
  main.append(element('span', String(packages.length), 'count'))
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
  side.append(element('span', '▾', 'chevron'))
  summary.append(main, side)
  details.append(summary)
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
  details.append(list)
  return details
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

function confirmationBlock(action) {
  const box = element('div', undefined, 'confirmation')
  box.append(element('p', action.action === 'switch'
    ? '请先退出正在运行的 CodeBuddy CLI 会话，再确认切换。'
    : '移除后将停止管理这个账号的签到和凭证续期。'))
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
  const shortId = account.id.split(':').pop()?.slice(0, 8) ?? account.id
  const originalName = account.alias && account.name && account.alias !== account.name ? `${account.name} · ` : ''
  identity.append(element('div', `${originalName}${shortId}`, 'subline'))
  head.append(identity)
  if (recommendedId === account.id) head.append(element('span', '建议优先', 'badge recommended card-recommended'))
  card.append(head)

  const metrics = element('div', undefined, 'metrics')
  const balanceWrap = element('div', undefined, 'balance-wrap')
  balanceWrap.append(element('span', account.balance ?? '—', 'balance'))
  balanceWrap.append(element('span', '积分', 'balance-unit'))
  metrics.append(balanceWrap)
  const statuses = element('div', undefined, 'statuses')
  statuses.append(element('span', checkinLabel(account), `badge checkin ${account.checkin}`))
  if (typeof account.streakDays === 'number') {
    statuses.append(element('span', `连签 ${account.streakDays} 天`, 'badge streak'))
  }
  const packageExpiry = expiryBadge(account.earliestExpiresAt)
  if (packageExpiry) statuses.append(packageExpiry)
  metrics.append(statuses)
  card.append(metrics)

  if (account.note) card.append(element('div', `备注：${account.note}`, 'note'))
  const packages = packageDetails(account)
  if (packages) card.append(packages)

  const accessDate = account.expiresAt ? formatDate(account.expiresAt) : '未知'
  const refreshDate = account.saved && account.refreshExpiresAt ? ` · 续期至 ${formatDate(account.refreshExpiresAt)}` : ''
  const credential = element('div', `凭证到期 ${accessDate}${refreshDate}`, 'credential-line')
  credential.title = [
    account.expiresAt ? `访问凭证：${formatDateTime(account.expiresAt)}` : '访问凭证有效期未知',
    account.saved && account.refreshExpiresAt ? `续期凭证：${formatDateTime(account.refreshExpiresAt)}` : ''
  ].filter(Boolean).join('\n')
  card.append(credential)
  if (account.error) card.append(element('div', account.error, 'error'))

  const actions = element('div', undefined, 'account-actions')
  const primaryActions = element('div', undefined, 'action-group')
  if (account.checkin !== 'checked' && account.checkin !== 'inactive') {
    primaryActions.append(button('签到', () => runAction({ action: 'checkin', id: account.id })))
  }
  if (account.canRenew) {
    primaryActions.append(button('续期', () => runAction({ action: 'renew', id: account.id })))
  }
  if (account.saved && !account.current) {
    primaryActions.append(button('切换', () => askConfirm('switch', account.id), 'btn small primary'))
  }
  const secondaryActions = element('div', undefined, 'action-group')
  if (/^www\.codebuddy\.cn:.+/.test(account.id)) {
    secondaryActions.append(button('编辑', () => {
      pending = null
      editingId = account.id
      render()
    }, 'btn small ghost'))
  }
  if (account.saved) {
    secondaryActions.append(button('移除', () => askConfirm('remove', account.id), 'btn small ghost danger'))
  }
  actions.append(primaryActions, secondaryActions)
  card.append(actions)

  if (editingId === account.id) card.append(accountEditor(account))
  if (pending?.id === account.id) card.append(confirmationBlock(pending))
  return card
}

function render() {
  accountList.replaceChildren()
  saveButton.disabled = busy
  exportButton.disabled = busy || accounts.filter(account => account.saved).length === 0
  refreshButton.disabled = busy
  refreshButton.classList.toggle('is-spinning', busy)
  sortSelect.disabled = busy
  groupSelect.disabled = busy
  sortSelect.value = sortMode
  renderGroupControls()

  const filtered = accounts.filter(account => {
    if (groupFilter === 'all') return true
    if (groupFilter === '__none__') return !account.group
    return account.group === groupFilter
  })
  const sorted = sortAccounts(filtered)
  const recommendedId = sortMode === 'expiry'
    ? sorted.find(account => typeof account.earliestExpiresAt === 'number')?.id ?? null
    : null

  if (!sorted.length) {
    listHeader.hidden = true
    const empty = element('div', undefined, 'empty')
    if (accounts.length > 0) {
      empty.append(element('strong', '当前分组暂无账号'))
      empty.append(element('p', '切换分组筛选可查看其他账号。'))
      empty.append(button('显示全部', () => {
        groupFilter = 'all'
        savePreference(GROUP_KEY, groupFilter)
        render()
      }))
    } else {
      empty.append(element('strong', '还没有保存的账号'))
      empty.append(element('p', '登录 CodeBuddy CLI 后点击上方「保存当前」，或导入已有凭证文件。'))
    }
    accountList.append(empty)
    return
  }

  listHeader.hidden = false
  accountCount.textContent = String(sorted.length)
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
    render()
  }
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
})

void loadAccounts()
