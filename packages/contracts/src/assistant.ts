import { z } from 'zod'

/**
 * Public contracts for the Raccoon 0.2 Workbench AI Assistant.
 *
 * Shared across `apps/desktop-v2`, `packages/assistant-runtime`, and tests.
 * Rust (`apps/desktop/src-tauri/src/core/assistant/`) remains the sole owner
 * of persistence (`v2/assistant.sqlite`), credentials, approvals, audit logs,
 * and execution boundaries.
 */

export const ASSISTANT_SCHEMA_VERSION = 1
export const ASSISTANT_MAX_ATTACHMENTS_PER_MESSAGE = 4
export const ASSISTANT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const ASSISTANT_MAX_TOOL_OUTPUT_BYTES = 16 * 1024
export const ASSISTANT_DEFAULT_MAX_STEPS = 25
export const ASSISTANT_DEFAULT_COMPACTION_RATIO = 0.75
export const ASSISTANT_DEFAULT_SHORTCUT = 'Mod+J'
export const ASSISTANT_MAX_SELECTED_PROFILES_IN_CONTEXT = 50

const NonEmptyShortTextSchema = z.string().trim().min(1).max(160)
const NonEmptyIdSchema = z.string().trim().min(1).max(128)
const TimestampMsSchema = z.number().int().nonnegative()

export const AssistantMcpSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    'MCP server slug must start with a lowercase letter or digit and use a-z, 0-9, _, or -',
  )

function isAllowedUrl(value: string, allowedSchemes: readonly string[]): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  if (/\s/.test(trimmed)) return false
  const schemeEnd = trimmed.indexOf('://')
  if (schemeEnd <= 0) return false
  const scheme = trimmed.slice(0, schemeEnd).toLowerCase()
  if (!allowedSchemes.includes(scheme)) return false
  const rest = trimmed.slice(schemeEnd + 3)
  if (!rest) return false
  const authorityEnd = rest.search(/[/?#]/)
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd)
  if (!authority) return false
  const atIndex = authority.lastIndexOf('@')
  const hostPort = atIndex === -1 ? authority : authority.slice(atIndex + 1)
  if (!hostPort) return false
  if (hostPort.startsWith('[')) {
    const closeBracket = hostPort.indexOf(']')
    if (closeBracket <= 1) return false
    const portSuffix = hostPort.slice(closeBracket + 1)
    if (portSuffix && !/^:\d{1,5}$/.test(portSuffix)) return false
    return true
  }
  const colonIndex = hostPort.lastIndexOf(':')
  const host = colonIndex === -1 ? hostPort : hostPort.slice(0, colonIndex)
  const port = colonIndex === -1 ? '' : hostPort.slice(colonIndex + 1)
  if (!host) return false
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    return false
  }
  return true
}

export const AssistantBaseUrlSchema = z
  .string()
  .trim()
  .max(512)
  .refine(
    (value) => isAllowedUrl(value, ['http', 'https']),
    'Base URL must use http:// or https://',
  )

export const AssistantProxyUrlSchema = z
  .string()
  .trim()
  .max(512)
  .refine(
    (value) => isAllowedUrl(value, ['http', 'https', 'socks5', 'socks5h']),
    'Proxy URL must use http://, https://, socks5://, or socks5h://',
  )

export const AssistantRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(260)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.startsWith('\\') &&
      !/^[A-Za-z]:/.test(value) &&
      !value.includes('\\') &&
      !value.split('/').some((part) => !part || part === '.' || part === '..'),
    'Attachment path must be a safe relative path',
  )

export const AssistantProviderDriverSchema = z.enum([
  'openai',
  'anthropic',
  'google',
  'openai_compatible',
])
export type AssistantProviderDriver = z.infer<typeof AssistantProviderDriverSchema>

export const AssistantModelDescriptorSchema = z
  .object({
    id: NonEmptyIdSchema,
    label: NonEmptyShortTextSchema,
    vision: z.boolean().default(false),
    reasoning: z.boolean().default(false),
    contextWindow: z.number().int().min(4096).max(4_000_000).default(128_000),
  })
  .strict()
