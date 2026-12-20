import {
  MAILBOX_ERROR_CODES,
  MAILBOX_STATUSES,
  type ConnectionTestResult,
  type EmailAuthorizationChallenge,
  type EmailAuthorizationResult,
  type EmailSettings,
  type ImapPresetId,
  type MailAttachmentMeta,
  type MailAttachmentPayload,
  type MailAuthMode,
  type MailboxCapabilities,
  type MailboxErrorCode,
  type MailboxInput,
  type MailboxPage,
  type MailboxQuery,
  type MailboxStatus,
  type MailboxView,
  type MailFolderInfo,
  type MailFolderKind,
  type MailMessage,
  type MailMessageDetail,
  type MailMessagePage,
  type MailProviderId,
  type MailReadState,
  type MailThreadDetail,
  type MailThreadSummary,
  type MailTransport,
  type OAuthLoopbackSession,
} from './model.ts'

export const EMAIL_RESPONSE_INVALID_CODE = 'EMAIL_RESPONSE_INVALID'

export const invalidEmailResponse = (
  message = '邮箱插件返回的数据格式与当前版本不匹配，请刷新或前往插件中心更新插件后重试。',
) => Object.assign(new Error(message), { code: EMAIL_RESPONSE_INVALID_CODE })

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalidEmailResponse()
  return value as Record<string, unknown>
}
function exact(row: Record<string, unknown>, keys: readonly string[]) {
  return (
    Object.keys(row).length === keys.length &&
    keys.every((key) => Object.hasOwn(row, key))
  )
}
export function string(value: unknown, max = 8192, min = 0): string {
  if (typeof value !== 'string' || value.length < min || value.length > max)
    throw invalidEmailResponse()
  return value
}
export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw invalidEmailResponse()
  return value
}
export function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw invalidEmailResponse()
  return value
}
export function validTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    Number.isFinite(Date.parse(value)) &&
    /^\d{4}-\d\d-\d\dT/.test(value)
  )
}
function nullableTime(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (!validTimestamp(value)) throw invalidEmailResponse()
  return value
}
const errorCode = (value: unknown) =>
  value === null
    ? null
    : (MAILBOX_ERROR_CODES.find((entry) => entry === value) ??
      (() => {
        throw invalidEmailResponse()
      })())
function counts(value: unknown) {
  if (value === null) return null
  const row = object(value)
  if (!exact(row, ['total', 'unread'])) throw invalidEmailResponse()
  const total = integer(row.total)
  return { total, unread: integer(row.unread, 0, total) }
}

function defaultCapabilities(transport: MailTransport): MailboxCapabilities {
  return {
    canRead: true,
    canSend: transport === 'gmail_api' || transport === 'graph' || transport === 'imap_smtp',
    canModifyFlags: true,
    canMoveDelete: transport !== 'imap',
    supportsThreads: true,
    supportsAttachments: true,
    supportsOAuth: transport !== 'imap_smtp',
  }
}

function parseCapabilities(
  raw: unknown,
  transport: MailTransport,
): MailboxCapabilities {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultCapabilities(transport)
  }
  const c = raw as Record<string, unknown>
  return {
    canRead: typeof c.canRead === 'boolean' ? c.canRead : true,
    canSend: typeof c.canSend === 'boolean' ? c.canSend : false,
    canModifyFlags: typeof c.canModifyFlags === 'boolean' ? c.canModifyFlags : true,
    canMoveDelete: typeof c.canMoveDelete === 'boolean' ? c.canMoveDelete : false,
    supportsThreads: typeof c.supportsThreads === 'boolean' ? c.supportsThreads : false,
    supportsAttachments:
      typeof c.supportsAttachments === 'boolean' ? c.supportsAttachments : false,
    supportsOAuth: typeof c.supportsOAuth === 'boolean' ? c.supportsOAuth : false,
  }
}

const VALID_PROVIDERS: readonly MailProviderId[] = ['microsoft', 'gmail', 'imap']
const VALID_TRANSPORTS: readonly MailTransport[] = [
  'graph',
  'imap',
  'gmail_api',
  'imap_smtp',
]
const VALID_PRESETS: readonly ImapPresetId[] = [
  'fastmail',
  'icloud',
  'qq',
  '163',
  'yahoo',
  'gmail',
  'outlook',
  'custom',
]

