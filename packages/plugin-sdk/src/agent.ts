import { z } from 'zod'

export const SALES_AGENT_PLUGIN_ID = 'studio.sales-agent'
export const SALES_AGENT_CAPABILITY = 'sales.agent'
export const AGENT_METHODS = [
  'salesAgent.catalog.search',
  'salesAgent.notifications.send',
  'salesAgent.jobs.step',
] as const

const shortText = z.string().trim().max(200)
const uuid = z.uuid()
const timestamp = z.iso.datetime({ offset: true }).max(64)
const optionalConnectionId = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      value.trim() === value &&
      Array.from(value).every((ch) => {
        const code = ch.codePointAt(0) ?? 0
        return code >= 32 && code !== 127
      }),
    '请选择有效的 Workspace',
  )
  .nullable()
  .optional()
const origin = z
  .string()
  .max(200)
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        url.origin === value &&
        /^www\.vinted\.(?:com|co\.uk|fr|de|it|es|nl|be|at|pl|pt|cz|sk|lt|lu|se|dk|fi|hr|hu|ro|gr|ie)$/.test(
          url.hostname,
        )
      )
    } catch {
      return false
    }
  }, '请选择有效的 Vinted 站点')

export const AgentPresetSchema = z.enum([
  'inspect_accounts',
  'warmup',
  'post_listing',
  'message',
])
export const AgentJobStateSchema = z.enum([
  'queued',
  'running',
  'paused',
  'completed',
  'blocked',
  'login_required',
  'review_required',
  'result_unknown',
  'sync_pending',
  'failed',
  'cancelled',
  'skipped',
])
export const AgentBatchStateSchema = z.enum([
  'queued',
  'running',
  'paused',
  'completed',
  'needs_attention',
  'cancelled',
])
export const AgentScopeSchema = z.strictObject({
  mode: z.enum(['content_preparation', 'browser']),
  batchId: uuid,
  jobId: uuid,
  windowId: uuid,
  accountId: uuid,
  leaseId: uuid,
  fence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
})
export const AgentProductOverrideSchema = z.strictObject({
  productId: uuid,
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().trim().min(1).max(6000).optional(),
  price: z.number().finite().positive().max(100_000_000).optional(),
  currency: z.enum(['USD', 'GBP', 'EUR']).optional(),
  category: shortText.optional(),
  condition: z.string().trim().max(120).optional(),
  brand: z.string().trim().max(120).optional(),
  size: z.string().trim().max(120).optional(),
})
export const AgentMessageSchema = z.strictObject({
  conversationId: z.string().regex(/^\d{1,32}$/),
  text: z.string().trim().min(1).max(4000),
})
export const AgentAssignmentSchema = z.strictObject({
  windowId: uuid,
  productIds: z.array(uuid).max(100).default([]),
  overrides: z.array(AgentProductOverrideSchema).max(100).default([]),
  messages: z.array(AgentMessageSchema).max(100).default([]),
})
export const AgentBatchCreateSchema = z
  .strictObject({
    operationId: uuid,
    preset: AgentPresetSchema,
    confirmDirect: z.boolean().default(false),
    instruction: z.string().trim().max(4000).default(''),
    concurrency: z.number().int().min(1).max(10).default(3),
    assignments: z.array(AgentAssignmentSchema).min(1).max(100),
  })
  .superRefine((draft, context) => {
    const windows = new Set<string>()
    const products = new Set<string>()
    let messages = 0
    for (const assignment of draft.assignments) {
      if (windows.has(assignment.windowId))
        context.addIssue({ code: 'custom', message: '同一批次不能重复选择窗口' })
      windows.add(assignment.windowId)
      for (const id of assignment.productIds) {
        if (products.has(id))
          context.addIssue({ code: 'custom', message: '每件商品只能分配给一个窗口' })
        products.add(id)
      }
      const overridden = new Set<string>()
      for (const override of assignment.overrides) {
        if (
          !assignment.productIds.includes(override.productId) ||
          overridden.has(override.productId)
        )
          context.addIssue({
            code: 'custom',
            message: '商品编辑必须属于当前分配且不能重复',
          })
        overridden.add(override.productId)
      }
      if (draft.preset === 'post_listing' && !assignment.productIds.length)
        context.addIssue({ code: 'custom', message: '请为每个执行窗口分配商品' })
      if (draft.preset === 'message' && !assignment.messages.length)
        context.addIssue({ code: 'custom', message: '请指定每个窗口的会话与消息内容' })
      if (draft.preset !== 'post_listing' && assignment.productIds.length)
        context.addIssue({ code: 'custom', message: '当前任务不接受商品分配' })
      if (draft.preset !== 'message' && assignment.messages.length)
        context.addIssue({ code: 'custom', message: '当前任务不接受消息分配' })
      messages += assignment.messages.length
    }
    if (products.size > 100 || messages > 100)
      context.addIssue({
        code: 'custom',
        message: '每批最多执行 100 件商品或 100 条消息',
      })
  })

