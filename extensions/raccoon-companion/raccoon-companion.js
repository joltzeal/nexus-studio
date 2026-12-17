// Raccoon Companion UI — Full Read/Write ShardX Workbench & Side Panel
// Communicates exclusively with Raccoon Rust Host via out-of-band CDP binding
// (`__raccoonCompanionSend` / `__raccoonCompanionResolve` / `__raccoonCompanionReceive`)
// and caches latest state in in-memory `chrome.storage.session`.

const params = new URLSearchParams(window.location.search)
const VIEW_MODE = params.get('mode') === 'sidepanel' ? 'sidepanel' : 'page'
const INITIAL_SECTION =
  params.get('section') === 'who' || params.get('section') === 'payment'
    ? params.get('section')
    : null

const SVG_NS = 'http://www.w3.org/2000/svg'

const ICONS = {
  copy: [
    'M9 9.5A1.5 1.5 0 0 1 10.5 8h7A1.5 1.5 0 0 1 19 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 9 17.5v-8Z',
    'M6.5 15H6a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 6 4h7a1.5 1.5 0 0 1 1.5 1.5v.5',
  ],
  eye: [
    'M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z',
    'M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  ],
  refresh: ['M20 11a8 8 0 1 0 2 5.3', 'M20 4v7h-7'],
  expand: [
    'M14 4h6v6',
    'M20 4l-7 7',
    'M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4',
  ],
  sunMoon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
  proxy: [
    'M5 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
    'M19 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
    'M5 9v2a2 2 0 0 0 2 2h10a2 2 0 0 1 2 2v0',
  ],
  plugin: ['M12 3l7 4v10l-7 4-7-4V7l7-4Z'],
  who: [
    'M12 3a9 9 0 1 0 9 9',
    'M12 7a5 5 0 1 0 5 5',
    'M12 11a1 1 0 1 0 1 1',
    'M17 3l4 4',
    'M21 3l-4 4',
  ],
  payment: [
    'M3 7.5A2.5 2.5 0 0 1 5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9Z',
    'M3 10h18',
    'M7 15h4',
  ],
}

const pendingRpc = new Map()
let rpcSeq = 0
let nativePort = null

const state = {
  connected: false,
  loading: true,
  busy: false,
  themeOverride: null,
  snapshot: null,
  activeTab: INITIAL_SECTION || 'overview',
  pageSection: INITIAL_SECTION || 'workbench',
  editingProfile: false,
  profileDraft: {
    name: '',
    note: '',
    proxyChoice: 'direct',
    manualProxy: '',
  },
  // Keyed by pluginId -> { sessionId, view, busy, error, drafts: Record<string, string>, revealed: Set<string> }
  pluginPanels: new Map(),
  revealedSecrets: new Set(),
  nowSec: Math.floor(Date.now() / 1000),
}

// Persistent mounts for built-in Who-Are-You & Payment Verification tools
let whoRuntime = null
let paymentRuntime = null

function openBuiltinTool(section) {
  if (VIEW_MODE === 'sidepanel') {
    state.activeTab = section
  } else {
    state.pageSection = section
  }
  render()
}

function ensureWhoMount() {
  const api = globalThis.__raccoonWho
  if (!api) {
    const fallback = el('div', 'rc-empty')
    fallback.appendChild(el('h2', 'rc-empty-title', '环境与指纹检测模块未加载'))
    return fallback
  }
  if (!whoRuntime) {
    const mountEl = el('div', 'rc-tool-mount')
    const controller = api.createWhoController({
      rpc: sendBridgeRpc,
      getSnapshot: () => state.snapshot,
    })
    const panel = api.mountWhoPanel(mountEl, controller, {
      mode: VIEW_MODE,
      onCopy: copyText,
      onToast: showToast,
      modalRoot: document.getElementById('modal-root'),
    })
    whoRuntime = { mountEl, controller, panel }
    void controller.run()
  }
  return whoRuntime.mountEl
}

function ensurePaymentMount() {
  const api = globalThis.__raccoonPayment
  if (!api) {
    const fallback = el('div', 'rc-empty')
    fallback.appendChild(el('h2', 'rc-empty-title', '支付连通性验证模块未加载'))
    return fallback
  }
  if (!paymentRuntime) {
    const mountEl = el('div', 'rc-tool-mount')
    const controller = api.createPaymentController({
      rpc: sendBridgeRpc,
      getSnapshot: () => state.snapshot,
    })
    const panel = api.mountPaymentPanel(mountEl, controller, {
      mode: VIEW_MODE,
      onCopy: copyText,
    })
    paymentRuntime = { mountEl, controller, panel }
  }
  return paymentRuntime.mountEl
}

function hasLiveTransport() {
  return Boolean(nativePort || typeof globalThis.__raccoonCompanionSend === 'function')
}

function connectNativeTransport() {
  if (nativePort) return nativePort
  if (!chrome?.runtime?.connectNative) return null
  try {
    const port = chrome.runtime.connectNative('com.raccoon.companion')
    nativePort = port
    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return
      if (msg.kind === 'rpc-response' && msg.requestId) {
        globalThis.__raccoonCompanionResolve(msg.requestId, msg)
      } else if (msg.kind === 'snapshot' && msg.snapshot) {
        applySnapshot(msg.snapshot, true)
      }
    })
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      if (nativePort === port) {
        nativePort = null
      }
      for (const [, entry] of pendingRpc) {
        clearTimeout(entry.timer)
        entry.reject(new Error('与 Raccoon 主程序的本地连接已断开'))
      }
      pendingRpc.clear()
      if (typeof globalThis.__raccoonCompanionSend !== 'function') {
        state.connected = false
        render()
      }
    })
    return port
  } catch {
    nativePort = null
    return null
  }
}

function resolveRpcTimeoutMs(method, payload) {
  if (method === 'companion.payment.verify') {
    return payload?.mode === 'live' ? 95_000 : 65_000
  }
  if (
    method === 'companion.who.networkProbe' ||
    method === 'companion.who.trackerProbe'
  ) {
    return 25_000
  }
  return 25_000
}

