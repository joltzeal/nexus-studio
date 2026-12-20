import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'
import { createRequire } from 'node:module'
import { connect as connectTls } from 'node:tls'
import type { Socket } from 'node:net'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import type {
  AssistantModelDescriptor,
  AssistantProviderTestResult,
} from '@nexus/contracts/assistant'
import type {
  WorkerAudioMimeType,
  WorkerAudioTranscribeParams,
  WorkerAudioTranscribeResult,
  WorkerProviderCredentials,
} from './protocol.js'

interface RuntimeHttpDeps {
  Agent: new (opts?: Record<string, unknown>) => unknown
  ProxyAgent: new (url: string) => unknown
  fetch: typeof globalThis.fetch
  SocksClient: {
    createConnection(opts: Record<string, unknown>): Promise<{ socket: Socket }>
  }
}

export function resolveBrowserRuntimeRequire(): NodeJS.Require {
  const envPkg = process.env.RACCOON_RUNTIME_PACKAGE_JSON
  if (envPkg && existsSync(envPkg)) {
    return createRequire(envPkg)
  }
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(here, '../../browser-runtime/package.json'),
    resolve(here, '../../../browser-runtime/package.json'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return createRequire(candidate)
    }
  }
  return createRequire(import.meta.url)
}

function loadRuntimeHttpDeps(): RuntimeHttpDeps {
  const req = resolveBrowserRuntimeRequire()
  const undici = req('undici') as {
    Agent: RuntimeHttpDeps['Agent']
    ProxyAgent: RuntimeHttpDeps['ProxyAgent']
    fetch: typeof globalThis.fetch
  }
  const socks = req('socks') as {
    SocksClient: RuntimeHttpDeps['SocksClient']
  }
  return {
    Agent: undici.Agent,
    ProxyAgent: undici.ProxyAgent,
    fetch: undici.fetch,
    SocksClient: socks.SocksClient,
  }
}

interface CachedProxyDispatcher {
  dispatcher: unknown
  undiciFetch: typeof globalThis.fetch
}

const MAX_CACHED_PROXY_DISPATCHERS = 32
const proxyDispatcherCache = new Map<string, CachedProxyDispatcher>()

function closeDispatcherSafe(dispatcher: unknown): void {
  if (!dispatcher || typeof dispatcher !== 'object') return
  const candidate = dispatcher as {
    close?: () => Promise<void> | void
    destroy?: () => Promise<void> | void
  }
  try {
    if (typeof candidate.close === 'function') {
      void Promise.resolve(candidate.close()).catch(() => {})
    } else if (typeof candidate.destroy === 'function') {
      void Promise.resolve(candidate.destroy()).catch(() => {})
    }
  } catch {
    // Best-effort connection pool cleanup.
  }
}

export async function closeProviderProxyDispatchers(): Promise<void> {
  const entries = [...proxyDispatcherCache.values()]
  proxyDispatcherCache.clear()
  await Promise.all(
    entries.map(async ({ dispatcher }) => {
      if (!dispatcher || typeof dispatcher !== 'object') return
      const candidate = dispatcher as { close?: () => Promise<void> | void }
      if (typeof candidate.close === 'function') {
        await Promise.resolve(candidate.close()).catch(() => {})
      }
    }),
  )
}

