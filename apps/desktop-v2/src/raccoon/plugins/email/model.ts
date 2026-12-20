export const EMAIL_PLUGIN_ID = 'studio.email'
export const EMAIL_CAPABILITY = 'email.provider'
export const EMAIL_METHODS = {
  base: [
    'email.accounts.list',
    'email.accounts.get',
    'email.accounts.save',
    'email.accounts.import',
    'email.accounts.remove',
    'email.refresh.queue',
    'email.receive.queue',
    'email.settings.get',
    'email.settings.save',
    'email.messages.list',
    'email.messages.get',
    'email.messages.read',
    'email.authorization.start',
    'email.authorization.poll',
    'email.authorization.cancel',
  ],
  removeMany: ['email.accounts.removeMany'],
  targets: ['email.accounts.targets'],
  export: ['email.accounts.export'],
  v2: [
    'email.accounts.pin',
    'email.accounts.test',
    'email.accounts.importGeneric',
    'email.folders.list',
    'email.threads.list',
    'email.threads.get',
    'email.messages.flag',
    'email.messages.move',
    'email.messages.delete',
    'email.messages.send',
    'email.attachments.download',
    'email.oauth.start',
    'email.oauth.status',
    'email.oauth.cancel',
  ],
} as const

export type MailProviderId = 'microsoft' | 'gmail' | 'imap'
export type MailTransport = 'graph' | 'imap' | 'gmail_api' | 'imap_smtp'
export type MailAuthMode = 'oauth' | 'password'
export type ImapPresetId =
  | 'fastmail'
  | 'icloud'
  | 'qq'
  | '163'
  | 'yahoo'
  | 'gmail'
  | 'outlook'
  | 'custom'

export type MailFolderKind =
  | 'inbox'
  | 'junkemail'
  | 'sent'
  | 'drafts'
  | 'archive'
  | 'trash'
  | 'starred'
  | 'custom'

export type MailFolder = 'inbox' | 'junkemail'
export type MailReadState = 'all' | 'unread' | 'read'
export type MailboxStatus = 'pending' | 'active' | 'reauth-required' | 'error' | 'paused'

export const MAILBOX_STATUSES: readonly MailboxStatus[] = [
  'pending',
  'active',
  'reauth-required',
  'error',
  'paused',
]

export const MAILBOX_ERROR_CODES = [
  'INVALID_REQUEST',
  'PERMISSION_DENIED',
  'NOT_CONFIGURED',
  'UNAVAILABLE',
  'RATE_LIMITED',
  'TIMEOUT',
  'CANCELLED',
  'AUTH_FAILED',
  'PROTOCOL_ERROR',
] as const
export type MailboxErrorCode = (typeof MAILBOX_ERROR_CODES)[number]

export interface ImapPresetOption {
  id: ImapPresetId
  label: string
  imapHost: string
  imapPort: number
  imapSecure: boolean
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
}

export const IMAP_PRESET_OPTIONS: readonly ImapPresetOption[] = [
  {
    id: 'fastmail',
    label: 'Fastmail',
    imapHost: 'imap.fastmail.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.fastmail.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    imapHost: 'imap.mail.me.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.mail.me.com',
    smtpPort: 587,
    smtpSecure: false,
  },
  {
    id: 'qq',
    label: 'QQ 邮箱',
    imapHost: 'imap.qq.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.qq.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: '163',
    label: '163 / 126 邮箱',
    imapHost: 'imap.163.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.163.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    imapHost: 'imap.mail.yahoo.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.mail.yahoo.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: 'gmail',
    label: 'Gmail (应用密码)',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpSecure: true,
  },
  {
    id: 'outlook',
    label: 'Outlook (IMAP/SMTP)',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    smtpSecure: false,
  },
  {
    id: 'custom',
    label: '自定义服务器',
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    smtpHost: '',
    smtpPort: 465,
    smtpSecure: true,
  },
]

export const TRANSPORT_LABELS: Record<MailTransport, string> = {
  gmail_api: 'Gmail API',
  graph: 'Outlook Graph',
  imap: 'Outlook IMAP',
  imap_smtp: '通用 IMAP/SMTP',
}

export const TRANSPORT_SHORT_LABELS: Record<MailTransport, string> = {
  gmail_api: 'Gmail',
  graph: 'Graph',
  imap: 'O-IMAP',
  imap_smtp: 'IMAP',
}

export interface MailboxCapabilities {
  canRead: boolean
  canSend: boolean
  canModifyFlags: boolean
  canMoveDelete: boolean
  supportsThreads: boolean
  supportsAttachments: boolean
  supportsOAuth: boolean
}

export interface MailFolderCounts {
  total: number
  unread: number
}

export interface MailFolderInfo {
  id: string
  name: string
  kind: MailFolderKind
  total: number
  unread: number
}

export interface MailReceptionState {
  lastCheckedAt: string | null
  nextCheckAt: string | null
  latestReceivedAt: string | null
  lastError: string | null
  lastErrorCode: MailboxErrorCode | null
  inbox: MailFolderCounts | null
  junkemail: MailFolderCounts | null
}