const FORBIDDEN_SECRET_KEYS = [
  'password',
  'refreshToken',
  'accessToken',
  'clientSecret',
  'secret',
] as const

function assertNoSecretFields(row: Record<string, unknown>) {
  for (const key of FORBIDDEN_SECRET_KEYS) {
    if (Object.hasOwn(row, key)) throw invalidEmailResponse()
  }
}

export function parseMailbox(value: unknown): MailboxView {
  const row = object(value)
  assertNoSecretFields(row)
  const provider = String(row.provider) as MailProviderId
  const transport = String(row.transport) as MailTransport
  if (
    !VALID_PROVIDERS.includes(provider) ||
    !VALID_TRANSPORTS.includes(transport) ||
    !MAILBOX_STATUSES.includes(row.status as MailboxStatus)
  )
    throw invalidEmailResponse()
  const email = string(row.email, 254, 3)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalidEmailResponse()
  const receptionRow = object(row.reception)
  const receptionKeys = [
    'lastCheckedAt',
    'nextCheckAt',
    'latestReceivedAt',
    'lastError',
    'lastErrorCode',
    'inbox',
    'junkemail',
  ]
  if (!exact(receptionRow, receptionKeys)) throw invalidEmailResponse()
  const reception = {
    lastCheckedAt: nullableTime(receptionRow.lastCheckedAt),
    nextCheckAt: nullableTime(receptionRow.nextCheckAt),
    latestReceivedAt: nullableTime(receptionRow.latestReceivedAt),
    lastError:
      receptionRow.lastError === null
        ? null
        : string(receptionRow.lastError, 500),
    lastErrorCode: errorCode(receptionRow.lastErrorCode),
    inbox: counts(receptionRow.inbox),
    junkemail: counts(receptionRow.junkemail),
  }
  for (const key of [
    'enabled',
    'hasPassword',
    'hasRefreshToken',
    'refreshing',
    'receiving',
  ] as const)
    bool(row[key])
  const lastError = row.lastError === null ? null : string(row.lastError, 500)
  const authMode: MailAuthMode =
    row.authMode === 'password' || row.authMode === 'oauth'
      ? row.authMode
      : transport === 'imap_smtp'
        ? 'password'
        : 'oauth'
  const imapPreset: ImapPresetId = VALID_PRESETS.includes(
    row.imapPreset as ImapPresetId,
  )
    ? (row.imapPreset as ImapPresetId)
    : provider === 'microsoft'
      ? 'outlook'
      : 'custom'
  return {
    id: string(row.id, 64, 1),
    provider,
    transport,
    authMode,
    email,
    clientId: typeof row.clientId === 'string' ? row.clientId : '',
    hasClientSecret: typeof row.hasClientSecret === 'boolean' ? row.hasClientSecret : false,
    imapPreset,
    imapHost: typeof row.imapHost === 'string' ? row.imapHost : '',
    imapPort: typeof row.imapPort === 'number' ? row.imapPort : 993,
    imapSecure: typeof row.imapSecure === 'boolean' ? row.imapSecure : true,
    smtpHost: typeof row.smtpHost === 'string' ? row.smtpHost : '',
    smtpPort: typeof row.smtpPort === 'number' ? row.smtpPort : 465,
    smtpSecure: typeof row.smtpSecure === 'boolean' ? row.smtpSecure : true,
    pinned: typeof row.pinned === 'boolean' ? row.pinned : false,
    capabilities: parseCapabilities(row.capabilities, transport),
    note: string(row.note, 1000),
    group: typeof row.group === 'string' ? row.group : '',
    enabled: row.enabled as boolean,
    status: row.status as MailboxStatus,
    hasPassword: row.hasPassword as boolean,
    hasRefreshToken: row.hasRefreshToken as boolean,
    refreshing: row.refreshing as boolean,
    receiving: row.receiving as boolean,
    reception,
    accessExpiresAt: nullableTime(row.accessExpiresAt),
    lastAttemptAt: nullableTime(row.lastAttemptAt),
    lastRefreshedAt: nullableTime(row.lastRefreshedAt),
    lastRotatedAt: nullableTime(row.lastRotatedAt),
    nextRefreshAt: nullableTime(row.nextRefreshAt),
    lastError,
    lastErrorCode: errorCode(row.lastErrorCode),
    createdAt: validTimestamp(row.createdAt)
      ? row.createdAt
      : (() => {
          throw invalidEmailResponse()
        })(),
    updatedAt: validTimestamp(row.updatedAt)
      ? row.updatedAt
      : (() => {
          throw invalidEmailResponse()
        })(),
  }
}