function sanitizeErrorMessage(raw: string, maxChars = 900): string {
  const redacted = raw.replace(
    /([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi,
    '$1***',
  )
  return redacted.length > maxChars ? `${redacted.slice(0, maxChars)}…` : redacted
}

/**
 * Create an isolated fetch implementation scoped to a single AI provider's
 * optional `proxyUrl`. Never touches browser Profile proxies or global dispatchers,
 * and never falls back to direct when a configured proxy fails.
 */
export function createScopedProviderFetch(
  proxyUrl?: string | null,
): typeof globalThis.fetch {
  const trimmed = proxyUrl?.trim()
  if (!trimmed) return globalThis.fetch

  const cached = proxyDispatcherCache.get(trimmed)
  if (cached) {
    proxyDispatcherCache.delete(trimmed)
    proxyDispatcherCache.set(trimmed, cached)
    return ((input: RequestInfo | URL, init?: RequestInit) =>
      cached.undiciFetch(
        input as Parameters<typeof cached.undiciFetch>[0],
        {
          ...init,
          dispatcher: cached.dispatcher,
        } as RequestInit,
      )) as typeof globalThis.fetch
  }

  const parsed = new URL(trimmed)
  const { Agent, ProxyAgent, fetch: undiciFetch, SocksClient } = loadRuntimeHttpDeps()

  let dispatcher: unknown
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    dispatcher = new ProxyAgent(trimmed)
  } else if (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:') {
    const port = Number(parsed.port)
    if (!parsed.hostname || !port || port < 1 || port > 65535) {
      throw new Error('AI 供应商 SOCKS5 代理地址缺少有效主机或端口')
    }
    const username = parsed.username ? decodeURIComponent(parsed.username) : undefined
    const password = parsed.password ? decodeURIComponent(parsed.password) : undefined
    dispatcher = new Agent({
      connect(
        options: {
          hostname: string
          port?: string
          protocol: string
          servername?: string
        },
        callback: (err: Error | null, socket: Socket | null) => void,
      ) {
        SocksClient.createConnection({
          proxy: {
            host: parsed.hostname,
            port,
            type: 5,
            ...(username ? { userId: username, password: password ?? '' } : {}),
          },
          command: 'connect',
          destination: {
            host: options.hostname,
            port: Number(options.port) || (options.protocol === 'https:' ? 443 : 80),
          },
          timeout: 15_000,
        }).then(
          ({ socket }) => {
            if (options.protocol !== 'https:') {
              callback(null, socket)
              return
            }
            const secured = connectTls({
              socket,
              servername: options.servername ?? options.hostname,
            })
            secured.once('secureConnect', () => callback(null, secured))
            secured.once('error', (error: Error) => callback(error, null))
          },
          (error: Error) => callback(error, null),
        )
      },
    })
  } else {
    throw new Error(`不支持的 AI 供应商代理协议: ${parsed.protocol}`)
  }

  if (proxyDispatcherCache.size >= MAX_CACHED_PROXY_DISPATCHERS) {
    const oldestKey = proxyDispatcherCache.keys().next().value
    if (oldestKey !== undefined) {
      const oldest = proxyDispatcherCache.get(oldestKey)
      proxyDispatcherCache.delete(oldestKey)
      closeDispatcherSafe(oldest?.dispatcher)
    }
  }
  proxyDispatcherCache.set(trimmed, { dispatcher, undiciFetch })

  return ((input: RequestInfo | URL, init?: RequestInit) =>
    undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      {
        ...init,
        dispatcher,
      } as RequestInit,
    )) as typeof globalThis.fetch
}

function buildHeadersRecord(
  customHeaders?: Array<{ name: string; value: string }>,
): Record<string, string> | undefined {
  if (!customHeaders || customHeaders.length === 0) return undefined
  const record: Record<string, string> = {}
  for (const header of customHeaders) {
    const key = header.name.trim()
    if (key) record[key] = header.value
  }
  return Object.keys(record).length > 0 ? record : undefined
}

export function createLanguageModel(
  provider: WorkerProviderCredentials,
  modelId: string,
  customFetch?: typeof globalThis.fetch,
): LanguageModel {
  const scopedFetch = customFetch ?? createScopedProviderFetch(provider.proxyUrl)
  const headers = buildHeadersRecord(provider.customHeaders)
  const baseURL = provider.baseUrl?.trim() || undefined
  const apiKey = provider.apiKey?.trim() || ''

  switch (provider.driver) {
    case 'openai': {
      const client = createOpenAI({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
        ...(headers ? { headers } : {}),
        fetch: scopedFetch,
      })
      return client(modelId)
    }
    case 'anthropic': {
      const client = createAnthropic({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
        ...(headers ? { headers } : {}),
        fetch: scopedFetch,
      })
      return client(modelId)
    }
    case 'google': {
      const client = createGoogleGenerativeAI({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
        ...(headers ? { headers } : {}),
        fetch: scopedFetch,
      })
      return client(modelId)
    }
    case 'openai_compatible': {
      const resolvedBase = baseURL ?? 'http://127.0.0.1:11434/v1'
      const client = createOpenAICompatible({
        name: provider.name || 'openai-compatible',
        baseURL: resolvedBase,
        ...(apiKey ? { apiKey } : {}),
        ...(headers ? { headers } : {}),
        fetch: scopedFetch,
      })
      return client.chatModel(modelId)
    }
    default: {
      const unsupported: never = provider.driver
      throw new Error(`不支持的模型驱动类型: ${String(unsupported)}`)
    }
  }
}