function sendBridgeRpc(method, payload = {}) {
  return new Promise((resolve, reject) => {
    const port = connectNativeTransport()
    const sendFn = globalThis.__raccoonCompanionSend
    if (!port && typeof sendFn !== 'function') {
      reject(new Error('Raccoon 主程序通道尚未就绪'))
      return
    }
    const requestId = `req_${++rpcSeq}_${Date.now()}`
    const timeoutMs = resolveRpcTimeoutMs(method, payload)
    const timer = setTimeout(() => {
      pendingRpc.delete(requestId)
      reject(
        new Error(
          method === 'companion.payment.verify'
            ? '支付验证响应超时：请检查当前代理是否可用，或刷新窗口助手后重试'
            : '请求响应超时，请检查 Raccoon 主程序状态',
        ),
      )
    }, timeoutMs)
    pendingRpc.set(requestId, { resolve, reject, timer })
    try {
      if (port) {
        port.postMessage({ requestId, method, params: payload })
      } else {
        sendFn(JSON.stringify({ requestId, method, params: payload }))
      }
    } catch (error) {
      clearTimeout(timer)
      pendingRpc.delete(requestId)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

globalThis.__raccoonCompanionResolve = (requestId, outcome) => {
  const entry = pendingRpc.get(requestId)
  if (!entry) return
  clearTimeout(entry.timer)
  pendingRpc.delete(requestId)
  if (outcome && outcome.ok) {
    entry.resolve(outcome.result)
  } else {
    entry.reject(new Error(outcome?.error || '操作执行失败'))
  }
}

globalThis.__raccoonCompanionReceive = (envelope) => {
  if (!envelope || typeof envelope !== 'object') return
  if (envelope.kind === 'snapshot' && envelope.snapshot) {
    applySnapshot(envelope.snapshot, true)
  }
}

function showToast(message, isError = false) {
  const root = document.getElementById('toast-root')
  if (!root) return
  const item = document.createElement('div')
  item.className = isError ? 'rc-toast rc-toast-error' : 'rc-toast'
  item.textContent = message
  root.appendChild(item)
  setTimeout(() => {
    item.remove()
  }, 2400)
}

function askConfirm({
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
}) {
  return new Promise((resolve) => {
    const modalRoot = document.getElementById('modal-root')
    if (!modalRoot) {
      resolve(false)
      return
    }
    modalRoot.textContent = ''
    const backdrop = el('div', 'rc-modal-backdrop')
    const dialog = el('div', 'rc-modal')
    dialog.setAttribute('role', 'alertdialog')
    dialog.setAttribute('aria-modal', 'true')
    const h3 = el('h3', 'rc-modal-title', title)
    const body = el('p', 'rc-modal-body', message)
    const footer = el('div', 'rc-modal-footer')

    const cancelBtn = el('button', 'rc-btn rc-btn-stroke', cancelLabel)
    cancelBtn.type = 'button'
    const confirmBtn = el(
      'button',
      danger ? 'rc-btn rc-btn-danger' : 'rc-btn rc-btn-primary',
      confirmLabel,
    )
    confirmBtn.type = 'button'

    const finish = (accepted) => {
      modalRoot.textContent = ''
      resolve(accepted)
    }
    cancelBtn.addEventListener('click', () => finish(false))
    confirmBtn.addEventListener('click', () => finish(true))
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(false)
    })

    footer.append(cancelBtn, confirmBtn)
    dialog.append(h3, body, footer)
    backdrop.appendChild(dialog)
    modalRoot.appendChild(backdrop)
    confirmBtn.focus()
  })
}

async function copyText(text, label = '内容') {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    showToast(`已复制${label}`)
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
    showToast(`已复制${label}`)
  }
}

function resolveEffectiveTheme() {
  const pref = state.themeOverride || state.snapshot?.theme || 'system'
  if (pref === 'dark' || pref === 'light') return pref
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function syncDocumentTheme() {
  document.documentElement.setAttribute('data-theme', resolveEffectiveTheme())
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  syncDocumentTheme()
})

function syncDraftFromSnapshot(snapshot) {
  if (!snapshot?.profile || state.editingProfile) return
  state.profileDraft = {
    name: snapshot.profile.name || '',
    note: snapshot.profile.note || '',
    proxyChoice: snapshot.profile.savedProxyChoice || 'direct',
    manualProxy: snapshot.profile.savedManualProxy || '',
  }
}

function applySnapshot(snapshot, liveConnected) {
  state.snapshot = snapshot
  state.connected = Boolean(liveConnected && hasLiveTransport())
  state.loading = false
  syncDraftFromSnapshot(snapshot)
  syncDocumentTheme()
  if (chrome?.storage?.session && liveConnected) {
    chrome.storage.session
      .set({ raccoonSnapshot: snapshot, raccoonSyncedAt: Date.now() })
      .catch(() => {})
  }
  ensurePluginPanelsOpen()
  paymentRuntime?.panel?.rerender?.()
  render()
}

function interactivePlugins() {
  return (state.snapshot?.plugins || []).filter(
    (plugin) => plugin.hasProfilePanel && plugin.enabled && plugin.state === 'running',
  )
}

function ensurePluginPanelsOpen() {
  if (!state.connected || !state.snapshot) return
  const targets =
    VIEW_MODE === 'page'
      ? interactivePlugins()
      : interactivePlugins().filter((item) => item.id === state.activeTab)

  for (const plugin of targets) {
    const existing = state.pluginPanels.get(plugin.id)
    if (existing && (existing.view || existing.busy)) continue
    void openPluginPanel(plugin)
  }
}

async function openPluginPanel(plugin) {
  if (!plugin?.viewId || !state.connected) return
  const prev = state.pluginPanels.get(plugin.id)
  state.pluginPanels.set(plugin.id, {
    sessionId: prev?.sessionId || null,
    view: prev?.view || null,
    busy: true,
    error: null,
    drafts: prev?.drafts || {},
  })
  render()
  try {
    const res = await sendBridgeRpc('companion.pluginUi.open', {
      pluginId: plugin.id,
      viewId: plugin.viewId,
    })
    const drafts = extractInitialDrafts(res.view)
    state.pluginPanels.set(plugin.id, {
      sessionId: res.sessionId,
      view: res.view,
      busy: false,
      error: null,
      drafts,
    })
    scheduleTasksForPlugin(plugin, res.view)
  } catch (error) {
    state.pluginPanels.set(plugin.id, {
      sessionId: null,
      view: null,
      busy: false,
      error: error instanceof Error ? error.message : String(error),
      drafts: {},
    })
  }
  render()
}

function extractInitialDrafts(view) {
  const drafts = {}
  if (!view?.sections) return drafts
  for (const section of view.sections) {
    for (const field of section.fields || []) {
      drafts[field.id] = field.value ?? ''
    }
  }
  return drafts
}

async function dispatchPluginAction(plugin, action) {
  const panel = state.pluginPanels.get(plugin.id)
  if (!panel || panel.busy || !panel.sessionId || !panel.view) return
  if (action.disabled) return

  if (action.submit) {
    for (const section of panel.view.sections || []) {
      for (const field of section.fields || []) {
        if (field.required && !(panel.drafts[field.id] || '').trim()) {
          showToast(`请填写必填项：${field.label}`, true)
          return
        }
      }
    }
  }

  const confirmation = panel.view.confirmation
  if (confirmation && confirmation.confirmActionId === action.id) {
    const ok = await askConfirm({
      title: confirmation.title,
      message: confirmation.message,
      confirmLabel: confirmation.confirmLabel || '确认',
      danger: action.tone === 'danger',
    })
    if (!ok) return
  }

  panel.busy = true
  panel.error = null
  render()

  try {
    const res = await sendBridgeRpc('companion.pluginUi.dispatch', {
      pluginId: plugin.id,
      viewId: plugin.viewId,
      sessionId: panel.sessionId,
      revision: panel.view.revision,
      actionId: action.id,
      values: action.submit ? panel.drafts : {},
    })
    panel.sessionId = res.sessionId
    panel.view = res.view
    panel.drafts = extractInitialDrafts(res.view)
    panel.busy = false
    if (res.view?.saved) {
      showToast('已保存更改')
    }
    scheduleTasksForPlugin(plugin, res.view)
    // Refresh top-level status badges in background
    void refreshSnapshotQuiet()
  } catch (error) {
    panel.busy = false
    panel.error = error instanceof Error ? error.message : String(error)
    showToast(panel.error, true)
  }
  render()
}

const activeTaskTimers = new Map()

function scheduleTasksForPlugin(plugin, view) {
  const prefix = `${plugin.id}:`
  for (const [key, timer] of activeTaskTimers.entries()) {
    if (key.startsWith(prefix)) {
      clearInterval(timer)
      activeTaskTimers.delete(key)
    }
  }
  if (!view?.tasks?.length || !plugin.identity) return
  for (const task of view.tasks) {
    const key = `${plugin.id}:${task.id}`
    const interval = Math.max(1500, Math.min(30_000, task.pollIntervalMs || 5000))
    const timer = setInterval(async () => {
      if (Date.now() >= task.deadlineAt) {
        clearInterval(timer)
        activeTaskTimers.delete(key)
        return
      }
      try {
        const result = await sendBridgeRpc('companion.pluginUi.task', {
          pluginId: plugin.id,
          viewId: plugin.viewId,
          identity: plugin.identity,
          taskId: task.id,
          operation: 'poll',
        })
        if (result?.notices?.length) {
          const panel = state.pluginPanels.get(plugin.id)
          if (panel?.view) {
            panel.view.notices = [...result.notices, ...(panel.view.notices || [])].slice(
              0,
              6,
            )
            render()
          }
        }
        if (result?.state === 'done') {
          clearInterval(timer)
          activeTaskTimers.delete(key)
          void openPluginPanel(plugin)
        }
      } catch {
        clearInterval(timer)
        activeTaskTimers.delete(key)
      }
    }, interval)
    activeTaskTimers.set(key, timer)
  }
}

async function refreshAll() {
  connectNativeTransport()
  if (!hasLiveTransport()) {
    state.connected = false
    render()
    showToast('当前未连接 Raccoon 主程序', true)
    return
  }
  state.busy = true
  render()
  try {
    const snap = await sendBridgeRpc('companion.refresh')
    state.pluginPanels.clear()
    applySnapshot(snap, true)
    showToast('已同步最新窗口与插件数据')
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), true)
  } finally {
    state.busy = false
    render()
  }
}