export type AssistantModelDescriptor = z.infer<typeof AssistantModelDescriptorSchema>

export const AssistantHeaderInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[A-Za-z0-9-]+$/, 'Header name must use ASCII letters, digits, or hyphens'),
    value: z.string().max(4096),
  })
  .strict()
export type AssistantHeaderInput = z.infer<typeof AssistantHeaderInputSchema>

export const AssistantMaskedHeaderSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    maskedValue: z.string().max(128),
    hasValue: z.boolean(),
  })
  .strict()
export type AssistantMaskedHeader = z.infer<typeof AssistantMaskedHeaderSchema>

export const AssistantProviderViewSchema = z
  .object({
    id: NonEmptyIdSchema,
    name: NonEmptyShortTextSchema,
    driver: AssistantProviderDriverSchema,
    baseUrl: z.string().nullable(),
    hasApiKey: z.boolean(),
    apiKeyMask: z.string().max(64).nullable(),
    customHeaders: z.array(AssistantMaskedHeaderSchema),
    proxyUrl: z.string().nullable(),
    hasProxyAuth: z.boolean(),
    models: z.array(AssistantModelDescriptorSchema),
    enabled: z.boolean(),
    createdAt: TimestampMsSchema,
    updatedAt: TimestampMsSchema,
  })
  .strict()
export type AssistantProviderView = z.infer<typeof AssistantProviderViewSchema>

export const AssistantProviderSaveInputSchema = z
  .object({
    id: NonEmptyIdSchema.optional(),
    name: NonEmptyShortTextSchema,
    driver: AssistantProviderDriverSchema,
    baseUrl: AssistantBaseUrlSchema.nullable().optional(),
    apiKey: z.string().max(4096).optional(),
    clearApiKey: z.boolean().optional(),
    customHeaders: z.array(AssistantHeaderInputSchema).max(32).optional(),
    proxyUrl: AssistantProxyUrlSchema.nullable().optional(),
    clearProxyAuth: z.boolean().optional(),
    models: z.array(AssistantModelDescriptorSchema).max(200),
    enabled: z.boolean(),
  })
  .strict()
export type AssistantProviderSaveInput = z.infer<typeof AssistantProviderSaveInputSchema>

export const AssistantProviderTestResultSchema = z
  .object({
    ok: z.boolean(),
    latencyMs: z.number().int().nonnegative(),
    message: z.string().max(1000),
    modelsCount: z.number().int().nonnegative().optional(),
  })
  .strict()
export type AssistantProviderTestResult = z.infer<
  typeof AssistantProviderTestResultSchema
>

export const AssistantApprovalModeSchema = z.enum(['strict', 'auto_routine'])
export type AssistantApprovalMode = z.infer<typeof AssistantApprovalModeSchema>

export const AssistantReasoningEffortSchema = z.enum(['none', 'low', 'medium', 'high'])
export type AssistantReasoningEffort = z.infer<typeof AssistantReasoningEffortSchema>

export const AssistantCustomPromptSchema = z
  .object({
    id: NonEmptyIdSchema,
    command: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Slash command must use a-z, 0-9, _, or -'),
    title: NonEmptyShortTextSchema,
    description: z.string().trim().max(240).default(''),
    template: z.string().trim().min(1).max(8000),
  })
  .strict()
export type AssistantCustomPrompt = z.infer<typeof AssistantCustomPromptSchema>

export const AssistantSettingsSchema = z
  .object({
    primaryProviderId: NonEmptyIdSchema.nullable(),
    primaryModelId: NonEmptyIdSchema.nullable(),
    auxProviderId: NonEmptyIdSchema.nullable(),
    auxModelId: NonEmptyIdSchema.nullable(),
    approvalMode: AssistantApprovalModeSchema,
    showFloatingButton: z.boolean(),
    shortcut: z.string().trim().min(1).max(40),
    maxStepsPerRun: z.number().int().min(1).max(100),
    compactionThresholdRatio: z.number().min(0.4).max(0.95),
    reasoningEffort: AssistantReasoningEffortSchema,
    customPrompts: z.array(AssistantCustomPromptSchema).max(100),
    updatedAt: TimestampMsSchema,
  })
  .strict()
