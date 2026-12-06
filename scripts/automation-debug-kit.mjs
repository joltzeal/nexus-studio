import { createApiClient } from '../packages/automation-mcp/client.js'

const DEFAULT_SLEEP = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

function requireConnectionId(explicit, fallback) {
  const value = explicit ?? fallback
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('connectionId is required (pass it in options or createDebugKit)')
  }
  return value
}

function asTimestampMs(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/**
 * Local debugging kit for driving Raccoon profiles over CDP while fetching live
 * dynamic data (mailboxes, SIM8 numbers, OTP codes, accounts) from installed
 * Raccoon plugins via the loopback automation HTTP API.
 *
 * Credentials are read from explicit arguments or `RACCOON_AUTOMATION_API` /
 * `RACCOON_AUTOMATION_TOKEN` environment variables; never store tokens in code.
 */
export function createDebugKit({
  endpoint = process.env.RACCOON_AUTOMATION_API,
  token = process.env.RACCOON_AUTOMATION_TOKEN,
  connectionId: defaultConnectionId,
  fetchImpl = fetch,
  sleep = DEFAULT_SLEEP,
  now = () => Date.now(),
} = {}) {
  const api = createApiClient({ endpoint, token, fetchImpl })

  async function callPlugin(pluginId, method, payload = {}, options = {}) {
    const body = {
      method,
      payload,
      ...(options.capability !== undefined ? { capability: options.capability } : {}),
      ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
      ...(options.expectedIdentity !== undefined
        ? { expectedIdentity: options.expectedIdentity }
        : {}),
    }
    return api.callPlugin(pluginId, body)
  }

  async function getProfileCdp(profileId, connectionId) {
    const scope = requireConnectionId(connectionId, defaultConnectionId)
    return api(`/profiles/${encodeURIComponent(profileId)}/cdp`, {
      connectionId: scope,
    })
  }

  /**
   * Reuses the live CDP endpoint of an already-running Profile when available
   * (so breakpoint restarts keep the current page open), falling back to
   * `POST /profiles/:id/start` with `cdp: true` when the Profile is stopped.
   */
  async function ensureProfileCdp(
    profileId,
    { connectionId, password, headless, confirmDirect } = {},
  ) {
    const scope = requireConnectionId(connectionId, defaultConnectionId)
    try {
      const existing = await getProfileCdp(profileId, scope)
      if (existing?.cdp?.web_socket_debugger_url) {
        return { reused: true, cdp: existing.cdp, raw: existing }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (
        /^(scope_mismatch|profile_missing|profile_trashed|unsupported|password_required):/i.test(
          message,
        )
      ) {
        throw error
      }
    }
    const body = {
      cdp: true,
      ...(password !== undefined ? { password } : {}),
      ...(headless !== undefined ? { headless } : {}),
      ...(confirmDirect !== undefined ? { confirmDirect } : {}),
    }
    const started = await api(`/profiles/${encodeURIComponent(profileId)}/start`, {
      connectionId: scope,
      method: 'POST',
      body,
    })
    if (!started?.cdp?.web_socket_debugger_url) {
      throw new Error('Profile started without exposing a CDP WebSocket endpoint')
    }
    return { reused: false, cdp: started.cdp, raw: started }
  }

  async function stopProfile(profileId, connectionId) {
    const scope = requireConnectionId(connectionId, defaultConnectionId)
    return api(`/profiles/${encodeURIComponent(profileId)}/stop`, {
      connectionId: scope,
      method: 'POST',
    })
  }

  async function listEmails(payload = {}) {
    return callPlugin('studio.email', 'email.accounts.list', payload)
  }

  async function listSim8Records(query) {
    const payload = query ? { query } : {}
    return callPlugin('studio.sim8', 'sim8.records.list', payload)
  }

  /**
   * Polls `studio.sim8` (`sim8.sms.read`) until a verification code arrives.
   * Pass `{ tel }` or `{ url }` matching the plugin's strict schema.
   */
  async function waitForSim8Sms(
    target,
    {
      timeoutMs = 120_000,
      intervalMs = 3_000,
      previousCode = null,
      previousBody = null,
      signal,
    } = {},
  ) {
    if (!target || typeof target !== 'object' || (!target.tel && !target.url)) {
      throw new Error('waitForSim8Sms requires { tel } or { url }')
    }
    const payload = target.tel ? { tel: target.tel } : { url: target.url }
    const deadline = now() + timeoutMs
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
      const response = await callPlugin('studio.sim8', 'sim8.sms.read', payload)
      const result = response?.result ?? null
      const code = result?.code ?? null
      const body = result?.body ?? ''
      const changed =
        (previousCode === null || code !== previousCode) &&
        (previousBody === null || body !== previousBody)
      if (code && changed) {
        return { tel: response.tel ?? target.tel ?? '', code, result }
      }
      if (now() >= deadline) {
        throw new Error(`Timed out waiting for SIM8 SMS after ${timeoutMs}ms`)
      }
      await sleep(Math.min(intervalMs, Math.max(1, deadline - now())), signal)
    }
  }

  /**
   * Polls `studio.email` (`email.receive.queue` + `email.messages.list` +
   * `email.messages.get`) until a matching message arrives.
   */
  async function waitForEmailMessage(
    accountId,
    {
      folders = ['inbox', 'junkemail'],
      expectedEmail,
      since,
      match,
      queueReceive = true,
      timeoutMs = 120_000,
      intervalMs = 4_000,
      signal,
    } = {},
  ) {
    if (typeof accountId !== 'string' || !accountId.trim()) {
      throw new Error('waitForEmailMessage requires a mailbox accountId')
    }
    const sinceMs = asTimestampMs(since)
    const seen = new Set()
    const deadline = now() + timeoutMs
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
      if (queueReceive) {
        await callPlugin('studio.email', 'email.receive.queue', {
          ids: [accountId],
        }).catch(() => {})
      }
      for (const folder of folders) {
        const listPayload = {
          accountId,
          folder,
          ...(expectedEmail ? { expectedEmail } : {}),
        }
        const page = await callPlugin('studio.email', 'email.messages.list', listPayload)
        for (const item of page?.items ?? []) {
          const key = `${folder}:${item.id}`
          if (seen.has(key)) continue
          const receivedMs = asTimestampMs(item.receivedAt)
          if (sinceMs !== null && receivedMs !== null && receivedMs < sinceMs) {
            seen.add(key)
            continue
          }
          const detail = await callPlugin('studio.email', 'email.messages.get', {
            accountId,
            folder,
            messageId: item.id,
            ...(expectedEmail ? { expectedEmail } : {}),
          })
          seen.add(key)
          const matched = matchMessage(detail, match)
          if (matched.ok) {
            return { folder, message: detail, match: matched.result }
          }
        }
      }
      if (now() >= deadline) {
        throw new Error(
          `Timed out waiting for email on ${accountId} after ${timeoutMs}ms`,
        )
      }
      await sleep(Math.min(intervalMs, Math.max(1, deadline - now())), signal)
    }
  }

  return {
    api,
    listConnections: () => api.listConnections(),
    listPlugins: () => api.listPlugins(),
    callPlugin,
    getProfileCdp,
    ensureProfileCdp,
    stopProfile,
    listEmails,
    listSim8Records,
    waitForSim8Sms,
    waitForEmailMessage,
  }
}