const ModelDriverSchema = z.enum(['openai', 'openai_compatible', 'anthropic', 'google'])
const ModelHeaderSchema = z.strictObject({
  name: z.string().trim().min(1).max(128),
  value: z.string().max(4096),
})
const SafeEndpointUrlSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    )
  }, '模型服务需要 HTTPS 或本机地址')

const ModelEndpointFields = {
  driver: ModelDriverSchema.optional(),
  baseUrl: SafeEndpointUrlSchema,
  apiKey: z.string().trim().max(4096),
  model: z.string().trim().min(1).max(200),
  customHeaders: z.array(ModelHeaderSchema).max(32).optional(),
  proxyUrl: z.string().trim().max(2048).nullable().optional(),
}
function checkEndpointApiKey(
  value: { baseUrl: string; apiKey: string },
  ctx: z.RefinementCtx,
): void {
  if (value.apiKey.length > 0) return
  try {
    const parsed = new URL(value.baseUrl)
    if (
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    )
      return
  } catch {
    // Handled by baseUrl validator.
  }
  ctx.addIssue({ code: 'custom', path: ['apiKey'], message: '远程模型端点需要 API Key' })
}
const ModelEndpointSchema = z
  .strictObject(ModelEndpointFields)
  .superRefine(checkEndpointApiKey)
const DecisionEndpointSchema = z
  .strictObject({
    ...ModelEndpointFields,
    protocol: z.enum(['typesafe', 'openai']).default('typesafe'),
  })
  .superRefine(checkEndpointApiKey)
export const AgentExecutionSettingsSchema = z.strictObject({
  modelConcurrency: z.number().int().min(1).max(10).default(3),
  modelRequestsPerMinute: z.number().int().min(1).max(600).default(60),
  providerConcurrency: z
    .strictObject({
      cloakbrowser: z.number().int().min(1).max(10).default(3),
      adspower: z.number().int().min(1).max(10).default(3),
      bitbrowser: z.number().int().min(1).max(10).default(3),
      aliasmode: z.number().int().min(1).max(10).default(3),
      shardbrowser: z.number().int().min(1).max(10).default(3),
    })
    .prefault({}),
  maxReadRetries: z.number().int().min(0).max(5).default(2),
  retryBaseMs: z.number().int().min(500).max(30_000).default(2000),
  platformCooldownMs: z.number().int().min(1000).max(300_000).default(30_000),
  maxBatchModelRequests: z.number().int().min(1).max(100_000).default(10_000),
  maxBatchCostUsd: z.number().finite().positive().max(1_000_000).nullable().default(null),
  circuitBreakerThreshold: z.number().int().min(0).max(20).default(3),
  circuitBreakerCooldownMs: z
    .number()
    .int()
    .min(60_000)
    .max(86_400_000)
    .default(3_600_000),
})
const ModelPricingSchema = z
  .strictObject({
    inputPerMillionUsd: z.number().finite().min(0).max(100_000).nullable().default(null),
    outputPerMillionUsd: z.number().finite().min(0).max(100_000).nullable().default(null),
  })
  .prefault({})
const WebhookUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!value) return true
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    )
  }, 'Webhook 地址需要 HTTPS 或本机 HTTP 地址')
export const AgentWebhookChannelSchema = z.enum([
  'feishu',
  'dingtalk',
  'wecom',
  'telegram',
  'generic',
])
export const AgentWebhookSettingsSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    kind: AgentWebhookChannelSchema.default('feishu'),
    url: WebhookUrlSchema.default(''),
    chatId: z.string().trim().max(128).default(''),
    onCompleted: z.boolean().default(true),
    onAttention: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && !value.url)
      ctx.addIssue({ code: 'custom', message: '开启 Webhook 推送前请填写 Webhook 地址' })
    if (value.enabled && value.kind === 'telegram' && !value.chatId)
      ctx.addIssue({ code: 'custom', message: 'Telegram Webhook 需要填写 Chat ID' })
  })
export const AgentNotificationsSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    baseUrl: SafeEndpointUrlSchema.default('https://api.day.app'),
    deviceKey: z.string().trim().max(4096).default(''),
    onCompleted: z.boolean().default(true),
    onAttention: z.boolean().default(true),
    webhook: AgentWebhookSettingsSchema.prefault({}),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && !value.deviceKey)
      ctx.addIssue({ code: 'custom', message: '开启通知前请填写 Bark 设备 Key' })
  })