export type AssistantSettings = z.infer<typeof AssistantSettingsSchema>

export const AssistantSettingsSaveInputSchema = AssistantSettingsSchema.omit({
  updatedAt: true,
})
export type AssistantSettingsSaveInput = z.infer<typeof AssistantSettingsSaveInputSchema>

export const AssistantStorageStatsSchema = z
  .object({
    dbPath: z.string(),
    dbBytes: z.number().int().nonnegative(),
    attachmentsDir: z.string(),
    attachmentsBytes: z.number().int().nonnegative(),
    sessionCount: z.number().int().nonnegative(),
    messageCount: z.number().int().nonnegative(),
    auditLogCount: z.number().int().nonnegative(),
  })
  .strict()
export type AssistantStorageStats = z.infer<typeof AssistantStorageStatsSchema>

export const AssistantToolSourceSchema = z.enum(['builtin', 'browser', 'plugin', 'mcp'])
export type AssistantToolSource = z.infer<typeof AssistantToolSourceSchema>

export const AssistantRiskLevelSchema = z.enum(['L0', 'L1', 'L2', 'mcp'])
export type AssistantRiskLevel = z.infer<typeof AssistantRiskLevelSchema>

export const AssistantEntityMentionKindSchema = z.enum([
  'profile',
  'folder',
  'proxy',
  'tag',
  'template',
  'automation',
  'script_task',
  'plugin_entity',
])
export type AssistantEntityMentionKind = z.infer<typeof AssistantEntityMentionKindSchema>

export const AssistantEntityMentionSchema = z
  .object({
    kind: AssistantEntityMentionKindSchema,
    id: NonEmptyIdSchema,
    label: NonEmptyShortTextSchema,
    connectionId: NonEmptyIdSchema.nullable().optional(),
    pluginId: NonEmptyIdSchema.nullable().optional(),
    capability: z.string().trim().max(120).nullable().optional(),
    entityType: z.string().trim().max(120).nullable().optional(),
    summary: z.string().max(1000).nullable().optional(),
  })
  .strict()
export type AssistantEntityMention = z.infer<typeof AssistantEntityMentionSchema>

export const AssistantUiIntentSchema = z.discriminatedUnion('intent', [
  z
    .object({
      intent: z.literal('open_profile_peek'),
      connectionId: NonEmptyIdSchema,
      profileId: NonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      intent: z.literal('navigate_section'),
      section: z.string().trim().min(1).max(64),
      connectionId: NonEmptyIdSchema.nullable().optional(),
    })
    .strict(),
  z
    .object({
      intent: z.literal('open_sales_agent'),
      batchId: NonEmptyIdSchema.nullable().optional(),
    })
    .strict(),
  z
    .object({
      intent: z.literal('open_proxy_peek'),
      proxyId: NonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      intent: z.literal('open_settings_tab'),
      tab: z.string().trim().min(1).max(64),
    })
    .strict(),
])
export type AssistantUiIntent = z.infer<typeof AssistantUiIntentSchema>

export const AssistantToolCallStateSchema = z.enum([
  'running',
  'awaiting_approval',
  'completed',
  'error',
  'denied',
  'cancelled',
])
export type AssistantToolCallState = z.infer<typeof AssistantToolCallStateSchema>

export const AssistantMessagePartSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('text'),
      id: NonEmptyIdSchema,
      text: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('thinking'),
      id: NonEmptyIdSchema,
      text: z.string(),
      done: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('image_ref'),
      id: NonEmptyIdSchema,
      attachmentId: NonEmptyIdSchema,
      mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
      width: z.number().int().positive().nullable().optional(),
      height: z.number().int().positive().nullable().optional(),
      name: z.string().max(240).nullable().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('entity_mention'),
      id: NonEmptyIdSchema,
      mention: AssistantEntityMentionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_call'),
      id: NonEmptyIdSchema,
      toolCallId: NonEmptyIdSchema,
      toolName: z.string().trim().min(1).max(160),
      source: AssistantToolSourceSchema,
      riskLevel: AssistantRiskLevelSchema.optional(),
      displayArgs: z.unknown(),
      state: AssistantToolCallStateSchema,
      summary: z.string().max(4000).optional(),
      detail: z.unknown().optional(),
      durationMs: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('approval_ref'),
      id: NonEmptyIdSchema,
      approvalId: NonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('takeover_ref'),
      id: NonEmptyIdSchema,
      takeoverId: NonEmptyIdSchema,
      profileId: NonEmptyIdSchema,
      connectionId: NonEmptyIdSchema,
      reason: z.string().max(1000),
      url: z.string().max(2048).nullable().optional(),
      state: z.enum(['pending', 'resumed', 'cancelled']),
    })
    .strict(),
  z
    .object({
      type: z.literal('ui_intent'),
      id: NonEmptyIdSchema,
      intent: AssistantUiIntentSchema,
    })
    .strict(),
])
export type AssistantMessagePart = z.infer<typeof AssistantMessagePartSchema>