async function refreshSnapshotQuiet() {
  if (!hasLiveTransport()) return
  try {
    const snap = await sendBridgeRpc('companion.refresh')
    state.snapshot = snap
    syncDraftFromSnapshot(snap)
    render()
  } catch {
    // Ignore background status refresh error.
  }
}

async function saveProfileChanges() {
  if (!state.connected || state.busy) return
  const name = state.profileDraft.name.trim()
  if (!name) {
    showToast('Profile 名称不能为空', true)
    return
  }
  if (
    state.profileDraft.proxyChoice === 'manual' &&
    !state.profileDraft.manualProxy.trim()
  ) {
    showToast('请填写手动代理地址（例如 socks5://127.0.0.1:1080）', true)
    return
  }
  state.busy = true
  render()
  try {
    const snap = await sendBridgeRpc('companion.profile.save', {
      name,
      note: state.profileDraft.note,
      proxyChoice: state.profileDraft.proxyChoice,
      manualProxy: state.profileDraft.manualProxy.trim(),
    })
    state.editingProfile = false
    applySnapshot(snap, true)
    showToast('已保存 Profile 资料与代理配置')
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), true)
  } finally {
    state.busy = false
    render()
  }
}

async function triggerChangeIp() {
  if (!state.connected || state.busy) return
  state.busy = true
  render()
  try {
    const res = await sendBridgeRpc('companion.profile.changeIp')
    if (res?.snapshot) {
      applySnapshot(res.snapshot, true)
    }
    const detail = res?.ip
      ? `出口 IP：${res.ip}${res.country ? ` (${res.country})` : ''}`
      : '换 IP 请求已完成'
    showToast(detail)
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), true)
  } finally {
    state.busy = false
    render()
  }
}

// ============ DOM Helpers ============

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function svgIcon(paths, size = 14, viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', d)
    svg.appendChild(path)
  }
  return svg
}

function svgFilledIcon(paths, size = 14, viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.65')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', d)
    svg.appendChild(path)
  }
  return svg
}

function colorDotSvg(hexColor) {
  const validHex = /^#[0-9a-fA-F]{6}$/.test(hexColor || '') ? hexColor : '#535efd'
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 10 10')
  svg.setAttribute('width', '9')
  svg.setAttribute('height', '9')
  svg.setAttribute('aria-hidden', 'true')
  const circle = document.createElementNS(SVG_NS, 'circle')
  circle.setAttribute('cx', '5')
  circle.setAttribute('cy', '5')
  circle.setAttribute('r', '4.5')
  circle.setAttribute('fill', validHex)
  svg.appendChild(circle)
  return svg
}

function looksLikeSecretLabel(label) {
  return (
    /密码|密钥|token|cookie|secret/i.test(label || '') &&
    !/验证码|2fa|otp|安全码|cvv/i.test(label || '')
  )
}

function extractOtpCopyCode(value) {
  const match = String(value || '').match(/\b(\d{6})\b/)
  return match ? match[1] : value
}

// ============ Rendering Components ============

function renderConnectionBadge() {
  const badge = el(
    'span',
    state.connected ? 'rc-badge rc-badge-success' : 'rc-badge rc-badge-warning',
  )
  const dot = el(
    'span',
    state.connected ? 'rc-dot rc-dot-success' : 'rc-dot rc-dot-warning',
  )
  badge.append(dot, document.createTextNode(state.connected ? '已同步' : '离线快照'))
  return badge
}

