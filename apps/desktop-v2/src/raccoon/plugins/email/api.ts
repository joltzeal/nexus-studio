import {
  EMAIL_CAPABILITY,
  EMAIL_METHODS,
  EMAIL_PLUGIN_ID,
  type ConnectionTestResult,
  type EmailAuthorizationResult,
  type EmailSettings,
  type ImapPresetId,
  type MailAddress,
  type MailAttachmentPayload,
  type MailboxInput,
  type MailboxPageSize,
  type MailboxQuery,
  type MailboxStatus,
  type MailboxView,
  type MailFolderInfo,
  type MailMessageDetail,
  type MailMessagePage,
  type MailReadState,
  type MailThreadDetail,
  type MailThreadSummary,
  type MailTransport,
  type MailboxIdentity,
  type MailboxExportFile,
  type MailboxRemoveResult,
  type OAuthLoopbackSession,
} from './model.ts'
import {
  EMAIL_RESPONSE_INVALID_CODE,
  integer,
  invalidEmailResponse,
  object,
  parseAttachmentPayload,
  parseAuthorizationChallenge,
  parseAuthorizationResult,
  parseConnectionTest,
  parseFoldersList,
  parseMailbox,
  parseMailboxPage,
  parseMessageDetail,
  parseMessagePage,
  parseOAuthSession,
  parseSettings,
  parseThreadDetail,
  parseThreadsPage,
  sanitizeMailbox,
  string,
  validateMailboxInput,
} from './parse.ts'

type Rpc = <T>(
  id: string,
  capability: string,
  method: string,
  payload: unknown,
  parse: (value: unknown) => T,
  deadlineMs?: number,
) => Promise<T>
const utf8 = new TextEncoder()

const SAFE_PASSTHROUGH_MESSAGES = new Set([
  '此邮箱已经存在',
  '邮箱数量已达上限',
  '新增邮箱需要填写 refresh_token',
  '请先启用此邮箱',
  '邮箱不存在或已删除',
  '关联的邮箱地址已变更，请重新关联',
  '邮箱资料已变更，请重新读取',
  '邮箱资料已变更，请重新打开',
  '邮箱响应超过大小上限，请缩小读取范围',
  '邮箱存储写入失败，本次修改未保存',
  '导出选择包含重复邮箱，请重新选择',
  '所选邮箱已变化，请刷新后重新确认导出',
  '所选邮箱资料无法使用四段格式导出，请检查换行或分隔符',
  '导出资料超过 512 KiB，请减少选择后重试',
])

const VERSION_MISMATCH_MESSAGES = new Set([
  '邮箱存储结构无效，请检查插件数据文件',
  '邮箱存储读取失败，请检查插件数据文件；原数据未被清空',
  '邮箱插件不支持此方法',
  '插件不支持该方法',
])

export function mapEmailCallError(cause: unknown, method: string): Error {
  const code =
    cause && typeof cause === 'object' && 'code' in cause ? cause.code : null
  if (code === EMAIL_RESPONSE_INVALID_CODE && cause instanceof Error) {
    return new Error(cause.message)
  }
  if (cause instanceof Error) {
    if (VERSION_MISMATCH_MESSAGES.has(cause.message)) {
      return new Error(
        '当前已安装的邮箱管理插件版本较旧，请前往「插件中心」更新至最新版后重试。',
      )
    }
    if (
      SAFE_PASSTHROUGH_MESSAGES.has(cause.message) ||
      /^邮箱数量已达 \d+ 个上限$/u.test(cause.message)
    ) {
      return new Error(cause.message)
    }
  }
  const messages: Record<string, string> = {
    AUTH_FAILED: '邮箱授权失效，请重新授权或更新 Refresh Token 后重试。',
    PERMISSION_DENIED: '邮箱权限不足，请检查插件授权或当前通道权限。',
    RATE_LIMITED: 'Microsoft 请求过于频繁，请稍后重试。',
    TIMEOUT: '邮箱请求超时，请检查本机网络连接后重试。',
    NOT_CONFIGURED: '邮箱配置不完整或记录已变更，请刷新后重试。',
    UNAVAILABLE: '无法连接邮箱服务，请检查本机网络连接或前往插件中心更新插件后重试。',
    INVALID_REQUEST:
      method === 'email.accounts.list'
        ? '当前邮箱管理插件版本较旧，请前往「插件中心」更新至最新版后重试。'
        : '邮箱请求参数无效，请核对填写内容或更新邮箱插件后重试。',
    PROTOCOL_ERROR: '邮箱服务返回的数据异常，请稍后重试。',
    CANCELLED: '邮箱操作已取消，请重试。',
  }
  return new Error(
    typeof code === 'string' && messages[code]
      ? messages[code]
      : '邮箱插件调用未成功，请确认插件已在插件中心启用并更新至最新版后重试。',
  )
}