export const AssistantUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    reasoningTokens: z.number().int().nonnegative().optional(),
    cachedTokens: z.number().int().nonnegative().optional(),
  })
  .strict()
export type AssistantUsage = z.infer<typeof AssistantUsageSchema>

export const AssistantMessageRoleSchema = z.enum(['user', 'assistant', 'system'])
export type AssistantMessageRole = z.infer<typeof AssistantMessageRoleSchema>

export const AssistantMessageStatusSchema = z.enum([
  'streaming',
  'completed',
  'cancelled',
  'error',
])
export type AssistantMessageStatus = z.infer<typeof AssistantMessageStatusSchema>

export const AssistantMessageRecordSchema = z
  .object({
    id: NonEmptyIdSchema,
    sessionId: NonEmptyIdSchema,
    parentId: NonEmptyIdSchema.nullable(),
    role: AssistantMessageRoleSchema,
    parts: z.array(AssistantMessagePartSchema),
    modelId: NonEmptyIdSchema.nullable().optional(),
    usage: AssistantUsageSchema.nullable().optional(),
    status: AssistantMessageStatusSchema,
    errorMessage: z.string().max(2000).nullable().optional(),
    createdAt: TimestampMsSchema,
  })
  .strict()
export type AssistantMessageRecord = z.infer<typeof AssistantMessageRecordSchema>

export const AssistantSessionSummarySchema = z
  .object({
    id: NonEmptyIdSchema,
    title: z.string().trim().min(1).max(200),
    scopeConnectionId: NonEmptyIdSchema.nullable(),
    activeBranchLeafId: NonEmptyIdSchema.nullable(),
    pinned: z.boolean(),
    messageCount: z.number().int().nonnegative(),
    pendingApprovalCount: z.number().int().nonnegative(),
    createdAt: TimestampMsSchema,
    updatedAt: TimestampMsSchema,
  })
  .strict()
export type AssistantSessionSummary = z.infer<typeof AssistantSessionSummarySchema>

export const AssistantApprovalStateSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'expired',
  'executed',
  'failed',
])
export type AssistantApprovalState = z.infer<typeof AssistantApprovalStateSchema>

export const AssistantApprovalTargetItemSchema = z
  .object({
    id: NonEmptyIdSchema,
    label: NonEmptyShortTextSchema,
    detail: z.string().max(400).optional(),
    selectedByDefault: z.boolean().default(true),
  })
  .strict()
export type AssistantApprovalTargetItem = z.infer<
  typeof AssistantApprovalTargetItemSchema
>

export const AssistantApprovalRecordSchema = z
  .object({
    id: NonEmptyIdSchema,
    sessionId: NonEmptyIdSchema,
    messageId: NonEmptyIdSchema,
    runId: NonEmptyIdSchema,
    toolCallId: NonEmptyIdSchema,
    toolName: z.string().trim().min(1).max(160),
    riskLevel: AssistantRiskLevelSchema,
    operationId: NonEmptyIdSchema,
    connectionId: NonEmptyIdSchema.nullable(),
    title: z.string().trim().min(1).max(240),
    description: z.string().max(2000),
    warning: z.string().max(1000).nullable().optional(),
    items: z.array(AssistantApprovalTargetItemSchema).default([]),
    displayArgs: z.unknown(),
    state: AssistantApprovalStateSchema,
    decisionNote: z.string().max(1000).nullable().optional(),
    decidedAt: TimestampMsSchema.nullable().optional(),
    createdAt: TimestampMsSchema,
  })
  .strict()