function matchMessage(detail, match) {
  if (match === undefined) return { ok: true, result: null }
  if (typeof match === 'function') {
    const result = match(detail)
    return { ok: Boolean(result), result }
  }
  if (match instanceof RegExp) {
    const haystack = [detail?.subject ?? '', detail?.body ?? '', detail?.html ?? ''].join(
      '\n',
    )
    const hit = match.exec(haystack)
    return { ok: hit !== null, result: hit }
  }
  throw new Error('match must be a RegExp or predicate function')
}

/**
 * Wraps a Playwright/Patchright CDPSession for ShardBrowser's native Motion
 * and Script domains, letting breakpoint-debugged scripts use human-like input
 * and isolated-world JS execution without leaving standard Playwright flows.
 */
export function createShardMotion(cdpSession) {
  return {
    async clickPoint(x, y, { button = 'left', clickCount = 1 } = {}) {
      await cdpSession.send('Motion.createPointer', { x, y })
      await cdpSession.send('Motion.glideTo', { x, y })
      await cdpSession.send('Motion.tap', { button, clickCount })
    },
    async clickLocator(locator, options) {
      const box = await locator.boundingBox()
      if (!box) throw new Error('Locator has no visible bounding box')
      await this.clickPoint(box.x + box.width / 2, box.y + box.height / 2, options)
    },
    async enterText(text) {
      await cdpSession.send('Motion.enterText', { text })
    },
    async runScript(source, world = 'isolated') {
      return cdpSession.send('Script.run', { source, world })
    },
  }
}