function renderPropertyRow(propKey, property) {
  const row = el('div', 'rc-prop-row')
  const labelEl = el('span', 'rc-prop-label', property.label)
  const rawValue = property.value ?? ''
  const isEmpty = rawValue === '' || rawValue === '—'

  const isSecret = !isEmpty && looksLikeSecretLabel(property.label)
  const isRevealed = state.revealedSecrets.has(propKey)
  const isOtp =
    /\b\d{6}\b.*(?:\d+s|秒)/i.test(rawValue) || /2fa|动态码|otp/i.test(property.label)
  const copyPayload = isOtp ? extractOtpCopyCode(rawValue) : rawValue

  const valWrap = el(
    'div',
    property.copyable && !isEmpty
      ? 'rc-prop-val-wrap rc-prop-val-copyable'
      : 'rc-prop-val-wrap',
  )

  const valText = el(
    'span',
    isEmpty
      ? 'rc-prop-val-text rc-prop-val-empty'
      : isOtp || /卡号|安全码|cvv|有效期|ip|端口|id/i.test(property.label)
        ? 'rc-prop-val-text mono'
        : 'rc-prop-val-text',
    isEmpty ? '—' : isSecret && !isRevealed ? '••••••••••' : rawValue,
  )
  valWrap.appendChild(valText)

  const tools = el('span', 'rc-prop-tools')
  if (isSecret) {
    const eyeBtn = el('button', 'rc-icon-btn')
    eyeBtn.type = 'button'
    eyeBtn.setAttribute('aria-label', isRevealed ? '隐藏敏感内容' : '显示敏感内容')
    eyeBtn.appendChild(svgIcon(ICONS.eye, 13))
    eyeBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      if (state.revealedSecrets.has(propKey)) state.revealedSecrets.delete(propKey)
      else state.revealedSecrets.add(propKey)
      render()
    })
    tools.appendChild(eyeBtn)
  }

  if (property.copyable && !isEmpty) {
    const copyBtn = el('button', 'rc-icon-btn')
    copyBtn.type = 'button'
    copyBtn.setAttribute('aria-label', `复制${property.label}`)
    copyBtn.appendChild(svgIcon(ICONS.copy, 13))
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      void copyText(copyPayload, property.label)
    })
    tools.appendChild(copyBtn)
    valWrap.addEventListener('click', () => {
      void copyText(copyPayload, property.label)
    })
  }

  if (tools.childNodes.length > 0) {
    valWrap.appendChild(tools)
  }
  row.append(labelEl, valWrap)
  return row
}

function renderOverviewAndProxyContent() {
  const snap = state.snapshot
  const profile = snap?.profile
  const frag = document.createDocumentFragment()
  if (!profile) return frag

  // Section 1: Window Metadata (Read / Write)
  const metaSec = el('section', 'rc-section')
  const metaHead = el('div', 'rc-section-head')
  metaHead.appendChild(el('h3', 'rc-section-label', '窗口资料'))

  if (state.connected && !state.editingProfile) {
    const editBtn = el('button', 'rc-btn rc-btn-ghost', '编辑资料与代理')
    editBtn.type = 'button'
    editBtn.addEventListener('click', () => {
      syncDraftFromSnapshot(snap)
      state.editingProfile = true
      render()
    })
    metaHead.appendChild(editBtn)
  }
  metaSec.appendChild(metaHead)

  if (state.editingProfile) {
    const stack = el('div', 'rc-field-stack')

    // Name input
    const nameField = el('div', 'rc-field')
    nameField.appendChild(el('label', 'rc-field-label', 'Profile 名称'))
    const nameInput = el('input', 'rc-input')
    nameInput.type = 'text'
    nameInput.value = state.profileDraft.name
    nameInput.addEventListener('input', (e) => {
      state.profileDraft.name = e.target.value
    })
    nameField.appendChild(nameInput)
    stack.appendChild(nameField)

    // Proxy selector
    const proxyField = el('div', 'rc-field')
    proxyField.appendChild(
      el('label', 'rc-field-label', '关联代理（保存后下次启动生效）'),
    )
    const proxySelect = el('select', 'rc-select')
    const options = buildProxyChoices(snap)
    for (const opt of options) {
      const optionEl = document.createElement('option')
      optionEl.value = opt.value
      optionEl.textContent = opt.label
      if (opt.value === state.profileDraft.proxyChoice) optionEl.selected = true
      proxySelect.appendChild(optionEl)
    }
    proxySelect.addEventListener('change', (e) => {
      state.profileDraft.proxyChoice = e.target.value
      render()
    })
    proxyField.appendChild(proxySelect)
    stack.appendChild(proxyField)

    if (state.profileDraft.proxyChoice === 'manual') {
      const manualField = el('div', 'rc-field')
      manualField.appendChild(el('label', 'rc-field-label', '手动代理地址'))
      const manualInput = el('input', 'rc-input mono')
      manualInput.type = 'text'
      manualInput.placeholder = 'socks5://user:pass@host:port 或 http://host:port'
      manualInput.value = state.profileDraft.manualProxy
      manualInput.addEventListener('input', (e) => {
        state.profileDraft.manualProxy = e.target.value
      })
      manualField.appendChild(manualInput)
      stack.appendChild(manualField)
    }

    // Note textarea
    const noteField = el('div', 'rc-field')
    noteField.appendChild(el('label', 'rc-field-label', '窗口备注'))
    const noteArea = el('textarea', 'rc-textarea')
    noteArea.value = state.profileDraft.note
    noteArea.placeholder = '记录该环境的用途、登录历史或运营备注…'
    noteArea.addEventListener('input', (e) => {
      state.profileDraft.note = e.target.value
    })
    noteField.appendChild(noteArea)
    stack.appendChild(noteField)

    const actions = el('div', 'rc-action-row')
    const saveBtn = el(
      'button',
      'rc-btn rc-btn-primary',
      state.busy ? '保存中…' : '保存更改',
    )
    saveBtn.type = 'button'
    saveBtn.disabled = state.busy
    saveBtn.addEventListener('click', () => void saveProfileChanges())

    const cancelBtn = el('button', 'rc-btn rc-btn-stroke', '取消')
    cancelBtn.type = 'button'
    cancelBtn.disabled = state.busy
    cancelBtn.addEventListener('click', () => {
      state.editingProfile = false
      syncDraftFromSnapshot(snap)
      render()
    })
    actions.append(saveBtn, cancelBtn)
    stack.appendChild(actions)
    metaSec.appendChild(stack)
  } else {
    const props = el('div', 'rc-prop-list')
    props.appendChild(
      renderPropertyRow('profile:name', {
        label: '名称',
        value: profile.name,
        copyable: true,
      }),
    )
    props.appendChild(
      renderPropertyRow('profile:id', {
        label: 'Profile ID',
        value: profile.id,
        copyable: true,
      }),
    )
    props.appendChild(
      renderPropertyRow('profile:folder', {
        label: '所属文件夹',
        value: profile.folderName || '全部配置（未归档）',
        copyable: false,
      }),
    )
    if (profile.tags?.length) {
      props.appendChild(
        renderPropertyRow('profile:tags', {
          label: '标签',
          value: profile.tags.join(' · '),
          copyable: false,
        }),
      )
    }
    props.appendChild(
      renderPropertyRow('profile:note', {
        label: '备注',
        value: profile.note || '—',
        copyable: Boolean(profile.note),
      }),
    )
    metaSec.appendChild(props)
  }
  frag.appendChild(metaSec)

  // Section 2: Proxy & Network Status
  const proxySec = el('section', 'rc-section')
  const proxyHead = el('div', 'rc-section-head')
  proxyHead.appendChild(el('h3', 'rc-section-label', '代理与网络出口'))
  if (state.connected && profile.canChangeIp) {
    const rotateBtn = el(
      'button',
      'rc-btn rc-btn-stroke',
      state.busy ? '切换中…' : '更换出口 IP',
    )
    rotateBtn.type = 'button'
    rotateBtn.disabled = state.busy
    rotateBtn.addEventListener('click', () => void triggerChangeIp())
    proxyHead.appendChild(rotateBtn)
  }
  proxySec.appendChild(proxyHead)

  const proxyProps = el('div', 'rc-prop-list')
  proxyProps.appendChild(
    renderPropertyRow('proxy:source', {
      label: '代理来源',
      value: profile.proxySourceLabel || '本机直连',
      copyable: false,
    }),
  )
  proxyProps.appendChild(
    renderPropertyRow('proxy:saved', {
      label: '已存代理',
      value: profile.savedProxySummary || '直连',
      copyable: Boolean(
        profile.savedProxySummary && profile.savedProxySummary !== '直连',
      ),
    }),
  )
  if (profile.exitIp) {
    proxyProps.appendChild(
      renderPropertyRow('proxy:exitIp', {
        label: '最近检测 IP',
        value: profile.exitCountry
          ? `${profile.exitIp} (${profile.exitCountry})`
          : profile.exitIp,
        copyable: true,
      }),
    )
  }
  if (profile.kernelVersion) {
    proxyProps.appendChild(
      renderPropertyRow('proxy:kernel', {
        label: '内核版本',
        value: `ShardBrowser ${profile.kernelVersion}`,
        copyable: false,
      }),
    )
  }
  proxySec.appendChild(proxyProps)

  if (globalThis.__raccoonWho || globalThis.__raccoonPayment) {
    const toolRow = el('div', 'rc-action-row rc-tool-shortcuts')
    if (globalThis.__raccoonWho) {
      const whoBtn = el('button', 'rc-btn rc-btn-stroke')
      whoBtn.type = 'button'
      whoBtn.append(svgIcon(ICONS.who, 13), document.createTextNode('环境与指纹检测'))
      whoBtn.addEventListener('click', () => openBuiltinTool('who'))
      toolRow.appendChild(whoBtn)
    }
    if (globalThis.__raccoonPayment) {
      const payBtn = el('button', 'rc-btn rc-btn-stroke')
      payBtn.type = 'button'
      payBtn.append(svgIcon(ICONS.payment, 13), document.createTextNode('支付连通性验证'))
      payBtn.addEventListener('click', () => openBuiltinTool('payment'))
      toolRow.appendChild(payBtn)
    }
    proxySec.appendChild(toolRow)
  }

  frag.appendChild(proxySec)

  // Section 3: Installed Plugin Summary Matrix
  const matrixSec = el('section', 'rc-section')
  matrixSec.appendChild(el('h3', 'rc-section-label', '已接入业务插件状态'))
  const plugins = snap.plugins || []
  if (plugins.length === 0) {
    matrixSec.appendChild(
      el(
        'p',
        'rc-section-text',
        '主程序当前尚未安装任何插件，可前往 Raccoon「插件中心」按需安装账号池、代理池或虚拟卡插件。',
      ),
    )
  } else {
    const list = el('div', 'rc-prop-list')
    for (const p of plugins) {
      const statusText =
        p.statusLabel ||
        (p.state === 'running' ? '运行中（未绑定当前窗口）' : p.stateLabel || p.state)
      list.appendChild(
        renderPropertyRow(`plugin-summary:${p.id}`, {
          label: p.name,
          value: statusText,
          copyable: false,
        }),
      )
    }
    matrixSec.appendChild(list)
  }
  frag.appendChild(matrixSec)

  return frag
}