export type AssistantApprovalRecord = z.infer<typeof AssistantApprovalRecordSchema>

export const AssistantApprovalDecisionInputSchema = z
  .object({
    approvalId: NonEmptyIdSchema,
    decision: z.enum(['approve', 'reject']),
    decisionNote: z.string().trim().max(1000).optional(),
    selectedItemIds: z.array(NonEmptyIdSchema).max(500).optional(),
    allowSimilarInSession: z.boolean().optional(),
  })
  .strict()
export type AssistantApprovalDecisionInput = z.infer<
  typeof AssistantApprovalDecisionInputSchema
>

export const AssistantTakeoverResumeInputSchema = z
  .object({
    takeoverId: NonEmptyIdSchema,
    action: z.enum(['continue', 'cancel']),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()
export type AssistantTakeoverResumeInput = z.infer<
  typeof AssistantTakeoverResumeInputSchema
>

export const AssistantAttachmentMetaSchema = z
  .object({
    id: NonEmptyIdSchema,
    sessionId: NonEmptyIdSchema,
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    byteSize: z.number().int().nonnegative(),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    name: z.string().max(240).nullable().optional(),
    createdAt: TimestampMsSchema,
  })
  .strict()
export type AssistantAttachmentMeta = z.infer<typeof AssistantAttachmentMetaSchema>

export const AssistantAttachmentDataSchema = z
  .object({
    meta: AssistantAttachmentMetaSchema,
    dataBase64: z.string().min(1),
  })
  .strict()
export type AssistantAttachmentData = z.infer<typeof AssistantAttachmentDataSchema>

export const AssistantAttachmentSaveInputSchema = z
  .object({
    sessionId: NonEmptyIdSchema,
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    dataBase64: z.string().min(1),
    name: z.string().max(240).optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  })
  .strict()
export type AssistantAttachmentSaveInput = z.infer<
  typeof AssistantAttachmentSaveInputSchema
>

export const AssistantSessionDetailSchema = z
  .object({
    session: AssistantSessionSummarySchema,
    messages: z.array(AssistantMessageRecordSchema),
    pendingApprovals: z.array(AssistantApprovalRecordSchema),
  })
  .strict()
export type AssistantSessionDetail = z.infer<typeof AssistantSessionDetailSchema>

export const AssistantMcpTransportSchema = z.enum(['stdio', 'http'])
export type AssistantMcpTransport = z.infer<typeof AssistantMcpTransportSchema>

export const AssistantMcpToolOverrideSchema = z.enum(['inherit', 'ask', 'disabled'])
export type AssistantMcpToolOverride = z.infer<typeof AssistantMcpToolOverrideSchema>

export const AssistantMcpToolDescriptorSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    namespacedName: z.string().trim().min(1).max(180),
    description: z.string().max(2000).optional(),
    readOnlyHint: z.boolean().optional(),
    destructiveHint: z.boolean().optional(),
    override: AssistantMcpToolOverrideSchema.default('inherit'),
  })
  .strict()
export type AssistantMcpToolDescriptor = z.infer<typeof AssistantMcpToolDescriptorSchema>

export const AssistantMcpServerViewSchema = z
  .object({
    id: NonEmptyIdSchema,
    slug: AssistantMcpSlugSchema,
    name: NonEmptyShortTextSchema,
    transport: AssistantMcpTransportSchema,
    command: z.string().max(512).nullable(),
    args: z.array(z.string().max(512)),
    cwd: z.string().max(512).nullable(),
    env: z.array(AssistantMaskedHeaderSchema),
    url: z.string().max(512).nullable(),
    headers: z.array(AssistantMaskedHeaderSchema),
    enabled: z.boolean(),
    trustReadonlyAnnotations: z.boolean(),
    toolOverrides: z.record(z.string(), AssistantMcpToolOverrideSchema),
    timeoutMs: z.number().int().min(5000).max(120_000),
    createdAt: TimestampMsSchema,
    updatedAt: TimestampMsSchema,
  })
  .strict()
