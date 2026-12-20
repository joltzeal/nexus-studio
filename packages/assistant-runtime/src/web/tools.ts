import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { AssistantWebSearchProvider } from '@nexus/contracts/assistant'
import { createScopedProviderFetch } from '../providers.js'

const MAX_WEB_FETCH_BYTES = 2 * 1024 * 1024
const MAX_REDIRECT_HOPS = 4
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) RaccoonAssistant/0.2 Chrome/131.0.0.0 Safari/537.36'

export interface WebSearchResultItem {
  title: string
  url: string
  snippet: string
  publishedAt?: string
  source?: string
}

export interface WebSearchParams {
  query: string
  maxResults?: number
  topic?: 'general' | 'news'
  provider?: AssistantWebSearchProvider
  apiKey?: string | null
  baseUrl?: string | null
  proxyUrl?: string | null
}

export interface WebSearchOutput {
  provider: string
  query: string
  answer?: string
  results: WebSearchResultItem[]
}

export interface WebFetchParams {
  url: string
  maxChars?: number
  timeoutMs?: number
  proxyUrl?: string | null
}

export interface WebFetchOutput {
  url: string
  finalUrl: string
  title: string
  contentType: string
  truncated: boolean
  content: string
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10))
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 169 && b === 254) return true // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true // multicast / reserved
  return false
}

export function isPrivateOrLoopbackIp(ip: string): boolean {
  const clean = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  const version = isIP(clean)
  if (version === 4) {
    return isPrivateIpv4(clean)
  }
  if (version === 6) {
    if (clean === '::' || clean === '::1') return true
    if (
      clean.startsWith('fe80:') ||
      clean.startsWith('fe8') ||
      clean.startsWith('fe9') ||
      clean.startsWith('fea') ||
      clean.startsWith('feb')
    ) {
      return true
    }
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true
    if (clean.startsWith('ff')) return true
    const mappedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(clean)
    if (mappedMatch && mappedMatch[1]) {
      return isPrivateIpv4(mappedMatch[1])
    }
    return false
  }
  return true
}

export async function assertPublicHttpUrl(
  rawUrl: string,
  options?: {
    requireHttps?: boolean
    skipDnsCheck?: boolean
    dnsLookup?: (host: string) => Promise<string[]>
  },
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error('无效的网页地址（URL 格式不正确）')
  }

  const requireHttps = options?.requireHttps ?? false
  if (requireHttps) {
    if (parsed.protocol !== 'https:') {
      throw new Error('仅允许使用 https:// 协议的地址')
    }
  } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不允许访问 ${parsed.protocol} 协议，仅支持 http:// 或 https://`)
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) {
    throw new Error('URL 缺少有效主机名')
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'host.docker.internal'
  ) {
    throw new Error(`出于安全限制，禁止访问本机或内网域名：${host}`)
  }

  const bareHost = host.replace(/^\[|\]$/g, '')
  if (isIP(bareHost) !== 0) {
    if (isPrivateOrLoopbackIp(bareHost)) {
      throw new Error(`出于安全限制，禁止访问本机或内网 IP：${bareHost}`)
    }
    return parsed
  }

  if (!options?.skipDnsCheck) {
    const resolver =
      options?.dnsLookup ??
      (async (h: string) => {
        const records = await lookup(h, { all: true, verbatim: true })
        return records.map((r) => r.address)
      })
    try {
      const addresses = await resolver(host)
      if (addresses.length === 0) {
        throw new Error(`无法解析目标主机域名：${host}`)
      }
      for (const addr of addresses) {
        if (isPrivateOrLoopbackIp(addr)) {
          throw new Error(`出于安全限制，目标域名 ${host} 解析到了内网或回环地址`)
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('出于安全限制')) {
        throw error
      }
      // If local DNS lookup fails when caller relies on remote resolver/network, allow fetch to surface network error cleanly.
    }
  }

  return parsed
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ''
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ''
    })
}