function buildProxyChoices(snap) {
  const choices = [{ value: 'direct', label: '本机直连（无代理）' }]
  const opts = snap?.proxyOptions
  if (opts?.poolAvailable) {
    choices.push({
      value: 'plugin:studio.proxy-pool:default',
      label: '代理池插件 · 自动分配默认节点',
    })
    for (const ep of opts.poolEndpoints || []) {
      choices.push({
        value: `plugin:studio.proxy-pool:${ep.id}`,
        label: `代理池 · #${ep.id} ${ep.label}`,
      })
    }
  }
  for (const item of opts?.library || []) {
    choices.push({
      value: `library:${item.id}`,
      label: `全局代理库 · ${item.label}`,
    })
  }
  choices.push({ value: 'manual', label: '独立手动代理地址…' })
  const current = state.profileDraft.proxyChoice
  if (current && !choices.some((c) => c.value === current)) {
    choices.push({ value: current, label: `保持当前配置 (${current})` })
  }
  return choices
}

function renderPluginPanelContent(plugin) {
  const frag = document.createDocumentFragment()

  if (!plugin.enabled || plugin.state !== 'running') {
    const sec = el('section', 'rc-section')
    sec.appendChild(el('h3', 'rc-section-label', plugin.name))
    sec.appendChild(
      el(
        'p',
        'rc-section-text',
        plugin.stateLabel ||
          '该插件当前未运行或需要激活卡密授权，请在 Raccoon 主程序「插件中心」查看。',
      ),
    )
    frag.appendChild(sec)
    return frag
  }

  if (!state.connected) {
    const sec = el('section', 'rc-section')
    sec.appendChild(el('h3', 'rc-section-label', plugin.name))
    sec.appendChild(
      el(
        'p',
        'rc-section-text',
        plugin.statusLabel
          ? `最近同步状态：${plugin.statusLabel}\n重新打开 Raccoon 主程序后即可查看完整字段并执行编辑。`
          : 'Raccoon 主程序未连接，重新打开主程序后即可读取与编辑此插件关联数据。',
      ),
    )
    frag.appendChild(sec)
    return frag
  }

  const panel = state.pluginPanels.get(plugin.id)
  if (!panel || (!panel.view && panel.busy)) {
    const sec = el('section', 'rc-section')
    sec.appendChild(el('p', 'rc-section-text', `正在加载 ${plugin.name} 关联数据…`))
    frag.appendChild(sec)
    return frag
  }

  if (panel.error && !panel.view) {
    const sec = el('section', 'rc-section')
    sec.appendChild(el('p', 'rc-section-text', panel.error))
    const retryBtn = el('button', 'rc-btn rc-btn-stroke', '重新加载')
    retryBtn.type = 'button'
    retryBtn.addEventListener('click', () => void openPluginPanel(plugin))
    sec.appendChild(retryBtn)
    frag.appendChild(sec)
    return frag
  }

  const view = panel.view
  if (!view) return frag

  // Notices (e.g. SMS/Email OTP verification codes, save feedback)
  if (view.notices?.length || view.tasks?.length) {
    const stack = el('div', 'rc-notice-stack')
    for (const task of view.tasks || []) {
      const n = el('div', 'rc-notice rc-notice-warning')
      n.appendChild(el('div', '', task.label))
      stack.appendChild(n)
    }
    for (const notice of view.notices || []) {
      const toneClass =
        notice.tone === 'error'
          ? 'rc-notice rc-notice-error'
          : notice.tone === 'warning'
            ? 'rc-notice rc-notice-warning'
            : 'rc-notice rc-notice-success'
      const box = el('div', toneClass)
      const textWrap = el('div', '')
      textWrap.appendChild(el('div', 'rc-notice-title', notice.title))
      textWrap.appendChild(el('div', '', notice.message))
      box.appendChild(textWrap)
      if (notice.copyText) {
        const copyBtn = el('button', 'rc-btn rc-btn-stroke', '复制')
        copyBtn.type = 'button'
        copyBtn.addEventListener(
          'click',
          () => void copyText(notice.copyText, notice.title),
        )
        box.appendChild(copyBtn)
      }
      stack.appendChild(box)
    }
    frag.appendChild(stack)
  }

  // Sections
  for (const section of view.sections || []) {
    const secEl = el('section', 'rc-section')
    const headerActions = (section.actions || []).filter((a) => a.placement === 'header')
    const bodyActions = (section.actions || []).filter((a) => a.placement !== 'header')

    const head = el('div', 'rc-section-head')
    head.appendChild(el('h3', 'rc-section-label', section.title))
    if (headerActions.length > 0) {
      const actWrap = el('div', 'rc-action-row')
      for (const act of headerActions) {
        actWrap.appendChild(renderActionBtn(plugin, act, panel.busy, true))
      }
      head.appendChild(actWrap)
    }
    secEl.appendChild(head)

    if (section.text) {
      secEl.appendChild(el('p', 'rc-section-text', section.text))
    }

    if (section.properties?.length > 0) {
      const propList = el('div', 'rc-prop-list')
      section.properties.forEach((prop, idx) => {
        propList.appendChild(renderPropertyRow(`${plugin.id}:${section.id}:${idx}`, prop))
      })
      secEl.appendChild(propList)
    }

    if (section.fields?.length > 0) {
      const fieldStack = el('div', 'rc-field-stack')
      for (const field of section.fields) {
        const fWrap = el('div', 'rc-field')
        fWrap.appendChild(
          el(
            'label',
            'rc-field-label',
            field.required ? `${field.label} *` : field.label,
          ),
        )
        const currentVal = panel.drafts[field.id] ?? field.value ?? ''
        if (field.type === 'select') {
          const sel = el('select', 'rc-select')
          for (const opt of field.options || []) {
            const o = document.createElement('option')
            o.value = opt.value
            o.textContent = opt.label
            if (opt.value === currentVal) o.selected = true
            sel.appendChild(o)
          }
          sel.addEventListener('change', (e) => {
            panel.drafts[field.id] = e.target.value
          })
          fWrap.appendChild(sel)
        } else if (field.type === 'textarea') {
          const ta = el('textarea', 'rc-textarea')
          ta.maxLength = field.maxLength || 8192
          ta.value = currentVal
          ta.addEventListener('input', (e) => {
            panel.drafts[field.id] = e.target.value
          })
          fWrap.appendChild(ta)
        } else {
          const inp = el(
            'input',
            field.type === 'password' ? 'rc-input mono' : 'rc-input',
          )
          inp.type = field.type === 'password' ? 'password' : 'text'
          inp.maxLength = field.maxLength || 2048
          inp.value = currentVal
          inp.addEventListener('input', (e) => {
            panel.drafts[field.id] = e.target.value
          })
          fWrap.appendChild(inp)
        }
        fieldStack.appendChild(fWrap)
      }
      secEl.appendChild(fieldStack)
    }

    if (bodyActions.length > 0) {
      const actRow = el('div', 'rc-action-row')
      for (const act of bodyActions) {
        actRow.appendChild(renderActionBtn(plugin, act, panel.busy, false))
      }
      secEl.appendChild(actRow)
    }

    frag.appendChild(secEl)
  }

  // View-level footer actions
  if (view.actions?.length > 0) {
    const footer = el('div', 'rc-footer-bar')
    for (const act of view.actions) {
      footer.appendChild(renderActionBtn(plugin, act, panel.busy, false))
    }
    frag.appendChild(footer)
  }

  return frag
}

