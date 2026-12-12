import { isIP, type Socket } from 'node:net'
import { connect as connectTls } from 'node:tls'
import { SocksClient } from 'socks'
import {
  Agent,
  ProxyAgent,
  fetch as proxyFetch,
  type Dispatcher,
  type Response,
} from 'undici'

export interface ProxyGeo {
  ip: string
  timezone: string | undefined
  locale: string | undefined
}

interface LookupOptions {
  requireTimezone?: boolean
  requireLocale?: boolean
  timeoutMs?: number
  customUrl?: string
}

const DEFAULT_PROVIDERS = [
  'https://ipwho.is/?fields=ip,success,country_code,timezone.id',
  'https://api.ip.sb/geoip',
  'https://get.geojs.io/v1/ip/geo.json',
  'https://ipapi.co/json/',
  'http://ip-api.com/json/?fields=status,message,query,countryCode,timezone',
]

function parseCustomGeoUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname
    ) {
      return parsed.toString()
    }
  } catch {
    // Ignore malformed custom URL and fall back to built-in sources.
  }
  return undefined
}

function providerChain(customUrl?: string): string[] {
  const resolved = parseCustomGeoUrl(customUrl ?? process.env.NEXUS_GEO_CUSTOM_URL)
  if (!resolved) return DEFAULT_PROVIDERS
  return [resolved, ...DEFAULT_PROVIDERS.filter((entry) => entry !== resolved)]
}

function dispatcherFor(proxy: string, timeoutMs: number): Dispatcher {
  const url = new URL(proxy)
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return new ProxyAgent({ uri: proxy, connectTimeout: timeoutMs })
  }
  if (!['socks5:', 'socks5h:'].includes(url.protocol)) {
    throw new Error('PROFILE_GEO_PROXY_CONNECT_FAILED')
  }
  return new Agent({
    connect(options, callback) {
      let socket: Socket | undefined
      let finished = false
      const complete = (error: Error | null, connected: Socket | null = null) => {
        if (finished) {
          if (connected) connected.destroy()
          return
        }
        finished = true
        clearTimeout(timer)
        if (error) {
          socket?.destroy()
          callback(error, null)
        } else if (connected) {
          callback(null, connected)
        } else {
          callback(new Error('PROFILE_GEO_PROXY_CONNECT_FAILED'), null)
        }
      }
      const timer = setTimeout(
        () => complete(new Error('PROFILE_GEO_PROXY_CONNECT_FAILED')),
        timeoutMs,
      )
      void SocksClient.createConnection({
        command: 'connect',
        proxy: {
          host: url.hostname.replace(/^\[|\]$/g, ''),
          port: Number(url.port),
          type: 5,
          userId: decodeURIComponent(url.username),
          password: decodeURIComponent(url.password),
        },
        // Browser SOCKS connections resolve destinations through the proxy.
        destination: {
          host: options.hostname,
          port: Number(options.port) || (options.protocol === 'https:' ? 443 : 80),
        },
        timeout: timeoutMs,
      }).then(
        ({ socket: connected }) => {
          socket = connected
          if (finished) {
            socket.destroy()
            return
          }
          if (options.protocol !== 'https:') {
            complete(null, socket)
            return
          }
          const secured = connectTls({
            socket,
            servername: options.servername ?? options.hostname,
          })
          socket = secured
          secured.once('secureConnect', () => complete(null, secured))
          secured.once('error', (error) => complete(error))
        },
        (error: Error) => complete(error),
      )
    },
  })
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function firstString(data: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) return trimmed
    }
  }
  return ''
}