export function parseMailboxPage(value: unknown, input: MailboxQuery): MailboxPage {
  const row = object(value)
  if (!Array.isArray(row.items) || typeof row.storageDurable !== 'boolean')
    throw invalidEmailResponse()
  const items = row.items.map(parseMailbox)
  const total = integer(row.total)
  const page = integer(row.page, 1)
  if (
    row.pageSize !== input.pageSize ||
    page !== Math.min(input.page, Math.max(1, Math.ceil(total / input.pageSize))) ||
    items.length > input.pageSize ||
    items.length > total ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    throw invalidEmailResponse()
  return {
    items: items.map(sanitizeMailbox),
    total,
    page,
    pageSize: input.pageSize,
    storageDurable: row.storageDurable,
  }
}

const REFRESH_ERROR_MESSAGES: Partial<Record<MailboxErrorCode, string>> = {
  AUTH_FAILED: 'Token 授权已失效，请重新授权或更新凭据。',
  PERMISSION_DENIED: '当前通道缺少权限，请更新邮箱授权。',
  RATE_LIMITED: '邮箱服务请求受限，将按退避策略自动重试。',
  TIMEOUT: '连接邮箱服务超时，请检查本机网络后重试。',
  UNAVAILABLE: '无法连接邮箱服务，请检查本机网络后重试。',
  NOT_CONFIGURED: '邮箱凭据配置不完整，请编辑资料后重试。',
  PROTOCOL_ERROR: '邮箱服务响应数据异常，请稍后重试。',
}

const RECEIVE_ERROR_MESSAGES: Partial<Record<MailboxErrorCode, string>> = {
  AUTH_FAILED: '收信授权已失效，请重新授权或更新凭据。',
  PERMISSION_DENIED: '当前通道缺少收信权限，请更新邮箱授权。',
  RATE_LIMITED: '收信请求受限，将按退避策略自动重试。',
  TIMEOUT: '收信连接超时，请检查本机网络后重试。',
  UNAVAILABLE: '无法连接邮件服务器，请检查本机网络后重试。',
  NOT_CONFIGURED: '邮箱凭据配置不完整，请编辑资料后重试。',
  PROTOCOL_ERROR: '邮件服务器返回数据异常，请稍后重试。',
}

export function sanitizeMailbox(item: MailboxView): MailboxView {
  return {
    ...item,
    lastError:
      item.lastError === null
        ? null
        : ((item.lastErrorCode ? REFRESH_ERROR_MESSAGES[item.lastErrorCode] : null) ??
          '刷新未成功，请检查授权与本机网络后重试。'),
    reception: {
      ...item.reception,
      lastError:
        item.reception.lastError === null
          ? null
          : ((item.reception.lastErrorCode
              ? RECEIVE_ERROR_MESSAGES[item.reception.lastErrorCode]
              : null) ?? '收信未成功，请检查授权与本机网络后重试。'),
    },
  }
}

function mailAddress(value: unknown) {
  const row = object(value)
  if (!exact(row, ['name', 'address'])) throw invalidEmailResponse()
  return { name: string(row.name, 2048), address: string(row.address, 2048) }
}

function parseAttachmentMeta(value: unknown): MailAttachmentMeta {
  const row = object(value)
  return {
    id: string(row.id, 1024, 1),
    filename: typeof row.filename === 'string' ? row.filename : 'attachment',
    contentType:
      typeof row.contentType === 'string'
        ? row.contentType
        : 'application/octet-stream',
    size: typeof row.size === 'number' && Number.isFinite(row.size) ? row.size : 0,
    isInline: typeof row.isInline === 'boolean' ? row.isInline : false,
    ...(typeof row.contentId === 'string' ? { contentId: row.contentId } : {}),
  }
}

function parseMessage(value: unknown): MailMessage {
  const row = object(value)
  assertNoSecretFields(row)
  return {
    id: string(row.id, 2048, 1),
    subject: string(row.subject, 4096),
    from: mailAddress(row.from),
    receivedAt: nullableTime(row.receivedAt),
    isRead: bool(row.isRead),
    hasAttachments: bool(row.hasAttachments),
    preview: string(row.preview, 4096),
    ...(typeof row.threadId === 'string' ? { threadId: row.threadId } : {}),
    ...(typeof row.folder === 'string' ? { folder: row.folder } : {}),
    ...(typeof row.isStarred === 'boolean' ? { isStarred: row.isStarred } : {}),
    ...(Array.isArray(row.cc) ? { cc: row.cc.map(mailAddress) } : {}),
    ...(row.messageIdHeader === null || typeof row.messageIdHeader === 'string'
      ? { messageIdHeader: row.messageIdHeader as string | null }
      : {}),
    ...(row.inReplyTo === null || typeof row.inReplyTo === 'string'
      ? { inReplyTo: row.inReplyTo as string | null }
      : {}),
    ...(Array.isArray(row.references)
      ? { references: row.references.filter((r): r is string => typeof r === 'string') }
      : {}),
    ...(row.otpCode === null || typeof row.otpCode === 'string'
      ? { otpCode: row.otpCode as string | null }
      : {}),
  }
}

export function parseMessagePage(
  value: unknown,
  readState?: MailReadState,
): MailMessagePage {
  const row = object(value)
  if (!Array.isArray(row.items)) throw invalidEmailResponse()
  const items = row.items.map((item) => parseMessage(item))
  const total = integer(row.total)
  const unread = integer(row.unread, 0, total)
  if (
    items.length > 20 ||
    new Set(items.map((item) => item.id)).size !== items.length ||
    (readState === 'unread' && items.some((item) => item.isRead)) ||
    (readState === 'read' && items.some((item) => !item.isRead)) ||
    !(
      row.nextCursor === null ||
      (typeof row.nextCursor === 'string' &&
        row.nextCursor.length > 0 &&
        row.nextCursor.length <= 16_384)
    )
  )
    throw invalidEmailResponse()
  return { items, total, unread, nextCursor: row.nextCursor as string | null }
}

export function parseMessageDetail(
  value: unknown,
  expectedId?: string,
): MailMessageDetail {
  const row = object(value)
  const message = parseMessage(row)
  if (
    (expectedId !== undefined && message.id !== expectedId) ||
    !Array.isArray(row.to) ||
    row.to.length > 100 ||
    typeof row.body !== 'string' ||
    !(row.html === null || typeof row.html === 'string')
  )
    throw invalidEmailResponse()
  const inlineImages: Record<string, string> = {}
  if (row.inlineImages && typeof row.inlineImages === 'object' && !Array.isArray(row.inlineImages)) {
    for (const [k, v] of Object.entries(row.inlineImages)) {
      if (typeof v === 'string' && v.startsWith('data:image/')) {
        inlineImages[k] = v
      }
    }
  }
  const headersRaw =
    row.headers && typeof row.headers === 'object' && !Array.isArray(row.headers)
      ? (row.headers as Record<string, unknown>)
      : null
  return {
    ...message,
    to: row.to.map(mailAddress),
    body: row.body,
    html: row.html as string | null,
    truncated: bool(row.truncated),
    ...(Array.isArray(row.cc) ? { cc: row.cc.map(mailAddress) } : {}),
    ...(Array.isArray(row.replyTo) ? { replyTo: row.replyTo.map(mailAddress) } : {}),
    ...(Array.isArray(row.attachments)
      ? { attachments: row.attachments.map(parseAttachmentMeta) }
      : {}),
    inlineImages,
    ...(headersRaw
      ? {
          headers: {
            messageId:
              typeof headersRaw.messageId === 'string' ? headersRaw.messageId : null,
            inReplyTo:
              typeof headersRaw.inReplyTo === 'string' ? headersRaw.inReplyTo : null,
            references: Array.isArray(headersRaw.references)
              ? headersRaw.references.filter((r): r is string => typeof r === 'string')
              : [],
          },
        }
      : {}),
  }
}

export function parseFoldersList(value: unknown): MailFolderInfo[] {
  const row = object(value)
  if (!Array.isArray(row.items)) throw invalidEmailResponse()
  return row.items.map((raw) => {
    const item = object(raw)
    return {
      id: string(item.id, 512, 1),
      name: string(item.name, 256),
      kind: (typeof item.kind === 'string' ? item.kind : 'custom') as MailFolderKind,
      total: typeof item.total === 'number' ? item.total : 0,
      unread: typeof item.unread === 'number' ? item.unread : 0,
    }
  })
}

export function parseThreadSummary(value: unknown): MailThreadSummary {
  const row = object(value)
  return {
    id: string(row.id, 512, 1),
    accountId: string(row.accountId, 64, 1),
    folder: string(row.folder, 512, 1),
    subject: string(row.subject, 4096),
    snippet: typeof row.snippet === 'string' ? row.snippet : '',
    participants: Array.isArray(row.participants)
      ? row.participants.map(mailAddress)
      : [],
    latestReceivedAt: nullableTime(row.latestReceivedAt),
    messageCount: integer(row.messageCount, 1),
    unreadCount: integer(row.unreadCount, 0),
    isStarred: bool(row.isStarred),
    hasAttachments: bool(row.hasAttachments),
    otpCode: typeof row.otpCode === 'string' ? row.otpCode : null,
    messageIds: Array.isArray(row.messageIds)
      ? row.messageIds.filter((id): id is string => typeof id === 'string')
      : [],
    labels: Array.isArray(row.labels)
      ? row.labels.filter((l): l is string => typeof l === 'string')
      : [],
  }
}

export function parseThreadsPage(value: unknown): {
  items: MailThreadSummary[]
  total: number
  unread: number
  syncedAt: string
} {
  const row = object(value)
  if (!Array.isArray(row.items)) throw invalidEmailResponse()
  return {
    items: row.items.map(parseThreadSummary),
    total: integer(row.total),
    unread: integer(row.unread),
    syncedAt:
      typeof row.syncedAt === 'string' ? row.syncedAt : new Date().toISOString(),
  }
}

export function parseThreadDetail(value: unknown): MailThreadDetail {
  const row = object(value)
  if (!Array.isArray(row.messages)) throw invalidEmailResponse()
  return {
    id: string(row.id, 512, 1),
    accountId: string(row.accountId, 64, 1),
    folder: string(row.folder, 512, 1),
    subject: string(row.subject, 4096),
    labels: Array.isArray(row.labels)
      ? row.labels.filter((l): l is string => typeof l === 'string')
      : [],
    messages: row.messages.map((m) => parseMessageDetail(m)),
  }
}

export function parseAttachmentPayload(value: unknown): MailAttachmentPayload {
  const row = object(value)
  return {
    id: string(row.id, 1024, 1),
    filename: typeof row.filename === 'string' ? row.filename : 'attachment',
    contentType:
      typeof row.contentType === 'string'
        ? row.contentType
        : 'application/octet-stream',
    size: integer(row.size),
    contentBase64: string(row.contentBase64, 20 * 1024 * 1024),
  }
}

export function parseOAuthSession(value: unknown): OAuthLoopbackSession {
  const row = object(value)
  const status = String(row.status) as OAuthLoopbackSession['status']
  if (!['pending', 'authorized', 'failed', 'cancelled', 'expired'].includes(status)) {
    throw invalidEmailResponse()
  }
  return {
    sessionId: string(row.sessionId, 64, 1),
    provider: row.provider === 'gmail' ? 'gmail' : 'microsoft',
    status,
    authUrl: string(row.authUrl, 4096),
    expiresAt: string(row.expiresAt, 64),
    ...(typeof row.email === 'string' ? { email: row.email } : {}),
    ...(typeof row.accountId === 'string' ? { accountId: row.accountId } : {}),
    ...(typeof row.error === 'string' ? { error: row.error } : {}),
  }
}

export function parseConnectionTest(value: unknown): ConnectionTestResult {
  const row = object(value)
  return {
    imapLatencyMs: integer(row.imapLatencyMs),
    smtpOk: bool(row.smtpOk),
    smtpLatencyMs:
      row.smtpLatencyMs === null ? null : integer(row.smtpLatencyMs),
  }
}

export function parseSettings(value: unknown): EmailSettings {
  const row = object(value)
  if (
    !exact(row, [
      'autoRefresh',
      'intervalMinutes',
      'autoReceive',
      'receiveIntervalMinutes',
    ])
  )
    throw invalidEmailResponse()
  return {
    autoRefresh: bool(row.autoRefresh),
    intervalMinutes: integer(row.intervalMinutes, 5, 1440),
    autoReceive: bool(row.autoReceive),
    receiveIntervalMinutes: integer(row.receiveIntervalMinutes, 1, 60),
  }
}

export function parseAuthorizationChallenge(value: unknown): EmailAuthorizationChallenge {
  const row = object(value)
  const verificationUri = string(row.verificationUri, 256)
  if (
    ![
      'https://microsoft.com/devicelogin',
      'https://www.microsoft.com/devicelogin',
      'https://login.microsoftonline.com/common/oauth2/deviceauth',
    ].includes(verificationUri) ||
    !/^[A-Z0-9-]+$/i.test(string(row.userCode, 32, 1)) ||
    !validTimestamp(row.expiresAt)
  )
    throw invalidEmailResponse('微软授权响应无效，请更新邮箱插件后重试。')
  return {
    authorizationId: string(row.authorizationId, 64, 1),
    userCode: row.userCode as string,
    verificationUri,
    expiresAt: row.expiresAt,
    intervalSeconds: integer(row.intervalSeconds, 1, 60),
  }
}

export function parseAuthorizationResult(
  value: unknown,
  expectedMailboxId: string,
): EmailAuthorizationResult {
  const row = object(value)
  if (row.status === 'pending')
    return {
      status: 'pending',
      retryAfterSeconds: integer(row.retryAfterSeconds, 1, 300),
    }
  if (['denied', 'expired', 'account-mismatch'].includes(String(row.status)))
    return { status: row.status as 'denied' | 'expired' | 'account-mismatch' }
  if (row.status === 'authorized') {
    const account = parseMailbox(row.account)
    if (account.id !== expectedMailboxId || account.transport !== 'graph')
      throw invalidEmailResponse('授权邮箱与当前邮箱不一致')
    return { status: 'authorized', account: sanitizeMailbox(account) }
  }
  throw invalidEmailResponse('授权状态无效')
}

export function validateMailboxInput(input: MailboxInput) {
  const authMode: MailAuthMode =
    input.authMode ?? (input.transport === 'imap_smtp' ? 'password' : 'oauth')
  if (
    !VALID_PROVIDERS.includes(input.provider) ||
    !VALID_TRANSPORTS.includes(input.transport) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim()) ||
    (input.password?.length ?? 0) > 512 ||
    (input.refreshToken &&
      (input.refreshToken.length > 16_384 || /\s/.test(input.refreshToken))) ||
    input.note.length > 1000 ||
    input.group.length > 64
  )
    throw invalidEmailResponse('邮箱资料格式无效')
  if (input.provider === 'microsoft' && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(input.clientId)) {
    throw invalidEmailResponse('Microsoft 邮箱需要有效的 UUID Client ID')
  }
  if (!input.id && authMode === 'oauth' && !input.refreshToken?.trim())
    throw invalidEmailResponse('新增 OAuth 邮箱需要填写 Refresh token')
  if (!input.id && authMode === 'password' && !input.password?.trim())
    throw invalidEmailResponse('新增 IMAP/SMTP 邮箱需要填写密码或应用专用密码')
  return {
    ...input,
    authMode,
    email: input.email.trim(),
    clientId: input.clientId.trim(),
    note: input.note.trim(),
    group: input.group.trim(),
  }
}