function renderActionBtn(plugin, action, panelBusy, isHeader) {
  const cls = isHeader
    ? 'rc-btn rc-btn-ghost'
    : action.tone === 'primary'
      ? 'rc-btn rc-btn-primary'
      : action.tone === 'danger'
        ? 'rc-btn rc-btn-danger'
        : 'rc-btn rc-btn-stroke'
  const btn = el('button', cls, action.label)
  btn.type = 'button'
  btn.disabled = Boolean(panelBusy || action.disabled)
  if (action.disabled && action.disabledReason) {
    btn.setAttribute('aria-label', `${action.label}（${action.disabledReason}）`)
  }
  btn.addEventListener('click', () => void dispatchPluginAction(plugin, action))
  return btn
}

// ============ Top-level Layout Renderers ============

function renderSidePanelLayout(appRoot) {
  appRoot.className = 'rc-shell rc-mode-sidepanel'
  const snap = state.snapshot

  // PeekHeader
  const header = el('header', 'rc-peek-header')
  const titleWrap = el('div', 'rc-peek-title-wrap')
  titleWrap.appendChild(colorDotSvg(snap?.profile?.color))
  titleWrap.appendChild(
    el('h1', 'rc-peek-title', snap?.profile?.name || 'Raccoon 窗口助手'),
  )
  header.appendChild(titleWrap)
  header.appendChild(renderConnectionBadge())

  const themeBtn = el('button', 'rc-icon-btn')
  themeBtn.type = 'button'
  themeBtn.setAttribute('aria-label', '切换浅色或深色外观')
  themeBtn.appendChild(svgIcon(ICONS.sunMoon, 14))
  themeBtn.addEventListener('click', () => {
    state.themeOverride = resolveEffectiveTheme() === 'dark' ? 'light' : 'dark'
    syncDocumentTheme()
  })

  const refreshBtn = el('button', 'rc-icon-btn')
  refreshBtn.type = 'button'
  refreshBtn.disabled = state.busy
  refreshBtn.setAttribute('aria-label', '刷新同步')
  refreshBtn.appendChild(svgIcon(ICONS.refresh, 14))
  refreshBtn.addEventListener('click', () => void refreshAll())

  const expandBtn = el('button', 'rc-icon-btn')
  expandBtn.type = 'button'
  expandBtn.setAttribute('aria-label', '在新标签页打开全屏视图')
  expandBtn.appendChild(svgIcon(ICONS.expand, 14))
  expandBtn.addEventListener('click', () => {
    const sec =
      state.activeTab === 'who' || state.activeTab === 'payment'
        ? `&section=${state.activeTab}`
        : ''
    chrome.tabs.create({
      url: chrome.runtime.getURL(`raccoon-companion.html?mode=page${sec}`),
    })
  })

  header.append(themeBtn, refreshBtn, expandBtn)
  appRoot.appendChild(header)

  // SegmentControl Tabs (always accessible so built-in diagnostics work even if offline)
  const pluginsWithPanels = (snap?.plugins || []).filter((p) => p.hasProfilePanel)
  const builtinTabs = ['overview', 'who', 'payment']
  if (
    !builtinTabs.includes(state.activeTab) &&
    !pluginsWithPanels.some((p) => p.id === state.activeTab)
  ) {
    state.activeTab = 'overview'
  }

  const stripWrap = el('div', 'rc-tab-strip-wrap')
  const track = el('div', 'rc-segment-track')
  track.setAttribute('role', 'tablist')

  const appendTab = (id, label, onSelect) => {
    const btn = el('button', 'rc-segment-btn', label)
    btn.type = 'button'
    btn.setAttribute('role', 'tab')
    btn.setAttribute('aria-selected', String(state.activeTab === id))
    btn.addEventListener('click', onSelect)
    track.appendChild(btn)
    if (state.activeTab === id) {
      queueMicrotask(() => btn.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }))
    }
  }

  appendTab('overview', '概览与代理', () => {
    state.activeTab = 'overview'
    render()
  })
  appendTab('who', '环境检测', () => {
    state.activeTab = 'who'
    render()
  })
  appendTab('payment', '支付检测', () => {
    state.activeTab = 'payment'
    render()
  })

  for (const plugin of pluginsWithPanels) {
    const tabBtn = el('button', 'rc-segment-btn')
    tabBtn.type = 'button'
    tabBtn.setAttribute('role', 'tab')
    tabBtn.setAttribute('aria-selected', String(state.activeTab === plugin.id))
    const dotTone =
      plugin.statusTone === 'success'
        ? 'rc-dot rc-dot-success'
        : plugin.statusTone === 'danger'
          ? 'rc-dot rc-dot-danger'
          : plugin.statusTone === 'warning'
            ? 'rc-dot rc-dot-warning'
            : 'rc-dot'
    tabBtn.append(el('span', dotTone), document.createTextNode(plugin.name))
    tabBtn.addEventListener('click', () => {
      state.activeTab = plugin.id
      ensurePluginPanelsOpen()
      render()
    })
    track.appendChild(tabBtn)
  }

  stripWrap.appendChild(track)
  appRoot.appendChild(stripWrap)

  // Body
  const body = el('main', 'rc-peek-body')
  if (state.activeTab === 'who') {
    body.appendChild(ensureWhoMount())
  } else if (state.activeTab === 'payment') {
    body.appendChild(ensurePaymentMount())
  } else if (!snap) {
    const empty = el('div', 'rc-empty')
    empty.appendChild(
      el(
        'h2',
        'rc-empty-title',
        state.loading ? '正在连接当前窗口环境…' : '暂未获取到窗口快照',
      ),
    )
    empty.appendChild(
      el(
        'p',
        'rc-empty-desc',
        '请确保此浏览器环境由 Raccoon 启动且已在当前 Profile 的「扩展」设置中勾选 Raccoon 窗口助手。',
      ),
    )
    body.appendChild(empty)
  } else if (state.activeTab === 'overview') {
    body.appendChild(renderOverviewAndProxyContent())
  } else {
    const activePlugin = pluginsWithPanels.find((p) => p.id === state.activeTab)
    if (activePlugin) {
      body.appendChild(renderPluginPanelContent(activePlugin))
    }
  }
  appRoot.appendChild(body)
}