const SettingsBaseFields = {
  requestTimeoutMs: z.number().int().min(5000).max(90_000).default(60_000),
  maxStepsPerItem: z.number().int().min(5).max(60).default(30),
  maxCopyRewrites: z.number().int().min(0).max(2).default(2),
  reviewThreshold: z.number().min(0.5).max(1).default(0.8),
  execution: AgentExecutionSettingsSchema.prefault({}),
  pricing: z
    .strictObject({ decision: ModelPricingSchema, generation: ModelPricingSchema })
    .prefault({}),
  notifications: AgentNotificationsSchema.prefault({}),
  retention: z
    .strictObject({
      enabled: z.boolean().default(false),
      days: z.number().int().min(1).max(3650).default(30),
    })
    .prefault({}),
}
function checkBudgetPricing(
  value: {
    execution: { maxBatchCostUsd: number | null }
    pricing: Record<
      string,
      { inputPerMillionUsd: number | null; outputPerMillionUsd: number | null }
    >
  },
  ctx: z.RefinementCtx,
): void {
  if (
    value.execution.maxBatchCostUsd !== null &&
    Object.values(value.pricing).some(
      (price) => price.inputPerMillionUsd === null || price.outputPerMillionUsd === null,
    )
  )
    ctx.addIssue({
      code: 'custom',
      message: '设置费用预算前，请完整填写两个模型的价格',
    })
}
export const AgentSettingsSchema = z
  .strictObject({
    decision: DecisionEndpointSchema,
    generation: ModelEndpointSchema,
    ...SettingsBaseFields,
  })
  .superRefine(checkBudgetPricing)
export const AgentImageSchema = z.strictObject({
  id: uuid,
  artifactId: uuid,
  name: z.string().min(1).max(200),
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  bytes: z
    .number()
    .int()
    .positive()
    .max(8 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const AgentContentContextSchema = z.strictObject({
  contentKey: digest,
  sourceDigest: digest,
  modelDigest: digest,
  rulesVersion: z.literal('vinted-listing-v2'),
  platformOrigin: origin,
})
export const AgentCatalogFallbackSchema = z.strictObject({
  market: z.literal('US'),
  catalogId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  pathIds: z
    .array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER))
    .min(1)
    .max(10),
  pathTitles: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
  catalogRevision: digest,
  source: z.enum(['manual', 'jev']),
  modelVersion: z.string().min(1).max(200).nullable(),
  rulesVersion: z.string().min(1).max(100),
})
export const AgentProductSnapshotSchema = z.object({
  id: uuid,
  revision: z.number().int().positive(),
  name: z.string().max(200),
  title: z.string().max(500),
  description: z.string().max(6000),
  price: z.number().finite().positive().max(100_000_000),
  currency: z.enum(['USD', 'GBP', 'EUR']),
  category: shortText.default(''),
  condition: z.string().min(1).max(120),
  brand: z.string().max(120).default(''),
  size: z.string().max(120).default(''),
  tags: z.array(z.string().max(64)).max(20).default([]),
  platformFacts: z
    .strictObject({
      vinted: z
        .array(
          z.strictObject({
            platformOrigin: origin,
            catalogId: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER)
              .nullable(),
            catalogRevision: digest.nullable(),
            attributes: z
              .record(
                z.string().trim().min(1).max(120),
                z.string().trim().min(1).max(200),
              )
              .refine((value) => Object.keys(value).length <= 20),
          }),
        )
        .max(24),
    })
    .default({ vinted: [] }),
  images: z.array(AgentImageSchema).min(1).max(12),
  preparationInput: AgentContentContextSchema.optional(),
})
export const AgentPreparedContentSchema = z
  .strictObject({
    version: z.literal(1),
    state: z.enum(['approved', 'review_required', 'failed', 'skipped']),
    reason: z.string().max(1000),
    productId: uuid,
    productRevision: z.number().int().positive(),
    sourceDigest: digest,
    modelDigest: digest,
    rulesVersion: z.literal('vinted-listing-v2'),
    platformOrigin: origin,
    product: AgentProductSnapshotSchema.omit({ preparationInput: true })
      .strict()
      .nullable(),
    fallback: AgentCatalogFallbackSchema.nullable(),
    reviewedAt: timestamp,
  })
  .superRefine((value, context) => {
    if (value.state === 'approved') {
      if (
        !value.product ||
        value.product.id !== value.productId ||
        value.product.revision !== value.productRevision ||
        !value.product.title.trim() ||
        !value.product.description.trim()
      )
        context.addIssue({ code: 'custom', message: '批准内容必须属于当前商品修订' })
    } else if (value.product !== null)
      context.addIssue({ code: 'custom', message: '未批准内容不能带有可发布商品' })
    if (
      value.fallback &&
      (value.fallback.pathIds.length !== value.fallback.pathTitles.length ||
        value.fallback.pathIds.at(-1) !== value.fallback.catalogId)
    )
      context.addIssue({ code: 'custom', message: '分类兜底路径无效' })
  })
