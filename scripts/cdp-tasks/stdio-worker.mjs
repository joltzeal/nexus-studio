import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { format } from 'node:util'

import { connectShardMotion } from './shard-motion.mjs'

/**
 * Self-contained stdio JSON-line worker used by Raccoon's Rust ScriptTaskService
 * (embedded via `include_str!` so packaged builds have zero repo-file dependency).
 *
 * Protocol:
 * - Rust -> Worker (stdin):
 *   - `{"type":"init","entryPath":...,"taskId":...,"connectionId":...,"profileId":...,"cdpWsUrl":...,"dryRun":true,"timeoutMs":60000,"fields":{...}}`
 *   - `{"type":"plugin.response","requestId":...,"ok":true,"result":...}` or `{"ok":false,"error":{"code":...,"message":...}}`
 *   - `{"type":"cancel"}`
 * - Worker -> Rust (stdout):
 *   - `{"type":"log","message":...}`
 *   - `{"type":"plugin.call","requestId":...,"pluginId":...,"method":...,"payload":...,"capability":...}`
 *   - `{"type":"result","status":...,"currentUrl":...,"output":...,"error":...}`
 */

const VALID_RESULT_STATUSES = new Set([
  'dry_run_ok',
  'completed',
  'validation_error',
  'blocked',
  'profile_error',
  'cancelled',
  'timeout',
  'failed',
])

const writeRawStdout = process.stdout.write.bind(process.stdout)

function sendFrame(frame) {
  writeRawStdout(`${JSON.stringify(frame)}\n`)
}

function sendLog(level, args) {
  const rendered = format(...args).trim()
  if (!rendered) return
  const prefix = level === 'info' ? '' : `[${level}] `
  sendFrame({ type: 'log', message: `${prefix}${rendered}`.slice(0, 2000) })
}

// Redirect console methods so user scripts never corrupt the stdout JSON-line channel.
console.log = (...args) => sendLog('info', args)
console.info = (...args) => sendLog('info', args)
console.warn = (...args) => sendLog('warn', args)
console.error = (...args) => sendLog('error', args)

async function loadPlaywrightCore() {
  const explicitEntry = process.env.RACCOON_PLAYWRIGHT_ENTRY
  if (explicitEntry) {
    return await import(pathToFileURL(explicitEntry).href)
  }
  const runtimeBase = process.env.RACCOON_RUNTIME_PACKAGE_JSON
  if (runtimeBase) {
    const req = createRequire(pathToFileURL(runtimeBase).href)
    const resolved = req.resolve('playwright-core')
    return await import(pathToFileURL(resolved).href)
  }
  return await import('playwright-core')
}

function isUsablePageUrl(url) {
  return (
    typeof url === 'string' &&
    (url === '' ||
      url === 'about:blank' ||
      url.startsWith('http://') ||
      url.startsWith('https://'))
  )
}

async function openCdpSession(
  wsUrl,
  { reuseExistingPage = true, timeoutMs = 15_000 } = {},
) {
  const pw = await loadPlaywrightCore()
  const chromium = pw?.chromium ?? pw?.default?.chromium
  if (!chromium || typeof chromium.connectOverCDP !== 'function') {
    throw new Error('playwright-core chromium.connectOverCDP is unavailable')
  }
  const browser = await chromium.connectOverCDP(wsUrl, { timeout: timeoutMs })
  const contexts = browser.contexts()
  const context = contexts[0] ?? (await browser.newContext())
  let page = null
  if (reuseExistingPage) {
    const pages = context.pages().filter((candidate) => !candidate.isClosed?.())
    page = pages.find((candidate) => isUsablePageUrl(candidate.url())) ?? pages[0] ?? null
  }
  if (!page) {
    page = await context.newPage()
  }
  return {
    browser,
    context,
    page,
    async disconnect() {
      try {
        await browser.close()
      } catch {
        // Ignore disconnect errors on teardown.
      }
    },
  }
}

const pendingPluginCalls = new Map()
const abortController = new AbortController()
let initialized = false

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})

rl.on('close', () => {
  abortController.abort(new Error('Host closed stdin'))
  for (const [, pending] of pendingPluginCalls) {
    pending.reject(new Error('Host connection closed while awaiting plugin response'))
  }
  pendingPluginCalls.clear()
})