function renderFullPageLayout(appRoot) {
  appRoot.className = 'rc-shell rc-mode-page'
  const surface = el('div', 'rc-page-surface')
  const snap = state.snapshot

  // PageHeader
  const header = el('header', 'rc-page-header')
  const left = el('div', 'rc-page-header-left')
  const h1 = el('h1', 'rc-page-title')
  h1.append(
    colorDotSvg(snap?.profile?.color),
    document.createTextNode(snap?.profile?.name || 'Raccoon 窗口助手'),
  )
  left.appendChild(h1)
  left.appendChild(renderConnectionBadge())
  if (snap?.profile?.folderName) {
    left.appendChild(el('span', 'rc-badge', snap.profile.folderName))
  }
  for (const tag of snap?.profile?.tags || []) {
    left.appendChild(el('span', 'rc-badge rc-badge-primary', tag))
  }
  header.appendChild(left)

  const actions = el('div', 'rc-page-header-actions')
  const navTrack = el('div', 'rc-segment-track rc-page-nav')
  navTrack.setAttribute('role', 'tablist')
  navTrack.setAttribute('aria-label', '窗口助手视图切换')
  for (const [secId, secLabel] of [
    ['workbench', '工作台'],
    ['who', '环境检测'],
    ['payment', '支付检测'],
  ]) {
    const tabBtn = el('button', 'rc-segment-btn', secLabel)
    tabBtn.type = 'button'
    tabBtn.setAttribute('role', 'tab')
    tabBtn.setAttribute('aria-selected', String(state.pageSection === secId))
    tabBtn.addEventListener('click', () => {
      state.pageSection = secId
      render()
    })
    navTrack.appendChild(tabBtn)
  }
  actions.appendChild(navTrack)

  const themeBtn = el('button', 'rc-btn rc-btn-stroke')
  themeBtn.type = 'button'
  themeBtn.append(svgIcon(ICONS.sunMoon, 13), document.createTextNode('外观'))
  themeBtn.addEventListener('click', () => {
    state.themeOverride = resolveEffectiveTheme() === 'dark' ? 'light' : 'dark'
    syncDocumentTheme()
  })

  const refreshBtn = el('button', 'rc-btn rc-btn-stroke')
  refreshBtn.type = 'button'
  refreshBtn.disabled = state.busy
  refreshBtn.append(
    svgIcon(ICONS.refresh, 13),
    document.createTextNode(state.busy ? '同步中…' : '刷新数据'),
  )
  refreshBtn.addEventListener('click', () => void refreshAll())
  actions.append(themeBtn, refreshBtn)
  header.appendChild(actions)
  surface.appendChild(header)

  const body = el('main', 'rc-page-body')
  if (state.pageSection === 'who') {
    body.appendChild(ensureWhoMount())
    surface.appendChild(body)
    appRoot.appendChild(surface)
    return
  }
  if (state.pageSection === 'payment') {
    body.appendChild(ensurePaymentMount())
    surface.appendChild(body)
    appRoot.appendChild(surface)
    return
  }
  if (!snap) {
    const empty = el('div', 'rc-empty')
    empty.appendChild(
      el(
        'h2',
        'rc-empty-title',
        state.loading ? '正在连接 Raccoon 宿主…' : '暂未获取到当前窗口数据',
      ),
    )
    empty.appendChild(
      el(
        'p',
        'rc-empty-desc',
        '请确认此窗口由 Raccoon 工作台启动，且已在当前 Profile 的「扩展」标签页中勾选启用 Raccoon 窗口助手。',
      ),
    )
    body.appendChild(empty)
    surface.appendChild(body)
    appRoot.appendChild(surface)
    return
  }

  const grid = el('div', 'rc-bento-grid')

  // Card 1: Profile & Proxy Overview Card
  const overviewCard = el('article', 'rc-card')
  const ovHead = el('div', 'rc-card-header')
  const ovTitleGrp = el('div', 'rc-card-title-group')
  const ovIcon = el('span', 'rc-card-icon')
  ovIcon.appendChild(svgIcon(ICONS.proxy, 14))
  ovTitleGrp.append(ovIcon, el('h2', 'rc-card-title', '当前窗口与代理'))
  ovHead.appendChild(ovTitleGrp)
  ovHead.appendChild(
    el('span', 'rc-badge rc-badge-info', snap.profile?.proxySourceLabel || '直连'),
  )
  overviewCard.appendChild(ovHead)
  overviewCard.appendChild(renderOverviewAndProxyContent())
  grid.appendChild(overviewCard)

  // Card 2..N: Every Plugin declaring a Profile Panel (Account Pool, Virtual Cards, Vinted Accounts, etc.)
  const panelPlugins = (snap.plugins || []).filter((p) => p.hasProfilePanel)
  for (const plugin of panelPlugins) {
    const card = el('article', 'rc-card')
    const cHead = el('div', 'rc-card-header')
    const cTitleGrp = el('div', 'rc-card-title-group')
    const cIcon = el('span', 'rc-card-icon')
    cIcon.appendChild(
      plugin.iconPaths?.length
        ? svgFilledIcon(plugin.iconPaths, 14, plugin.iconViewBox || '0 0 24 24')
        : svgIcon(ICONS.plugin, 14),
    )
    cTitleGrp.append(cIcon, el('h2', 'rc-card-title', plugin.name))
    cHead.appendChild(cTitleGrp)

    if (plugin.statusLabel) {
      const badgeCls =
        plugin.statusTone === 'success'
          ? 'rc-badge rc-badge-success'
          : plugin.statusTone === 'danger'
            ? 'rc-badge rc-badge-danger'
            : plugin.statusTone === 'warning'
              ? 'rc-badge rc-badge-warning'
              : 'rc-badge'
      cHead.appendChild(el('span', badgeCls, plugin.statusLabel))
    } else {
      cHead.appendChild(
        el(
          'span',
          'rc-badge',
          plugin.state === 'running' ? '未关联' : plugin.stateLabel || '离线',
        ),
      )
    }

    card.appendChild(cHead)
    card.appendChild(renderPluginPanelContent(plugin))
    grid.appendChild(card)
  }

  body.appendChild(grid)
  surface.appendChild(body)
  appRoot.appendChild(surface)
}

