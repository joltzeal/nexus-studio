import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  ASSISTANT_MAX_TOOL_OUTPUT_BYTES,
  buildMcpNamespacedToolName,
  type AssistantMcpToolOverride,
  type AssistantMcpTransport,
} from '@nexus/contracts/assistant'
import type { WorkerToolDefinition } from '../protocol.js'

export interface WorkerMcpServerConfig {
  id: string
  slug: string
  name: string
  transport: AssistantMcpTransport
  command?: string | null
  args?: string[]
  cwd?: string | null
  env?: Array<{ name: string; value: string }>
  url?: string | null
  headers?: Array<{ name: string; value: string }>
  enabled: boolean
  trustReadonlyAnnotations: boolean
  toolOverrides: Record<string, AssistantMcpToolOverride>
  timeoutMs: number
}

export interface WorkerMcpDiscoveredTool {
  serverId: string
  serverSlug: string
  name: string
  namespacedName: string
  description: string
  inputSchema: Record<string, unknown>
  readOnlyHint?: boolean
  destructiveHint?: boolean
  override: AssistantMcpToolOverride
}

export interface WorkerMcpProbeResult {
  ok: boolean
  latencyMs: number
  message: string
  tools: WorkerMcpDiscoveredTool[]
}

export interface WorkerMcpCallResult {
  outcome: 'ok' | 'error'
  summary: string
  modelContent: unknown
  detail?: unknown
}

export interface McpRawTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
  }
}

export interface McpClientLike {
  listTools(): Promise<{ tools: McpRawTool[] }>
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    resultSchema?: unknown,
    options?: { timeout?: number },
  ): Promise<{ content?: unknown[]; structuredContent?: unknown; isError?: boolean }>
  close(): Promise<void>
}

export type McpClientConnector = (config: WorkerMcpServerConfig) => Promise<McpClientLike>

interface ManagedConnection {
  serverId: string
  signature: string
  client: McpClientLike
  tools: WorkerMcpDiscoveredTool[]
}

interface FailureRecord {
  count: number
  nextRetryAt: number
}

function clampTimeout(timeoutMs: number | undefined): number {
  const n =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? timeoutMs : 30_000
  return Math.min(120_000, Math.max(5_000, Math.round(n)))
}

function configSignature(config: WorkerMcpServerConfig): string {
  return JSON.stringify({
    slug: config.slug,
    transport: config.transport,
    command: config.command ?? null,
    args: config.args ?? [],
    cwd: config.cwd ?? null,
    env: config.env ?? [],
    url: config.url ?? null,
    headers: config.headers ?? [],
    timeoutMs: clampTimeout(config.timeoutMs),
  })
}

function normalizeSchema(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    if (obj.type === 'object') return obj
    return { type: 'object', ...obj }
  }
  return { type: 'object', properties: {} }
}

function truncateText(text: string, maxBytes = ASSISTANT_MAX_TOOL_OUTPUT_BYTES): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let end = Math.min(text.length, maxBytes)
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes - 64) {
    end -= 64
  }
  return `${text.slice(0, Math.max(0, end))}\n…[MCP output truncated to ${maxBytes} bytes]`
}

function extractTextFromContent(content: unknown[] | undefined): string {
  if (!Array.isArray(content) || content.length === 0) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      parts.push(String(item))
      continue
    }
    const rec = item as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string') {
      parts.push(rec.text)
    } else if (rec.type === 'image') {
      parts.push(`[image: ${String(rec.mimeType ?? 'unknown')}]`)
    } else if (rec.type === 'resource') {
      parts.push(JSON.stringify(rec.resource ?? rec))
    } else {
      parts.push(JSON.stringify(rec))
    }
  }
  return parts.join('\n')
}