export const AgentAccountSnapshotSchema = z.object({
  accountId: uuid,
  bindingRevision: uuid,
  account: z.string().max(320),
  status: z.enum(['unknown', 'active', 'pending', 'limited', 'blocked']),
  homepageUrl: z.string().max(2048),
  platformUserId: z
    .string()
    .regex(/^\d{1,32}$/)
    .nullable(),
})
export const AgentJobSnapshotSchema = z.object({
  windowId: uuid,
  windowName: z.string().max(200),
  providerId: z.enum([
    'cloakbrowser',
    'adspower',
    'bitbrowser',
    'aliasmode',
    'shardbrowser',
  ]),
  connectionId: z.string().min(1).max(200),
  profileId: z.string().min(1).max(200),
  confirmDirect: z.boolean().default(false),
  platformOrigin: origin,
  account: AgentAccountSnapshotSchema,
  products: z.array(AgentProductSnapshotSchema).max(100),
  messages: z.array(AgentMessageSchema).max(100),
})
export const AgentStepInputSchema = z.strictObject({
  reconcileOnly: z.boolean().default(false),
  scope: AgentScopeSchema,
  snapshot: AgentJobSnapshotSchema,
  preset: AgentPresetSchema,
  instruction: z.string().max(4000),
  settings: AgentSettingsSchema,
})
export const AgentMoneySchema = z.strictObject({
  amount: z
    .string()
    .max(18)
    .regex(/^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
})
export const AgentFailureKindSchema = z.enum([
  'none',
  'blocked',
  'login_required',
  'challenge',
  'proxy_error',
  'schema_drift',
  'timeout',
  'unknown',
])
export const AgentJobReceiptSchema = z.strictObject({
  platform: z.string().trim().min(1).max(64).optional(),
  accountStatus: z.enum(['active', 'blocked', 'logged_out', 'unknown']),
  failureKind: AgentFailureKindSchema.optional(),
  isAccountBanned: z.boolean().optional(),
  platformUserId: z
    .string()
    .regex(/^[1-9]\d{0,31}$/)
    .nullable()
    .optional(),
  username: z.string().max(200).nullable().optional(),
  executionMode: z
    .enum(['api_only', 'api_only_blocked', 'warmup_and_api'])
    .default('api_only'),
  wallet: z
    .strictObject({
      status: z.enum(['observed', 'not_activated', 'unavailable', 'skipped']),
      available: AgentMoneySchema.nullable().default(null),
      pending: AgentMoneySchema.nullable().default(null),
    })
    .optional(),
  bankAccounts: z
    .strictObject({
      status: z.enum(['observed', 'unavailable', 'skipped']),
      count: z.number().int().min(0).max(20).nullable().default(null),
      hasDefault: z.boolean().nullable().default(null),
    })
    .optional(),
  messages: z
    .strictObject({
      status: z.enum(['observed', 'unavailable', 'skipped']),
      unreadMessages: z.number().int().min(0).max(1_000_000).nullable().default(null),
      unreadNotifications: z
        .number()
        .int()
        .min(0)
        .max(1_000_000)
        .nullable()
        .default(null),
      conversationCount: z.number().int().min(0).max(10_000).nullable().default(null),
    })
    .optional(),
  orders: z
    .strictObject({
      status: z.enum(['observed', 'unavailable', 'skipped']),
      pendingShipment: z.number().int().min(0).max(10_000).nullable().default(null),
      awaitingAction: z.number().int().min(0).max(10_000).nullable().default(null),
    })
    .optional(),
  wardrobe: z
    .strictObject({
      status: z.enum(['observed', 'unavailable', 'skipped']),
      totalEntries: z.number().int().min(0).max(1_000_000).nullable().default(null),
    })
    .optional(),
  warmup: z
    .strictObject({
      visitedItems: z.number().int().min(0).max(100),
      searches: z.number().int().min(0).max(50),
      favorites: z.number().int().min(0).max(10),
      noImageMode: z.enum(['off', 'cdn_only', 'all_images']).default('off'),
      durationMs: z.number().int().min(0).max(3_600_000).default(0),
    })
    .optional(),
  syncedToVintedAccounts: z
    .strictObject({
      identity: z.boolean().default(false),
      wallet: z.boolean().default(false),
      bankAccounts: z.boolean().default(false),
    })
    .optional(),
  syncedToAccountPool: z
    .strictObject({
      identity: z.boolean().default(false),
      wallet: z.boolean().default(false),
      bankAccounts: z.boolean().default(false),
    })
    .optional(),
  observedAt: timestamp.optional(),
})
export const AgentStepResultSchema = z.strictObject({
  state: z.enum([
    'continue',
    'prepared',
    'completed',
    'blocked',
    'login_required',
    'review_required',
    'result_unknown',
    'sync_pending',
    'failed',
    'skipped',
  ]),
  phase: z.string().min(1).max(100),
  message: z.string().max(1000).optional(),
  retry: z
    .strictObject({
      attempt: z.number().int().min(1).max(5),
      maxAttempts: z.number().int().min(1).max(5),
      nextAttemptAt: timestamp,
      code: z.string().min(1).max(100),
    })
    .optional(),
  progress: z
    .strictObject({
      currentIndex: z.number().int().min(0).max(100),
      published: z.number().int().min(0).max(100),
      skipped: z.number().int().min(0).max(100),
      currentProductId: uuid.optional(),
    })
    .optional(),
  itemUpdates: z
    .array(
      z.strictObject({
        productId: uuid,
        state: z.enum([
          'pending',
          'reviewing',
          'preparing',
          'submitting',
          'published',
          'skipped',
          'review_required',
          'result_unknown',
          'sync_pending',
          'failed',
          'cancelled',
        ]),
        reason: z.string().max(1000).default(''),
        title: z.string().max(500).optional(),
        description: z.string().max(6000).optional(),
      }),
    )
    .max(2)
    .optional(),
  receipt: AgentJobReceiptSchema.optional(),
})
export const AgentJobViewSchema = z.object({
  id: uuid,
  windowId: uuid,
  windowName: z.string(),
  accountId: uuid,
  account: z.string(),
  state: AgentJobStateSchema,
  phase: z.string(),
  message: z.string().default(''),
  productCount: z.number().int().nonnegative(),
  progress: AgentStepResultSchema.shape.progress.unwrap().optional(),
  retry: AgentStepResultSchema.shape.retry.unwrap().optional(),
  receipt: AgentJobReceiptSchema.optional(),
  takeover: z.enum(['none', 'stopping', 'ready', 'blocked']).default('none'),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export const AgentBatchReportRowSchema = z.strictObject({
  jobId: uuid,
  windowId: uuid,
  windowName: z.string().max(200),
  accountId: uuid,
  account: z.string().max(320),
  accountStatus: z.enum(['active', 'blocked', 'logged_out', 'unknown']),
  failureKind: AgentFailureKindSchema.optional(),
  newlyBlocked: z.boolean().optional(),
  walletStatus: z.enum(['observed', 'not_activated', 'unavailable', 'skipped']),
  available: AgentMoneySchema.nullable().default(null),
  pending: AgentMoneySchema.nullable().default(null),
  availableDelta: AgentMoneySchema.nullable().optional(),
  bankAccountCount: z.number().int().min(0).max(20).nullable().default(null),
  unreadMessages: z.number().int().min(0).max(1_000_000).nullable().default(null),
  pendingShipmentOrders: z.number().int().min(0).max(10_000).nullable().optional(),
  synced: z.boolean().default(false),
})
export const AgentBatchCurrencyTotalSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  availableTotal: z.string().max(32),
  pendingTotal: z.string().max(32),
  availableAccounts: z.number().int().nonnegative(),
  pendingAccounts: z.number().int().nonnegative(),
})
export const AgentBatchCurrencyDeltaSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  availableDelta: z.string().max(32),
  pendingDelta: z.string().max(32),
})
export const AgentBatchReportSchema = z.strictObject({
  totalWindows: z.number().int().nonnegative(),
  completedWindows: z.number().int().nonnegative(),
  blockedWindows: z.number().int().nonnegative(),
  loginRequiredWindows: z.number().int().nonnegative(),
  attentionWindows: z.number().int().nonnegative(),
  runningWindows: z.number().int().nonnegative(),
  queuedWindows: z.number().int().nonnegative(),
  challengeWindows: z.number().int().nonnegative().optional(),
  proxyErrorWindows: z.number().int().nonnegative().optional(),
  schemaDriftWindows: z.number().int().nonnegative().optional(),
  pendingShipmentTotal: z.number().int().nonnegative().optional(),
  circuitBreakerTripped: z.boolean().optional(),
  circuitBreakerReason: z.string().max(400).nullable().optional(),
  blockedAccounts: z.array(AgentBatchReportRowSchema).max(100),
  newlyBlockedAccounts: z.array(AgentBatchReportRowSchema).max(100).optional(),
  unreadHighlights: z.array(AgentBatchReportRowSchema).max(100).optional(),
  balances: z.array(AgentBatchReportRowSchema).max(100),
  currencyTotals: z.array(AgentBatchCurrencyTotalSchema).max(20),
  currencyDeltas: z.array(AgentBatchCurrencyDeltaSchema).max(20).optional(),
  unreadMessagesTotal: z.number().int().nonnegative(),
  syncedCount: z.number().int().nonnegative(),
})
export const AgentBatchViewSchema = z.object({
  id: uuid,
  connectionId: optionalConnectionId,
  preset: AgentPresetSchema,
  instruction: z.string(),
  state: AgentBatchStateSchema,
  concurrency: z.number().int().min(1).max(10),
  total: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  attention: z.number().int().nonnegative(),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export const AgentBatchPageSchema = z.object({
  items: z.array(AgentBatchViewSchema).max(50),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(50),
})
export const AgentBatchDetailSchema = z.object({
  batch: AgentBatchViewSchema,
  jobs: z.array(AgentJobViewSchema).max(50),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(50),
  report: AgentBatchReportSchema.optional(),
})
export const AgentEventSchema = z.object({
  sequence: z.number().int().nonnegative(),
  batchId: uuid,
  jobId: uuid.nullable(),
  kind: z.string().max(100),
  message: z.string().max(1000),
  createdAt: timestamp,
})
export const AgentEventPageSchema = z.object({
  items: z.array(AgentEventSchema).max(100),
  cursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
})

export type AgentBatchCreate = z.infer<typeof AgentBatchCreateSchema>
export type AgentAssignment = z.infer<typeof AgentAssignmentSchema>
export type AgentPreset = z.infer<typeof AgentPresetSchema>
export type AgentSettings = z.infer<typeof AgentSettingsSchema>
export type AgentScope = z.infer<typeof AgentScopeSchema>
export type AgentStepInput = z.infer<typeof AgentStepInputSchema>
export type AgentStepResult = z.infer<typeof AgentStepResultSchema>
export type AgentJobSnapshot = z.infer<typeof AgentJobSnapshotSchema>
export type AgentProductSnapshot = z.infer<typeof AgentProductSnapshotSchema>
export type AgentImage = z.infer<typeof AgentImageSchema>
export type AgentPreparedContent = z.infer<typeof AgentPreparedContentSchema>
export type AgentContentContext = z.infer<typeof AgentContentContextSchema>
export type AgentCatalogFallback = z.infer<typeof AgentCatalogFallbackSchema>
export type AgentProductOverride = z.infer<typeof AgentProductOverrideSchema>
export type AgentMoney = z.infer<typeof AgentMoneySchema>
export type AgentJobReceipt = z.infer<typeof AgentJobReceiptSchema>
export type AgentBatchReportRow = z.infer<typeof AgentBatchReportRowSchema>
export type AgentBatchCurrencyTotal = z.infer<typeof AgentBatchCurrencyTotalSchema>
export type AgentBatchReport = z.infer<typeof AgentBatchReportSchema>
export type AgentBatchView = z.infer<typeof AgentBatchViewSchema>
export type AgentBatchPage = z.infer<typeof AgentBatchPageSchema>
export type AgentBatchDetail = z.infer<typeof AgentBatchDetailSchema>
export type AgentJobView = z.infer<typeof AgentJobViewSchema>
export type AgentEvent = z.infer<typeof AgentEventSchema>
export type AgentEventPage = z.infer<typeof AgentEventPageSchema>

export const AgentItemControlSchema = z
  .strictObject({
    jobId: uuid,
    productId: uuid,
    action: z.enum(['skip', 'revise', 'approve']),
    override: AgentProductOverrideSchema.omit({ productId: true }).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      (value.action === 'revise' &&
        (!value.override || Object.keys(value.override).length === 0)) ||
      (value.action === 'skip' && value.override)
    )
      ctx.addIssue({ code: 'custom', message: '请选择有效的未提交商品操作与修改内容' })
  })
export const AgentControlsSchema = z
  .strictObject({
    revision: z.number().int().nonnegative(),
    items: z
      .array(
        z.strictObject({
          productId: AgentItemControlSchema.shape.productId,
          action: AgentItemControlSchema.shape.action,
          override: AgentItemControlSchema.shape.override,
          revision: z.number().int().positive(),
        }),
      )
      .max(100),
  })
  .superRefine((value, ctx) => {
    if (
      value.items.some((item) => item.revision > value.revision) ||
      value.items.some(
        (item) =>
          (item.action === 'revise' &&
            (!item.override || Object.keys(item.override).length === 0)) ||
          (item.action === 'skip' && item.override),
      ) ||
      new Set(value.items.map((item) => item.productId)).size !== value.items.length
    )
      ctx.addIssue({ code: 'custom', message: '商品操作修订或关系无效' })
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 800 * 1024)
      ctx.addIssue({ code: 'custom', message: '累计商品修改不能超过 800 KiB' })
  })