function render() {
  const appRoot = document.getElementById('app')
  if (!appRoot) return
  // Preserve active input focus across background status ticks when user is typing
  const activeEl = document.activeElement
  if (
    activeEl &&
    appRoot.contains(activeEl) &&
    (activeEl.tagName === 'INPUT' ||
      activeEl.tagName === 'TEXTAREA' ||
      activeEl.tagName === 'SELECT')
  ) {
    return
  }
  appRoot.textContent = ''
  if (VIEW_MODE === 'sidepanel') {
    renderSidePanelLayout(appRoot)
  } else {
    renderFullPageLayout(appRoot)
  }
}

// ============ Bootstrap & Periodic TOTP Refresh ============

async function bootstrap() {
  syncDocumentTheme()
  if (chrome?.storage?.session) {
    try {
      const cached = await chrome.storage.session.get(['raccoonSnapshot'])
      if (cached?.raccoonSnapshot && !state.snapshot) {
        applySnapshot(cached.raccoonSnapshot, false)
      }
    } catch {
      // Session storage unavailable outside extension context.
    }
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === 'session' && changes.raccoonSnapshot?.newValue && !state.connected) {
        applySnapshot(changes.raccoonSnapshot.newValue, false)
      }
    })
  }

  render()

  // Try connecting to live Native Messaging host (or test/fallback binding)
  for (let attempt = 0; attempt < 8; attempt++) {
    connectNativeTransport()
    if (hasLiveTransport()) {
      try {
        const snap = await sendBridgeRpc('companion.bootstrap')
        applySnapshot(snap, true)
        return
      } catch {
        // Retry briefly while host session initializes.
      }
    }
    await new Promise((r) => setTimeout(r, 180))
  }
  state.loading = false
  render()
}

// Auto-refresh active OTP views on 30-second RFC 6238 TOTP boundary when idle
setInterval(() => {
  const sec = Math.floor(Date.now() / 1000)
  const prevWindow = Math.floor(state.nowSec / 30)
  const nextWindow = Math.floor(sec / 30)
  state.nowSec = sec
  if (prevWindow !== nextWindow && state.connected && !state.busy) {
    for (const plugin of interactivePlugins()) {
      const panel = state.pluginPanels.get(plugin.id)
      if (!panel || panel.busy || !panel.view) continue
      const hasEditableFields = (panel.view.sections || []).some(
        (s) => (s.fields || []).length > 0,
      )
      if (hasEditableFields || panel.view.pendingChanges) continue
      const hasOtpProp = (panel.view.sections || []).some((s) =>
        (s.properties || []).some((p) => /\b\d{6}\b/.test(p.value || '')),
      )
      if (hasOtpProp) {
        void openPluginPanel(plugin)
      }
    }
  }
}, 1000)

void bootstrap()
