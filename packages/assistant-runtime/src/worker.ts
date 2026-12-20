import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { generateText } from 'ai'
import { runAgentLoop } from './agent-loop.js'
import { BrowserSessionManager } from './browser/session.js'
import { executeBrowserAction } from './browser/tools.js'
import { buildCompactionPrompt } from './compactor.js'
import { McpServerManager } from './mcp/manager.js'
import { runParallelSubagents } from './subagents.js'
import { executeCalculate, executeGetCurrentTime } from './tools/calc-time.js'
import {
  buildExportArtifactBuffer,
  parseDocumentBuffer,
  queryTableBuffer,
} from './tools/tabular.js'
import { executeWebFetch, executeWebSearch } from './web/tools.js'
import { sendWebhookNotification } from './webhooks.js'
import {
  closeProviderProxyDispatchers,
  createLanguageModel,
  fetchProviderModels,
  testProviderConnection,
  transcribeAudio,
} from './providers.js'
import {
  serializeFrame,
  type HostToWorkerMessage,
  type WorkerToHostMessage,
  type WorkerToolResponsePayload,
} from './protocol.js'

interface PendingToolCall {
  resolve(value: WorkerToolResponsePayload): void
  reject(error: Error): void
}

export class AssistantWorkerHost {
  private readonly activeRuns = new Map<string, AbortController>()
  private readonly pendingToolCalls = new Map<string, PendingToolCall>()
  private readonly browserSessions: BrowserSessionManager
  private readonly mcpManager: McpServerManager
  private readonly writeFrame: (frame: WorkerToHostMessage) => void
  private shuttingDown = false

  constructor(
    writeFrame: (frame: WorkerToHostMessage) => void,
    browserSessions = new BrowserSessionManager(),
    mcpManager = new McpServerManager(),
  ) {
    this.writeFrame = writeFrame
    this.browserSessions = browserSessions
    this.mcpManager = mcpManager
  }

  async handleMessage(raw: HostToWorkerMessage): Promise<void> {
    if ('replyTo' in raw) {
      const pending = this.pendingToolCalls.get(raw.replyTo)
      if (!pending) return
      this.pendingToolCalls.delete(raw.replyTo)
      if (raw.ok) pending.resolve(raw.result)
      else pending.reject(new Error(`${raw.error.code}: ${raw.error.message}`))
      return
    }

    try {
      await this.dispatchRequest(raw)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.writeFrame({
        id: raw.id,
        ok: false,
        error: {
          code: 'worker_internal_error',
          message: message.length > 1500 ? `${message.slice(0, 1500)}…` : message,
        },
      })
    }
  }