function parseGeo(payload: unknown, options: LookupOptions): ProxyGeo {
  if (typeof payload === 'string') {
    const ip = payload.trim()
    if (!isIP(ip) || /^127\./.test(ip) || ['::', '::1', '0.0.0.0'].includes(ip)) {
      throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
    }
    if ((options.requireTimezone ?? true) || (options.requireLocale ?? true)) {
      throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
    }
    return { ip, timezone: undefined, locale: undefined }
  }
  const root = object(payload)
  const nested = object(root.data)
  const data = Object.keys(nested).length > 0 ? nested : root
  const ip = firstString(data, [
    'ip',
    'query',
    'ip_address',
    'ipAddress',
    'origin',
    'clientIp',
  ])
  if (
    data.status === 'fail' ||
    data.success === false ||
    data.error === true ||
    (typeof data.error === 'string' && data.error.trim().length > 0) ||
    !isIP(ip) ||
    /^127\./.test(ip) ||
    ['::', '::1', '0.0.0.0'].includes(ip)
  ) {
    throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
  }
  const zone =
    typeof data.timezone === 'string'
      ? data.timezone.trim()
      : typeof object(data.timezone).id === 'string'
        ? String(object(data.timezone).id).trim()
        : firstString(data, ['time_zone'])
  let timezone: string | undefined
  if (zone && zone.length <= 128) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone })
      timezone = zone
    } catch {
      // A malformed provider answer is eligible for the alternate provider.
    }
  }
  const country = firstString(data, [
    'country_code',
    'countryCode',
    'country_iso',
    'countryIso',
  ]).toUpperCase()
  let locale: string | undefined
  if (/^[A-Z]{2}$/.test(country)) {
    const inferred = new Intl.Locale(`und-${country}`).maximize()
    if (inferred.region === country) locale = `${inferred.language}-${country}`
  }
  if (
    ((options.requireTimezone ?? true) && !timezone) ||
    ((options.requireLocale ?? true) && !locale)
  ) {
    throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
  }
  return { ip, timezone, locale }
}

async function readPayload(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 64 * 1024) throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
      chunks.push(chunk.value)
    }
    const text = Buffer.concat(chunks).toString('utf8').trim()
    if (!text) throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
    try {
      return JSON.parse(text) as unknown
    } catch {
      if (isIP(text)) return text
      throw new Error('PROFILE_GEO_ONLINE_UNAVAILABLE')
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function isDefiniteProxyFailure(error: unknown): boolean {
  for (let depth = 0; error && depth < 4; depth++) {
    const value = object(error)
    if (
      ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'].includes(
        String(value.code),
      ) ||
      /407|authentication failed/i.test(String(value.message ?? ''))
    ) {
      return true
    }
    error = value.cause
  }
  return false
}

function isProxyConnectionFailure(error: unknown): boolean {
  if (isDefiniteProxyFailure(error)) return true
  for (let depth = 0; error && depth < 4; depth++) {
    const value = object(error)
    if (/socks5 proxy rejected/i.test(String(value.message ?? ''))) {
      return true
    }
    error = value.cause
  }
  return false
}

export async function resolveOnlineProxyGeo(
  proxy: string,
  signal: AbortSignal,
  options: LookupOptions = {},
): Promise<ProxyGeo> {
  signal.throwIfAborted()
  const timeoutMs = Math.max(1, Math.min(options.timeoutMs ?? 8000, 15_000))
  const providers = providerChain(options.customUrl)
  const dispatcher = dispatcherFor(proxy, timeoutMs)
  let proxyFailures = 0
  let definiteProxyFailure = false
  try {
    for (const url of providers) {
      signal.throwIfAborted()
      const attempt = new AbortController()
      const timer = setTimeout(() => attempt.abort(), timeoutMs)
      let response: Response | undefined
      try {
        response = await proxyFetch(url, {
          dispatcher,
          redirect: 'error',
          headers: { Accept: 'application/json', 'User-Agent': 'Raccoon/1.0' },
          signal: AbortSignal.any([signal, attempt.signal]),
        })
        return parseGeo(await readPayload(response), options)
      } catch (error) {
        signal.throwIfAborted()
        if (isDefiniteProxyFailure(error)) {
          definiteProxyFailure = true
          break
        }
        if (isProxyConnectionFailure(error)) proxyFailures++
      } finally {
        clearTimeout(timer)
        await response?.body?.cancel().catch(() => {})
      }
    }
  } finally {
    await dispatcher.destroy()
  }
  throw new Error(
    definiteProxyFailure || proxyFailures === providers.length
      ? 'PROFILE_GEO_PROXY_CONNECT_FAILED'
      : 'PROFILE_GEO_ONLINE_UNAVAILABLE',
  )
}