export function createEmailApi(rpc: Rpc) {
  const call = <T>(
    method: string,
    payload: unknown,
    parse: (value: unknown) => T,
    deadline = 30_000,
  ) =>
    rpc(EMAIL_PLUGIN_ID, EMAIL_CAPABILITY, method, payload, parse, deadline).catch(
      (cause: unknown) => {
        throw mapEmailCallError(cause, method)
      },
    )
  return {
    listMailboxes: (input: MailboxQuery) =>
      call('email.accounts.list', input, (value) => parseMailboxPage(value, input)),
    listAllMailboxes: async (options?: {
      query?: string
      status?: MailboxStatus
    }): Promise<{
      items: MailboxView[]
      total: number
      storageDurable: boolean
    }> => {
      const baseQuery = {
        query: options?.query ?? '',
        ...(options?.status ? { status: options.status } : {}),
      }
      let pageSize: MailboxPageSize = 200
      let first
      try {
        const queryInput: MailboxQuery = { ...baseQuery, page: 1, pageSize }
        first = await rpc(
          EMAIL_PLUGIN_ID,
          EMAIL_CAPABILITY,
          'email.accounts.list',
          queryInput,
          (value) => parseMailboxPage(value, queryInput),
          30_000,
        )
      } catch (cause) {
        const code =
          cause && typeof cause === 'object' && 'code' in cause ? cause.code : null
        if (code === 'INVALID_REQUEST') {
          pageSize = 50
          const fallbackInput: MailboxQuery = { ...baseQuery, page: 1, pageSize }
          first = await call('email.accounts.list', fallbackInput, (value) =>
            parseMailboxPage(value, fallbackInput),
          )
        } else {
          throw mapEmailCallError(cause, 'email.accounts.list')
        }
      }

      const seen = new Set(first.items.map((item) => item.id))
      const items = [...first.items]
      const totalPages = Math.min(60, Math.max(1, Math.ceil(first.total / pageSize)))
      for (let page = 2; page <= totalPages; page += 1) {
        const pageInput: MailboxQuery = { ...baseQuery, page, pageSize }
        const next = await call('email.accounts.list', pageInput, (value) =>
          parseMailboxPage(value, pageInput),
        )
        for (const item of next.items) {
          if (!seen.has(item.id)) {
            seen.add(item.id)
            items.push(item)
          }
        }
        if (next.page < page || next.items.length === 0) break
      }
      return {
        items,
        total: Math.max(first.total, items.length),
        storageDurable: first.storageDurable,
      }
    },
    getMailbox: (id: string) =>
      call('email.accounts.get', { id }, (value) => {
        const item = parseMailbox(value)
        if (item.id !== id) throw invalidEmailResponse('邮箱标识不匹配')
        return sanitizeMailbox(item)
      }),
    saveMailbox: (input: MailboxInput) => {
      const safe = validateMailboxInput(input)
      const { password, refreshToken, ...fields } = safe
      const payload = {
        ...fields,
        ...(password?.trim() ? { password } : {}),
        ...(refreshToken?.trim() ? { refreshToken: refreshToken.trim() } : {}),
      }
      return call('email.accounts.save', payload, (value) => {
        const item = parseMailbox(value)
        if (input.id && item.id !== input.id) throw invalidEmailResponse('邮箱保存未确认')
        return sanitizeMailbox(item)
      })
    },
    importMailboxes: async (text: string, transport: MailTransport, group = '') => {
      const normalizedGroup = group.trim()
      if (
        !text.trim() ||
        utf8.encode(text).byteLength > 8 * 1024 * 1024 ||
        !['graph', 'imap'].includes(transport) ||
        normalizedGroup.length > 64
      )
        throw new Error(
          '请输入有效邮箱资料，分组不超过 64 个字符，单次导入不超过 8 MiB',
        )
      const rawLines = text
        .replace(/^\uFEFF/u, '')
        .split(/\r?\n/u)
        .map((line, index) => ({ line, originalRow: index + 1 }))
        .filter(({ line }) => line.trim().length > 0)
      if (rawLines.length === 0 || rawLines.length > 10_000) {
        throw new Error('每次导入需要 1–10000 行有效邮箱资料')
      }

      const parseSingleImport = (value: unknown) => {
        const row = object(value)
        if (!Array.isArray(row.errors) || row.errors.length > 50)
          throw invalidEmailResponse()
        const total = integer(row.total, 0, 500)
        const inserted = integer(row.inserted)
        const skipped = integer(row.skipped)
        if (inserted + skipped !== total) throw invalidEmailResponse()
        return {
          total,
          inserted,
          skipped,
          errors: row.errors.map((entry) => {
            const item = object(entry)
            string(item.message, 500)
            const knownMessages = [
              '邮箱已存在，已保留现有凭据',
              '邮箱数量已达上限',
              '需要有效的邮箱、密码、client_id 和 refresh_token，以 ---- 分隔',
            ]
            return {
              row: integer(item.row, 1),
              message: knownMessages.includes(String(item.message))
                ? String(item.message)
                : '此行资料无效，请检查四段格式及重复邮箱。',
            }
          }),
        }
      }

      if (rawLines.length <= 400 && utf8.encode(text).byteLength <= 450 * 1024) {
        return call(
          'email.accounts.import',
          { text, transport, group: normalizedGroup },
          parseSingleImport,
        )
      }

      const chunks: { text: string; rowMap: number[] }[] = []
      let currentLines: string[] = []
      let currentMap: number[] = []
      let currentBytes = 0
      for (const entry of rawLines) {
        const entryBytes = utf8.encode(entry.line).byteLength + 1
        if (entryBytes > 450 * 1024) {
          throw new Error(`第 ${entry.originalRow} 行长度超过单条上限`)
        }
        if (
          currentLines.length >= 400 ||
          (currentLines.length > 0 && currentBytes + entryBytes > 450 * 1024)
        ) {
          chunks.push({ text: currentLines.join('\n'), rowMap: currentMap })
          currentLines = []
          currentMap = []
          currentBytes = 0
        }
        currentLines.push(entry.line)
        currentMap.push(entry.originalRow)
        currentBytes += entryBytes
      }
      if (currentLines.length > 0) {
        chunks.push({ text: currentLines.join('\n'), rowMap: currentMap })
      }

      let total = 0
      let inserted = 0
      let skipped = 0
      const errors: { row: number; message: string }[] = []
      for (const chunk of chunks) {
        const part = await call(
          'email.accounts.import',
          { text: chunk.text, transport, group: normalizedGroup },
          parseSingleImport,
        )
        total += part.total
        inserted += part.inserted
        skipped += part.skipped
        for (const err of part.errors) {
          if (errors.length >= 50) break
          errors.push({
            row: chunk.rowMap[err.row - 1] ?? err.row,
            message: err.message,
          })
        }
      }
      return { total, inserted, skipped, errors }
    },
    exportMailboxes: async (mailboxes: MailboxIdentity[]) => {
      if (
        !mailboxes.length ||
        mailboxes.length > 2000 ||
        new Set(mailboxes.map((item) => item.id)).size !== mailboxes.length
      )
        throw new Error('每批请选择 1–2000 个不重复邮箱导出')

      const exportChunk = (batch: MailboxIdentity[]) =>
        call(
          'email.accounts.export',
          {
            mailboxes: batch.map(({ id, email }) => ({ id, email })),
          },
          (value): { total: number; files: MailboxExportFile[] } => {
            const result = object(value)
            if (
              result.total !== batch.length ||
              !Array.isArray(result.files) ||
              !result.files.length ||
              result.files.length > 2 ||
              utf8.encode(JSON.stringify(value)).byteLength > 512 * 1024
            )
              throw invalidEmailResponse()
            const files = result.files.map((entry): MailboxExportFile => {
              const file = object(entry)
              if (
                (file.transport !== 'graph' && file.transport !== 'imap') ||
                file.filename !== `mailboxes-${String(file.transport)}.txt`
              )
                throw invalidEmailResponse()
              const text = string(file.text, 512 * 1024, 1)
              const count = integer(file.count, 1, 100)
              const lines = text.trimEnd().split('\n')
              if (
                lines.length !== count ||
                lines.some((line) => line.split('----').length !== 4)
              )
                throw invalidEmailResponse()
              return {
                filename: file.filename as string,
                transport: file.transport,
                count,
                text,
              }
            })
            const emails = files.flatMap((file) =>
              file.text
                .trimEnd()
                .split('\n')
                .map((line) => line.split('----')[0]!.toLowerCase()),
            )
            if (
              new Set(files.map((file) => file.transport)).size !== files.length ||
              new Set(emails).size !== batch.length ||
              files.reduce((sum, file) => sum + file.count, 0) !== batch.length ||
              batch.some((item) => !emails.includes(item.email.toLowerCase()))
            )
              throw invalidEmailResponse()
            return { total: batch.length, files }
          },
        )

      if (mailboxes.length <= 100) {
        return exportChunk(mailboxes)
      }

      const merged = new Map<MailTransport, { count: number; chunks: string[] }>()
      for (let offset = 0; offset < mailboxes.length; offset += 100) {
        const part = await exportChunk(mailboxes.slice(offset, offset + 100))
        for (const file of part.files) {
          const existing = merged.get(file.transport) ?? { count: 0, chunks: [] }
          existing.count += file.count
          existing.chunks.push(file.text.endsWith('\n') ? file.text : `${file.text}\n`)
          merged.set(file.transport, existing)
        }
      }
      return {
        total: mailboxes.length,
        files: [...merged.entries()].map(([transport, data]): MailboxExportFile => ({
          filename: `mailboxes-${transport}.txt`,
          transport,
          count: data.count,
          text: data.chunks.join(''),
        })),
      }
    },
    removeMailbox: (id: string) =>
      call('email.accounts.remove', { id }, (value) => {
        const row = object(value)
        if (row.removed !== true) throw invalidEmailResponse('邮箱删除未确认')
        return { removed: true as const }
      }),
    removeMailboxes: async (
      ids: string[],
      options?: { supportsBatch?: boolean },
    ): Promise<MailboxRemoveResult> => {
      if (
        !ids.length ||
        ids.length > 10_000 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !id || id.length > 64)
      )
        throw new Error('每批请选择 1–10000 个不重复邮箱')
      if (options?.supportsBatch === false) {
        let removed = 0
        const missing: string[] = []
        for (const id of ids) {
          try {
            await rpc(
              EMAIL_PLUGIN_ID,
              EMAIL_CAPABILITY,
              'email.accounts.remove',
              { id },
              (value) => {
                const row = object(value)
                if (row.removed !== true) throw invalidEmailResponse('邮箱删除未确认')
                return true
              },
              30_000,
            )
            removed++
          } catch (cause) {
            const code =
              cause && typeof cause === 'object' && 'code' in cause ? cause.code : null
            if (code === 'NOT_CONFIGURED') {
              missing.push(id)
              continue
            }
            throw mapEmailCallError(cause, 'email.accounts.remove')
          }
        }
        return { removed, missing }
      }
      let totalRemoved = 0
      const totalMissing: string[] = []
      for (let offset = 0; offset < ids.length; offset += 500) {
        const slice = ids.slice(offset, offset + 500)
        const part = await call(
          'email.accounts.removeMany',
          { ids: slice },
          (value): MailboxRemoveResult => {
            const row = object(value)
            const removed = integer(row.removed)
            if (
              !Array.isArray(row.missing) ||
              row.missing.length > slice.length ||
              new Set(row.missing).size !== row.missing.length
            )
              throw invalidEmailResponse()
            const missing = row.missing.map((id) => string(id, 64, 1))
            if (
              removed + missing.length !== slice.length ||
              missing.some((id) => !slice.includes(id))
            )
              throw invalidEmailResponse('批量删除结果未覆盖当前选择')
            return { removed, missing }
          },
        )
        totalRemoved += part.removed
        totalMissing.push(...part.missing)
      }
      return { removed: totalRemoved, missing: totalMissing }
    },
    queueRefresh: (ids: string[]) => queue('email.refresh.queue', ids),
    queueReceive: (ids: string[]) => queue('email.receive.queue', ids),
    settings: () => call('email.settings.get', {}, parseSettings),
    saveSettings: (value: EmailSettings) =>
      call('email.settings.save', parseSettings(value), parseSettings),
    listMessages: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      cursor?: string
      readState?: MailReadState
      query?: string
    }) => {
      if (
        !input.folder.trim() ||
        input.folder.length > 512 ||
        (input.cursor !== undefined && input.cursor.length > 16_384) ||
        (input.readState !== undefined &&
          !['all', 'read', 'unread'].includes(input.readState))
      )
        throw new Error('邮件查询条件无效')
      return call<MailMessagePage>(
        'email.messages.list',
        input,
        (value) => parseMessagePage(value, input.readState),
        120_000,
      )
    },
    getMessage: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      messageId: string
    }) =>
      call<MailMessageDetail>(
        'email.messages.get',
        input,
        (value) => parseMessageDetail(value, input.messageId),
        120_000,
      ),
    setMessagesRead: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      messageIds: string[]
      isRead: boolean
    }) => {
      if (
        !input.messageIds.length ||
        input.messageIds.length > 20 ||
        new Set(input.messageIds).size !== input.messageIds.length ||
        input.messageIds.some((id) => !id || id.length > 2048)
      )
        throw new Error('每批请选择 1–20 封不重复邮件')
      return call(
        'email.messages.read',
        input,
        (value) => {
          const row = object(value)
          if (
            row.isRead !== input.isRead ||
            !Array.isArray(row.updatedIds) ||
            !Array.isArray(row.failures) ||
            row.updatedIds.length > 20 ||
            row.failures.length > 20
          )
            throw invalidEmailResponse('已读写入结果无效')
          const updatedIds = row.updatedIds.map((id) => string(id, 2048, 1))
          const failures = row.failures.map((failure) => {
            const item = object(failure)
            const code = string(item.code, 64)
            if (
              ![
                'INVALID_REQUEST',
                'PERMISSION_DENIED',
                'NOT_CONFIGURED',
                'UNAVAILABLE',
                'RATE_LIMITED',
                'TIMEOUT',
                'CANCELLED',
                'AUTH_FAILED',
                'PROTOCOL_ERROR',
              ].includes(code)
            )
              throw invalidEmailResponse()
            return { messageId: string(item.messageId, 2048, 1), code }
          })
          const returned = [...updatedIds, ...failures.map((item) => item.messageId)]
          if (
            returned.length !== input.messageIds.length ||
            new Set(returned).size !== returned.length ||
            returned.some((id) => !input.messageIds.includes(id))
          )
            throw invalidEmailResponse('邮件已读结果未覆盖当前请求')
          return { updatedIds, failures, isRead: input.isRead }
        },
        120_000,
      )
    },
    startAuthorization: (accountId: string, expectedEmail: string) =>
      call(
        'email.authorization.start',
        { accountId, expectedEmail, transport: 'graph' },
        parseAuthorizationChallenge,
        60_000,
      ),
    pollAuthorization: (
      authorizationId: string,
      accountId: string,
    ): Promise<EmailAuthorizationResult> =>
      call(
        'email.authorization.poll',
        { authorizationId },
        (value) => parseAuthorizationResult(value, accountId),
        60_000,
      ),
    cancelAuthorization: (authorizationId: string) =>
      call('email.authorization.cancel', { authorizationId }, (value) => {
        const row = object(value)
        if (row.cancelled !== true) throw invalidEmailResponse('取消授权未确认')
        return true
      }),
    pinMailbox: (id: string, pinned: boolean) =>
      call('email.accounts.pin', { id, pinned }, (value) =>
        sanitizeMailbox(parseMailbox(value)),
      ),
    testConnection: (input: {
      accountId?: string
      email?: string
      password?: string
      imapHost?: string
      imapPort?: number
      imapSecure?: boolean
      smtpHost?: string
      smtpPort?: number
      smtpSecure?: boolean
    }) =>
      call<ConnectionTestResult>(
        'email.accounts.test',
        input,
        parseConnectionTest,
        35_000,
      ),
    importGenericMailboxes: (input: {
      text: string
      preset: ImapPresetId
      imapHost?: string
      imapPort?: number
      imapSecure?: boolean
      smtpHost?: string
      smtpPort?: number
      smtpSecure?: boolean
      group?: string
      pinned?: boolean
    }) =>
      call('email.accounts.importGeneric', input, (value) => {
        const row = object(value)
        return {
          total: integer(row.total, 0, 500),
          inserted: integer(row.inserted),
          skipped: integer(row.skipped),
          errors: Array.isArray(row.errors)
            ? row.errors.map((entry) => {
                const item = object(entry)
                return {
                  row: integer(item.row, 1),
                  message: string(item.message, 500),
                }
              })
            : [],
        }
      }),
    startOAuth: (input: {
      provider: 'gmail' | 'microsoft'
      accountId?: string
      clientId?: string
      clientSecret?: string
      group?: string
      pinned?: boolean
    }) => call<OAuthLoopbackSession>('email.oauth.start', input, parseOAuthSession, 30_000),
    pollOAuthStatus: (sessionId: string) =>
      call<OAuthLoopbackSession>(
        'email.oauth.status',
        { sessionId },
        parseOAuthSession,
        15_000,
      ),
    cancelOAuth: (sessionId: string) =>
      call('email.oauth.cancel', { sessionId }, () => true),
    listFolders: (accountId: string, expectedEmail?: string) =>
      call<MailFolderInfo[]>(
        'email.folders.list',
        { accountId, ...(expectedEmail ? { expectedEmail } : {}) },
        parseFoldersList,
        60_000,
      ),
    listThreads: (input: {
      accountIds?: string[]
      folder?: string
      readState?: MailReadState
      hasOtp?: boolean
      hasAttachments?: boolean
      starredOnly?: boolean
      query?: string
      sort?: 'newest' | 'oldest'
      refresh?: boolean
      limit?: number
      offset?: number
    }) =>
      call<{
        items: MailThreadSummary[]
        total: number
        unread: number
        syncedAt: string
      }>('email.threads.list', input, parseThreadsPage, 90_000),
    getThread: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      threadId: string
    }) => call<MailThreadDetail>('email.threads.get', input, parseThreadDetail, 90_000),
    setMessagesStarred: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      messageIds: string[]
      isStarred: boolean
    }) =>
      call('email.messages.flag', input, (value) => {
        const row = object(value)
        return {
          updatedIds: Array.isArray(row.updatedIds)
            ? row.updatedIds.map((id) => string(id, 2048, 1))
            : [],
          failures: Array.isArray(row.failures) ? row.failures : [],
          isStarred: input.isStarred,
        }
      }),
    moveMessages: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      targetFolder: string
      messageIds: string[]
    }) =>
      call('email.messages.move', input, (value) => {
        const row = object(value)
        return {
          updatedIds: Array.isArray(row.updatedIds)
            ? row.updatedIds.map((id) => string(id, 2048, 1))
            : [],
          failures: Array.isArray(row.failures) ? row.failures : [],
          targetFolder: input.targetFolder,
        }
      }),
    deleteMessages: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      messageIds: string[]
      permanent?: boolean
    }) =>
      call('email.messages.delete', input, (value) => {
        const row = object(value)
        return {
          updatedIds: Array.isArray(row.updatedIds)
            ? row.updatedIds.map((id) => string(id, 2048, 1))
            : [],
          failures: Array.isArray(row.failures) ? row.failures : [],
        }
      }),
    sendMessage: (input: {
      accountId: string
      expectedEmail?: string
      to: MailAddress[]
      cc?: MailAddress[]
      subject: string
      text: string
      html?: string
      threadId?: string
      inReplyTo?: string
      references?: string[]
    }) =>
      call<{ messageId: string }>(
        'email.messages.send',
        input,
        (value) => {
          const row = object(value)
          return { messageId: string(row.messageId, 512, 1) }
        },
        60_000,
      ),
    downloadAttachment: (input: {
      accountId: string
      expectedEmail?: string
      folder: string
      messageId: string
      attachmentId: string
    }) =>
      call<MailAttachmentPayload>(
        'email.attachments.download',
        input,
        parseAttachmentPayload,
        90_000,
      ),
    supports: (
      plugin: { methods: readonly string[] } | undefined,
      group: keyof typeof EMAIL_METHODS = 'base',
    ) =>
      !!plugin && EMAIL_METHODS[group].every((method) => plugin.methods.includes(method)),
  }

  async function queue(
    method: 'email.refresh.queue' | 'email.receive.queue',
    ids: string[],
  ) {
    if (!ids.length || ids.length > 10_000 || new Set(ids).size !== ids.length)
      throw new Error('每批请选择 1–10000 个不重复邮箱')
    let queuedTotal = 0
    let skippedTotal = 0
    for (let offset = 0; offset < ids.length; offset += 100) {
      const slice = ids.slice(offset, offset + 100)
      const part = await call(method, { ids: slice }, (value) => {
        const row = object(value)
        const queued = integer(row.queued)
        const skipped = integer(row.skipped)
        if (queued + skipped !== slice.length)
          throw invalidEmailResponse('队列结果不一致')
        return { queued, skipped }
      })
      queuedTotal += part.queued
      skippedTotal += part.skipped
    }
    return { queued: queuedTotal, skipped: skippedTotal }
  }
}

