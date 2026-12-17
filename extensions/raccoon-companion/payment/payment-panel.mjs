// Raccoon Companion Payment Connectivity Verification Panel (ShardX UI Kit — Elevated Diagnostic Layout)
// Delegates probes to Raccoon Rust Host via `companion.payment.verify` (honors Profile proxy,
// never exposes proxy credentials, supports Stripe / PayPal / All fast tunnel check + live CDP form test).

const GATEWAYS = [
  {
    id: 'stripe',
    label: 'Stripe',
    desc: 'js / api / merchant-ui / checkout / m.stripe.com',
  },
  { id: 'paypal', label: 'PayPal', desc: 'www.paypal.com · api-m.paypal.com' },
  { id: 'all', label: '全部网关', desc: '一次检测 Stripe 与 PayPal 全部域名' },
]

const MODES = [
  {
    id: 'fast',
    label: '快速隧道验证',
    desc: '经当前 Profile 代理直测 CONNECT / SOCKS5 通道，秒级定位 HTTP 403 / 0x02 规则封禁',
  },
  {
    id: 'live',
    label: '浏览器表单实测 (CDP)',
    desc: '在运行中的浏览器隔离标签页挂载真实 Stripe Payment Element（需运行态支持 CDP）',
  },
]

const VERDICT_META = {
  pass: { label: '支付可用', icon: '✓', tone: 'success' },
  blocked: { label: '代理拦截', icon: '✕', tone: 'danger' },
  auth_failed: { label: '代理鉴权失败', icon: '!', tone: 'danger' },
  failed: { label: '连接异常', icon: '!', tone: 'warning' },
  unsupported_provider_proxy: { label: '厂商内置代理', icon: 'i', tone: 'info' },
}

