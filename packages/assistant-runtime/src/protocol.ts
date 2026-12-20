import type {
  AssistantEvent,
  AssistantProviderDriver,
  AssistantReasoningEffort,
} from '@nexus/contracts/assistant'
import type { WorkerMcpServerConfig } from './mcp/manager.js'
import type { RunSubagentsParams } from './subagents.js'
import type { CalculateParams, GetCurrentTimeParams } from './tools/calc-time.js'
import type { BuildExportParams, TableQueryParams } from './tools/tabular.js'
import type { WebFetchParams, WebSearchParams } from './web/tools.js'
import type { WebhookSendParams } from './webhooks.js'

export interface WorkerProviderCredentials {
  id: string
  name: string
  driver: AssistantProviderDriver
  baseUrl?: string | null
  apiKey?: string | null
  customHeaders?: Array<{ name: string; value: string }>
  proxyUrl?: string | null
}

export interface WorkerModelConfig {
  id: string
  label: string
  vision: boolean
  reasoning: boolean
  contextWindow: number
}

export interface WorkerConversationMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  images?: Array<{
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
    dataBase64: string
  }>
}

export interface WorkerToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface WorkerRunStartParams {
  runId: string
  sessionId: string
  messageId: string
  parentId: string | null
  provider: WorkerProviderCredentials
  model: WorkerModelConfig
  auxProvider?: WorkerProviderCredentials | null
  auxModel?: WorkerModelConfig | null
  reasoningEffort: AssistantReasoningEffort
  systemPrompt: string
  messages: WorkerConversationMessage[]
  existingSummary?: string | null
  tools?: WorkerToolDefinition[]
  maxSteps: number
  compactionThresholdRatio: number
  generateTitle?: boolean
}

export interface WorkerToolResponsePayload {
  outcome: 'ok' | 'error' | 'denied' | 'cancelled'
  summary: string
  modelContent: unknown
  detail?: unknown
  durationMs: number
}

export interface WorkerProviderTestParams {
  provider: WorkerProviderCredentials
  modelId?: string | null
}

export interface WorkerProviderModelsParams {
  provider: WorkerProviderCredentials
}

export type WorkerAudioMimeType =
  'audio/wav' | 'audio/webm' | 'audio/mp4' | 'audio/ogg' | 'audio/mpeg'

export interface WorkerAudioTranscribeParams {
  provider: WorkerProviderCredentials
  modelId: string
  mimeType: WorkerAudioMimeType
  dataBase64: string
  language?: string | null
  prompt?: string | null
}

export interface WorkerAudioTranscribeResult {
  text: string
  language?: string | null
  durationMs: number
  modelId: string
  providerName: string
}

export interface WorkerCompactParams {
  provider: WorkerProviderCredentials
  model: WorkerModelConfig
  existingSummary?: string | null
  messages: WorkerConversationMessage[]
}

export interface WorkerBrowserExecRequestParams {
  sessionId: string
  profileId: string
  connectionId: string
  providerId: string
  cdpWsUrl: string
  shardMotionPath?: string | null
  toolName: string
  args: Record<string, unknown>
}

export interface WorkerBrowserReleaseParams {
  sessionId: string
  profileId: string
}

export type HostToWorkerMessage =
  | { id: string; method: 'ping'; params?: Record<string, never> }
  | { id: string; method: 'run.start'; params: WorkerRunStartParams }
  | { id: string; method: 'run.cancel'; params: { runId: string; reason?: string } }
  | { id: string; method: 'provider.test'; params: WorkerProviderTestParams }
  | { id: string; method: 'provider.models'; params: WorkerProviderModelsParams }
  | { id: string; method: 'audio.transcribe'; params: WorkerAudioTranscribeParams }
  | { id: string; method: 'compact.summarize'; params: WorkerCompactParams }
  | { id: string; method: 'browser.exec'; params: WorkerBrowserExecRequestParams }
  | { id: string; method: 'browser.release'; params: WorkerBrowserReleaseParams }
  | { id: string; method: 'mcp.probe'; params: { server: WorkerMcpServerConfig } }
  | { id: string; method: 'mcp.listTools'; params: { servers: WorkerMcpServerConfig[] } }
  | {
      id: string
      method: 'mcp.callTool'
      params: {
        server: WorkerMcpServerConfig
        toolName: string
        args: Record<string, unknown>
      }
    }
  | { id: string; method: 'mcp.disconnect'; params: { serverId: string } }
  | { id: string; method: 'web.search'; params: WebSearchParams }
  | { id: string; method: 'web.fetch'; params: WebFetchParams }
  | { id: string; method: 'tools.calculate'; params: CalculateParams }
  | { id: string; method: 'tools.currentTime'; params?: GetCurrentTimeParams }
  | {
      id: string
      method: 'tools.parseDocument'
      params: {
        dataBase64: string
        mimeType: string
        fileName?: string
        sheet?: string
        maxRows?: number
        maxChars?: number
      }
    }
  | {
      id: string
      method: 'tools.queryTable'
      params: {
        dataBase64: string
        mimeType: string
        query: TableQueryParams
      }
    }
  | { id: string; method: 'tools.buildExport'; params: BuildExportParams }
  | { id: string; method: 'webhook.send'; params: WebhookSendParams }
  | { id: string; method: 'subagents.run'; params: RunSubagentsParams }
  | { id: string; method: 'shutdown'; params?: Record<string, never> }
  | {
      id: string
      replyTo: string
      ok: true
      result: WorkerToolResponsePayload
    }
  | {
      id: string
      replyTo: string
      ok: false
      error: { code: string; message: string }
    }

export type WorkerToHostMessage =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: { code: string; message: string } }
  | { event: AssistantEvent }
  | {
      meta: {
        sessionId: string
        title?: string
        summaryText?: string
        summaryUptoMessageId?: string
      }
    }
  | {
      requestId: string
      method: 'tool.request'
      params: {
        runId: string
        toolCallId: string
        toolName: string
        args: unknown
        subagent?: boolean
        subagentTaskId?: string
      }
    }

export function serializeFrame(frame: WorkerToHostMessage | HostToWorkerMessage): string {
  return `${JSON.stringify(frame)}\n`
}