export function htmlToReadableText(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
    : ''

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(script|style|noscript|svg|canvas|iframe|template|head)[^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<\/(p|div|section|article|main|aside|header|footer|tr|blockquote)>/gi,
      '\n\n',
    )
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
      const hashes = '#'.repeat(Math.min(6, Math.max(1, Number(level))))
      return `\n\n${hashes} ${inner}\n\n`
    })
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(
      /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_, href: string, text: string) => {
        const label = text.replace(/<[^>]+>/g, '').trim()
        if (!label) return ''
        if (/^https?:\/\//i.test(href) && label !== href) {
          return `${label} (${href})`
        }
        return label
      },
    )
    .replace(/<[^>]+>/g, ' ')

  cleaned = decodeHtmlEntities(cleaned)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { title, text: cleaned }
}

async function readResponseWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; byteTruncated: boolean }> {
  const reader = response.body?.getReader()
  if (!reader) {
    const raw = await response.text()
    return { text: raw.slice(0, maxBytes), byteTruncated: raw.length > maxBytes }
  }
  const chunks: Uint8Array[] = []
  let total = 0
  let byteTruncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      if (total + value.byteLength > maxBytes) {
        const remaining = Math.max(0, maxBytes - total)
        if (remaining > 0) chunks.push(value.subarray(0, remaining))
        byteTruncated = true
        await reader.cancel().catch(() => {})
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  const combined = Buffer.concat(chunks)
  return { text: combined.toString('utf8'), byteTruncated }
}

function escapeUntrustedTag(raw: string): string {
  return raw.replace(/<\/untrusted_web_content/gi, '<\\/untrusted_web_content')
}

export async function executeWebFetch(
  params: WebFetchParams,
  customFetch?: typeof globalThis.fetch,
): Promise<WebFetchOutput> {
  const proxyUrl = params.proxyUrl?.trim() || null
  const skipDnsCheck = Boolean(proxyUrl) || Boolean(customFetch)
  const scopedFetch = customFetch ?? createScopedProviderFetch(proxyUrl)
  const timeoutMs = Math.min(30_000, Math.max(3_000, params.timeoutMs ?? 15_000))
  const maxChars = Math.min(24_000, Math.max(500, params.maxChars ?? 10_000))

  let currentUrl = (await assertPublicHttpUrl(params.url, { skipDnsCheck })).toString()
  let response: Response | null = null

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      response = await scopedFetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept:
            'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) break
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error('网页重定向次数过多，已停止抓取')
      }
      const nextUrl = new URL(location, currentUrl).toString()
      currentUrl = (await assertPublicHttpUrl(nextUrl, { skipDnsCheck })).toString()
      continue
    }
    break
  }

  if (!response) {
    throw new Error('未能获取网页响应')
  }
  if (!response.ok) {
    throw new Error(`网页请求失败（HTTP ${response.status}）`)
  }

  const contentType = (response.headers.get('content-type') ?? 'text/plain')
    .split(';')[0]!
    .trim()
    .toLowerCase()
  const { text: rawBody, byteTruncated } = await readResponseWithLimit(
    response,
    MAX_WEB_FETCH_BYTES,
  )

  let title = ''
  let extracted = rawBody

  if (contentType.includes('html') || contentType.includes('xhtml')) {
    const parsed = htmlToReadableText(rawBody)
    title = parsed.title
    extracted = parsed.text
  } else if (contentType.includes('json')) {
    try {
      extracted = JSON.stringify(JSON.parse(rawBody), null, 2)
    } catch {
      extracted = rawBody
    }
  } else if (
    !contentType.startsWith('text/') &&
    !contentType.includes('xml') &&
    !contentType.includes('javascript')
  ) {
    throw new Error(`暂不支持直接抓取该二进制内容类型：${contentType}`)
  }

  const truncated = byteTruncated || extracted.length > maxChars
  const clipped =
    extracted.length > maxChars
      ? `${extracted.slice(0, maxChars)}\n…[内容已截断]`
      : extracted
  const finalOrigin = new URL(currentUrl).origin
  const wrapped = `<untrusted_web_content origin="${finalOrigin}">\n${escapeUntrustedTag(clipped)}\n</untrusted_web_content>`

  return {
    url: params.url,
    finalUrl: currentUrl,
    title,
    contentType,
    truncated,
    content: wrapped,
  }
}