async function executeInit(initFrame) {
  const trackedSessions = []
  let lastObservedPage = null
  let sessionMode = null // 'playwright' | 'shard-motion'

  const getObservedUrl = () => lastObservedPage?.url?.() ?? null

  const ctx = {
    taskId: initFrame.taskId,
    connectionId: initFrame.connectionId,
    profileId: initFrame.profileId,
    cdpWsUrl: initFrame.cdpWsUrl,
    dryRun: initFrame.dryRun !== false,
    fields: initFrame.fields ?? {},
    signal: abortController.signal,
    log(message) {
      sendLog('info', [message])
    },
    async connectCdp(options = {}) {
      if (abortController.signal.aborted) {
        throw new Error('Script execution was cancelled')
      }
      if (sessionMode === 'shard-motion') {
        throw new Error(
          '[零暴露防线拦截] 当前任务已启用 connectShardMotion (零 Runtime.enable 模式)，禁止混用 connectCdp (playwright-core 会自动广播 Runtime.enable 导致暴露)',
        )
      }
      sessionMode = 'playwright'
      const session = await openCdpSession(initFrame.cdpWsUrl, {
        timeoutMs: options.timeoutMs ?? Math.min(initFrame.timeoutMs ?? 30_000, 30_000),
        reuseExistingPage: options.reuseExistingPage !== false,
      })
      trackedSessions.push(session)
      lastObservedPage = session.page
      return session
    },
    async connectShardMotion(options = {}) {
      if (abortController.signal.aborted) {
        throw new Error('Script execution was cancelled')
      }
      if (sessionMode === 'playwright') {
        throw new Error(
          '[零暴露防线拦截] 当前任务已调用过 connectCdp (playwright-core 已激活 Runtime.enable)，请移除 connectCdp 并仅使用 connectShardMotion',
        )
      }
      sessionMode = 'shard-motion'
      const session = await connectShardMotion(initFrame.cdpWsUrl, {
        ...options,
        signal: options.signal ?? abortController.signal,
        timeoutMs: options.timeoutMs ?? Math.min(initFrame.timeoutMs ?? 15_000, 30_000),
      })
      trackedSessions.push(session)
      lastObservedPage = session
      return session
    },
    async callPlugin(pluginId, method, payload = {}, options = {}) {
      if (abortController.signal.aborted) {
        throw new Error('Script execution was cancelled')
      }
      const requestId = randomUUID()
      return await new Promise((resolve, reject) => {
        pendingPluginCalls.set(requestId, { resolve, reject })
        sendFrame({
          type: 'plugin.call',
          requestId,
          pluginId,
          method,
          payload,
          ...(options.capability ? { capability: options.capability } : {}),
        })
      })
    },
  }

  try {
    const mod = await import(pathToFileURL(initFrame.entryPath).href)
    const runner =
      typeof mod.run === 'function'
        ? mod.run
        : typeof mod.default === 'function'
          ? mod.default
          : null
    if (!runner) {
      throw new Error(
        `Script entry "${initFrame.entryPath}" must export an async function run(fields, ctx)`,
      )
    }

    const rawOutcome = await runner(ctx.fields, ctx)
    if (abortController.signal.aborted) {
      sendFrame({
        type: 'result',
        status: 'cancelled',
        currentUrl: getObservedUrl(),
        output: null,
        error: { code: 'cancelled', message: 'Script execution was cancelled' },
      })
      return
    }

    if (
      rawOutcome &&
      typeof rawOutcome === 'object' &&
      !Array.isArray(rawOutcome) &&
      typeof rawOutcome.status === 'string' &&
      VALID_RESULT_STATUSES.has(rawOutcome.status)
    ) {
      sendFrame({
        type: 'result',
        status: rawOutcome.status,
        currentUrl:
          typeof rawOutcome.currentUrl === 'string'
            ? rawOutcome.currentUrl
            : getObservedUrl(),
        output:
          rawOutcome.output && typeof rawOutcome.output === 'object'
            ? rawOutcome.output
            : null,
        error:
          rawOutcome.error && typeof rawOutcome.error === 'object'
            ? {
                code: String(rawOutcome.error.code ?? rawOutcome.status),
                message: String(rawOutcome.error.message ?? 'Script reported an error'),
              }
            : null,
      })
      return
    }

    const normalizedOutput =
      rawOutcome && typeof rawOutcome === 'object' && !Array.isArray(rawOutcome)
        ? rawOutcome
        : { value: rawOutcome ?? null }

    sendFrame({
      type: 'result',
      status: ctx.dryRun ? 'dry_run_ok' : 'completed',
      currentUrl: getObservedUrl(),
      output: normalizedOutput,
      error: null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const isCancelled = abortController.signal.aborted
    const isTimeout =
      !isCancelled &&
      ((error instanceof Error && error.name === 'TimeoutError') ||
        /\btimeout\b|\btimed out\b/i.test(message))
    sendFrame({
      type: 'result',
      status: isCancelled ? 'cancelled' : isTimeout ? 'timeout' : 'failed',
      currentUrl: getObservedUrl(),
      output: null,
      error: {
        code: isCancelled ? 'cancelled' : isTimeout ? 'timeout' : 'script_exception',
        message,
      },
    })
  } finally {
    for (const session of trackedSessions) {
      await session.disconnect()
    }
    rl.close()
  }
}

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let frame
  try {
    frame = JSON.parse(trimmed)
  } catch {
    return
  }
  if (frame.type === 'init' && !initialized) {
    initialized = true
    void executeInit(frame)
    return
  }
  if (frame.type === 'cancel') {
    abortController.abort(new Error('Cancelled by host'))
    return
  }
  if (frame.type === 'plugin.response' && typeof frame.requestId === 'string') {
    const pending = pendingPluginCalls.get(frame.requestId)
    if (!pending) return
    pendingPluginCalls.delete(frame.requestId)
    if (frame.ok) {
      pending.resolve(frame.result)
    } else {
      const code = frame.error?.code ?? 'plugin_error'
      const msg = frame.error?.message ?? 'Plugin call failed'
      pending.reject(new Error(`${code}: ${msg}`))
    }
  }
})
