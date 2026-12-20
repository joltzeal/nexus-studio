import type { emailApi } from './api.ts'
import {
  effectiveGraphUnreadCount,
  isGraphMessageRead,
  markGraphFolderAllRead,
} from './graph-read-state.ts'
import type { MailboxView } from './model.ts'

const folders = { inbox: '收件箱', junkemail: '垃圾箱' } as const

export async function markAllMailboxRead(
  mailbox: MailboxView,
  api: Pick<typeof emailApi, 'listMessages' | 'setMessagesRead'>,
  current: () => boolean,
) {
  const result = { updated: 0, failed: 0, incomplete: [] as string[] }
  const isGraph = mailbox.transport === 'graph'

  for (const folder of ['inbox', 'junkemail'] as const) {
    const scope = { accountId: mailbox.id, expectedEmail: mailbox.email, folder }
    const cursors = new Set<string>()
    const seen = new Set<string>()
    const unreadIds: string[] = []
    let cursor: string | undefined
    let firstPageUnread: number | null = null
    let latestReceivedAt: string | null = null
    let latestMs = -Infinity

    const effectiveBefore = isGraph
      ? (effectiveGraphUnreadCount(
          mailbox.id,
          folder,
          mailbox.reception[folder]?.unread,
          mailbox.reception[folder]?.total,
        ) ?? 0)
      : 0

    try {
      do {
        if (!current()) return null
        const page = await api.listMessages({ ...scope, ...(cursor ? { cursor } : {}) })
        if (!current()) return null
        if (firstPageUnread === null) firstPageUnread = page.unread
        const unread = page.items.filter((message) => {
          if (seen.has(message.id)) return false
          seen.add(message.id)
          if (message.receivedAt) {
            const ms = Date.parse(message.receivedAt)
            if (Number.isFinite(ms) && ms > latestMs) {
              latestMs = ms
              latestReceivedAt = message.receivedAt
            }
          }
          return isGraph ? !isGraphMessageRead(mailbox.id, folder, message) : !message.isRead
        })
        if (isGraph) {
          for (const message of unread) unreadIds.push(message.id)
        } else {
          for (let start = 0; start < unread.length; start += 20) {
            if (!current()) return null
            const batch = await api.setMessagesRead({
              ...scope,
              messageIds: unread.slice(start, start + 20).map((message) => message.id),
              isRead: true,
            })
            result.updated += batch.updatedIds.length
            result.failed += batch.failures.length
          }
        }
        cursor = page.nextCursor ?? undefined
        if (cursor) {
          if (cursors.has(cursor)) throw new Error('邮箱服务返回了重复分页位置')
          cursors.add(cursor)
        }
      } while (cursor)

      if (isGraph) {
        markGraphFolderAllRead(mailbox.id, folder, {
          messageIds: unreadIds,
          serverUnread: firstPageUnread ?? mailbox.reception[folder]?.unread ?? 0,
          latestReceivedAt,
        })
        result.updated += Math.max(unreadIds.length, effectiveBefore)
      }
    } catch (cause) {
      if (!current()) return null
      const message = cause instanceof Error ? cause.message : '结果未确认'
      result.incomplete.push(`${folders[folder]} / ${message}`)
    }
  }
  return current() ? result : null
}