function extractWeatherLocation(query: string): string | null {
  const trimmed = query.trim()
  if (!/(天气|气温|温度|预报|weather|forecast)/i.test(trimmed)) {
    return null
  }
  const stripped = trimmed
    .replace(
      /(查看|查询|查一下|看看|请问|帮我|一下|今天|今日|明天|现在|实时|最新|的|天气预报|天气怎么样|天气如何|天气|气温|温度|预报|check|what\s+is|today'?s?|current|live|the|weather|forecast|in|for)/gi,
      ' ',
    )
    .replace(/[？?！!。，,：:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped || stripped.length > 48) return null
  return stripped
}

async function fetchBuiltinWeather(
  location: string,
  scopedFetch: typeof globalThis.fetch,
): Promise<{ answer: string; item: WebSearchResultItem } | null> {
  const url = `https://wttr.in/${encodeURIComponent(location)}?format=j1&lang=zh`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 7_000)
  try {
    const res = await scopedFetch(url, {
      method: 'GET',
      headers: { 'User-Agent': 'curl/8.7.1', Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      current_condition?: Array<{
        temp_C?: string
        FeelsLikeC?: string
        humidity?: string
        windspeedKmph?: string
        winddir16Point?: string
        lang_zh?: Array<{ value?: string }>
        weatherDesc?: Array<{ value?: string }>
        localObsDateTime?: string
      }>
      weather?: Array<{
        date?: string
        mintempC?: string
        maxtempC?: string
        hourly?: Array<{
          lang_zh?: Array<{ value?: string }>
          weatherDesc?: Array<{ value?: string }>
        }>
      }>
      nearest_area?: Array<{
        areaName?: Array<{ value?: string }>
        country?: Array<{ value?: string }>
      }>
    }
    const cur = data.current_condition?.[0]
    if (!cur?.temp_C) return null
    const area = data.nearest_area?.[0]?.areaName?.[0]?.value || location
    const desc = cur.lang_zh?.[0]?.value || cur.weatherDesc?.[0]?.value || '未知'
    const forecastLines = (data.weather ?? []).slice(0, 3).map((d) => {
      const mid = d.hourly?.[4] ?? d.hourly?.[0]
      const dayDesc = mid?.lang_zh?.[0]?.value || mid?.weatherDesc?.[0]?.value || ''
      return `${d.date ?? ''}: ${d.mintempC ?? '?'}°C ~ ${d.maxtempC ?? '?'}°C${dayDesc ? ` (${dayDesc})` : ''}`
    })
    const answer = `${area} 实时天气：${desc}，气温 ${cur.temp_C}°C（体感 ${cur.FeelsLikeC ?? cur.temp_C}°C），湿度 ${cur.humidity ?? '?'}%，风速 ${cur.windspeedKmph ?? '?'} km/h（${cur.winddir16Point ?? ''}）。${forecastLines.length > 0 ? `近 3 日预报：${forecastLines.join('；')}` : ''}`
    return {
      answer,
      item: {
        title: `${area} 实时天气与未来 3 日预报`,
        url: `https://wttr.in/${encodeURIComponent(location)}`,
        snippet: answer,
        ...(cur.localObsDateTime ? { publishedAt: cur.localObsDateTime } : {}),
        source: 'wttr.in',
      },
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function parseBingRssXml(xml: string, maxResults: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = []
  const itemRe = /<item>([\s\S]*?)<\/item>/gi
  let match: RegExpExecArray | null
  while ((match = itemRe.exec(xml)) !== null && results.length < maxResults) {
    const block = match[1] ?? ''
    const title = decodeHtmlEntities(
      /<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '',
    ).trim()
    const link = decodeHtmlEntities(
      /<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? '',
    ).trim()
    const desc = decodeHtmlEntities(
      /<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] ?? '',
    )
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const pubDate = decodeHtmlEntities(
      /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1] ?? '',
    ).trim()
    if (title && link) {
      results.push({
        title,
        url: link,
        snippet: desc,
        ...(pubDate ? { publishedAt: pubDate } : {}),
        source: 'bing',
      })
    }
  }
  return results
}

export function parseDuckDuckGoHtml(
  html: string,
  maxResults: number,
): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = []
  const linkRe =
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  const snippetRe =
    /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi
  const snippets: string[] = []
  let sm: RegExpExecArray | null
  while ((sm = snippetRe.exec(html)) !== null) {
    snippets.push(
      decodeHtmlEntities((sm[1] ?? '').replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim(),
    )
  }
  let lm: RegExpExecArray | null
  let idx = 0
  while ((lm = linkRe.exec(html)) !== null && results.length < maxResults) {
    let href = decodeHtmlEntities(lm[1] ?? '').trim()
    if (href.includes('uddg=')) {
      try {
        const parsed = new URL(href.startsWith('//') ? `https:${href}` : href)
        const uddg = parsed.searchParams.get('uddg')
        if (uddg) href = uddg
      } catch {
        // keep original href
      }
    }
    const title = decodeHtmlEntities((lm[2] ?? '').replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
    if (title && /^https?:\/\//i.test(href)) {
      results.push({
        title,
        url: href,
        snippet: snippets[idx] ?? '',
        source: 'duckduckgo',
      })
    }
    idx += 1
  }
  return results
}

async function searchBuiltin(
  query: string,
  maxResults: number,
  scopedFetch: typeof globalThis.fetch,
): Promise<WebSearchOutput> {
  const weatherLoc = extractWeatherLocation(query)
  const weatherPromise = weatherLoc
    ? fetchBuiltinWeather(weatherLoc, scopedFetch)
    : Promise.resolve(null)

  const bingPromise = (async (): Promise<WebSearchResultItem[]> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      const res = await scopedFetch(
        `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`,
        {
          method: 'GET',
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5',
            'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8',
          },
          signal: controller.signal,
        },
      )
      if (!res.ok) return []
      const xml = await res.text()
      return parseBingRssXml(xml, maxResults)
    } catch {
      return []
    } finally {
      clearTimeout(timer)
    }
  })()

  const [weather, bingItems] = await Promise.all([weatherPromise, bingPromise])
  let items = bingItems

  if (items.length === 0 && !weather) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      const res = await scopedFetch(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
        {
          method: 'GET',
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
          signal: controller.signal,
        },
      )
      if (res.ok) {
        const html = await res.text()
        items = parseDuckDuckGoHtml(html, maxResults)
      }
    } catch {
      // ignore fallback failure
    } finally {
      clearTimeout(timer)
    }
  }

  const combined = weather ? [weather.item, ...items].slice(0, maxResults) : items
  if (combined.length === 0) {
    throw new Error(
      '内置免 Key 搜索暂未获取到结果（可能是当前网络限流或无法访问公共搜索源），建议在「设置 → AI 助手 → 联网搜索」中配置 Tavily、博查或 Brave 搜索 API Key，或配置独立搜索代理。',
    )
  }

  return {
    provider: 'builtin',
    query,
    ...(weather ? { answer: weather.answer } : {}),
    results: combined,
  }
}

