import {
  generateText,
  jsonSchema,
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai'
import type { AssistantEvent, AssistantUsage } from '@nexus/contracts/assistant'
import {
  buildCompactionPrompt,
  generateFallbackSessionTitle,
  selectCompactionSlice,
  truncateToolOutput,
} from './compactor.js'
import { createLanguageModel } from './providers.js'
import type {
  WorkerConversationMessage,
  WorkerModelConfig,
  WorkerProviderCredentials,
  WorkerRunStartParams,
  WorkerToolDefinition,
  WorkerToolResponsePayload,
} from './protocol.js'

export interface AgentLoopDependencies {
  emitEvent(event: AssistantEvent): void
  emitMeta?(meta: {
    sessionId: string
    title?: string
    summaryText?: string
    summaryUptoMessageId?: string
  }): void
  invokeHostTool(request: {
    runId: string
    toolCallId: string
    toolName: string
    args: unknown
  }): Promise<WorkerToolResponsePayload>
  resolveModel?: (
    provider: WorkerProviderCredentials,
    model: WorkerModelConfig,
  ) => LanguageModel
}

function clipString(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw
  return `${raw.slice(0, Math.max(0, maxChars - 1))}…`
}

interface ExtractedToolImage {
  mimeType: string
  dataBase64: string
}

function extractInlineToolImage(content: unknown): {
  sanitized: unknown
  image: ExtractedToolImage | null
} {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    return { sanitized: content, image: null }
  }
  const obj = content as Record<string, unknown>
  const rawImg = obj.__assistantImage
  if (!rawImg || typeof rawImg !== 'object' || Array.isArray(rawImg)) {
    return { sanitized: content, image: null }
  }
  const imgObj = rawImg as Record<string, unknown>
  const mimeType = typeof imgObj.mimeType === 'string' ? imgObj.mimeType : ''
  const dataBase64 = typeof imgObj.dataBase64 === 'string' ? imgObj.dataBase64 : ''
  const rest = { ...obj }
  delete rest.__assistantImage
  if (!mimeType || !dataBase64) {
    return { sanitized: rest, image: null }
  }
  return { sanitized: rest, image: { mimeType, dataBase64 } }
}

function toAiMessages(
  messages: readonly WorkerConversationMessage[],
  visionSupported: boolean,
): ModelMessage[] {
  const result: ModelMessage[] = []
  for (const msg of messages) {
    if (msg.role === 'system') {
      result.push({ role: 'system', content: msg.text })
      continue
    }
    if (msg.role === 'assistant') {
      result.push({ role: 'assistant', content: msg.text || '(tool actions executed)' })
      continue
    }
    if (visionSupported && msg.images && msg.images.length > 0) {
      result.push({
        role: 'user',
        content: [
          ...(msg.text ? [{ type: 'text' as const, text: msg.text }] : []),
          ...msg.images.map((img) => ({
            type: 'image' as const,
            image: `data:${img.mimeType};base64,${img.dataBase64}`,
            mediaType: img.mimeType,
          })),
        ],
      })
    } else {
      result.push({
        role: 'user',
        content: msg.text || '[图片附件（当前模型未开启视觉能力）]',
      })
    }
  }
  return result
}

function buildToolSet(
  runId: string,
  definitions: readonly WorkerToolDefinition[] | undefined,
  deps: AgentLoopDependencies,
  visionSupported: boolean,
): ToolSet | undefined {
  if (!definitions || definitions.length === 0) return undefined
  const tools: ToolSet = {}
  for (const def of definitions) {
    tools[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema(def.inputSchema),
      execute: async (input, options) => {
        const toolCallId = options.toolCallId
        const response = await deps.invokeHostTool({
          runId,
          toolCallId,
          toolName: def.name,
          args: input,
        })
        const { sanitized, image } = extractInlineToolImage(response.modelContent)
        const bounded = truncateToolOutput(sanitized)
        return {
          outcome: response.outcome,
          summary: response.summary,
          data: bounded.content,
          ...(visionSupported && image ? { __assistantImage: image } : {}),
        }
      },
      toModelOutput: ({ output }) => {
        const record = output as Record<string, unknown> | null
        const img =
          visionSupported && record && typeof record === 'object'
            ? (record.__assistantImage as ExtractedToolImage | undefined)
            : undefined
        if (
          img &&
          typeof img.mimeType === 'string' &&
          typeof img.dataBase64 === 'string'
        ) {
          const rest = { ...record }
          delete rest.__assistantImage
          return {
            type: 'content',
            value: [
              { type: 'text', text: JSON.stringify(rest) },
              {
                type: 'file',
                mediaType: img.mimeType,
                data: { type: 'data', data: img.dataBase64 },
              },
            ],
          }
        }
        return {
          type: 'json',
          value: JSON.parse(JSON.stringify(output ?? null)),
        }
      },
    })
  }
  return tools
}

