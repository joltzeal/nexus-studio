import { Channel, invoke } from '@tauri-apps/api/core'
import {
  AssistantApprovalRecordSchema,
  AssistantAttachmentDataSchema,
  AssistantAttachmentMetaSchema,
  AssistantEntityMentionSchema,
  AssistantEventSchema,
  AssistantMcpProbeResultSchema,
  AssistantMcpServerViewSchema,
  AssistantMcpToolDescriptorSchema,
  AssistantModelDescriptorSchema,
  AssistantProviderTestResultSchema,
  AssistantRunStartResponseSchema,
  AssistantStorageStatsSchema,
  parseAssistantProviderView,
  parseAssistantSessionDetail,
  parseAssistantSessionSummary,
  parseAssistantSettings,
  type AssistantApprovalDecisionInput,
  type AssistantApprovalRecord,
  type AssistantAttachmentData,
  type AssistantAttachmentMeta,
  type AssistantAttachmentSaveInput,
  type AssistantEntityMention,
  type AssistantEvent,
  type AssistantMcpProbeResult,
  type AssistantMcpServerSaveInput,
  type AssistantMcpServerView,
  type AssistantMcpToolDescriptor,
  type AssistantModelDescriptor,
  type AssistantProviderSaveInput,
  type AssistantProviderTestResult,
  type AssistantProviderView,
  type AssistantReasoningEffort,
  type AssistantRunStartInput,
  type AssistantRunStartResponse,
  type AssistantSessionDetail,
  type AssistantSessionSummary,
  type AssistantSettings,
  type AssistantSettingsSaveInput,
  type AssistantStorageStats,
  type AssistantTakeoverResumeInput,
  type AssistantWorkspaceContextSnapshot,
} from '@nexus/contracts/assistant'
import { isNativeRaccoon } from '../runtime'

export interface AssistantApi {
  readonly native: boolean
  listProviders(): Promise<AssistantProviderView[]>
  saveProvider(input: AssistantProviderSaveInput): Promise<AssistantProviderView>
  deleteProvider(providerId: string): Promise<void>
  testProvider(providerId: string): Promise<AssistantProviderTestResult>
  fetchProviderModels(providerId: string): Promise<AssistantModelDescriptor[]>
  getSettings(): Promise<AssistantSettings>
  saveSettings(input: AssistantSettingsSaveInput): Promise<AssistantSettings>
  getStorageStats(): Promise<AssistantStorageStats>
  clearHistory(): Promise<void>
  listSessions(connectionId?: string | null): Promise<AssistantSessionSummary[]>
  createSession(input?: {
    title?: string | null
    scopeConnectionId?: string | null
  }): Promise<AssistantSessionSummary>
  renameSession(sessionId: string, title: string): Promise<AssistantSessionSummary>
  pinSession(sessionId: string, pinned: boolean): Promise<AssistantSessionSummary>
  deleteSession(sessionId: string): Promise<void>
  getSessionMessages(sessionId: string): Promise<AssistantSessionDetail>
  startRun(
    input: AssistantRunStartInput,
    onEvent: (event: AssistantEvent) => void,
  ): Promise<AssistantRunStartResponse>
  regenerateRun(
    input: {
      sessionId: string
      targetMessageId: string
      providerId?: string | null
      modelId?: string | null
      reasoningEffort?: AssistantReasoningEffort
      context?: AssistantWorkspaceContextSnapshot
    },
    onEvent: (event: AssistantEvent) => void,
  ): Promise<AssistantRunStartResponse>
  cancelRun(runId: string, reason?: string): Promise<boolean>
  decideApproval(input: AssistantApprovalDecisionInput): Promise<AssistantApprovalRecord>
  searchMentions(input: {
    connectionId?: string | null
    query?: string
    limit?: number
  }): Promise<AssistantEntityMention[]>
  saveAttachment(input: AssistantAttachmentSaveInput): Promise<AssistantAttachmentMeta>
  readAttachment(attachmentId: string): Promise<AssistantAttachmentData>
  resumeTakeover(
    input: AssistantTakeoverResumeInput,
  ): Promise<{ takeoverId: string; action: string }>
  listMcpServers(): Promise<AssistantMcpServerView[]>
  saveMcpServer(input: AssistantMcpServerSaveInput): Promise<AssistantMcpServerView>
  deleteMcpServer(serverId: string): Promise<void>
  toggleMcpServer(serverId: string, enabled: boolean): Promise<AssistantMcpServerView>
  probeMcpServer(serverId: string): Promise<AssistantMcpProbeResult>
  listMcpTools(serverId: string): Promise<AssistantMcpToolDescriptor[]>
}