export const AgentModelAcquireSchema = z.strictObject({
  requestId: uuid,
  kind: z.enum(['decision', 'generation']),
})
export const AgentModelCompleteSchema = z.strictObject({
  requestId: uuid,
  outcome: z.enum(['succeeded', 'failed', 'cancelled']),
  elapsedMs: z.number().int().min(0).max(120_000),
  inputTokens: z.number().int().min(0).max(100_000_000).nullable().optional(),
  outputTokens: z.number().int().min(0).max(100_000_000).nullable().optional(),
  status: z.number().int().min(100).max(599).optional(),
})
export const AgentSavedPlanSchema = z
  .strictObject({
    connectionId: optionalConnectionId,
    preset: AgentPresetSchema,
    instruction: z.string().trim().max(4000).default(''),
    concurrency: z.number().int().min(1).max(10).default(3),
    productIds: z.array(uuid).max(100).default([]),
    windowIds: z.array(uuid).max(100).default([]),
    assignments: z.array(AgentAssignmentSchema).max(100).default([]),
    unassignedOverrides: z.array(AgentProductOverrideSchema).max(100).default([]),
  })
  .superRefine((value, ctx) => {
    const products = new Set(value.productIds)
    const windows = new Set(value.windowIds)
    const assigned = new Set<string>()
    const targets = new Set<string>()
    if (
      products.size !== value.productIds.length ||
      windows.size !== value.windowIds.length
    )
      ctx.addIssue({ code: 'custom', message: '保存的商品和窗口不能重复' })
    for (const assignment of value.assignments) {
      if (!windows.has(assignment.windowId) || targets.has(assignment.windowId))
        ctx.addIssue({ code: 'custom', message: '分配必须属于当前窗口列表且不能重复' })
      targets.add(assignment.windowId)
      for (const id of assignment.productIds) {
        if (!products.has(id) || assigned.has(id))
          ctx.addIssue({ code: 'custom', message: '商品归属无效或重复' })
        assigned.add(id)
      }
      if (
        assignment.overrides.some(
          (override) => !assignment.productIds.includes(override.productId),
        ) ||
        new Set(assignment.overrides.map((item) => item.productId)).size !==
          assignment.overrides.length
      )
        ctx.addIssue({ code: 'custom', message: '编辑值必须属于当前分配商品' })
    }
    const unassigned = new Set<string>()
    for (const override of value.unassignedOverrides) {
      if (
        !products.has(override.productId) ||
        assigned.has(override.productId) ||
        unassigned.has(override.productId)
      )
        ctx.addIssue({ code: 'custom', message: '未分配商品的编辑值关系无效或重复' })
      unassigned.add(override.productId)
    }
    if (
      value.assignments.reduce(
        (total, assignment) => total + assignment.messages.length,
        0,
      ) > 100 ||
      new TextEncoder().encode(JSON.stringify(value)).byteLength > 800 * 1024
    )
      ctx.addIssue({
        code: 'custom',
        message: '草稿最多保存 100 条消息且不能超过 800 KiB',
      })
  })
