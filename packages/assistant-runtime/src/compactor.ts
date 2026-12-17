import { ASSISTANT_MAX_TOOL_OUTPUT_BYTES } from '@nexus/contracts/assistant'
import type { WorkerConversationMessage } from './protocol.js'

export interface TruncatedToolOutput {
  content: unknown
  truncated: boolean
  originalBytes: number
  outputBytes: number
}

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function sliceUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString('utf8')
}

/**
 * Bound tool output passed back into the LLM context to `maxBytes` (default 16 KB),
 * preserving structure for arrays/objects while leaving full detail for UI expansion.
 */
export function truncateToolOutput(
  raw: unknown,
  maxBytes: number = ASSISTANT_MAX_TOOL_OUTPUT_BYTES,
): TruncatedToolOutput {
  const serialized =
    typeof raw === 'string' ? raw : (JSON.stringify(raw) ?? String(raw ?? ''))
  const originalBytes = utf8ByteLength(serialized)
  if (originalBytes <= maxBytes) {
    return {
      content: raw,
      truncated: false,
      originalBytes,
      outputBytes: originalBytes,
    }
  }

  if (Array.isArray(raw)) {
    const kept: unknown[] = []
    const budget = Math.max(512, maxBytes - 256)
    let used = 2
    for (const item of raw) {
      const itemJson = JSON.stringify(item) ?? 'null'
      const itemBytes = utf8ByteLength(itemJson) + 1
      if (used + itemBytes > budget) break
      kept.push(item)
      used += itemBytes
    }
    const content = {
      items: kept,
      truncated: true,
      returnedCount: kept.length,
      totalCount: raw.length,
      note: `Output truncated to fit ${maxBytes} bytes (${kept.length}/${raw.length} items shown). Use pagination or filters for more.`,
    }
    return {
      content,
      truncated: true,
      originalBytes,
      outputBytes: utf8ByteLength(JSON.stringify(content)),
    }
  }

  if (typeof raw === 'string') {
    const suffix = `\n...[truncated from ${originalBytes} bytes to ${maxBytes} bytes]`
    const allowed = Math.max(128, maxBytes - utf8ByteLength(suffix))
    const content = `${sliceUtf8Bytes(raw, allowed)}${suffix}`
    return {
      content,
      truncated: true,
      originalBytes,
      outputBytes: utf8ByteLength(content),
    }
  }

  const suffix = `...[truncated from ${originalBytes} bytes]`
  const previewBudget = Math.max(256, maxBytes - 220)
  const content = {
    truncated: true,
    originalBytes,
    preview: `${sliceUtf8Bytes(serialized, previewBudget)}${suffix}`,
  }
  return {
    content,
    truncated: true,
    originalBytes,
    outputBytes: utf8ByteLength(JSON.stringify(content)),
  }
}

/**
 * Lightweight offline token estimator tuned for mixed CJK and Latin/JSON text.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return Math.ceil(cjk * 1.15 + other / 3.8)
}

export function estimateConversationTokens(
  systemPrompt: string,
  messages: readonly WorkerConversationMessage[],
  existingSummary?: string | null,
): number {
  let total = estimateTextTokens(systemPrompt) + 64
  if (existingSummary) {
    total += estimateTextTokens(existingSummary) + 32
  }
  for (const msg of messages) {
    total += estimateTextTokens(msg.text) + 12
    if (msg.images && msg.images.length > 0) {
      total += msg.images.length * 1024
    }
  }
  return total
}

export interface CompactionSlice {
  toSummarize: WorkerConversationMessage[]
  keptRecent: WorkerConversationMessage[]
  uptoMessageId: string
}

export function selectCompactionSlice(
  systemPrompt: string,
  messages: readonly WorkerConversationMessage[],
  contextWindow: number,
  thresholdRatio: number,
  existingSummary?: string | null,
  keepRecentCount: number = 6,
): CompactionSlice | null {
  if (messages.length <= keepRecentCount) return null
  const estimated = estimateConversationTokens(systemPrompt, messages, existingSummary)
  if (estimated < Math.floor(contextWindow * thresholdRatio)) {
    return null
  }
  const splitIndex = Math.max(1, messages.length - keepRecentCount)
  const toSummarize = messages.slice(0, splitIndex)
  const keptRecent = messages.slice(splitIndex)
  const lastSummarized = toSummarize[toSummarize.length - 1]
  if (!lastSummarized) return null
  return {
    toSummarize,
    keptRecent,
    uptoMessageId: lastSummarized.id,
  }
}

export function buildCompactionPrompt(
  existingSummary: string | null | undefined,
  messages: readonly WorkerConversationMessage[],
): string {
  const transcript = messages
    .map((msg) => `[${msg.role.toUpperCase()}]: ${msg.text.slice(0, 2000)}`)
    .join('\n')
  return [
    'Summarize the conversation history below concisely for continuing a Raccoon desktop workbench session.',
    'Preserve concrete Workspace connectionIds, Profile UUIDs/names, Proxy IDs, decisions, pending items, and errors.',
    'Never fabricate credentials or secrets.',
    existingSummary ? `\nPrevious summary:\n${existingSummary}` : '',
    `\nNew turns to fold into the summary:\n${transcript}`,
  ]
    .filter(Boolean)
    .join('\n')
}

export function generateFallbackSessionTitle(firstUserText: string): string {
  const collapsed = firstUserText.replace(/\s+/g, ' ').trim()
  if (!collapsed) return '新对话'
  return collapsed.length <= 36 ? collapsed : `${collapsed.slice(0, 36)}…`
}