export async function executeWebSearch(
  params: WebSearchParams,
  customFetch?: typeof globalThis.fetch,
): Promise<WebSearchOutput> {
  const query = params.query.trim()
  if (!query) {
    throw new Error('搜索关键词不能为空')
  }
  const maxResults = Math.min(10, Math.max(1, params.maxResults ?? 6))
  const provider: AssistantWebSearchProvider = params.provider ?? 'builtin'
  const apiKey = params.apiKey?.trim() || ''
  const baseUrl = params.baseUrl?.trim() || ''
  const scopedFetch = customFetch ?? createScopedProviderFetch(params.proxyUrl)

  if (provider === 'builtin') {
    return searchBuiltin(query, maxResults, scopedFetch)
  }

  if (provider === 'tavily') {
    if (!apiKey) throw new Error('Tavily 联网搜索未配置 API Key')
    const endpoint = baseUrl || 'https://api.tavily.com/search'
    const res = await scopedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: maxResults,
        topic: params.topic ?? 'general',
        include_answer: true,
        search_depth: 'basic',
      }),
    })
    if (!res.ok) throw new Error(`Tavily 搜索请求失败（HTTP ${res.status}）`)
    const data = (await res.json()) as {
      answer?: string
      results?: Array<{
        title?: string
        url?: string
        content?: string
        published_date?: string
      }>
    }
    return {
      provider: 'tavily',
      query,
      ...(data.answer ? { answer: data.answer } : {}),
      results: (data.results ?? []).slice(0, maxResults).map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: (r.content ?? '').slice(0, 600),
        ...(r.published_date ? { publishedAt: r.published_date } : {}),
        source: 'tavily',
      })),
    }
  }

  if (provider === 'bocha') {
    if (!apiKey) throw new Error('博查（Bocha）联网搜索未配置 API Key')
    const endpoint = baseUrl || 'https://api.bochaai.com/v1/web-search'
    const res = await scopedFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        count: maxResults,
        summary: true,
      }),
    })
    if (!res.ok) throw new Error(`博查搜索请求失败（HTTP ${res.status}）`)
    const data = (await res.json()) as {
      data?: {
        webPages?: {
          value?: Array<{
            name?: string
            url?: string
            snippet?: string
            summary?: string
            datePublished?: string
            siteName?: string
          }>
        }
      }
    }
    const list = data.data?.webPages?.value ?? []
    return {
      provider: 'bocha',
      query,
      results: list.slice(0, maxResults).map((r) => ({
        title: r.name ?? '',
        url: r.url ?? '',
        snippet: (r.summary || r.snippet || '').slice(0, 600),
        ...(r.datePublished ? { publishedAt: r.datePublished } : {}),
        ...(r.siteName ? { source: r.siteName } : { source: 'bocha' }),
      })),
    }
  }

  if (provider === 'brave') {
    if (!apiKey) throw new Error('Brave 联网搜索未配置 API Key')
    const root = baseUrl || 'https://api.search.brave.com/res/v1/web/search'
    const url = `${root}${root.includes('?') ? '&' : '?'}q=${encodeURIComponent(query)}&count=${maxResults}`
    const res = await scopedFetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
      },
    })
    if (!res.ok) throw new Error(`Brave 搜索请求失败（HTTP ${res.status}）`)
    const data = (await res.json()) as {
      web?: {
        results?: Array<{
          title?: string
          url?: string
          description?: string
          age?: string
        }>
      }
    }
    return {
      provider: 'brave',
      query,
      results: (data.web?.results ?? []).slice(0, maxResults).map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: (r.description ?? '').slice(0, 600),
        ...(r.age ? { publishedAt: r.age } : {}),
        source: 'brave',
      })),
    }
  }

  if (provider === 'exa') {
    if (!apiKey) throw new Error('Exa 联网搜索未配置 API Key')
    const endpoint = baseUrl || 'https://api.exa.ai/search'
    const res = await scopedFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        query,
        numResults: maxResults,
        contents: { text: { maxCharacters: 600 } },
      }),
    })
    if (!res.ok) throw new Error(`Exa 搜索请求失败（HTTP ${res.status}）`)
    const data = (await res.json()) as {
      results?: Array<{
        title?: string
        url?: string
        text?: string
        publishedDate?: string
      }>
    }
    return {
      provider: 'exa',
      query,
      results: (data.results ?? []).slice(0, maxResults).map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: (r.text ?? '').slice(0, 600),
        ...(r.publishedDate ? { publishedAt: r.publishedDate } : {}),
        source: 'exa',
      })),
    }
  }

  // Custom search endpoint (JSON POST or GET with {query} template)
  if (!baseUrl) {
    throw new Error('自定义联网搜索接口未填写 Base URL')
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  }
  let res: Response
  if (baseUrl.includes('{query}')) {
    const url = baseUrl.replaceAll('{query}', encodeURIComponent(query))
    res = await scopedFetch(url, { method: 'GET', headers })
  } else {
    res = await scopedFetch(baseUrl, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, maxResults, max_results: maxResults }),
    })
  }
  if (!res.ok) throw new Error(`自定义搜索接口请求失败（HTTP ${res.status}）`)
  const raw = (await res.json()) as Record<string, unknown>
  const listCandidate =
    (Array.isArray(raw.results) ? raw.results : null) ??
    (Array.isArray(raw.items) ? raw.items : null) ??
    (Array.isArray(raw.data) ? raw.data : null) ??
    []
  const results: WebSearchResultItem[] = listCandidate
    .slice(0, maxResults)
    .map((entry: unknown) => {
      const obj = (entry && typeof entry === 'object' ? entry : {}) as Record<
        string,
        unknown
      >
      return {
        title: String(obj.title ?? obj.name ?? ''),
        url: String(obj.url ?? obj.link ?? ''),
        snippet: String(obj.snippet ?? obj.content ?? obj.description ?? '').slice(
          0,
          600,
        ),
        source: 'custom',
      }
    })
    .filter((item) => item.title || item.url)

  return {
    provider: 'custom',
    query,
    ...(typeof raw.answer === 'string' && raw.answer ? { answer: raw.answer } : {}),
    results,
  }
}