export type AssistantMcpServerView = z.infer<typeof AssistantMcpServerViewSchema>

export const AssistantMcpServerSaveInputSchema = z
  .object({
    id: NonEmptyIdSchema.optional(),
    slug: AssistantMcpSlugSchema,
    name: NonEmptyShortTextSchema,
    transport: AssistantMcpTransportSchema,
    command: z.string().trim().max(512).nullable().optional(),
    args: z.array(z.string().max(512)).max(64).optional(),
    cwd: z.string().trim().max(512).nullable().optional(),
    env: z
      .array(
        z
          .object({
            name: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
            value: z.string().max(4096),
          })
          .strict(),
      )
      .max(64)
      .optional(),
    clearEnv: z.boolean().optional(),
    url: AssistantBaseUrlSchema.nullable().optional(),
    headers: z.array(AssistantHeaderInputSchema).max(32).optional(),
    clearHeaders: z.boolean().optional(),
    enabled: z.boolean(),
    trustReadonlyAnnotations: z.boolean().default(false),
    toolOverrides: z.record(z.string(), AssistantMcpToolOverrideSchema).optional(),
    timeoutMs: z.number().int().min(5000).max(120_000).default(30_000),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.transport === 'stdio' && !data.command?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['command'],
        message: 'stdio MCP server requires a command',
      })
    }
    if (data.transport === 'http' && !data.url?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['url'],
        message: 'HTTP MCP server requires a valid http:// or https:// URL',
      })
    }
  })
export type AssistantMcpServerSaveInput = z.infer<
  typeof AssistantMcpServerSaveInputSchema
>

export const AssistantMcpProbeResultSchema = z
  .object({
    ok: z.boolean(),
    latencyMs: z.number().int().nonnegative(),
    message: z.string().max(1000),
    tools: z.array(AssistantMcpToolDescriptorSchema),
  })
  .strict()
export type AssistantMcpProbeResult = z.infer<typeof AssistantMcpProbeResultSchema>