function modelsEndpointForProvider(provider: WorkerProviderCredentials): {
  url: string
  headers: Record<string, string>
} {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(buildHeadersRecord(provider.customHeaders) ?? {}),
  }
  const apiKey = provider.apiKey?.trim() ?? ''
  const cleanBase = (base: string) => base.replace(/\/+$/, '')

  switch (provider.driver) {
    case 'openai': {
      const base = cleanBase(provider.baseUrl?.trim() || 'https://api.openai.com/v1')
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      return { url: `${base}/models`, headers }
    }
    case 'openai_compatible': {
      const base = cleanBase(provider.baseUrl?.trim() || 'http://127.0.0.1:11434/v1')
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      return { url: `${base}/models`, headers }
    }
    case 'anthropic': {
      const base = cleanBase(provider.baseUrl?.trim() || 'https://api.anthropic.com/v1')
      if (apiKey) headers['x-api-key'] = apiKey
      headers['anthropic-version'] = headers['anthropic-version'] ?? '2023-06-01'
      return { url: `${base}/models`, headers }
    }
    case 'google': {
      const base = cleanBase(
        provider.baseUrl?.trim() || 'https://generativelanguage.googleapis.com/v1beta',
      )
      if (apiKey) headers['x-goog-api-key'] = apiKey
      return { url: `${base}/models`, headers }
    }
    default: {
      const unsupported: never = provider.driver
      throw new Error(`不支持的模型驱动类型: ${String(unsupported)}`)
    }
  }
}

export async function fetchProviderModels(
  provider: WorkerProviderCredentials,
  customFetch?: typeof globalThis.fetch,
): Promise<AssistantModelDescriptor[]> {
  const scopedFetch = customFetch ?? createScopedProviderFetch(provider.proxyUrl)
  const { url, headers } = modelsEndpointForProvider(provider)
  const response = await scopedFetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw new Error(
      sanitizeErrorMessage(
        `模型列表拉取失败 (HTTP ${response.status}): ${bodyText.slice(0, 240) || response.statusText}`,
      ),
    )
  }
  const payload = (await response.json()) as {
    data?: Array<{ id?: string; display_name?: string }>
    models?: Array<{ name?: string; displayName?: string; inputTokenLimit?: number }>
  }

  const out: AssistantModelDescriptor[] = []
  if (Array.isArray(payload.data)) {
    for (const item of payload.data) {
      const id = item.id?.trim()
      if (!id) continue
      out.push({
        id,
        label: item.display_name?.trim() || id,
        vision: /vision|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|gemini|vl/i.test(id),
        reasoning:
          /o1|o3|o4|reason|r1|thinking|claude-3\.7|claude-4|gemini-2\.5|gemini-3/i.test(
            id,
          ),
        contextWindow: 128_000,
      })
    }
  } else if (Array.isArray(payload.models)) {
    for (const item of payload.models) {
      const rawName = item.name?.trim() ?? ''
      const id = rawName.replace(/^models\//, '')
      if (!id) continue
      out.push({
        id,
        label: item.displayName?.trim() || id,
        vision: /gemini/i.test(id),
        reasoning: /thinking|2\.5|3\./i.test(id),
        contextWindow:
          typeof item.inputTokenLimit === 'number' && item.inputTokenLimit >= 4096
            ? Math.min(item.inputTokenLimit, 4_000_000)
            : 128_000,
      })
    }
  }
  return out.slice(0, 200)
}

export async function testProviderConnection(
  provider: WorkerProviderCredentials,
  customFetch?: typeof globalThis.fetch,
): Promise<AssistantProviderTestResult> {
  const started = Date.now()
  try {
    const models = await fetchProviderModels(provider, customFetch)
    return {
      ok: true,
      latencyMs: Math.max(0, Date.now() - started),
      message:
        models.length > 0
          ? `连接成功，发现 ${models.length} 个可用模型`
          : '连接成功，但接口未返回模型列表（可手动填写模型 ID）',
      modelsCount: models.length,
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.max(0, Date.now() - started),
      message: sanitizeErrorMessage(
        error instanceof Error ? error.message : String(error),
      ),
    }
  }
}

const MAX_AUDIO_BYTES = 10 * 1024 * 1024