export const AgentWorkspaceSaveSchema = z.strictObject({
  id: uuid,
  connectionId: optionalConnectionId,
  kind: z.enum(['draft', 'template']),
  name: z.string().trim().min(1).max(120),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  data: AgentSavedPlanSchema,
})
export const AgentWorkspaceEntrySchema = AgentWorkspaceSaveSchema.omit({
  expectedRevision: true,
}).extend({
  revision: z.number().int().positive(),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export const AgentWorkspacePageSchema = z.object({
  items: z.array(AgentWorkspaceEntrySchema.omit({ data: true })).max(50),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(50),
})
export const AgentPreflightSchema = z.object({
  ready: z.boolean(),
  checkedAt: timestamp,
  checks: z
    .array(
      z.object({
        windowId: uuid.optional(),
        productId: uuid.optional(),
        code: z.string().max(100),
        severity: z.enum(['error', 'warning', 'ok']),
        message: z.string().max(1000),
        action: z.enum(['account', 'product', 'settings', 'window', 'none']),
      }),
    )
    .max(500),
})
export const AgentItemViewSchema = z.object({
  jobId: uuid,
  productId: uuid,
  windowId: uuid,
  windowName: z.string().max(200),
  accountId: uuid,
  state: z.string().max(100),
  reason: z.string().max(1000).default(''),
  originalTitle: z.string().max(500),
  originalDescription: z.string().max(6000),
  title: z.string().max(500),
  description: z.string().max(6000),
  artifactId: uuid.optional(),
  submitted: z.boolean(),
  controlRevision: z.number().int().nonnegative().default(0),
})
export const AgentItemPageSchema = z.object({
  items: z.array(AgentItemViewSchema).max(50),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(50),
})
export const AgentUsageSchema = z.object({
  batchId: uuid,
  requests: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  elapsedMs: z.number().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  unknownUsage: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative().nullable(),
  maxRequests: z.number().int().positive(),
  maxCostUsd: z.number().positive().nullable(),
  notification: z.enum(['disabled', 'pending', 'sent', 'failed', 'none']),
})
export const AgentModelRequestSchema = z.strictObject({
  requestId: uuid,
  jobId: uuid,
  kind: z.enum(['decision', 'generation']),
  state: z.enum(['active', 'unknown', 'succeeded', 'failed', 'cancelled']),
  startedAt: timestamp,
  elapsedMs: z.number().int().min(0).max(120_000),
  inputTokens: z.number().int().min(0).max(100_000_000).nullable(),
  outputTokens: z.number().int().min(0).max(100_000_000).nullable(),
  estimatedCostUsd: z.number().nonnegative().nullable(),
  status: z.number().int().min(100).max(599).nullable(),
})
export const AgentModelRequestPageSchema = z.strictObject({
  batchId: uuid,
  items: z.array(AgentModelRequestSchema).max(50),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(50),
})
export const AgentRetentionPreviewSchema = z.object({
  before: timestamp,
  batches: z.number().int().nonnegative(),
  protected: z.number().int().nonnegative(),
  artifactBytes: z.number().int().nonnegative(),
  token: z.string().min(1).max(200),
})
export const AgentAttentionPageSchema = z.object({
  items: z
    .array(
      z.object({
        batchId: uuid,
        jobId: uuid,
        connectionId: optionalConnectionId,
        windowId: uuid,
        windowName: z.string().max(200),
        accountId: uuid,
        account: z.string().max(320),
        state: AgentJobStateSchema,
        phase: z.string().max(100),
        message: z.string().max(1000),
        currentProductId: uuid.optional(),
        updatedAt: timestamp,
      }),
    )
    .max(50),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(50),
})
export const AgentNotificationSchema = z.strictObject({
  notificationId: uuid,
  batchId: uuid,
  kind: z.enum(['completed', 'attention']),
  settings: AgentNotificationsSchema,
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
  report: AgentBatchReportSchema.optional(),
})

export const AgentScheduleTargetSchema = z.strictObject({
  folderIds: z.array(z.string().trim().min(1).max(128)).max(50).default([]),
  windowIds: z.array(uuid).max(100).default([]),
  includeBlocked: z.boolean().default(true),
  minIntervalHours: z.number().int().min(0).max(168).default(18),
  skipRunning: z.boolean().default(true),
  maxWindows: z.number().int().min(1).max(100).default(50),
})
export const AgentScheduleSaveSchema = z
  .strictObject({
    id: uuid.optional(),
    connectionId: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    preset: z.enum(['warmup', 'inspect_accounts']).default('warmup'),
    instruction: z.string().trim().max(4000).default(''),
    concurrency: z.number().int().min(1).max(10).default(2),
    confirmDirect: z.boolean().default(false),
    windowStartMinute: z.number().int().min(0).max(1439).default(540),
    windowEndMinute: z.number().int().min(0).max(1439).default(690),
    weekdays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .default([0, 1, 2, 3, 4, 5, 6]),
    shuffleOrder: z.boolean().default(true),
    missedPolicy: z.enum(['skip', 'run_once']).default('skip'),
    target: AgentScheduleTargetSchema.prefault({}),
  })
  .superRefine((value, ctx) => {
    if (value.windowEndMinute < value.windowStartMinute)
      ctx.addIssue({ code: 'custom', message: '时间窗结束时间不能早于开始时间' })
    if (new Set(value.weekdays).size !== value.weekdays.length)
      ctx.addIssue({ code: 'custom', message: '重复的星期配置无效' })
  })
export const AgentScheduleSchema = z.strictObject({
  id: uuid,
  connectionId: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
  preset: z.enum(['warmup', 'inspect_accounts']),
  instruction: z.string().max(4000),
  concurrency: z.number().int().min(1).max(10),
  confirmDirect: z.boolean(),
  windowStartMinute: z.number().int().min(0).max(1439),
  windowEndMinute: z.number().int().min(0).max(1439),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  shuffleOrder: z.boolean(),
  missedPolicy: z.enum(['skip', 'run_once']),
  target: AgentScheduleTargetSchema,
  nextRunAt: timestamp.nullable().default(null),
  lastRunAt: timestamp.nullable().default(null),
  lastBatchId: uuid.nullable().default(null),
  lastStatus: z.string().max(400).default(''),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export const AgentScheduleListSchema = z.object({
  items: z.array(AgentScheduleSchema).max(100),
})
export const AgentScriptExecuteInputSchema = z.strictObject({
  packId: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9._-]*$/),
  taskId: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9._-]*$/),
  platformOrigin: origin,
  expectedUserId: z.string().regex(/^[1-9]\d{0,31}$/),
  instruction: z.string().max(4000).default(''),
  fields: z
    .record(
      z.string().min(1).max(64),
      z.union([z.string().max(1000), z.number().finite(), z.boolean()]),
    )
    .optional(),
})