export const AssistantWorkspaceContextSnapshotSchema = z
  .object({
    connectionId: NonEmptyIdSchema.nullable(),
    providerId: z.string().trim().max(64).nullable(),
    workspaceName: z.string().trim().max(160).nullable(),
    activeSection: z.string().trim().min(1).max(64),
    selectedProfileIds: z
      .array(NonEmptyIdSchema)
      .max(ASSISTANT_MAX_SELECTED_PROFILES_IN_CONTEXT)
      .default([]),
    selectedProfileTotal: z.number().int().nonnegative().default(0),
    activePeek: z
      .object({
        kind: z.string().trim().min(1).max(64),
        id: NonEmptyIdSchema,
        label: z.string().trim().max(160).optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
export type AssistantWorkspaceContextSnapshot = z.infer<
  typeof AssistantWorkspaceContextSnapshotSchema
>

export const AssistantRunStartInputSchema = z
  .object({
    sessionId: NonEmptyIdSchema,
    parentMessageId: NonEmptyIdSchema.nullable().optional(),
    text: z.string().max(64_000),
    mentions: z.array(AssistantEntityMentionSchema).max(32).optional(),
    attachmentIds: z
      .array(NonEmptyIdSchema)
      .max(ASSISTANT_MAX_ATTACHMENTS_PER_MESSAGE)
      .optional(),
    providerId: NonEmptyIdSchema.nullable().optional(),
    modelId: NonEmptyIdSchema.nullable().optional(),
    reasoningEffort: AssistantReasoningEffortSchema.optional(),
    context: AssistantWorkspaceContextSnapshotSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.text.trim().length > 0 ||
      (value.attachmentIds !== undefined && value.attachmentIds.length > 0),
    'Message text or at least one image attachment is required',
  )
export type AssistantRunStartInput = z.infer<typeof AssistantRunStartInputSchema>

export const AssistantRunStartResponseSchema = z
  .object({
    runId: NonEmptyIdSchema,
    sessionId: NonEmptyIdSchema,
    userMessageId: NonEmptyIdSchema,
    assistantMessageId: NonEmptyIdSchema,
  })
  .strict()
export type AssistantRunStartResponse = z.infer<typeof AssistantRunStartResponseSchema>

export const AssistantEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('run_started'),
      runId: NonEmptyIdSchema,
      sessionId: NonEmptyIdSchema,
      messageId: NonEmptyIdSchema,
      parentId: NonEmptyIdSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('step_started'),
      runId: NonEmptyIdSchema,
      stepIndex: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      type: z.literal('thinking_delta'),
      runId: NonEmptyIdSchema,
      partId: NonEmptyIdSchema,
      delta: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('text_delta'),
      runId: NonEmptyIdSchema,
      partId: NonEmptyIdSchema,
      delta: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_call_start'),
      runId: NonEmptyIdSchema,
      toolCallId: NonEmptyIdSchema,
      toolName: z.string().trim().min(1).max(160),
      source: AssistantToolSourceSchema,
      riskLevel: AssistantRiskLevelSchema.optional(),
      displayArgs: z.unknown(),
    })
    .strict(),
  z
    .object({
      type: z.literal('approval_required'),
      runId: NonEmptyIdSchema,
      approval: AssistantApprovalRecordSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('human_takeover_required'),
      runId: NonEmptyIdSchema,
      takeoverId: NonEmptyIdSchema,
      profileId: NonEmptyIdSchema,
      connectionId: NonEmptyIdSchema,
      reason: z.string().max(1000),
      url: z.string().max(2048).nullable().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_call_result'),
      runId: NonEmptyIdSchema,
      toolCallId: NonEmptyIdSchema,
      outcome: z.enum(['ok', 'error', 'denied', 'cancelled']),
      summary: z.string().max(4000),
      detail: z.unknown().optional(),
      durationMs: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      type: z.literal('ui_intent'),
      runId: NonEmptyIdSchema,
      intent: AssistantUiIntentSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('usage'),
      runId: NonEmptyIdSchema,
      usage: AssistantUsageSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('run_finished'),
      runId: NonEmptyIdSchema,
      finishReason: z.string().max(64),
      messageId: NonEmptyIdSchema,
      sessionTitle: z.string().max(200).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('run_cancelled'),
      runId: NonEmptyIdSchema,
      reason: z.string().max(500),
    })
    .strict(),
  z
    .object({
      type: z.literal('run_error'),
      runId: NonEmptyIdSchema,
      code: z.string().max(120),
      message: z.string().max(2000),
      retryable: z.boolean().default(false),
    })
    .strict(),
])
export type AssistantEvent = z.infer<typeof AssistantEventSchema>

export function buildMcpNamespacedToolName(slug: string, toolName: string): string {
  const validSlug = AssistantMcpSlugSchema.parse(slug)
  const cleanTool = toolName.trim()
  if (!cleanTool) throw new Error('MCP tool name must not be empty')
  return `mcp__${validSlug}__${cleanTool}`
}

export function parseMcpNamespacedToolName(
  namespaced: string,
): { slug: string; toolName: string } | null {
  if (!namespaced.startsWith('mcp__')) return null
  const rest = namespaced.slice('mcp__'.length)
  const separator = rest.indexOf('__')
  if (separator <= 0) return null
  const slug = rest.slice(0, separator)
  const toolName = rest.slice(separator + 2)
  if (!toolName || !AssistantMcpSlugSchema.safeParse(slug).success) return null
  return { slug, toolName }
}

export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 8) return '••••••••'
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`
}

export function parseAssistantEvent(raw: unknown): AssistantEvent {
  return AssistantEventSchema.parse(raw)
}

export function parseAssistantSettings(raw: unknown): AssistantSettings {
  return AssistantSettingsSchema.parse(raw)
}

export function parseAssistantProviderView(raw: unknown): AssistantProviderView {
  return AssistantProviderViewSchema.parse(raw)
}

export function parseAssistantSessionSummary(raw: unknown): AssistantSessionSummary {
  return AssistantSessionSummarySchema.parse(raw)
}

export function parseAssistantSessionDetail(raw: unknown): AssistantSessionDetail {
  return AssistantSessionDetailSchema.parse(raw)
}