function audioFilenameForMime(mimeType: WorkerAudioMimeType): string {
  switch (mimeType) {
    case 'audio/wav':
      return 'voice.wav'
    case 'audio/webm':
      return 'voice.webm'
    case 'audio/mp4':
      return 'voice.m4a'
    case 'audio/ogg':
      return 'voice.ogg'
    case 'audio/mpeg':
      return 'voice.mp3'
  }
}

function buildMultipartAudioBody(options: {
  boundary: string
  audioBytes: Buffer
  mimeType: WorkerAudioMimeType
  modelId: string
  language?: string | null
  prompt?: string | null
}): Buffer {
  const { boundary, audioBytes, mimeType, modelId, language, prompt } = options
  const filename = audioFilenameForMime(mimeType)
  const chunks: Buffer[] = []
  const pushField = (name: string, value: string) => {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    )
  }

  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
      'utf8',
    ),
  )
  chunks.push(audioBytes)
  chunks.push(Buffer.from('\r\n', 'utf8'))

  pushField('model', modelId)
  pushField('response_format', 'json')
  const cleanLang = language?.trim()
  if (cleanLang) pushField('language', cleanLang)
  const cleanPrompt = prompt?.trim()
  if (cleanPrompt) pushField('prompt', cleanPrompt)

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return Buffer.concat(chunks)
}

export async function transcribeAudio(
  provider: WorkerProviderCredentials,
  params: Omit<WorkerAudioTranscribeParams, 'provider'>,
  customFetch?: typeof globalThis.fetch,
): Promise<WorkerAudioTranscribeResult> {
  if (provider.driver !== 'openai' && provider.driver !== 'openai_compatible') {
    throw new Error(
      '语音转写仅支持 OpenAI 或 OpenAI 兼容供应商（如 OpenAI、Groq、硅基流动等），请在「设置 → AI 助手 → 语音输入」中选择兼容供应商',
    )
  }

  const audioBytes = Buffer.from(params.dataBase64, 'base64')
  if (audioBytes.length === 0) {
    throw new Error('音频内容为空，无法转写')
  }
  if (audioBytes.length > MAX_AUDIO_BYTES) {
    throw new Error('单次语音录音不能超过 10 MB')
  }

  const modelId = params.modelId.trim() || 'whisper-1'
  const cleanBase = (base: string) => base.replace(/\/+$/, '')
  const base =
    provider.driver === 'openai'
      ? cleanBase(provider.baseUrl?.trim() || 'https://api.openai.com/v1')
      : cleanBase(provider.baseUrl?.trim() || 'http://127.0.0.1:11434/v1')
  const url = `${base}/audio/transcriptions`

  const boundary = `----RaccoonAudio${randomBytes(12).toString('hex')}`
  const body = buildMultipartAudioBody({
    boundary,
    audioBytes,
    mimeType: params.mimeType,
    modelId,
    ...(params.language !== undefined ? { language: params.language } : {}),
    ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
  })

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(buildHeadersRecord(provider.customHeaders) ?? {}),
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
  }
  const apiKey = provider.apiKey?.trim() ?? ''
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  const scopedFetch = customFetch ?? createScopedProviderFetch(provider.proxyUrl)
  const started = Date.now()
  const response = await scopedFetch(url, {
    method: 'POST',
    headers,
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(60_000),
  })
  const durationMs = Math.max(0, Date.now() - started)

  const rawText = await response.text().catch(() => '')
  if (!response.ok) {
    throw new Error(
      sanitizeErrorMessage(
        `语音转写失败 (HTTP ${response.status}): ${rawText.slice(0, 240) || response.statusText}`,
      ),
    )
  }

  let text = ''
  let detectedLanguage: string | null | undefined
  try {
    const parsed = JSON.parse(rawText) as { text?: unknown; language?: unknown }
    if (typeof parsed.text === 'string') {
      text = parsed.text.trim()
    }
    if (typeof parsed.language === 'string' && parsed.language.trim()) {
      detectedLanguage = parsed.language.trim()
    }
  } catch {
    text = rawText.trim()
  }

  return {
    text: text.length > 16_000 ? text.slice(0, 16_000) : text,
    ...(detectedLanguage ? { language: detectedLanguage } : {}),
    durationMs,
    modelId,
    providerName: provider.name || provider.id,
  }
}