function buildProviderOptions(
  driver: WorkerProviderCredentials['driver'],
  reasoning: boolean,
  effort: WorkerRunStartParams['reasoningEffort'],
) {
  if (!reasoning || effort === 'none') return undefined
  if (driver === 'openai') {
    return { openai: { reasoningEffort: effort } }
  }
  if (driver === 'anthropic') {
    const budgetTokens = effort === 'high' ? 16_000 : effort === 'medium' ? 8_000 : 2_048
    return { anthropic: { thinking: { type: 'enabled', budgetTokens } } }
  }
  if (driver === 'google') {
    const thinkingBudget =
      effort === 'high' ? 16_000 : effort === 'medium' ? 8_000 : 2_048
    return { google: { thinkingConfig: { thinkingBudget, includeThoughts: true } } }
  }
  return undefined
}

export async function runAgentLoop(
  params: WorkerRunStartParams,
  deps: AgentLoopDependencies,
  abortSignal: AbortSignal,
): Promise<{
  finishReason: string
  usage: AssistantUsage | null
  sessionTitle?: string
}> {
  const resolveModel =
    deps.resolveModel ??
    ((provider: WorkerProviderCredentials, model: WorkerModelConfig) =>
      createLanguageModel(provider, model.id))

  const primaryModel = resolveModel(params.provider, params.model)
  const auxModel =
    params.auxProvider && params.auxModel
      ? resolveModel(params.auxProvider, params.auxModel)
      : primaryModel

  let effectiveSummary = params.existingSummary ?? null
  let effectiveMessages = params.messages

  const compactionSlice = selectCompactionSlice(
    params.systemPrompt,
    params.messages,
    params.model.contextWindow,
    params.compactionThresholdRatio,
    effectiveSummary,
  )
  if (compactionSlice && !abortSignal.aborted) {
    try {
      const compacted = await generateText({
        model: auxModel,
        prompt: buildCompactionPrompt(effectiveSummary, compactionSlice.toSummarize),
        abortSignal,
      })
      const summaryText = compacted.text.trim()
      if (summaryText) {
        effectiveSummary = summaryText
        effectiveMessages = compactionSlice.keptRecent
        deps.emitMeta?.({
          sessionId: params.sessionId,
          summaryText,
          summaryUptoMessageId: compactionSlice.uptoMessageId,
        })
      }
    } catch {
      // Compaction failure must not block the user's turn; continue with full history.
    }
  }

  const systemPrompt = effectiveSummary
    ? `${params.systemPrompt}\n\n<conversation_summary>\n${effectiveSummary}\n</conversation_summary>`
    : params.systemPrompt

  deps.emitEvent({
    type: 'run_started',
    runId: params.runId,
    sessionId: params.sessionId,
    messageId: params.messageId,
    parentId: params.parentId,
  })

  const tools = buildToolSet(params.runId, params.tools, deps, params.model.vision)
  const providerOptions = buildProviderOptions(
    params.provider.driver,
    params.model.reasoning,
    params.reasoningEffort,
  )

  const result = streamText({
    model: primaryModel,
    system: systemPrompt,
    messages: toAiMessages(effectiveMessages, params.model.vision),
    ...(tools ? { tools } : {}),
    stopWhen: stepCountIs(Math.max(1, params.maxSteps)),
    abortSignal,
    ...(providerOptions ? { providerOptions } : {}),
  })

  let stepIndex = 0
  let finishReason = 'stop'
  let usage: AssistantUsage | null = null

  try {
    for await (const part of result.fullStream) {
      if (abortSignal.aborted) break

      switch (part.type) {
        case 'start-step': {
          deps.emitEvent({
            type: 'step_started',
            runId: params.runId,
            stepIndex,
          })
          stepIndex += 1
          break
        }
        case 'reasoning-delta': {
          if (part.text) {
            deps.emitEvent({
              type: 'thinking_delta',
              runId: params.runId,
              partId: part.id || `thinking-${stepIndex}`,
              delta: part.text,
            })
          }
          break
        }
        case 'text-delta': {
          if (part.text) {
            deps.emitEvent({
              type: 'text_delta',
              runId: params.runId,
              partId: part.id || `text-${stepIndex}`,
              delta: part.text,
            })
          }
          break
        }
        case 'finish': {
          finishReason = part.finishReason
          const u = part.totalUsage
          usage = {
            inputTokens: u.inputTokens ?? 0,
            outputTokens: u.outputTokens ?? 0,
            ...(typeof u.outputTokenDetails?.reasoningTokens === 'number'
              ? { reasoningTokens: u.outputTokenDetails.reasoningTokens }
              : {}),
            ...(typeof u.inputTokenDetails?.cacheReadTokens === 'number'
              ? { cachedTokens: u.inputTokenDetails.cacheReadTokens }
              : {}),
          }
          deps.emitEvent({
            type: 'usage',
            runId: params.runId,
            usage,
          })
          break
        }
        case 'error': {
          const message = clipString(
            part.error instanceof Error ? part.error.message : String(part.error),
            1900,
          )
          deps.emitEvent({
            type: 'run_error',
            runId: params.runId,
            code: 'model_stream_error',
            message,
            retryable: true,
          })
          return { finishReason: 'error', usage }
        }
        case 'abort': {
          deps.emitEvent({
            type: 'run_cancelled',
            runId: params.runId,
            reason: '已取消生成',
          })
          return { finishReason: 'cancelled', usage }
        }
        default:
          break
      }
    }
  } catch (error) {
    if (abortSignal.aborted) {
      deps.emitEvent({
        type: 'run_cancelled',
        runId: params.runId,
        reason: '已取消生成',
      })
      return { finishReason: 'cancelled', usage }
    }
    deps.emitEvent({
      type: 'run_error',
      runId: params.runId,
      code: 'worker_execution_error',
      message: clipString(error instanceof Error ? error.message : String(error), 1900),
      retryable: true,
    })
    return { finishReason: 'error', usage }
  }

  if (abortSignal.aborted) {
    deps.emitEvent({
      type: 'run_cancelled',
      runId: params.runId,
      reason: '已取消生成',
    })
    return { finishReason: 'cancelled', usage }
  }

  let sessionTitle: string | undefined
  if (params.generateTitle) {
    const firstUser = params.messages.find((m) => m.role === 'user')?.text ?? ''
    sessionTitle = generateFallbackSessionTitle(firstUser)
    if (firstUser.trim()) {
      try {
        const titled = await generateText({
          model: auxModel,
          prompt: `Generate a concise title (max 16 Chinese characters or 6 English words, no quotes) for this workbench request:\n${firstUser.slice(0, 600)}`,
          abortSignal: AbortSignal.timeout(8_000),
        })
        const cleaned = titled.text
          .replace(/^["'「『]+|["'」』]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
        if (cleaned) sessionTitle = cleaned.slice(0, 60)
      } catch {
        // Keep fallback title.
      }
    }
    deps.emitMeta?.({ sessionId: params.sessionId, title: sessionTitle })
  }

  deps.emitEvent({
    type: 'run_finished',
    runId: params.runId,
    finishReason: clipString(finishReason, 64),
    messageId: params.messageId,
    ...(sessionTitle ? { sessionTitle: clipString(sessionTitle, 180) } : {}),
  })

  return { finishReason, usage, ...(sessionTitle ? { sessionTitle } : {}) }
}
