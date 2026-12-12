/**
 * Zero-exposure native CDP client for ShardBrowser (`--shardx-automation`).
 *
 * Security / anti-detection guarantees (aligned with ProxyShard/ShardBrowser `cdp.rs`):
 * 1. Never loads `playwright-core` and never invokes `connectOverCDP`.
 * 2. Never enables `Runtime.enable`, `Network.enable`, `Fetch.enable`, `Debugger.enable`,
 *    `Console.enable`, or `Log.enable`.
 * 3. Never calls `DOM.resolveNode` or `DOM.requestNode` (avoids minting
 *    `Runtime.RemoteObject` handles inside the page V8 context).
 * 4. Blocks accidental calls to detectable standard CDP domains (`Runtime.*`,
 *    `Input.dispatch*`, `DOM.resolveNode`, `Page.addScriptToEvaluateOnNewDocument`, etc.)
 *    unless `allowUnsafeCdp: true` is explicitly passed.
 * 5. Routes all pointer/keyboard/touch actions through ShardBrowser's hidden C++
 *    `Motion.*` domain, JS evaluation through `Script.run` (isolated world by default),
 *    and traffic inspection/proxy hot-swap through `Traffic.*`.
 */

export const STEALTH_BLOCKED_CDP_EXACT = new Set([
  'DOM.resolveNode',
  'DOM.requestNode',
  'Page.addScriptToEvaluateOnNewDocument',
  'Console.enable',
  'Log.enable',
  'Network.enable',
  'Fetch.enable',
  'Inspector.enable',
])

export const STEALTH_BLOCKED_CDP_PREFIXES = [
  'Runtime.',
  'Input.',
  'Debugger.',
  'HeapProfiler.',
  'Profiler.',
]

export function getStealthBlockReason(method) {
  if (typeof method !== 'string' || !method) return null
  if (STEALTH_BLOCKED_CDP_EXACT.has(method)) {
    if (method === 'DOM.resolveNode' || method === 'DOM.requestNode') {
      return `${method} 会在页面 V8 上下文铸造 Runtime.RemoteObject 暴露痕迹；请改用 DOM.describeNode / DOM.getBoxModel 或隔离世界 Script.run`
    }
    if (method === 'Page.addScriptToEvaluateOnNewDocument') {
      return `${method} 会注入可被堆栈探测的初始化脚本；请改用 ShardBrowser 原生指纹配置或导航后 Script.run`
    }
    if (method === 'Network.enable' || method === 'Fetch.enable') {
      return `${method} 属于标准调试拦截协议；在 ShardBrowser 中请改用隐藏域 Traffic.observe / Traffic.list`
    }
    return `${method} 会激活调试器监控域并暴露 CDP 痕迹`
  }
  for (const prefix of STEALTH_BLOCKED_CDP_PREFIXES) {
    if (method.startsWith(prefix)) {
      if (prefix === 'Runtime.') {
        return `${method} 会激活 V8 Runtime 域并触发序列化探针；请改用 ShardBrowser 隐藏域 shard.scriptRun(source)`
      }
      if (prefix === 'Input.') {
        return `${method} 属于标准合成输入，缺少硬件/Widget 轨迹特征；请改用 shard.motion.* (Motion.*)`
      }
      return `${method} 属于调试器敏感域 (${prefix}*)，零暴露模式下已拦截`
    }
  }
  return null
}

export function parsePiercingHops(selector) {
  if (typeof selector !== 'string' || !selector.trim()) {
    throw new Error('CSS selector must be a non-empty string')
  }
  return selector
    .split('>>>')
    .map((hop) => hop.trim())
    .filter(Boolean)
}

function sleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new Error('Script execution was cancelled'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Script execution was cancelled'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function isAttachablePageTarget(target) {
  if (!target || target.type !== 'page') return false
  const url = String(target.url ?? '')
  return (
    !url.startsWith('devtools://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('chrome://extensions')
  )
}

function parseAttributesList(flatAttrs) {
  const out = {}
  if (!Array.isArray(flatAttrs)) return out
  for (let i = 0; i + 1 < flatAttrs.length; i += 2) {
    const key = flatAttrs[i]
    const val = flatAttrs[i + 1]
    if (typeof key === 'string') {
      out[key] = typeof val === 'string' ? val : String(val ?? '')
    }
  }
  return out
}

/**
 * Connects directly to a ShardBrowser Profile's CDP WebSocket endpoint using
 * only `Target.attachToTarget({ flatten: true })`, `Page.enable`, and `DOM.enable`.
 */
export async function connectShardMotion(
  wsUrl,
  {
    signal = null,
    timeoutMs = 15_000,
    callTimeoutMs = 30_000,
    verifyNativeShard = true,
    allowUnsafeCdp = false,
    initialPointer = { x: 64, y: 64 },
    urlFilter = null,
    WebSocketImpl = globalThis.WebSocket,
  } = {},
) {
  if (typeof wsUrl !== 'string' || !wsUrl.trim()) {
    throw new Error('CDP WebSocket URL is required')
  }
  if (typeof WebSocketImpl !== 'function') {
    throw new Error('Global WebSocket is unavailable (Node.js 22+ required)')
  }
  if (signal?.aborted) {
    throw new Error('Script execution was cancelled')
  }

  const ws = new WebSocketImpl(wsUrl)
  let nextId = 1
  let closed = false
  let activeSessionId = null
  let activeTargetId = null
  let lastKnownUrl = null
  let pointerState = null // { x, y } once Motion.createPointer is called
  let detectedTouchProfile = null // cached boolean if discovered

  const pending = new Map()
  const eventListeners = new Set()

  function rejectAllPending(reason) {
    const err = reason instanceof Error ? reason : new Error(String(reason))
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
    }
    pending.clear()
  }

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close()
      } catch {
        // Ignore close error on connect timeout.
      }
      reject(new Error(`连接 ShardBrowser CDP WebSocket 超时 (${timeoutMs}ms)`))
    }, timeoutMs)

    const onOpen = () => {
      clearTimeout(timer)
      ws.removeEventListener('error', onError)
      resolve()
    }
    const onError = (event) => {
      clearTimeout(timer)
      ws.removeEventListener('open', onOpen)
      const detail =
        event?.error?.message ?? event?.message ?? 'WebSocket handshake failed'
      reject(new Error(`连接 ShardBrowser CDP WebSocket 失败: ${detail}`))
    }

    ws.addEventListener('open', onOpen, { once: true })
    ws.addEventListener('error', onError, { once: true })
  })

  ws.addEventListener('message', (event) => {
    const text =
      typeof event.data === 'string'
        ? event.data
        : Buffer.isBuffer(event.data)
          ? event.data.toString('utf8')
          : String(event.data ?? '')
    let frame
    try {
      frame = JSON.parse(text)
    } catch {
      return
    }

    if (typeof frame.id === 'number') {
      const entry = pending.get(frame.id)
      if (!entry) return
      pending.delete(frame.id)
      clearTimeout(entry.timer)
      if (frame.error) {
        const msg = frame.error.message ?? JSON.stringify(frame.error)
        const err = new Error(`CDP ${entry.method} failed: ${msg}`)
        err.cdpCode = frame.error.code
        err.cdpMethod = entry.method
        entry.reject(err)
      } else {
        entry.resolve(frame.result ?? {})
      }
      return
    }

    if (
      frame.method === 'Page.frameNavigated' &&
      frame.sessionId === activeSessionId &&
      !frame.params?.frame?.parentId &&
      typeof frame.params?.frame?.url === 'string'
    ) {
      lastKnownUrl = frame.params.frame.url
    } else if (
      frame.method === 'Target.detachedFromTarget' &&
      frame.params?.sessionId === activeSessionId
    ) {
      activeSessionId = null
    }

    for (const listener of [...eventListeners]) {
      try {
        listener(frame)
      } catch {
        // Prevent user event listener errors from breaking message dispatch.
      }
    }
  })

  ws.addEventListener('close', () => {
    closed = true
    rejectAllPending(new Error('CDP WebSocket connection closed'))
  })

  function onAbortSignal() {
    rejectAllPending(new Error('Script execution was cancelled'))
    try {
      ws.close()
    } catch {
      // Ignore socket close error during abort.
    }
  }
  signal?.addEventListener?.('abort', onAbortSignal, { once: true })

  function rawSend(
    method,
    params = {},
    sessionId = null,
    customTimeoutMs = callTimeoutMs,
  ) {
    if (signal?.aborted) {
      return Promise.reject(new Error('Script execution was cancelled'))
    }
    if (closed) {
      return Promise.reject(new Error('CDP WebSocket connection is closed'))
    }
    if (!allowUnsafeCdp) {
      const blockReason = getStealthBlockReason(method)
      if (blockReason) {
        return Promise.reject(new Error(`[零暴露防线拦截] ${blockReason}`))
      }
    }

    const id = nextId++
    const message = sessionId ? { id, sessionId, method, params } : { id, method, params }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        const timeoutErr = new Error(`CDP ${method} timed out after ${customTimeoutMs}ms`)
        timeoutErr.name = 'TimeoutError'
        reject(timeoutErr)
      }, customTimeoutMs)
      pending.set(id, { resolve, reject, timer, method })
      try {
        ws.send(JSON.stringify(message))
      } catch (err) {
        clearTimeout(timer)
        pending.delete(id)
        reject(err)
      }
    })
  }

  function pageCall(method, params = {}, customTimeoutMs = callTimeoutMs) {
    if (!activeSessionId) {
      return Promise.reject(new Error('No page session is currently attached'))
    }
    return rawSend(method, params, activeSessionId, customTimeoutMs)
  }

  async function listPageTargets() {
    const { targetInfos = [] } = await rawSend('Target.getTargets')
    return targetInfos.filter(isAttachablePageTarget)
  }

  async function attachToTargetId(targetId) {
    if (activeSessionId && activeTargetId !== targetId) {
      await rawSend('Target.detachFromTarget', { sessionId: activeSessionId }).catch(
        () => {},
      )
      activeSessionId = null
      pointerState = null
    }
    const { sessionId } = await rawSend('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    if (!sessionId) {
      throw new Error('Target.attachToTarget returned no sessionId')
    }
    activeTargetId = targetId
    activeSessionId = sessionId
    // Match official ProxyShard/ShardBrowser cdp.rs lines 494-499: ONLY Page + DOM.
    await pageCall('Page.enable')
    await pageCall('DOM.enable')
    const { frameTree } = await pageCall('Page.getFrameTree').catch(() => ({}))
    if (typeof frameTree?.frame?.url === 'string') {
      lastKnownUrl = frameTree.frame.url
    }
    return { targetId, sessionId, url: lastKnownUrl }
  }

  try {
    const pages = await listPageTargets()
    let chosen = null
    if (typeof urlFilter === 'function') {
      chosen = pages.find((t) => urlFilter(String(t.url ?? ''), t)) ?? null
    } else if (urlFilter instanceof RegExp) {
      chosen = pages.find((t) => urlFilter.test(String(t.url ?? ''))) ?? null
    } else if (typeof urlFilter === 'string' && urlFilter) {
      chosen = pages.find((t) => String(t.url ?? '').includes(urlFilter)) ?? null
    }
    if (!chosen) {
      chosen =
        pages.find((t) => /^https?:\/\//i.test(String(t.url ?? ''))) ?? pages[0] ?? null
    }
    if (!chosen) {
      const created = await rawSend('Target.createTarget', { url: 'about:blank' })
      chosen = { targetId: created.targetId, url: 'about:blank', type: 'page' }
    }

    await attachToTargetId(chosen.targetId)

    if (verifyNativeShard) {
      try {
        const probe = await pageCall('Script.run', { source: '1' })
        if (probe?.result !== '1') {
          throw new Error(`unexpected Script.run probe result: ${JSON.stringify(probe)}`)
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        throw new Error(
          `当前窗口未启用 ShardBrowser 原生隐藏域 (Script.run / Motion.* 不可用: ${detail})。` +
            '请确认：1) 该 Profile 属于 ShardBrowser 工作区；2) 窗口是由脚本任务或自动化 API (cdp=true) 启动，而非在配置列表中普通手动启动。',
          { cause: err },
        )
      }
    }
  } catch (setupError) {
    signal?.removeEventListener?.('abort', onAbortSignal)
    try {
      ws.close()
    } catch {
      // Ignore cleanup error on failed setup.
    }
    throw setupError
  }

  async function currentUrl() {
    const { frameTree } = await pageCall('Page.getFrameTree')
    const url = frameTree?.frame?.url ?? lastKnownUrl ?? ''
    lastKnownUrl = url
    return url
  }

  async function viewportMetrics() {
    const metrics = await pageCall('Page.getLayoutMetrics')
    const visual = metrics?.cssVisualViewport ?? metrics?.visualViewport ?? {}
    const layout = metrics?.cssLayoutViewport ?? metrics?.layoutViewport ?? {}
    const width = Number(visual.clientWidth ?? layout.clientWidth ?? 1280)
    const height = Number(visual.clientHeight ?? layout.clientHeight ?? 720)
    const scrollX = Number(layout.pageX ?? visual.pageX ?? 0)
    const scrollY = Number(layout.pageY ?? visual.pageY ?? 0)
    return { width, height, scrollX, scrollY }
  }

  /**
   * Pierces open/closed shadow roots with `>>>` hops using pure DOM domain
   * calls (zero JS execution, zero `DOM.resolveNode`), ported from `cdp.rs`.
   */
  async function queryPiercing(selector) {
    const hops = parsePiercingHops(selector)
    const doc = await pageCall('DOM.getDocument', { depth: 0 })
    const rootId = doc?.root?.nodeId
    if (!rootId) return []

    let scope = [rootId]
    for (let i = 0; i < hops.length; i += 1) {
      const hop = hops[i]
      const next = []
      for (const nodeId of scope) {
        const found = await pageCall('DOM.querySelectorAll', {
          nodeId,
          selector: hop,
        }).catch(() => ({ nodeIds: [] }))
        if (Array.isArray(found?.nodeIds)) {
          for (const id of found.nodeIds) {
            if (typeof id === 'number' && id > 0) next.push(id)
          }
        }
      }
      if (i + 1 < hops.length) {
        const shadowHosts = []
        for (const nodeId of next) {
          const described = await pageCall('DOM.describeNode', { nodeId }).catch(
            () => null,
          )
          const roots = described?.node?.shadowRoots
          if (Array.isArray(roots)) {
            for (const sr of roots) {
              if (typeof sr?.nodeId === 'number') shadowHosts.push(sr.nodeId)
            }
          }
        }
        scope = shadowHosts
      } else {
        scope = next
      }
      if (scope.length === 0) break
    }
    return scope
  }

  async function getBoxByNodeId(nodeId) {
    const boxModel = await pageCall('DOM.getBoxModel', { nodeId }).catch(() => null)
    const quad = boxModel?.model?.content
    if (!Array.isArray(quad) || quad.length < 8) return null
    const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4
    const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4
    const width = Number(
      boxModel.model.width ?? Math.hypot(quad[2] - quad[0], quad[3] - quad[1]),
    )
    const height = Number(
      boxModel.model.height ?? Math.hypot(quad[6] - quad[0], quad[7] - quad[1]),
    )
    if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0) {
      return null
    }
    return { nodeId, x, y, width, height, quad }
  }

  async function getElementBox(selector) {
    const ids = await queryPiercing(selector)
    for (const nodeId of ids) {
      const box = await getBoxByNodeId(nodeId)
      if (box) return box
    }
    return null
  }

  async function exists(selector) {
    const ids = await queryPiercing(selector)
    return ids.length > 0
  }

  async function describeSelector(selector) {
    const ids = await queryPiercing(selector)
    const nodeId = ids[0]
    if (!nodeId) return null
    const { node } = await pageCall('DOM.describeNode', { nodeId, depth: 1 })
    if (!node) return null
    return {
      nodeId,
      backendNodeId: node.backendNodeId,
      nodeName: node.nodeName,
      localName: node.localName,
      attributes: parseAttributesList(node.attributes),
      childNodeCount: node.childNodeCount ?? 0,
    }
  }

  async function getOuterHTML(selector) {
    const ids = await queryPiercing(selector)
    const nodeId = ids[0]
    if (!nodeId) return null
    const { outerHTML } = await pageCall('DOM.getOuterHTML', { nodeId })
    return typeof outerHTML === 'string' ? outerHTML : null
  }

  async function waitForSelector(
    selector,
    { timeoutMs: waitMs = 15_000, pollMs = 120, visible = true } = {},
  ) {
    const deadline = Date.now() + waitMs
    while (Date.now() <= deadline) {
      if (signal?.aborted) throw new Error('Script execution was cancelled')
      if (visible) {
        const box = await getElementBox(selector)
        if (box) return box
      } else {
        const ids = await queryPiercing(selector)
        if (ids.length > 0) return { nodeId: ids[0] }
      }
      await sleep(pollMs, signal)
    }
    const timeoutErr = new Error(`等待选择器超时 (${waitMs}ms): ${selector}`)
    timeoutErr.name = 'TimeoutError'
    throw timeoutErr
  }

  async function scriptRun(source, { world } = {}) {
    if (typeof source !== 'string' || !source.trim()) {
      throw new Error('scriptRun requires non-empty JavaScript source')
    }
    const params = world === 'main' ? { source, world: 'main' } : { source }
    const out = await pageCall('Script.run', params)
    if (typeof out?.result !== 'string') return null
    try {
      return JSON.parse(out.result)
    } catch {
      return out.result
    }
  }

  async function readInputValue(selector) {
    const escaped = JSON.stringify(String(selector))
    return await scriptRun(
      `(() => {
        const hops = ${escaped}.split('>>>').map((s) => s.trim()).filter(Boolean);
        let root = document;
        let el = null;
        for (let i = 0; i < hops.length; i += 1) {
          el = root.querySelector(hops[i]);
          if (!el) return null;
          if (i + 1 < hops.length) {
            root = el.shadowRoot;
            if (!root) return null;
          }
        }
        if (!el) return null;
        if (el.type === 'checkbox' || el.type === 'radio') return Boolean(el.checked);
        return typeof el.value === 'string' ? el.value : (el.textContent ?? null);
      })()`,
    )
  }

  async function ensurePointer(origin = initialPointer) {
    if (!pointerState) {
      const startX = Number(origin?.x ?? 64)
      const startY = Number(origin?.y ?? 64)
      await pageCall('Motion.createPointer', { x: startX, y: startY })
      pointerState = { x: startX, y: startY }
      detectedTouchProfile = false
    }
    return pointerState
  }

  /**
   * Scrolls an off-screen element into the comfortable middle band of the
   * viewport using physical C++ `Motion.wheel` (or `Motion.touchSwipe` on phone
   * profiles) instead of JS `scrollIntoView()`.
   */
  async function scrollIntoView(
    selector,
    { timeoutMs: waitMs = 10_000, maxSteps = 14, marginRatio = 0.12 } = {},
  ) {
    await waitForSelector(selector, { timeoutMs: waitMs, visible: false })
    for (let step = 0; step < maxSteps; step += 1) {
      const box = await getElementBox(selector)
      const vp = await viewportMetrics()
      if (!box) {
        await sleep(100, signal)
        continue
      }
      const topBound = vp.height * marginRatio
      const bottomBound = vp.height * (1 - marginRatio)
      if (box.y >= topBound && box.y <= bottomBound && box.x >= 0 && box.x <= vp.width) {
        return box
      }
      const targetCenterY = vp.height * 0.5
      const rawDeltaY = box.y - targetCenterY
      const clampedDeltaY = Math.max(
        -Math.round(vp.height * 0.65),
        Math.min(Math.round(vp.height * 0.65), Math.round(rawDeltaY)),
      )
      if (Math.abs(clampedDeltaY) < 8) {
        return box
      }
      if (detectedTouchProfile === true) {
        const midX = Math.round(vp.width * 0.5)
        const fromY =
          clampedDeltaY > 0 ? Math.round(vp.height * 0.72) : Math.round(vp.height * 0.28)
        const toY = Math.max(24, Math.min(vp.height - 24, fromY - clampedDeltaY))
        await pageCall('Motion.touchSwipe', {
          fromX: midX,
          fromY,
          toX: midX,
          toY,
        })
      } else {
        try {
          if (!pointerState) {
            await ensurePointer({
              x: Math.round(vp.width * 0.5),
              y: Math.round(vp.height * 0.5),
            })
          }
          await pageCall('Motion.wheel', { deltaY: clampedDeltaY })
        } catch (err) {
          if (/touchscreen|pointer/i.test(String(err?.message ?? ''))) {
            detectedTouchProfile = true
            continue
          }
          throw err
        }
      }
      await sleep(80, signal)
    }
    const finalBox = await getElementBox(selector)
    if (!finalBox) {
      throw new Error(`无法定位或滚动到元素: ${selector}`)
    }
    return finalBox
  }

  const motion = {
    get cursor() {
      return pointerState ? { ...pointerState } : null
    },

    async createPointer(x, y, { paceScale, seed } = {}) {
      const params = { x, y }
      if (typeof paceScale === 'number') params.paceScale = paceScale
      if (typeof seed === 'number') params.seed = seed
      await pageCall('Motion.createPointer', params)
      pointerState = { x, y }
      detectedTouchProfile = false
      return pointerState
    },

    async destroyPointer() {
      await pageCall('Motion.destroyPointer', {})
      pointerState = null
    },

    async glideTo(x, y, { targetWidth } = {}) {
      await ensurePointer()
      const params = { x, y }
      if (typeof targetWidth === 'number' && targetWidth > 0) {
        params.targetWidth = targetWidth
      }
      const res = await pageCall('Motion.glideTo', params)
      pointerState = { x, y }
      return { x, y, durationMs: res?.durationMs ?? 0 }
    },

    async moveTo(selector, { timeoutMs: waitMs = 15_000, scroll = true } = {}) {
      const box = scroll
        ? await scrollIntoView(selector, { timeoutMs: waitMs })
        : await waitForSelector(selector, { timeoutMs: waitMs, visible: true })
      const glide = await this.glideTo(box.x, box.y, { targetWidth: box.width })
      return { box, durationMs: glide.durationMs }
    },

    async tap({ button = 'left', clickCount = 1 } = {}) {
      await ensurePointer()
      const res = await pageCall('Motion.tap', { button, clickCount })
      return { durationMs: res?.durationMs ?? 0 }
    },

    async click(
      selector,
      { button = 'left', clickCount = 1, timeoutMs: waitMs = 15_000, scroll = true } = {},
    ) {
      try {
        const { box, durationMs: moveMs } = await this.moveTo(selector, {
          timeoutMs: waitMs,
          scroll,
        })
        const tapRes = await this.tap({ button, clickCount })
        return {
          mode: 'pointer',
          box,
          durationMs: moveMs + tapRes.durationMs,
        }
      } catch (err) {
        if (/touchscreen|refuses every pointer/i.test(String(err?.message ?? ''))) {
          detectedTouchProfile = true
          const box = scroll
            ? await scrollIntoView(selector, { timeoutMs: waitMs })
            : await waitForSelector(selector, { timeoutMs: waitMs, visible: true })
          const res = await this.touchTap(box.x, box.y, {
            targetWidth: box.width,
            tapCount: clickCount,
          })
          return {
            mode: 'touch',
            box,
            durationMs: res.durationMs,
          }
        }
        throw err
      }
    },

    async doubleClick(selector, opts = {}) {
      return this.click(selector, { ...opts, clickCount: 2 })
    },

    async rightClick(selector, opts = {}) {
      return this.click(selector, { ...opts, button: 'right', clickCount: 1 })
    },

    async dragTo(x, y, { targetWidth, button = 'left' } = {}) {
      await ensurePointer()
      const params = { x, y, button }
      if (typeof targetWidth === 'number' && targetWidth > 0) {
        params.targetWidth = targetWidth
      }
      const res = await pageCall('Motion.dragTo', params)
      pointerState = { x, y }
      return { x, y, durationMs: res?.durationMs ?? 0 }
    },

    async drag(
      fromSelector,
      toSelector,
      { button = 'left', timeoutMs: waitMs = 15_000 } = {},
    ) {
      await this.moveTo(fromSelector, { timeoutMs: waitMs })
      const toBox = await waitForSelector(toSelector, {
        timeoutMs: waitMs,
        visible: true,
      })
      return this.dragTo(toBox.x, toBox.y, { targetWidth: toBox.width, button })
    },

    async wheel(deltaY, deltaX = 0) {
      await ensurePointer()
      const res = await pageCall('Motion.wheel', {
        deltaY,
        ...(deltaX ? { deltaX } : {}),
      })
      return { durationMs: res?.durationMs ?? 0 }
    },

    async enterText(text, { allowTypos = false } = {}) {
      const res = await pageCall('Motion.enterText', {
        text: String(text ?? ''),
        allowTypos: Boolean(allowTypos),
      })
      return { durationMs: res?.durationMs ?? 0 }
    },

    async pressKey(key, modifiers = []) {
      const params = { key }
      if (Array.isArray(modifiers) && modifiers.length > 0) {
        params.modifiers = modifiers
      }
      const res = await pageCall('Motion.pressKey', params)
      return { durationMs: res?.durationMs ?? 0 }
    },

    async clearFocusedInput() {
      const isMacClaim = await scriptRun(`navigator.platform.includes('Mac')`).catch(
        () => process.platform === 'darwin',
      )
      await this.pressKey('a', [isMacClaim ? 'Meta' : 'Control'])
      await this.pressKey('Backspace')
    },

    async fill(
      selector,
      text,
      {
        clear = false,
        allowTypos = false,
        timeoutMs: waitMs = 15_000,
        scroll = true,
      } = {},
    ) {
      const clicked = await this.click(selector, { timeoutMs: waitMs, scroll })
      if (clear) {
        await this.clearFocusedInput()
      }
      const typed = await this.enterText(text, { allowTypos })
      return {
        box: clicked.box,
        mode: clicked.mode,
        durationMs: clicked.durationMs + typed.durationMs,
      }
    },

    // ---- Mobile / touchscreen Profile gestures ----
    async touchTap(x, y, { targetWidth, tapCount = 1 } = {}) {
      detectedTouchProfile = true
      const params = { x, y, tapCount }
      if (typeof targetWidth === 'number' && targetWidth > 0) {
        params.targetWidth = targetWidth
      }
      const res = await pageCall('Motion.touchTap', params)
      return { durationMs: res?.durationMs ?? 0 }
    },

    async touchLongPress(x, y, { holdMs } = {}) {
      detectedTouchProfile = true
      const params = { x, y }
      if (typeof holdMs === 'number') params.holdMs = holdMs
      const res = await pageCall('Motion.touchLongPress', params)
      return { durationMs: res?.durationMs ?? 0 }
    },

    async touchSwipe(from, to, { flick } = {}) {
      detectedTouchProfile = true
      const params = {
        fromX: from.x ?? from[0],
        fromY: from.y ?? from[1],
        toX: to.x ?? to[0],
        toY: to.y ?? to[1],
      }
      if (typeof flick === 'boolean') params.flick = flick
      const res = await pageCall('Motion.touchSwipe', params)
      return { durationMs: res?.durationMs ?? 0 }
    },

    async touchDrag(from, to, { holdMs } = {}) {
      detectedTouchProfile = true
      const params = {
        fromX: from.x ?? from[0],
        fromY: from.y ?? from[1],
        toX: to.x ?? to[0],
        toY: to.y ?? to[1],
      }
      if (typeof holdMs === 'number') params.holdMs = holdMs
      const res = await pageCall('Motion.touchDrag', params)
      return { durationMs: res?.durationMs ?? 0 }
    },

    async pinch(x, y, scale, { rotation } = {}) {
      detectedTouchProfile = true
      const params = { x, y, scale }
      if (typeof rotation === 'number') params.rotation = rotation
      const res = await pageCall('Motion.pinch', params)
      return { durationMs: res?.durationMs ?? 0 }
    },

    async setOrientation(angle, { turnMs } = {}) {
      detectedTouchProfile = true
      const params = { angle }
      if (typeof turnMs === 'number') params.turnMs = turnMs
      return pageCall('Motion.setOrientation', params)
    },
  }

  const traffic = {
    async observe(enabled = true) {
      return pageCall('Traffic.observe', { enabled: Boolean(enabled) })
    },
    async list() {
      return pageCall('Traffic.list', {})
    },
    async clear() {
      return pageCall('Traffic.clear', {})
    },
    async setProxy(proxyUrl = '') {
      const trimmed = String(proxyUrl ?? '').trim()
      return pageCall('Traffic.setProxy', trimmed ? { proxy: trimmed } : {})
    },
  }

  return {
    get sessionId() {
      return activeSessionId
    },
    get targetId() {
      return activeTargetId
    },
    url() {
      return lastKnownUrl
    },
    currentUrl,
    viewportMetrics,
    listPageTargets,
    async attachPage({ targetId, urlIncludes } = {}) {
      if (targetId) {
        return attachToTargetId(targetId)
      }
      const pages = await listPageTargets()
      const match = urlIncludes
        ? pages.find((p) => String(p.url ?? '').includes(urlIncludes))
        : pages[0]
      if (!match) {
        throw new Error(`未找到匹配的页面标签页 (${urlIncludes ?? 'any'})`)
      }
      return attachToTargetId(match.targetId)
    },
    send: rawSend,
    pageCall,
    onEvent(handler) {
      eventListeners.add(handler)
      return () => eventListeners.delete(handler)
    },
    async goto(url, { timeoutMs: navMs = 30_000, waitUntil = 'load' } = {}) {
      const targetEvent =
        waitUntil === 'domcontentloaded'
          ? 'Page.domContentEventFired'
          : 'Page.loadEventFired'
      let removeListener = null
      const waited =
        waitUntil === 'commit'
          ? Promise.resolve()
          : new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                removeListener?.()
                const err = new Error(`页面导航超时 (${navMs}ms): ${url}`)
                err.name = 'TimeoutError'
                reject(err)
              }, navMs)
              const handler = (frame) => {
                if (frame.sessionId === activeSessionId && frame.method === targetEvent) {
                  clearTimeout(timer)
                  removeListener?.()
                  resolve()
                }
              }
              eventListeners.add(handler)
              removeListener = () => eventListeners.delete(handler)
            })
      const navResult = await pageCall('Page.navigate', { url }, navMs)
      if (navResult?.errorText) {
        removeListener?.()
        throw new Error(`页面导航失败 (${url}): ${navResult.errorText}`)
      }
      await waited
      await currentUrl().catch(() => {})
      return navResult
    },
    async waitForUrl(matcher, { timeoutMs: waitMs = 20_000, pollMs = 150 } = {}) {
      const matches = (u) => {
        if (typeof matcher === 'function') return Boolean(matcher(u))
        if (matcher instanceof RegExp) return matcher.test(u)
        if (typeof matcher === 'string') return u.includes(matcher)
        return false
      }
      const deadline = Date.now() + waitMs
      while (Date.now() <= deadline) {
        const u = await currentUrl()
        if (matches(u)) return u
        await sleep(pollMs, signal)
      }
      const err = new Error(`等待 URL 跳转超时 (${waitMs}ms)`)
      err.name = 'TimeoutError'
      throw err
    },
    async screenshot({ format = 'png', quality } = {}) {
      const params = { format }
      if (typeof quality === 'number') params.quality = quality
      const { data } = await pageCall('Page.captureScreenshot', params)
      return data
    },
    queryPiercing,
    exists,
    describeSelector,
    getOuterHTML,
    getElementBox,
    waitForSelector,
    scrollIntoView,
    scriptRun,
    readInputValue,
    motion,
    traffic,
    async disconnect() {
      signal?.removeEventListener?.('abort', onAbortSignal)
      eventListeners.clear()
      if (!closed && activeSessionId) {
        const sid = activeSessionId
        activeSessionId = null
        await rawSend('Target.detachFromTarget', { sessionId: sid }, null, 1500).catch(
          () => {},
        )
      }
      rejectAllPending(new Error('ShardMotion session disconnected'))
      if (!closed) {
        closed = true
        try {
          ws.close()
        } catch {
          // Ignore socket teardown error.
        }
      }
    },
  }
}
