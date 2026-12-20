import { Channel, invoke } from '@tauri-apps/api/core'
import {
  AssistantApprovalRecordSchema,
  AssistantAttachmentDataSchema,
  AssistantAttachmentMetaSchema,
  AssistantAudioTranscribeResultSchema,
  AssistantAuditLogPageSchema,
  AssistantEntityMentionSchema,
  AssistantEventSchema,
  AssistantExportFileItemSchema,
  AssistantExportPreviewSchema,
  AssistantMcpProbeResultSchema,
  AssistantMcpServerViewSchema,
  AssistantMcpToolDescriptorSchema,
  AssistantMemoryRecordSchema,
  AssistantModelDescriptorSchema,
  AssistantProviderTestResultSchema,
  AssistantRunStartResponseSchema,
  AssistantScheduleRecordSchema,
  AssistantScheduleRunRecordSchema,
  AssistantSessionLeaseItemSchema,
  AssistantStorageStatsSchema,
  AssistantWebhookTestResultSchema,
  AssistantWebhookViewSchema,
  parseAssistantProviderView,
  parseAssistantSessionDetail,
  parseAssistantSessionSummary,
  parseAssistantSettings,
  type AssistantApprovalDecisionInput,
  type AssistantApprovalRecord,
  type AssistantAttachmentData,
  type AssistantAttachmentMeta,
  type AssistantAttachmentSaveInput,
  type AssistantAudioTranscribeInput,
  type AssistantAudioTranscribeResult,
  type AssistantAuditLogPage,
  type AssistantEntityMention,
  type AssistantEvent,
  type AssistantExportFileItem,
  type AssistantExportPreview,
  type AssistantMcpProbeResult,
  type AssistantMcpServerSaveInput,
  type AssistantMcpServerView,
  type AssistantMcpToolDescriptor,
  type AssistantMemoryRecord,
  type AssistantMemorySaveInput,
  type AssistantModelDescriptor,
  type AssistantProviderSaveInput,
  type AssistantProviderTestResult,
  type AssistantProviderView,
  type AssistantReasoningEffort,
  type AssistantRunStartInput,
  type AssistantRunStartResponse,
  type AssistantScheduleRecord,
  type AssistantScheduleRunRecord,
  type AssistantScheduleSaveInput,
  type AssistantSessionDetail,
  type AssistantSessionLeaseItem,
  type AssistantSessionSummary,
  type AssistantSettings,
  type AssistantSettingsSaveInput,
  type AssistantStorageStats,
  type AssistantTakeoverResumeInput,
  type AssistantWebhookSaveInput,
  type AssistantWebhookTestResult,
  type AssistantWebhookView,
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
  transcribeAudio(
    input: AssistantAudioTranscribeInput,
  ): Promise<AssistantAudioTranscribeResult>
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
  openExport(relPath: string): Promise<void>
  revealExport(relPath: string): Promise<void>
  listExports(): Promise<AssistantExportFileItem[]>
  previewExport(relPath: string): Promise<AssistantExportPreview>
  deleteExport(relPath: string): Promise<void>
  attachExportToSession(
    relPath: string,
    sessionId: string,
  ): Promise<AssistantAttachmentMeta>
  exportSessionMarkdown(sessionId: string): Promise<AssistantExportFileItem>
  listAuditLogs(input?: {
    query?: string | null
    outcome?: string | null
    sessionId?: string | null
    limit?: number
    offset?: number
  }): Promise<AssistantAuditLogPage>
  listSessionL1Allows(sessionId: string): Promise<string[]>
  revokeSessionL1Allow(sessionId: string, toolName?: string | null): Promise<string[]>
  listSessionLeases(sessionId: string): Promise<AssistantSessionLeaseItem[]>
  releaseSessionLease(sessionId: string, profileId: string): Promise<boolean>
  listMemories(input?: {
    query?: string | null
    category?: string | null
    connectionId?: string | null
  }): Promise<AssistantMemoryRecord[]>
  saveMemory(input: AssistantMemorySaveInput): Promise<AssistantMemoryRecord>
  deleteMemory(memoryId: string): Promise<void>
  listWebhooks(): Promise<AssistantWebhookView[]>
  saveWebhook(input: AssistantWebhookSaveInput): Promise<AssistantWebhookView>
  deleteWebhook(webhookId: string): Promise<void>
  testWebhook(webhookId: string): Promise<AssistantWebhookTestResult>
  listSchedules(): Promise<AssistantScheduleRecord[]>
  saveSchedule(input: AssistantScheduleSaveInput): Promise<AssistantScheduleRecord>
  toggleSchedule(scheduleId: string, enabled: boolean): Promise<AssistantScheduleRecord>
  deleteSchedule(scheduleId: string): Promise<void>
  runScheduleNow(scheduleId: string): Promise<boolean>
  listScheduleRuns(
    scheduleId: string,
    limit?: number,
  ): Promise<AssistantScheduleRunRecord[]>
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

  async transcribeAudio(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_audio_transcribe', { input })
    return AssistantAudioTranscribeResultSchema.parse(raw)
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

  async openExport(relPath) {
    assertNative()
    await invoke('assistant_export_open', { relPath })
  },

  async revealExport(relPath) {
    assertNative()
    await invoke('assistant_export_reveal', { relPath })
  },

  async listExports() {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_export_list')
    return raw.map((item) => AssistantExportFileItemSchema.parse(item))
  },

  async previewExport(relPath) {
    assertNative()
    const raw = await invoke<unknown>('assistant_export_preview', { relPath })
    return AssistantExportPreviewSchema.parse(raw)
  },

  async deleteExport(relPath) {
    assertNative()
    await invoke('assistant_export_delete', { relPath })
  },

  async attachExportToSession(relPath, sessionId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_export_attach_to_session', {
      relPath,
      sessionId,
    })
    return AssistantAttachmentMetaSchema.parse(raw)
  },

  async exportSessionMarkdown(sessionId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_session_export_markdown', { sessionId })
    return AssistantExportFileItemSchema.parse(raw)
  },

  async listAuditLogs(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_audit_list', {
      query: input?.query ?? null,
      outcome: input?.outcome ?? null,
      sessionId: input?.sessionId ?? null,
      limit: input?.limit ?? 50,
      offset: input?.offset ?? 0,
    })
    return AssistantAuditLogPageSchema.parse(raw)
  },

  async listSessionL1Allows(sessionId) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_session_l1_allows_list', {
      sessionId,
    })
    return raw.filter((v): v is string => typeof v === 'string')
  },

  async revokeSessionL1Allow(sessionId, toolName) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_session_l1_allows_revoke', {
      sessionId,
      toolName: toolName ?? null,
    })
    return raw.filter((v): v is string => typeof v === 'string')
  },

  async listSessionLeases(sessionId) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_session_leases_list', { sessionId })
    return raw.map((item) => AssistantSessionLeaseItemSchema.parse(item))
  },

  async releaseSessionLease(sessionId, profileId) {
    assertNative()
    return invoke<boolean>('assistant_session_lease_release', {
      sessionId,
      profileId,
    })
  },

  async listMemories(input) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_memory_list', {
      query: input?.query ?? null,
      category: input?.category ?? null,
      connectionId: input?.connectionId ?? null,
    })
    return raw.map((item) => AssistantMemoryRecordSchema.parse(item))
  },

  async saveMemory(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_memory_save', { input })
    return AssistantMemoryRecordSchema.parse(raw)
  },

  async deleteMemory(memoryId) {
    assertNative()
    await invoke('assistant_memory_delete', { memoryId })
  },

  async listWebhooks() {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_webhook_list')
    return raw.map((item) => AssistantWebhookViewSchema.parse(item))
  },

  async saveWebhook(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_webhook_save', { input })
    return AssistantWebhookViewSchema.parse(raw)
  },

  async deleteWebhook(webhookId) {
    assertNative()
    await invoke('assistant_webhook_delete', { webhookId })
  },

  async testWebhook(webhookId) {
    assertNative()
    const raw = await invoke<unknown>('assistant_webhook_test', { webhookId })
    return AssistantWebhookTestResultSchema.parse(raw)
  },

  async listSchedules() {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_schedule_list')
    return raw.map((item) => AssistantScheduleRecordSchema.parse(item))
  },

  async saveSchedule(input) {
    assertNative()
    const raw = await invoke<unknown>('assistant_schedule_save', { input })
    return AssistantScheduleRecordSchema.parse(raw)
  },

  async toggleSchedule(scheduleId, enabled) {
    assertNative()
    const raw = await invoke<unknown>('assistant_schedule_toggle', { scheduleId, enabled })
    return AssistantScheduleRecordSchema.parse(raw)
  },

  async deleteSchedule(scheduleId) {
    assertNative()
    await invoke('assistant_schedule_delete', { scheduleId })
  },

  async runScheduleNow(scheduleId) {
    assertNative()
    return invoke<boolean>('assistant_schedule_run_now', { scheduleId })
  },

  async listScheduleRuns(scheduleId, limit) {
    assertNative()
    const raw = await invoke<unknown[]>('assistant_schedule_runs_list', {
      scheduleId,
      limit: limit ?? 20,
    })
    return raw.map((item) => AssistantScheduleRunRecordSchema.parse(item))
  },
}