export interface MailboxView {
  id: string
  provider: MailProviderId
  transport: MailTransport
  authMode: MailAuthMode
  email: string
  clientId: string
  hasClientSecret: boolean
  imapPreset: ImapPresetId
  imapHost: string
  imapPort: number
  imapSecure: boolean
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  pinned: boolean
  capabilities: MailboxCapabilities
  note: string
  group: string
  enabled: boolean
  status: MailboxStatus
  hasPassword: boolean
  hasRefreshToken: boolean
  refreshing: boolean
  receiving: boolean
  reception: MailReceptionState
  accessExpiresAt: string | null
  lastAttemptAt: string | null
  lastRefreshedAt: string | null
  lastRotatedAt: string | null
  nextRefreshAt: string | null
  lastError: string | null
  lastErrorCode: MailboxErrorCode | null
  createdAt: string
  updatedAt: string
}

export type MailboxPageSize = 20 | 50 | 200 | 2000
export interface MailboxQuery {
  query?: string
  status?: MailboxStatus
  provider?: MailProviderId
  page: number
  pageSize: MailboxPageSize
}
export interface MailboxPage {
  items: MailboxView[]
  total: number
  page: number
  pageSize: MailboxPageSize
  storageDurable: boolean
}
export interface MailboxInput {
  id?: string
  provider: MailProviderId
  transport: MailTransport
  authMode?: MailAuthMode
  email: string
  clientId: string
  clientSecret?: string
  password?: string
  refreshToken?: string
  imapPreset?: ImapPresetId
  imapHost?: string
  imapPort?: number
  imapSecure?: boolean
  smtpHost?: string
  smtpPort?: number
  smtpSecure?: boolean
  pinned?: boolean
  note: string
  group: string
  enabled: boolean
}
export interface MailboxIdentity {
  id: string
  email: string
  enabled: boolean
}
export interface MailboxRemoveResult {
  removed: number
  missing: string[]
}
export interface MailboxExportFile {
  filename: string
  transport: MailTransport
  count: number
  text: string
}
export interface EmailSettings {
  autoRefresh: boolean
  intervalMinutes: number
  autoReceive: boolean
  receiveIntervalMinutes: number
}
export const STATUS_LABELS: Record<MailboxStatus, string> = {
  pending: '待刷新',
  active: '正常',
  'reauth-required': '需要重新授权',
  error: '刷新失败',
  paused: '已暂停',
}
const MAIL_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function formatMailTime(value: string | null) {
  if (value === null) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return MAIL_TIME_FORMATTER.format(date)
}

export function formatRelativeMailTime(value: string | null): string {
  if (!value) return '—'
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return '—'
  const diffSec = Math.floor((Date.now() - ms) / 1000)
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`
  if (diffSec < 86_400 * 2) return '昨天'
  if (diffSec < 86_400 * 7) return `${Math.floor(diffSec / 86_400)} 天前`
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export interface MailAddress {
  name: string
  address: string
}

export interface MailAttachmentMeta {
  id: string
  filename: string
  contentType: string
  size: number
  isInline: boolean
  contentId?: string
}

export interface MailAttachmentPayload {
  id: string
  filename: string
  contentType: string
  size: number
  contentBase64: string
}

export interface MailHeaders {
  messageId: string | null
  inReplyTo: string | null
  references: string[]
}

export interface MailMessage {
  id: string
  subject: string
  from: MailAddress
  receivedAt: string | null
  isRead: boolean
  hasAttachments: boolean
  preview: string
  threadId?: string
  folder?: string
  isStarred?: boolean
  cc?: MailAddress[]
  messageIdHeader?: string | null
  inReplyTo?: string | null
  references?: string[]
  otpCode?: string | null
}

export interface MailMessageDetail extends MailMessage {
  to: MailAddress[]
  body: string
  html: string | null
  truncated: boolean
  cc?: MailAddress[]
  replyTo?: MailAddress[]
  attachments?: MailAttachmentMeta[]
  inlineImages?: Record<string, string>
  headers?: MailHeaders
}

export interface MailThreadSummary {
  id: string
  accountId: string
  folder: string
  subject: string
  snippet: string
  participants: MailAddress[]
  latestReceivedAt: string | null
  messageCount: number
  unreadCount: number
  isStarred: boolean
  hasAttachments: boolean
  otpCode: string | null
  messageIds: string[]
  labels: string[]
}

export interface MailThreadDetail {
  id: string
  accountId: string
  folder: string
  subject: string
  labels: string[]
  messages: MailMessageDetail[]
}

export interface MailMessagePage extends MailFolderCounts {
  items: MailMessage[]
  nextCursor: string | null
}

export interface MessageQuery {
  accountId: string
  expectedEmail?: string
  folder: string
  cursor?: string
  readState?: MailReadState
  query?: string
}

export interface EmailAuthorizationChallenge {
  authorizationId: string
  userCode: string
  verificationUri: string
  expiresAt: string
  intervalSeconds: number
}

export type EmailAuthorizationResult =
  | { status: 'pending'; retryAfterSeconds: number }
  | { status: 'denied' | 'expired' | 'account-mismatch' }
  | { status: 'authorized'; account: MailboxView }

export interface OAuthLoopbackSession {
  sessionId: string
  provider: 'gmail' | 'microsoft'
  status: 'pending' | 'authorized' | 'failed' | 'cancelled' | 'expired'
  authUrl: string
  expiresAt: string
  email?: string
  accountId?: string
  error?: string
}

export interface ConnectionTestResult {
  imapLatencyMs: number
  smtpOk: boolean
  smtpLatencyMs: number | null
}