  private async dispatchRequest(
    raw: Exclude<HostToWorkerMessage, { replyTo: string }>,
  ): Promise<void> {
    switch (raw.method) {
      case 'ping': {
        this.writeFrame({
          id: raw.id,
          ok: true,
          result: { pong: true, pid: process.pid },
        })
        return
      }
      case 'shutdown': {
        this.shuttingDown = true
        for (const controller of this.activeRuns.values()) {
          controller.abort(new Error('Worker shutting down'))
        }
        this.activeRuns.clear()
        for (const pending of this.pendingToolCalls.values()) {
          pending.reject(new Error('Worker shutting down'))
        }
        this.pendingToolCalls.clear()
        await Promise.all([
          this.browserSessions.releaseAll(),
          this.mcpManager.disconnectAll(),
          closeProviderProxyDispatchers(),
        ])
        this.writeFrame({ id: raw.id, ok: true, result: { stopped: true } })
        return
      }
      case 'mcp.probe': {
        const result = await this.mcpManager.probeServer(raw.params.server)
        this.writeFrame({ id: raw.id, ok: true, result })
        return
      }
      case 'mcp.listTools': {
        const result = await this.mcpManager.listToolsForServers(raw.params.servers)
        this.writeFrame({ id: raw.id, ok: true, result })
        return
      }
      case 'mcp.callTool': {
        try {
          const result = await this.mcpManager.callTool(
            raw.params.server,
            raw.params.toolName,
            raw.params.args,
          )
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'mcp_call_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'mcp.disconnect': {
        const disconnected = await this.mcpManager.disconnect(raw.params.serverId)
        this.writeFrame({ id: raw.id, ok: true, result: { disconnected } })
        return
      }
      case 'web.search': {
        try {
          const result = await executeWebSearch(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'web_search_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'web.fetch': {
        try {
          const result = await executeWebFetch(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'web_fetch_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'tools.calculate': {
        try {
          const result = executeCalculate(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'calculate_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'tools.currentTime': {
        try {
          const result = executeGetCurrentTime(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'current_time_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'tools.parseDocument': {
        try {
          const result = parseDocumentBuffer(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'parse_document_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'tools.queryTable': {
        try {
          const result = queryTableBuffer(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'query_table_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'tools.buildExport': {
        try {
          const result = buildExportArtifactBuffer(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'build_export_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'webhook.send': {
        try {
          const result = await sendWebhookNotification(raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'webhook_send_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'subagents.run': {
        try {
          const parentController = this.activeRuns.get(raw.params.runId)
          const signal = parentController?.signal ?? new AbortController().signal
          const result = await runParallelSubagents(
            raw.params,
            {
              emitEvent: (event) => this.writeFrame({ event }),
              invokeSubagentTool: (request) => this.invokeHostTool(request, signal),
            },
            signal,
          )
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'subagents_run_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'browser.exec': {
        try {
          const result = await executeBrowserAction(this.browserSessions, raw.params)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'browser_exec_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'browser.release': {
        const released = await this.browserSessions.release(
          raw.params.sessionId,
          raw.params.profileId,
        )
        this.writeFrame({ id: raw.id, ok: true, result: { released } })
        return
      }
      case 'provider.test': {
        const result = await testProviderConnection(raw.params.provider)
        this.writeFrame({ id: raw.id, ok: true, result })
        return
      }
      case 'provider.models': {
        try {
          const models = await fetchProviderModels(raw.params.provider)
          this.writeFrame({ id: raw.id, ok: true, result: { models } })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'provider_models_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'audio.transcribe': {
        try {
          const { provider, ...rest } = raw.params
          const result = await transcribeAudio(provider, rest)
          this.writeFrame({ id: raw.id, ok: true, result })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'audio_transcribe_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'compact.summarize': {
        try {
          const model = createLanguageModel(raw.params.provider, raw.params.model.id)
          const res = await generateText({
            model,
            prompt: buildCompactionPrompt(
              raw.params.existingSummary,
              raw.params.messages,
            ),
          })
          this.writeFrame({
            id: raw.id,
            ok: true,
            result: { summaryText: res.text.trim() },
          })
        } catch (error) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: {
              code: 'compaction_failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        }
        return
      }
      case 'run.cancel': {
        const controller = this.activeRuns.get(raw.params.runId)
        if (controller) {
          controller.abort(new Error(raw.params.reason ?? '已取消生成'))
          this.activeRuns.delete(raw.params.runId)
        }
        this.writeFrame({
          id: raw.id,
          ok: true,
          result: { cancelled: Boolean(controller) },
        })
        return
      }
      case 'run.start': {
        if (this.shuttingDown) {
          this.writeFrame({
            id: raw.id,
            ok: false,
            error: { code: 'worker_shutting_down', message: '助手进程正在关闭' },
          })
          return
        }
        const controller = new AbortController()
        this.activeRuns.set(raw.params.runId, controller)
        this.writeFrame({
          id: raw.id,
          ok: true,
          result: { accepted: true, runId: raw.params.runId },
        })

        void runAgentLoop(
          raw.params,
          {
            emitEvent: (event) => this.writeFrame({ event }),
            emitMeta: (meta) => this.writeFrame({ meta }),
            invokeHostTool: (request) => this.invokeHostTool(request, controller.signal),
          },
          controller.signal,
        ).finally(() => {
          this.activeRuns.delete(raw.params.runId)
        })
        return
      }
    }
  }

  private invokeHostTool(
    request: {
      runId: string
      toolCallId: string
      toolName: string
      args: unknown
      subagent?: boolean
      subagentTaskId?: string
    },
    signal: AbortSignal,
  ): Promise<WorkerToolResponsePayload> {
    if (signal.aborted) {
      return Promise.reject(new Error('Run cancelled before tool execution'))
    }
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.pendingToolCalls.delete(requestId)
        reject(new Error('Run cancelled while awaiting tool response'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.pendingToolCalls.set(requestId, {
        resolve: (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: (err) => {
          signal.removeEventListener('abort', onAbort)
          reject(err)
        },
      })
      this.writeFrame({
        requestId,
        method: 'tool.request',
        params: request,
      })
    })
  }
}

export function startStdioWorker(): void {
  const host = new AssistantWorkerHost((frame) => {
    process.stdout.write(serializeFrame(frame))
  })
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: HostToWorkerMessage
    try {
      parsed = JSON.parse(trimmed) as HostToWorkerMessage
    } catch {
      return
    }
    void host
      .handleMessage(parsed)
      .then(() => {
        if ('method' in parsed && parsed.method === 'shutdown') {
          rl.close()
          process.exit(0)
        }
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        process.stderr.write(`[assistant-worker] unhandled message error: ${message}\n`)
      })
  })
  rl.on('close', () => {
    process.exit(0)
  })
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('/worker.js') ||
    process.argv[1].endsWith('\\worker.js') ||
    process.argv[1].endsWith('/worker.ts') ||
    process.argv[1].endsWith('\\worker.ts'))

if (isEntrypoint) {
  startStdioWorker()
}