const ENDPOINT_STATUS_META = {
  ok: { label: '畅通', tone: 'success' },
  proxy_blocked_403: { label: 'HTTP 403 拒绝', tone: 'danger' },
  proxy_blocked_ruleset: { label: 'SOCKS5 规则拦截', tone: 'danger' },
  proxy_auth_failed: { label: '代理认证失败', tone: 'danger' },
  proxy_tunnel_aborted: { label: '隧道中断', tone: 'warning' },
  timeout: { label: '连接超时', tone: 'warning' },
  unreachable: { label: '不可达', tone: 'warning' },
  error: { label: '错误', tone: 'danger' },
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function formatEndpointCode(ep) {
  if (ep.httpStatus != null) return `HTTP ${ep.httpStatus}`
  if (ep.socksReply != null)
    return `SOCKS 0x${Number(ep.socksReply).toString(16).padStart(2, '0')}`
  return ''
}

function formatCheckedAt(sec) {
  if (!sec) return ''
  try {
    return new Date(sec * 1000).toLocaleTimeString()
  } catch {
    return ''
  }
}

export function createPaymentController(options = {}) {
  const rpc = typeof options.rpc === 'function' ? options.rpc : null
  const getSnapshot =
    typeof options.getSnapshot === 'function' ? options.getSnapshot : () => null

  const state = {
    gateway: 'stripe',
    mode: 'fast',
    running: false,
    result: null,
    error: null,
  }

  const listeners = new Set()
  const emit = () => {
    for (const fn of listeners) {
      try {
        fn(state)
      } catch {
        // Keep other listeners running.
      }
    }
  }

  function subscribe(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function setGateway(gateway) {
    if (!['stripe', 'paypal', 'all'].includes(gateway) || state.gateway === gateway)
      return
    state.gateway = gateway
    emit()
  }

  function setMode(mode) {
    if (!['fast', 'live'].includes(mode) || state.mode === mode) return
    state.mode = mode
    emit()
  }

  async function verify(overrides = {}) {
    if (state.running) return null
    if (overrides.gateway) state.gateway = overrides.gateway
    if (overrides.mode) state.mode = overrides.mode
    if (!rpc) {
      state.error = 'Raccoon 主程序通道尚未就绪，无法执行支付连通性验证。'
      emit()
      return null
    }

    state.running = true
    state.error = null
    emit()

    try {
      const res = await rpc('companion.payment.verify', {
        gateway: state.gateway,
        mode: state.mode,
      })
      state.result = res
      state.error = null
      return res
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err)
      return null
    } finally {
      state.running = false
      emit()
    }
  }

  function formatReportText() {
    const r = state.result
    if (!r) return ''
    const v = VERDICT_META[r.verdict]?.label || r.verdict
    const lines = [
      `Raccoon 支付验证报告 · ${r.profileName || getSnapshot()?.profile?.name || ''}`,
      `路线：${r.proxyLabel || '—'} · 网关：${String(r.gateway || '').toUpperCase()} · 模式：${r.mode === 'live' ? '浏览器表单实测' : '快速隧道验证'}`,
      `结论：${v} — ${r.summary || ''}`,
    ]
    for (const ep of r.endpoints || []) {
      const st = ENDPOINT_STATUS_META[ep.status]?.label || ep.status
      const code = formatEndpointCode(ep)
      const ms = ep.latencyMs != null ? `${ep.latencyMs}ms` : ''
      lines.push(
        `- ${ep.host} (${ep.required ? '必需' : '可选'}): ${st}${code ? ` [${code}]` : ''}${ms ? ` ${ms}` : ''}${ep.detail ? ` — ${ep.detail}` : ''}`,
      )
    }
    if (r.live) {
      lines.push(
        `实时表单：${r.live.ready ? '已就绪' : '未就绪'} (${r.live.durationMs}ms) — ${r.live.summary}`,
      )
      if (r.live.loadError) lines.push(`加载错误：${r.live.loadError}`)
      for (const f of r.live.failedRequests || []) {
        lines.push(`  失败请求：${f.url} (${f.errorText})`)
      }
    }
    return lines.join('\n')
  }

  return {
    state,
    subscribe,
    setGateway,
    setMode,
    verify,
    formatReportText,
    getSnapshot,
  }
}

export function mountPaymentPanel(container, controller, options = {}) {
  const mode = options.mode === 'sidepanel' ? 'sidepanel' : 'page'
  const onCopy = typeof options.onCopy === 'function' ? options.onCopy : async () => {}

  function render() {
    const s = controller.state
    const snap = controller.getSnapshot()
    container.textContent = ''

    const root = el('div', `rc-pay-root rc-pay-${mode}`)

    // Left / Top: Configuration Card
    const ctrlCard = el('section', 'rc-card rc-pay-card')
    const head = el('div', 'rc-card-header')
    const titleWrap = el('div', 'rc-card-title-group')
    titleWrap.appendChild(el('h2', 'rc-card-title', '支付通道连通性验证'))
    head.appendChild(titleWrap)
    head.appendChild(
      el(
        'span',
        'rc-badge rc-badge-primary',
        s.result?.proxyLabel || snap?.profile?.proxySourceLabel || '直连',
      ),
    )
    ctrlCard.appendChild(head)

    const body = el('div', 'rc-pay-body')
    body.appendChild(
      el(
        'p',
        'rc-pay-desc',
        '沿当前 Profile 实际绑定的代理路线探测 Stripe / PayPal 关键域名，快速排查代理层 HTTP 403、SOCKS5 规则拦截或表单加载失败。',
      ),
    )

    // Gateway selector cards
    const gwGroup = el('div', 'rc-pay-group')
    gwGroup.appendChild(el('span', 'rc-pay-label', '支付网关'))
    const gwGrid = el('div', 'rc-pay-option-grid')
    gwGrid.setAttribute('role', 'radiogroup')
    gwGrid.setAttribute('aria-label', '选择支付网关')
    for (const gw of GATEWAYS) {
      const active = s.gateway === gw.id
      const btn = el('button', `rc-pay-option-card${active ? ' is-active' : ''}`)
      btn.type = 'button'
      btn.setAttribute('role', 'radio')
      btn.setAttribute('aria-checked', String(active))
      btn.disabled = s.running
      const top = el('div', 'rc-pay-opt-top')
      top.append(
        el('span', 'rc-pay-opt-radio'),
        el('strong', 'rc-pay-opt-title', gw.label),
      )
      btn.append(top, el('span', 'rc-pay-opt-desc mono', gw.desc))
      btn.addEventListener('click', () => controller.setGateway(gw.id))
      gwGrid.appendChild(btn)
    }
    gwGroup.appendChild(gwGrid)

    // Mode selector cards
    const modeGroup = el('div', 'rc-pay-group')
    modeGroup.appendChild(el('span', 'rc-pay-label', '检测模式'))
    const modeStack = el('div', 'rc-pay-mode-stack')
    modeStack.setAttribute('role', 'radiogroup')
    modeStack.setAttribute('aria-label', '选择检测模式')
    for (const m of MODES) {
      const active = s.mode === m.id
      const btn = el('button', `rc-pay-option-card${active ? ' is-active' : ''}`)
      btn.type = 'button'
      btn.setAttribute('role', 'radio')
      btn.setAttribute('aria-checked', String(active))
      btn.disabled = s.running
      const top = el('div', 'rc-pay-opt-top')
      top.append(
        el('span', 'rc-pay-opt-radio'),
        el('strong', 'rc-pay-opt-title', m.label),
      )
      btn.append(top, el('span', 'rc-pay-opt-desc', m.desc))
      btn.addEventListener('click', () => controller.setMode(m.id))
      modeStack.appendChild(btn)
    }
    modeGroup.appendChild(modeStack)

    // Actions
    const actRow = el('div', 'rc-pay-actions')
    const runBtn = el(
      'button',
      'rc-btn rc-btn-primary rc-pay-run-btn',
      s.running ? '正在检测支付链路…' : '开始验证',
    )
    runBtn.type = 'button'
    runBtn.disabled = s.running
    runBtn.addEventListener('click', () => void controller.verify())
    actRow.appendChild(runBtn)

    if (s.result) {
      const copyBtn = el('button', 'rc-btn rc-btn-stroke', '复制报告')
      copyBtn.type = 'button'
      copyBtn.disabled = s.running
      copyBtn.addEventListener(
        'click',
        () => void onCopy(controller.formatReportText(), '支付验证报告'),
      )
      actRow.appendChild(copyBtn)
    }

    body.append(gwGroup, modeGroup, actRow)

    if (s.error) {
      const errBox = el('div', 'rc-pay-error')
      errBox.append(el('strong', '', '检测未完成'), el('span', '', s.error))
      body.appendChild(errBox)
    }

    ctrlCard.appendChild(body)
    root.appendChild(ctrlCard)

    // Right / Bottom: Diagnostic Output Card
    const outCol = el('div', 'rc-pay-output-col')
    if (!s.result) {
      const idleCard = el('section', 'rc-card rc-pay-idle-card')
      idleCard.appendChild(
        el('div', 'rc-pay-idle-badge', s.running ? '探测进行中' : '就绪'),
      )
      idleCard.appendChild(
        el(
          'h3',
          'rc-pay-idle-title',
          s.running
            ? '正在经由当前代理测试支付端点…'
            : '点击「开始验证」检查代理与支付表单',
        ),
      )
      idleCard.appendChild(
        el(
          'p',
          'rc-pay-idle-desc',
          '快速模式会分批探测各必需与可选域名并对瞬时抖动自动重试，避免住宅代理并发限流引发波动，立即指出 HTTP 403 或 SOCKS5 0x02 拦截。',
        ),
      )
      outCol.appendChild(idleCard)
    } else {
      const r = s.result
      const resCard = el('section', 'rc-card rc-pay-result-card')
      const vm = VERDICT_META[r.verdict] || { label: r.verdict, icon: 'i', tone: 'info' }

      const vBar = el('div', `rc-pay-verdict rc-pay-tone-${vm.tone}`)
      const vTop = el('div', 'rc-pay-verdict-top')
      const vIcon = el('span', `rc-pay-verdict-icon is-${vm.tone}`, vm.icon)
      const vCopy = el('div', 'rc-pay-verdict-copy')
      const vHead = el('div', 'rc-pay-verdict-head')
      vHead.appendChild(el('span', `rc-pay-verdict-pill is-${vm.tone}`, vm.label))
      const metaText = [
        r.proxyLabel,
        r.mode === 'live' ? '浏览器表单实测' : '快速隧道验证',
        formatCheckedAt(r.checkedAt),
      ]
        .filter(Boolean)
        .join(' · ')
      vHead.appendChild(el('span', 'rc-pay-verdict-meta', metaText))
      vCopy.append(vHead, el('p', 'rc-pay-verdict-summary', r.summary))
      vTop.append(vIcon, vCopy)
      vBar.appendChild(vTop)

      if (r.verdict === 'unsupported_provider_proxy' && r.supportsLiveCdp) {
        const liveBtn = el(
          'button',
          'rc-btn rc-btn-primary rc-pay-switch-btn',
          '改用浏览器表单实测 (CDP)',
        )
        liveBtn.type = 'button'
        liveBtn.disabled = s.running
        liveBtn.addEventListener('click', () => void controller.verify({ mode: 'live' }))
        vBar.appendChild(liveBtn)
      }
      resCard.appendChild(vBar)

      // Live CDP Form Result
      if (r.live) {
        const liveBox = el('div', `rc-pay-live ${r.live.ready ? 'is-ready' : 'is-fail'}`)
        const lHead = el('div', 'rc-pay-live-head')
        lHead.append(
          el('strong', '', 'Stripe Payment Element 实时挂载'),
          el(
            'span',
            `rc-pay-status-solid is-${r.live.ready ? 'success' : 'danger'}`,
            r.live.ready
              ? `已就绪 · ${r.live.durationMs}ms`
              : `失败 · ${r.live.durationMs}ms`,
          ),
        )
        liveBox.append(lHead, el('p', 'rc-pay-live-summary', r.live.summary))
        if (r.live.loadError) {
          liveBox.appendChild(el('div', 'rc-pay-live-err mono', r.live.loadError))
        }
        if (r.live.failedRequests?.length) {
          const det = el('details', 'rc-who-disclosure')
          det.open = true
          det.appendChild(
            el(
              'summary',
              'rc-who-disclosure-summary',
              `失败请求 (${r.live.failedRequests.length})`,
            ),
          )
          const ul = el('ul', 'rc-pay-fail-list')
          for (const item of r.live.failedRequests) {
            const li = el('li', 'rc-pay-fail-item')
            li.append(
              el('span', 'mono rc-pay-fail-url', item.url),
              el('span', 'rc-pay-fail-err', item.errorText),
            )
            ul.appendChild(li)
          }
          det.appendChild(ul)
          liveBox.appendChild(det)
        }
        resCard.appendChild(liveBox)
      }

      // Per-endpoint breakdown
      if (r.endpoints?.length) {
        const epWrap = el('div', 'rc-pay-endpoints')
        const okCount = r.endpoints.filter((e) => e.status === 'ok').length
        const epHead = el('div', 'rc-pay-ep-sec-head')
        epHead.append(
          el('span', 'rc-pay-sec-title', `端点连通明细`),
          el('span', 'rc-badge', `${okCount} / ${r.endpoints.length} 畅通`),
        )
        epWrap.appendChild(epHead)

        const ul = el('ul', 'rc-pay-ep-list')
        for (const ep of r.endpoints) {
          const stMeta = ENDPOINT_STATUS_META[ep.status] || {
            label: ep.status,
            tone: 'warning',
          }
          const li = el('li', `rc-pay-ep-row rc-pay-tone-${stMeta.tone}`)
          const top = el('div', 'rc-pay-ep-top')
          const hostGrp = el('div', 'rc-pay-ep-host-grp')
          hostGrp.appendChild(el('span', 'rc-pay-ep-host mono', ep.host))
          hostGrp.appendChild(
            el(
              'span',
              `rc-badge ${ep.required ? 'rc-badge-primary' : ''}`,
              ep.required ? '必需' : '可选',
            ),
          )

          const rightGrp = el('div', 'rc-pay-ep-right')
          const code = formatEndpointCode(ep)
          rightGrp.appendChild(
            el(
              'span',
              `rc-pay-status-solid is-${stMeta.tone}`,
              code ? `${stMeta.label} (${code})` : stMeta.label,
            ),
          )
          if (ep.latencyMs != null) {
            rightGrp.appendChild(el('span', 'rc-pay-ep-ms mono', `${ep.latencyMs}ms`))
          }
          top.append(hostGrp, rightGrp)
          li.appendChild(top)
          if (ep.detail) {
            li.appendChild(el('div', 'rc-pay-ep-detail', ep.detail))
          }
          ul.appendChild(li)
        }
        epWrap.appendChild(ul)
        resCard.appendChild(epWrap)
      }

      outCol.appendChild(resCard)
    }

    root.appendChild(outCol)
    container.appendChild(root)
  }

  const unsubscribe = controller.subscribe(render)
  render()

  return {
    rerender: render,
    destroy() {
      unsubscribe()
    },
  }
}

globalThis.__raccoonPayment = {
  createPaymentController,
  mountPaymentPanel,
}
