// SPDX-License-Identifier: MIT
// HTTP bridge adapted from ProxyShard/ShardBrowser mcp/index.js at
// 99e780e2e685e5b3b5357c5baee8796e10b3ce1e. See LICENSE.upstream.

/** The endpoint is supplied explicitly because Rust defaults to an ephemeral port. */
export function createApiClient({ endpoint, token, fetchImpl = fetch }) {
  let base
  try {
    base = new URL(endpoint)
  } catch {
    throw new Error('RACCOON_AUTOMATION_API must be an explicit loopback HTTP URL')
  }
  if (
    base.protocol !== 'http:' ||
    base.hostname !== '127.0.0.1' ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      'RACCOON_AUTOMATION_API must use http://127.0.0.1 with the listener port',
    )
  }
  if (typeof token !== 'string' || !token.trim() || /\s/.test(token)) {
    throw new Error(
      'RACCOON_AUTOMATION_TOKEN must contain the desktop-issued Bearer token',
    )
  }

  async function send(url, { method = 'GET', body } = {}) {
    let response
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
      })
    } catch {
      throw new Error(
        'The local automation request did not return a result. Reconcile its state before retrying a write with side effects.',
      )
    }
    let data
    try {
      data = await response.json()
    } catch {
      throw new Error(
        `The automation API returned an invalid response (HTTP ${response.status})`,
      )
    }
    if (!response.ok) {
      const code = typeof data?.code === 'string' ? data.code : `http_${response.status}`
      const message =
        typeof data?.error === 'string' ? data.error : 'Automation request failed'
      throw new Error(`${code}: ${message}`)
    }
    return data
  }

  async function listConnections() {
    const url = new URL(base)
    url.pathname = '/connections'
    return send(url)
  }

  function validatePluginId(pluginId) {
    if (
      typeof pluginId !== 'string' ||
      !pluginId ||
      pluginId.length > 128 ||
      pluginId.trim() !== pluginId ||
      pluginId === '.' ||
      pluginId === '..' ||
      pluginId.includes('/') ||
      pluginId.includes('\\') ||
      Array.from(pluginId).some(
        (character) => character.codePointAt(0) < 32 || character.codePointAt(0) === 127,
      )
    ) {
      throw new Error('Invalid plugin id')
    }
  }

  async function listPlugins() {
    const url = new URL(base)
    url.pathname = '/plugins'
    return send(url)
  }

  async function callPlugin(pluginId, body) {
    validatePluginId(pluginId)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Invalid plugin call body')
    }
    const url = new URL(base)
    url.pathname = `/plugins/${encodeURIComponent(pluginId)}/call`
    return send(url, { method: 'POST', body })
  }

  async function api(path, { connectionId, method = 'GET', body, query } = {}) {
    if (path === '/connections') {
      if (
        method !== 'GET' ||
        connectionId !== undefined ||
        body !== undefined ||
        query !== undefined
      ) {
        throw new Error('Invalid automation query')
      }
      return listConnections()
    }
    if (path === '/plugins') {
      if (
        method !== 'GET' ||
        connectionId !== undefined ||
        body !== undefined ||
        query !== undefined
      ) {
        throw new Error('Invalid automation query')
      }
      return listPlugins()
    }
    const pluginCallMatch = /^\/plugins\/([^/]+)\/call$/.exec(path)
    if (pluginCallMatch) {
      if (method !== 'POST' || connectionId !== undefined || query !== undefined) {
        throw new Error('Invalid automation query')
      }
      let decoded
      try {
        decoded = decodeURIComponent(pluginCallMatch[1])
      } catch {
        throw new Error('Invalid plugin id')
      }
      return callPlugin(decoded, body)
    }
    if (
      typeof connectionId !== 'string' ||
      !connectionId ||
      connectionId.length > 256 ||
      connectionId.trim() !== connectionId ||
      Array.from(connectionId).some(
        (character) => character.codePointAt(0) < 32 || character.codePointAt(0) === 127,
      )
    ) {
      throw new Error('Every automation request requires an explicit connectionId')
    }
    if (!acceptedRoute(path)) {
      throw new Error('Invalid automation route')
    }
    const url = new URL(base)
    url.pathname = path
    url.searchParams.set('connectionId', connectionId)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (
        !/^[A-Za-z][A-Za-z0-9]*$/.test(key) ||
        key === 'connectionId' ||
        !['string', 'number', 'boolean'].includes(typeof value)
      ) {
        throw new Error('Invalid automation query')
      }
      url.searchParams.set(key, String(value))
    }
    return send(url, { method, body })
  }

  api.listConnections = listConnections
  api.listPlugins = listPlugins
  api.callPlugin = callPlugin
  return api
}

function acceptedRoute(path) {
  if (typeof path !== 'string' || path.includes('?') || path.includes('#')) {
    return false
  }
  if (path.startsWith('/automation/')) {
    return true
  }
  if (
    path === '/profiles' ||
    path === '/running' ||
    path === '/trash' ||
    path === '/folders' ||
    path === '/tags' ||
    path === '/templates' ||
    path === '/fingerprints' ||
    path === '/fingerprint/new' ||
    path === '/proxies' ||
    path === '/extensions' ||
    path === '/extensions/updates' ||
    path === '/extensions/updates/check' ||
    path === '/extensions/updates/apply' ||
    path === '/bookmarks'
  ) {
    return true
  }
  return (
    /^\/profiles\/[^/]+$/.test(path) ||
    /^\/profiles\/[^/]+\/(?:start|stop|launch-cancel|cdp)$/.test(path) ||
    /^\/profiles\/[^/]+\/cookies$/.test(path) ||
    /^\/profiles\/[^/]+\/clear-data$/.test(path) ||
    /^\/profiles\/[^/]+\/tags$/.test(path) ||
    /^\/trash\/[^/]+$/.test(path) ||
    /^\/trash\/[^/]+\/restore$/.test(path) ||
    /^\/folders\/[^/]+$/.test(path) ||
    /^\/folders\/[^/]+\/profiles$/.test(path) ||
    /^\/tags\/[^/]+$/.test(path) ||
    /^\/templates\/[^/]+$/.test(path) ||
    /^\/templates\/[^/]+\/profiles$/.test(path) ||
    /^\/fingerprint\/new\/[^/]+$/.test(path) ||
    /^\/proxies\/[^/]+$/.test(path) ||
    /^\/proxies\/[^/]+\/change-ip$/.test(path) ||
    /^\/extensions\/[^/]+$/.test(path) ||
    /^\/bookmarks\/[^/]+$/.test(path)
  )
}