export function formatAssistantError(error: unknown): string {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const rec = error as { message?: unknown; code?: unknown }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message
    }
  }
  if (error instanceof Error && error.message) return error.message
  return 'AI 助手操作失败'
}

function assertNative(): void {
  if (!isNativeRaccoon()) {
    throw new Error('AI 助手仅在 Raccoon 原生桌面端可用，网页预览不执行本地存储或模型请求')
  }
}

function clipText(raw: unknown, fallback: string, maxChars: number): string {
  const str = typeof raw === 'string' && raw.trim().length > 0 ? raw : fallback
  return str.length > maxChars ? `${str.slice(0, maxChars - 1)}…` : str
}

export function dispatchStreamPayload(
  payload: unknown,
  onEvent: (event: AssistantEvent) => void,
): void {
  const parsed = AssistantEventSchema.safeParse(payload)
  if (parsed.success) {
    onEvent(parsed.data)
    return
  }
  console.warn('[assistant] stream event failed contract validation', parsed.error.issues)
  // Never silently drop terminal events (e.g. oversized error message) or UI would spin forever.
  if (!payload || typeof payload !== 'object') return
  const raw = payload as Record<string, unknown>
  const runId = typeof raw.runId === 'string' && raw.runId.trim() ? raw.runId.trim() : null
  if (!runId) return
  if (raw.type === 'run_error') {
    onEvent({
      type: 'run_error',
      runId,
      code: clipText(raw.code, 'run_error', 120),
      message: clipText(raw.message, '执行失败', 1900),
      retryable: typeof raw.retryable === 'boolean' ? raw.retryable : false,
    })
  } else if (raw.type === 'run_cancelled') {
    onEvent({
      type: 'run_cancelled',
      runId,
      reason: clipText(raw.reason, '已取消生成', 480),
    })
  } else if (
    raw.type === 'run_finished' &&
    typeof raw.messageId === 'string' &&
    raw.messageId.trim()
  ) {
    onEvent({
      type: 'run_finished',
      runId,
      finishReason: clipText(raw.finishReason, 'stop', 64),
      messageId: raw.messageId.trim(),
      ...(typeof raw.sessionTitle === 'string' && raw.sessionTitle.trim()
        ? { sessionTitle: clipText(raw.sessionTitle, '', 180) }
        : {}),
    })
  }
}

