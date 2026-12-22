const status = document.querySelector('#status')
const accountList = document.querySelector('#accounts')
const importInput = document.querySelector('#import-files')
const saveButton = document.querySelector('#save-current')
const exportButton = document.querySelector('#export-all')
const refreshButton = document.querySelector('#refresh')
let accounts = []
let busy = false
let pending = null

function setStatus(message) {
  document.querySelector('#status').textContent = message
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

function button(label, action, className = 'secondary') {
  const node = element('button', label, className)
  node.type = 'button'
  node.disabled = busy
  node.addEventListener('click', action)
  return node
}

function checkinLabel(account) {
  return { checked: '已签到', pending: '未签到', inactive: '无活动', unknown: '待查询' }[account.checkin]
}

function render() {
  accountList.replaceChildren()
  saveButton.disabled = busy
  exportButton.disabled = busy || accounts.filter(account => account.saved).length === 0
  refreshButton.disabled = busy
  const sorted = [...accounts].sort((left, right) => Number(right.current) - Number(left.current))
  if (!sorted.length) {
    accountList.append(element('div', '暂无账号。登录 CodeBuddy CLI 后保存当前账号，或导入账号备份文件。', 'empty'))
    return
  }
  for (const account of sorted) {
    const card = element('article', undefined, 'account')
    const heading = element('div', undefined, 'account-heading')
    heading.append(element('span', account.name, 'account-name'))
    if (account.current) heading.append(element('span', '当前 CLI', 'badge'))
    card.append(heading)
    card.append(element('div', account.id.split(':').pop()?.slice(0, 8) ?? account.id, 'account-id'))
    const summary = element('div', undefined, 'account-summary')
    summary.append(element('span', `${account.balance ?? '—'} 积分`, 'balance'))
    summary.append(element('span', checkinLabel(account), `badge ${account.checkin}`))
    card.append(summary)
    card.append(element('div', `访问凭证有效期 ${account.expiresAt ? new Date(account.expiresAt).toLocaleString('zh-CN', { hour12: false }) : '未知'}`, 'expiry'))
    if (account.saved) card.append(element('div', `续期凭证有效期 ${account.refreshExpiresAt ? new Date(account.refreshExpiresAt).toLocaleString('zh-CN', { hour12: false }) : '未知'}`, 'expiry'))
    if (account.error) card.append(element('div', account.error, 'error'))
    const actions = element('div', undefined, 'account-actions')
    if (account.checkin !== 'checked' && account.checkin !== 'inactive') actions.append(button('签到', () => runAction({ action: 'checkin', id: account.id })))
    if (account.canRenew) actions.append(button('续期', () => runAction({ action: 'renew', id: account.id })))
    if (account.saved && !account.current) actions.append(button('切换', () => askConfirm('switch', account.id), ''))
    if (account.saved) actions.append(button('移除', () => askConfirm('remove', account.id)))
    card.append(actions)
    if (pending?.id === account.id) {
      const confirmation = element('div', undefined, 'confirmation')
      const verb = pending.action === 'switch' ? '切换' : '移除'
      confirmation.append(element('p', pending.action === 'switch' ? '请先退出正在运行的 CodeBuddy CLI 会话，再确认切换。' : '移除后将停止管理这个账号的签到和凭证续期。'))
      confirmation.append(button(`确认${verb}`, () => runAction(pending), ''))
      confirmation.append(button('取消', () => { pending = null; render() }))
      card.append(confirmation)
    }
    accountList.append(card)
  }
}

function askConfirm(action, id) {
  pending = { action, id }
  render()
}

async function runAction(action) {
  busy = true
  pending = null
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
  accounts = snapshot.accounts
  render()
})

void loadAccounts()