const hostRpc: Rpc = (id, capability, method, payload, parse, deadlineMs) =>
  import('../call.ts').then(({ callPlugin }) =>
    callPlugin(id, capability, method, payload, parse, deadlineMs),
  )
export const emailApi = createEmailApi(hostRpc)

export function supportsEmailReader(
  plugin:
    | {
        enabled: boolean
        state: string
        capabilities: readonly string[]
        granted: readonly string[]
        methods: readonly string[]
      }
    | undefined,
) {
  return (
    !!plugin &&
    plugin.enabled &&
    plugin.state === 'running' &&
    plugin.capabilities.includes(EMAIL_CAPABILITY) &&
    plugin.granted.includes(EMAIL_CAPABILITY) &&
    [
      'email.accounts.get',
      'email.messages.list',
      'email.messages.get',
      'email.messages.read',
    ].every((method) => plugin.methods.includes(method))
  )
}

export function supportsEmailBase(
  plugin:
    | {
        capabilities: readonly string[]
        granted: readonly string[]
        methods: readonly string[]
        enabled: boolean
        state: string
      }
    | undefined,
) {
  return (
    !!plugin &&
    plugin.enabled &&
    plugin.state === 'running' &&
    plugin.capabilities.includes(EMAIL_CAPABILITY) &&
    plugin.granted.includes(EMAIL_CAPABILITY) &&
    EMAIL_METHODS.base.every((method) => plugin.methods.includes(method))
  )
}

export function supportsEmailV2(
  plugin:
    | {
        capabilities: readonly string[]
        granted: readonly string[]
        methods: readonly string[]
        enabled: boolean
        state: string
      }
    | undefined,
) {
  return (
    supportsEmailBase(plugin) &&
    EMAIL_METHODS.v2.every((method) => plugin!.methods.includes(method))
  )
}