async function defaultMcpConnector(
  config: WorkerMcpServerConfig,
): Promise<McpClientLike> {
  const timeout = clampTimeout(config.timeoutMs)

  if (config.transport === 'stdio') {
    const command = config.command?.trim()
    if (!command) {
      throw new Error(`MCP server "${config.name}" requires a stdio command`)
    }
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') env[k] = v
    }
    for (const pair of config.env ?? []) {
      if (pair.name.trim()) env[pair.name.trim()] = pair.value
    }
    const transport = new StdioClientTransport({
      command,
      args: config.args ?? [],
      ...(config.cwd?.trim() ? { cwd: config.cwd.trim() } : {}),
      env,
      stderr: 'pipe',
    })
    const client = new Client(
      { name: 'raccoon-workbench-assistant', version: '0.2.0' },
      { capabilities: {} },
    )
    await client.connect(transport, { timeout })
    return client as unknown as McpClientLike
  }

  const rawUrl = config.url?.trim()
  if (!rawUrl) {
    throw new Error(`MCP server "${config.name}" requires an HTTP/SSE URL`)
  }
  const parsedUrl = new URL(rawUrl)
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Unsupported MCP URL protocol "${parsedUrl.protocol}"`)
  }
  const headers: Record<string, string> = {}
  for (const pair of config.headers ?? []) {
    if (pair.name.trim()) headers[pair.name.trim()] = pair.value
  }

  const requestInit: RequestInit = Object.keys(headers).length > 0 ? { headers } : {}

  // Try Streamable HTTP first (MCP 2025 spec), then fall back to legacy SSE transport.
  try {
    const client = new Client(
      { name: 'raccoon-workbench-assistant', version: '0.2.0' },
      { capabilities: {} },
    )
    const transport = new StreamableHTTPClientTransport(parsedUrl, { requestInit })
    await client.connect(transport as Parameters<Client['connect']>[0], { timeout })
    return client as unknown as McpClientLike
  } catch (streamableErr) {
    const client = new Client(
      { name: 'raccoon-workbench-assistant', version: '0.2.0' },
      { capabilities: {} },
    )
    const sseTransport = new SSEClientTransport(parsedUrl, { requestInit })
    try {
      await client.connect(sseTransport as Parameters<Client['connect']>[0], { timeout })
      return client as unknown as McpClientLike
    } catch {
      throw streamableErr
    }
  }
}

export class McpServerManager {
  private readonly connections = new Map<string, ManagedConnection>()
  private readonly failures = new Map<string, FailureRecord>()
  private readonly connector: McpClientConnector

  constructor(connector: McpClientConnector = defaultMcpConnector) {
    this.connector = connector
  }

  private mapDiscoveredTools(
    config: WorkerMcpServerConfig,
    rawTools: readonly McpRawTool[],
  ): WorkerMcpDiscoveredTool[] {
    const out: WorkerMcpDiscoveredTool[] = []
    const seen = new Set<string>()
    for (const raw of rawTools) {
      const cleanName = raw.name?.trim()
      if (!cleanName) continue
      const namespacedName = buildMcpNamespacedToolName(config.slug, cleanName)
      if (seen.has(namespacedName)) continue
      seen.add(namespacedName)
      const override = config.toolOverrides[cleanName] ?? 'inherit'
      const readOnlyHint =
        typeof raw.annotations?.readOnlyHint === 'boolean'
          ? raw.annotations.readOnlyHint
          : undefined
      const destructiveHint =
        typeof raw.annotations?.destructiveHint === 'boolean'
          ? raw.annotations.destructiveHint
          : undefined
      out.push({
        serverId: config.id,
        serverSlug: config.slug,
        name: cleanName,
        namespacedName,
        description: raw.description?.trim() ?? '',
        inputSchema: normalizeSchema(raw.inputSchema),
        ...(readOnlyHint !== undefined ? { readOnlyHint } : {}),
        ...(destructiveHint !== undefined ? { destructiveHint } : {}),
        override,
      })
    }
    return out
  }

  private async ensureConnected(
    config: WorkerMcpServerConfig,
    forceReconnect = false,
  ): Promise<ManagedConnection> {
    const sig = configSignature(config)
    const existing = this.connections.get(config.id)
    if (existing && !forceReconnect && existing.signature === sig) {
      // Refresh tool overrides in case only overrides changed.
      existing.tools = existing.tools.map((t) => ({
        ...t,
        override: config.toolOverrides[t.name] ?? 'inherit',
      }))
      return existing
    }
    if (existing) {
      this.connections.delete(config.id)
      await existing.client.close().catch(() => {})
    }

    if (!forceReconnect) {
      const fail = this.failures.get(config.id)
      if (fail && Date.now() < fail.nextRetryAt) {
        throw new Error(
          `MCP server "${config.name}" is in backoff after recent connection failure`,
        )
      }
    }

    try {
      const client = await this.connector(config)
      const listRes = await client.listTools()
      const tools = this.mapDiscoveredTools(config, listRes.tools ?? [])
      const conn: ManagedConnection = {
        serverId: config.id,
        signature: sig,
        client,
        tools,
      }
      this.connections.set(config.id, conn)
      this.failures.delete(config.id)
      return conn
    } catch (error) {
      const prev = this.failures.get(config.id)
      const count = (prev?.count ?? 0) + 1
      const backoffMs = Math.min(30_000, 1000 * 2 ** (count - 1))
      this.failures.set(config.id, { count, nextRetryAt: Date.now() + backoffMs })
      throw error
    }
  }

  async probeServer(config: WorkerMcpServerConfig): Promise<WorkerMcpProbeResult> {
    const started = Date.now()
    this.failures.delete(config.id)
    try {
      const conn = await this.ensureConnected(config, true)
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `Connected (${conn.tools.length} tools discovered)`,
        tools: conn.tools,
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: msg.length > 950 ? `${msg.slice(0, 950)}…` : msg,
        tools: [],
      }
    }
  }

  async listToolsForServers(configs: readonly WorkerMcpServerConfig[]): Promise<{
    tools: WorkerMcpDiscoveredTool[]
    definitions: WorkerToolDefinition[]
    errors: Array<{ serverId: string; slug: string; message: string }>
  }> {
    const enabledConfigs = configs.filter((cfg) => cfg.enabled)
    const settled = await Promise.all(
      enabledConfigs.map(async (cfg) => {
        try {
          const conn = await this.ensureConnected(cfg, false)
          const serverDefs: WorkerToolDefinition[] = []
          for (const tool of conn.tools) {
            if (tool.override === 'disabled') continue
            serverDefs.push({
              name: tool.namespacedName,
              description:
                `[External MCP: ${cfg.name} (${cfg.slug})] ${tool.description || tool.name}`.slice(
                  0,
                  1000,
                ),
              inputSchema: tool.inputSchema,
            })
          }
          return { ok: true as const, tools: conn.tools, definitions: serverDefs }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          return {
            ok: false as const,
            error: {
              serverId: cfg.id,
              slug: cfg.slug,
              message: msg.length > 950 ? `${msg.slice(0, 950)}…` : msg,
            },
          }
        }
      }),
    )

    const tools: WorkerMcpDiscoveredTool[] = []
    const definitions: WorkerToolDefinition[] = []
    const errors: Array<{ serverId: string; slug: string; message: string }> = []
    for (const item of settled) {
      if (item.ok) {
        tools.push(...item.tools)
        definitions.push(...item.definitions)
      } else {
        errors.push(item.error)
      }
    }

    return { tools, definitions, errors }
  }

  async callTool(
    config: WorkerMcpServerConfig,
    rawToolName: string,
    args: Record<string, unknown>,
  ): Promise<WorkerMcpCallResult> {
    if (!config.enabled) {
      throw new Error(`MCP server "${config.name}" is disabled`)
    }
    const override = config.toolOverrides[rawToolName] ?? 'inherit'
    if (override === 'disabled') {
      throw new Error(`MCP tool "${rawToolName}" is disabled by server override`)
    }

    const conn = await this.ensureConnected(config, false)
    const timeout = clampTimeout(config.timeoutMs)

    let response: { content?: unknown[]; structuredContent?: unknown; isError?: boolean }
    try {
      response = await conn.client.callTool(
        { name: rawToolName, arguments: args },
        undefined,
        { timeout },
      )
    } catch (error) {
      // Drop potentially broken transport handle so next call can cleanly reconnect.
      await this.disconnect(config.id)
      throw error
    }

    const rawText = extractTextFromContent(response.content)
    const structured =
      response.structuredContent !== undefined
        ? JSON.stringify(response.structuredContent, null, 2)
        : ''
    const combined = [rawText, structured].filter(Boolean).join('\n').trim()
    const bounded = truncateText(combined || '(empty response)')

    if (response.isError) {
      return {
        outcome: 'error',
        summary: `MCP 工具 ${config.slug}/${rawToolName} 返回错误`,
        modelContent: {
          server: config.slug,
          tool: rawToolName,
          isError: true,
          output: bounded,
        },
        detail: { output: bounded },
      }
    }

    return {
      outcome: 'ok',
      summary: `MCP 工具 ${config.slug}/${rawToolName} 执行完成`,
      modelContent: {
        server: config.slug,
        tool: rawToolName,
        output: bounded,
      },
      detail: { output: bounded },
    }
  }

  async disconnect(serverId: string): Promise<boolean> {
    this.failures.delete(serverId)
    const existing = this.connections.get(serverId)
    if (!existing) return false
    this.connections.delete(serverId)
    await existing.client.close().catch(() => {})
    return true
  }

  async disconnectAll(): Promise<void> {
    this.failures.clear()
    const entries = [...this.connections.values()]
    this.connections.clear()
    await Promise.all(entries.map((entry) => entry.client.close().catch(() => {})))
  }
}