export const assistantApi: AssistantApi = {
  get native() {
    return isNativeRaccoon()
  },

  async listProviders() {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_provider_list')
    return raw.map(parseAssistantProviderView)
  },

  async saveProvider(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_provider_save', { input })
    return parseAssistantProviderView(raw)
  },

  async deleteProvider(providerId) {
    assertNative()
    await invoke('assistant_provider_delete', { providerId })
  },

  async testProvider(providerId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_provider_test', { providerId })
    return AssistantProviderTestResultSchema.parse(raw)
  },

  async fetchProviderModels(providerId) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_provider_models_fetch', { providerId })
    return raw.map((item) => AssistantModelDescriptorSchema.parse(item))
  },

  async getSettings() {
    assertNative()
    const raw = await invoke<unknown>('assistant_settings_get')
    return parseAssistantSettings(raw)
  },

  async saveSettings(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_settings_save', { input })
    return parseAssistantSettings(raw)
  },

  async getStorageStats() {
    assertNative()
    const raw = await invoke<unknown>('assistant_storage_stats')
    return AssistantStorageStatsSchema.parse(raw)
  },

  async clearHistory() {
    assertNative()
    await invoke('assistant_history_clear')
  },

  async listSessions(connectionId) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_session_list', {
      connectionId: connectionId ?? null,
    })
    return raw.map(parseAssistantSessionSummary)
  },

  async createSession(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_session_create', {
      title: input?.title ?? null,
      scopeConnectionId: input?.scopeConnectionId ?? null,
    })
    return parseAssistantSessionSummary(raw)
  },

  async renameSession(sessionId, title) {
    assertNative()
    const raw = await invoke<unknown>('assistant_session_rename', { sessionId, title })
    return parseAssistantSessionSummary(raw)
  },

  async pinSession(sessionId, pinned) {
    assertNative()
    const raw = await invoke<unknown>('assistant_session_pin', { sessionId, pinned })
    return parseAssistantSessionSummary(raw)
  },

  async deleteSession(sessionId) {
    assertNative()
    await invoke('assistant_session_delete', { sessionId })
  },

  async getSessionMessages(sessionId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_session_messages_get', { sessionId })
    return parseAssistantSessionDetail(raw)
  },

  async startRun(input, onEvent) {
    assertNative()
    const onEventChannel = new Channel<unknown>((payload) => {
      dispatchStreamPayload(payload, onEvent)
    })
    const raw = await invoke<unknown>('assistant_run_start', {
      input,
      onEvent: onEventChannel,
    })
    return AssistantRunStartResponseSchema.parse(raw)
  },

  async regenerateRun(input, onEvent) {
    assertNative()
    const onEventChannel = new Channel<unknown>((payload) => {
      dispatchStreamPayload(payload, onEvent)
    })
    const raw = await invoke<unknown>('assistant_run_regenerate', {
      input,
      onEvent: onEventChannel,
    })
    return AssistantRunStartResponseSchema.parse(raw)
  },

  async cancelRun(runId, reason) {
    assertNative()
    return invoke<boolean>('assistant_run_cancel', {
      runId,
      reason: reason ?? null,
    })
  },

  async decideApproval(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_approval_decide', { input })
    return AssistantApprovalRecordSchema.parse(raw)
  },

  async searchMentions(input) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_mention_search', {
      connectionId: input.connectionId ?? null,
      query: input.query ?? '',
      limit: input.limit ?? 24,
    })
    return raw.map((item) => AssistantEntityMentionSchema.parse(item))
  },

  async saveAttachment(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_attachment_save', { input })
    return AssistantAttachmentMetaSchema.parse(raw)
  },

  async readAttachment(attachmentId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_attachment_read', { attachmentId })
    return AssistantAttachmentDataSchema.parse(raw)
  },

  async resumeTakeover(input) {
    assertNative()
    return invoke<{ takeoverId: string; action: string }>('assistant_takeover_resume', {
      input,
    })
  },

  async listMcpServers() {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_mcp_list')
    return raw.map((item) => AssistantMcpServerViewSchema.parse(item))
  },

  async saveMcpServer(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_mcp_save', { input })
    return AssistantMcpServerViewSchema.parse(raw)
  },

  async deleteMcpServer(serverId) {
    assertNative()
    await invoke('assistant_mcp_delete', { serverId })
  },

  async toggleMcpServer(serverId, enabled) {
    assertNative()
    const raw = await invoke<unknown>('assistant_mcp_toggle', { serverId, enabled })
    return AssistantMcpServerViewSchema.parse(raw)
  },

  async probeMcpServer(serverId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_mcp_probe', { serverId })
    return AssistantMcpProbeResultSchema.parse(raw)
  },

  async listMcpTools(serverId) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_mcp_tools_list', { serverId })
    return raw.map((item) => AssistantMcpToolDescriptorSchema.parse(item))
  },
}