export type AgentFailureKind = z.infer<typeof AgentFailureKindSchema>
export type AgentWebhookChannel = z.infer<typeof AgentWebhookChannelSchema>
export type AgentWebhookSettings = z.infer<typeof AgentWebhookSettingsSchema>
export type AgentBatchCurrencyDelta = z.infer<typeof AgentBatchCurrencyDeltaSchema>
export type AgentScheduleTarget = z.infer<typeof AgentScheduleTargetSchema>
export type AgentScheduleSave = z.infer<typeof AgentScheduleSaveSchema>
export type AgentSchedule = z.infer<typeof AgentScheduleSchema>
export type AgentScheduleList = z.infer<typeof AgentScheduleListSchema>
export type AgentScriptExecuteInput = z.infer<typeof AgentScriptExecuteInputSchema>
export type AgentItemControl = z.infer<typeof AgentItemControlSchema>
export type AgentControls = z.infer<typeof AgentControlsSchema>
export type AgentSavedPlan = z.infer<typeof AgentSavedPlanSchema>
export type AgentWorkspaceSave = z.infer<typeof AgentWorkspaceSaveSchema>
export type AgentWorkspaceEntry = z.infer<typeof AgentWorkspaceEntrySchema>
export type AgentWorkspacePage = z.infer<typeof AgentWorkspacePageSchema>
export type AgentPreflight = z.infer<typeof AgentPreflightSchema>
export type AgentItemView = z.infer<typeof AgentItemViewSchema>
export type AgentItemPage = z.infer<typeof AgentItemPageSchema>
export type AgentUsage = z.infer<typeof AgentUsageSchema>
export type AgentModelRequest = z.infer<typeof AgentModelRequestSchema>
export type AgentModelRequestPage = z.infer<typeof AgentModelRequestPageSchema>
export type AgentRetentionPreview = z.infer<typeof AgentRetentionPreviewSchema>
export type AgentAttentionPage = z.infer<typeof AgentAttentionPageSchema>
export type AgentNotification = z.infer<typeof AgentNotificationSchema>
