import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyGraphReadToDetail,
  applyGraphReadToThread,
  clearGraphReadState,
  effectiveGraphUnreadCount,
  isGraphMessageRead,
  markGraphFolderAllRead,
  resetGraphReadStateCacheForTests,
  setGraphMessagesRead,
  subscribeGraphReadState,
} from './graph-read-state.ts'
import type { MailThreadDetail, MailThreadSummary } from './model.ts'

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key: string) {
      return data.get(key) ?? null
    },
    key(index: number) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key: string) {
      data.delete(key)
    },
    setItem(key: string, value: string) {
      data.set(key, value)
    },
  }
}

function makeThread(overrides: Partial<MailThreadSummary> = {}): MailThreadSummary {
  return {
    id: 't1',
    accountId: 'acc-graph',
    folder: 'inbox',
    subject: 'Verify your email',
    snippet: '123456',
    participants: [{ name: 'Vinted', address: 'no-reply@vinted.com' }],
    latestReceivedAt: '2026-12-20T10:00:00.000Z',
    messageCount: 1,
    unreadCount: 1,
    isStarred: false,
    hasAttachments: false,
    otpCode: '123456',
    messageIds: ['m1'],
    labels: ['inbox'],
    ...overrides,
  }
}

test('graph local read state tracks per-message read/unread and updates counts', () => {
  const storage = createMemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  })
  resetGraphReadStateCacheForTests()
  clearGraphReadState()

  let notifications = 0
  const unsub = subscribeGraphReadState(() => {
    notifications += 1
  })

  assert.equal(isGraphMessageRead('acc-graph', 'inbox', { id: 'm1', isRead: false }), false)
  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 3, 5), 3)

  setGraphMessagesRead(
    'acc-graph',
    'inbox',
    [{ id: 'm1', serverIsRead: false, receivedAt: '2026-12-20T10:00:00.000Z' }],
    true,
  )
  assert.equal(notifications, 1)
  assert.equal(isGraphMessageRead('acc-graph', 'inbox', { id: 'm1', isRead: false }), true)
  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 3, 5), 2)
  assert.equal(applyGraphReadToThread(makeThread()).unreadCount, 0)

  // Explicitly mark m1 back to unread
  setGraphMessagesRead(
    'acc-graph',
    'inbox',
    [{ id: 'm1', serverIsRead: false, receivedAt: '2026-12-20T10:00:00.000Z' }],
    false,
  )
  assert.equal(isGraphMessageRead('acc-graph', 'inbox', { id: 'm1', isRead: false }), false)
  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 3, 5), 3)
  assert.equal(applyGraphReadToThread(makeThread()).unreadCount, 1)

  unsub()
})

test('graph folder watermark marks existing mail read, handles new arrivals, and persists across reload', () => {
  const storage = createMemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  })
  resetGraphReadStateCacheForTests()
  clearGraphReadState()

  const beforeMark = '2026-12-20T10:00:00.000Z'
  const afterMark = new Date(Date.now() + 60_000).toISOString()

  markGraphFolderAllRead('acc-graph', 'inbox', {
    messageIds: ['m1', 'm2'],
    serverUnread: 4,
    latestReceivedAt: beforeMark,
  })

  // Reload from storage to confirm durability
  resetGraphReadStateCacheForTests()

  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 4, 10), 0)
  assert.equal(
    isGraphMessageRead('acc-graph', 'inbox', {
      id: 'old-unloaded',
      isRead: false,
      receivedAt: beforeMark,
    }),
    true,
  )
  assert.equal(
    applyGraphReadToThread(
      makeThread({ id: 'old-t', messageIds: ['old-unloaded'], latestReceivedAt: beforeMark }),
    ).unreadCount,
    0,
  )

  // A new message arrives after watermark (server unread increases 4 -> 5)
  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 5, 11), 1)
  assert.equal(
    isGraphMessageRead('acc-graph', 'inbox', {
      id: 'm-new',
      isRead: false,
      receivedAt: afterMark,
    }),
    false,
  )
  const detail: MailThreadDetail = {
    id: 't-new',
    accountId: 'acc-graph',
    folder: 'inbox',
    subject: 'New',
    labels: ['inbox'],
    messages: [
      {
        id: 'm-new',
        subject: 'New',
        from: { name: 'Sender', address: 's@example.com' },
        to: [{ name: '', address: 'u@outlook.com' }],
        receivedAt: afterMark,
        isRead: false,
        hasAttachments: false,
        preview: 'hi',
        body: 'hi',
        html: null,
        truncated: false,
      },
    ],
  }
  assert.equal(applyGraphReadToDetail(detail).messages[0]?.isRead, false)

  // Opening the new message marks it read and drops unread count back to 0
  setGraphMessagesRead(
    'acc-graph',
    'inbox',
    [{ id: 'm-new', serverIsRead: false, receivedAt: afterMark }],
    true,
  )
  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 5, 11), 0)
  assert.equal(applyGraphReadToDetail(detail).messages[0]?.isRead, true)

  // Marking an old message back to unread increments effective unread to 1
  setGraphMessagesRead(
    'acc-graph',
    'inbox',
    [{ id: 'm1', serverIsRead: false, receivedAt: beforeMark }],
    false,
  )
  assert.equal(effectiveGraphUnreadCount('acc-graph', 'inbox', 5, 11), 1)
  assert.equal(
    isGraphMessageRead('acc-graph', 'inbox', {
      id: 'm1',
      isRead: false,
      receivedAt: beforeMark,
    }),
    false,
  )
})
