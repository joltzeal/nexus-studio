import type { MailThreadDetail, MailThreadSummary } from './model.ts'

const STORAGE_KEY = 'raccoon.email.graph-read-state.v2'
const MAX_IDS_PER_MAP = 1000

interface GraphAllReadWatermark {
  atMs: number
  serverUnread: number
}

interface GraphFolderReadState {
  readIds: Record<string, number>
  unreadIds: Record<string, number>
  allReadWatermark?: GraphAllReadWatermark
  postWatermarkReadIds?: Record<string, number>
}

type GraphReadStore = Record<string, Record<string, GraphFolderReadState>>

let cachedStore: GraphReadStore | null = null
let stateVersion = 0
const listeners = new Set<() => void>()

function normalizeFolder(folder: string): string {
  const lower = folder.trim().toLowerCase()
  if (lower === 'spam') return 'junkemail'
  return lower || 'inbox'
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null
    return globalThis.localStorage
  } catch {
    return null
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeIdMap(raw: unknown): Record<string, number> {
  if (!isPlainObject(raw)) return {}
  const next: Record<string, number> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[key] = val
    }
  }
  return trimIdMap(next)
}

function trimIdMap(map: Record<string, number>): Record<string, number> {
  const entries = Object.entries(map)
  if (entries.length <= MAX_IDS_PER_MAP) return map
  entries.sort((a, b) => a[1] - b[1])
  const trimmed: Record<string, number> = {}
  for (const [key, val] of entries.slice(entries.length - MAX_IDS_PER_MAP)) {
    trimmed[key] = val
  }
  return trimmed
}

function loadStore(): GraphReadStore {
  if (cachedStore) return cachedStore
  const storage = getStorage()
  if (!storage) {
    cachedStore = {}
    return cachedStore
  }
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) {
      cachedStore = {}
      return cachedStore
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainObject(parsed)) {
      cachedStore = {}
      return cachedStore
    }
    const clean: GraphReadStore = {}
    for (const [accountId, foldersRaw] of Object.entries(parsed)) {
      if (!isPlainObject(foldersRaw)) continue
      const folders: Record<string, GraphFolderReadState> = {}
      for (const [folderKey, stateRaw] of Object.entries(foldersRaw)) {
        if (!isPlainObject(stateRaw)) continue
        const normalizedFolder = normalizeFolder(folderKey)
        const wmRaw = stateRaw.allReadWatermark
        const allReadWatermark =
          isPlainObject(wmRaw) &&
          typeof wmRaw.atMs === 'number' &&
          Number.isFinite(wmRaw.atMs) &&
          typeof wmRaw.serverUnread === 'number' &&
          Number.isFinite(wmRaw.serverUnread)
            ? { atMs: wmRaw.atMs, serverUnread: Math.max(0, wmRaw.serverUnread) }
            : undefined
        const postWatermarkReadIds = sanitizeIdMap(stateRaw.postWatermarkReadIds)
        folders[normalizedFolder] = {
          readIds: sanitizeIdMap(stateRaw.readIds),
          unreadIds: sanitizeIdMap(stateRaw.unreadIds),
          ...(allReadWatermark ? { allReadWatermark } : {}),
          ...(Object.keys(postWatermarkReadIds).length > 0
            ? { postWatermarkReadIds }
            : {}),
        }
      }
      if (Object.keys(folders).length > 0) clean[accountId] = folders
    }
    cachedStore = clean
    return clean
  } catch {
    cachedStore = {}
    return cachedStore
  }
}

function persistAndNotify(store: GraphReadStore): void {
  cachedStore = store
  const storage = getStorage()
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(store))
    } catch {
      // Best-effort persistence: keep in-memory state if quota exceeded or storage disabled.
    }
  }
  stateVersion += 1
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Never allow a single subscriber error to break other listeners.
    }
  }
}

function getFolderState(
  store: GraphReadStore,
  accountId: string,
  folder: string,
): GraphFolderReadState | null {
  return store[accountId]?.[normalizeFolder(folder)] ?? null
}

function ensureFolderState(
  store: GraphReadStore,
  accountId: string,
  folder: string,
): GraphFolderReadState {
  const key = normalizeFolder(folder)
  const account = (store[accountId] ??= {})
  const state = (account[key] ??= {
    readIds: {},
    unreadIds: {},
  })
  return state
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function isCoveredByWatermark(
  state: GraphFolderReadState,
  receivedAt: string | null | undefined,
): boolean {
  const wm = state.allReadWatermark
  if (!wm) return false
  const msgMs = parseTimestampMs(receivedAt)
  if (msgMs === null) return true
  return msgMs <= wm.atMs
}

export function subscribeGraphReadState(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getGraphReadStateVersion(): number {
  return stateVersion
}

export function resetGraphReadStateCacheForTests(): void {
  cachedStore = null
  stateVersion += 1
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // ignore
    }
  }
}

export function clearGraphReadState(accountId?: string): void {
  const store = loadStore()
  if (accountId) {
    if (!(accountId in store)) return
    delete store[accountId]
  } else {
    for (const key of Object.keys(store)) {
      delete store[key]
    }
  }
  persistAndNotify(store)
}

export function isGraphMessageRead(
  accountId: string,
  folder: string,
  msg: { id: string; isRead: boolean; receivedAt?: string | null },
): boolean {
  const state = getFolderState(loadStore(), accountId, folder)
  if (!state) return msg.isRead
  if (msg.id in state.unreadIds) return false
  if (msg.id in state.readIds) return true
  if (state.postWatermarkReadIds && msg.id in state.postWatermarkReadIds) return true
  if (isCoveredByWatermark(state, msg.receivedAt)) return true
  return msg.isRead
}

export function setGraphMessagesRead(
  accountId: string,
  folder: string,
  messages: readonly {
    id: string
    serverIsRead?: boolean
    receivedAt?: string | null
  }[],
  isRead: boolean,
): number {
  if (!messages.length) return 0
  const store = loadStore()
  const state = ensureFolderState(store, accountId, folder)
  const now = Date.now()
  let affected = 0

  for (const msg of messages) {
    if (!msg.id) continue
    affected += 1
    if (isRead) {
      delete state.unreadIds[msg.id]
      const msgMs = parseTimestampMs(msg.receivedAt)
      const isPostWatermark =
        state.allReadWatermark !== undefined &&
        msgMs !== null &&
        msgMs > state.allReadWatermark.atMs
      if (isPostWatermark) {
        state.postWatermarkReadIds = {
          ...(state.postWatermarkReadIds ?? {}),
          [msg.id]: now,
        }
        state.readIds[msg.id] = now
      } else if (msg.serverIsRead !== true) {
        state.readIds[msg.id] = now
      }
    } else {
      delete state.readIds[msg.id]
      if (state.postWatermarkReadIds) {
        delete state.postWatermarkReadIds[msg.id]
      }
      if (msg.serverIsRead !== false || isCoveredByWatermark(state, msg.receivedAt)) {
        state.unreadIds[msg.id] = now
      }
    }
  }

  state.readIds = trimIdMap(state.readIds)
  state.unreadIds = trimIdMap(state.unreadIds)
  if (state.postWatermarkReadIds) {
    const trimmedPost = trimIdMap(state.postWatermarkReadIds)
    if (Object.keys(trimmedPost).length > 0) {
      state.postWatermarkReadIds = trimmedPost
    } else {
      delete state.postWatermarkReadIds
    }
  }

  if (affected > 0) persistAndNotify(store)
  return affected
}

export function markGraphFolderAllRead(
  accountId: string,
  folder: string,
  options?: {
    messageIds?: readonly string[]
    serverUnread?: number | null
    latestReceivedAt?: string | null
  },
): void {
  const store = loadStore()
  const state = ensureFolderState(store, accountId, folder)
  const now = Date.now()
  const latestMs = parseTimestampMs(options?.latestReceivedAt)
  const atMs = latestMs !== null ? Math.max(now, latestMs) : now
  const serverUnread = Math.max(0, options?.serverUnread ?? 0)

  state.allReadWatermark = { atMs, serverUnread }
  state.unreadIds = {}
  delete state.postWatermarkReadIds

  if (options?.messageIds?.length) {
    for (const id of options.messageIds) {
      if (id) state.readIds[id] = now
    }
    state.readIds = trimIdMap(state.readIds)
  }

  persistAndNotify(store)
}

export function effectiveGraphUnreadCount(
  accountId: string,
  folder: string,
  serverUnread: number | null | undefined,
  serverTotal?: number | null,
): number | null | undefined {
  if (serverUnread === null || serverUnread === undefined) return serverUnread
  const state = getFolderState(loadStore(), accountId, folder)
  if (!state) return serverUnread

  let result: number
  if (state.allReadWatermark) {
    const newSinceMark = Math.max(0, serverUnread - state.allReadWatermark.serverUnread)
    const postRead = Object.keys(state.postWatermarkReadIds ?? {}).length
    const localUnread = Object.keys(state.unreadIds).length
    result = Math.max(0, newSinceMark - postRead) + localUnread
  } else {
    const localRead = Object.keys(state.readIds).length
    const localUnread = Object.keys(state.unreadIds).length
    result = Math.max(0, serverUnread - localRead + localUnread)
  }

  if (typeof serverTotal === 'number' && Number.isFinite(serverTotal)) {
    return Math.min(Math.max(0, serverTotal), result)
  }
  return result
}

export function applyGraphReadToThread(thread: MailThreadSummary): MailThreadSummary {
  const state = getFolderState(loadStore(), thread.accountId, thread.folder)
  if (!state) return thread

  const ids = thread.messageIds.length > 0 ? thread.messageIds : [thread.id]
  let localUnreadCount = 0
  let localReadCount = 0
  for (const id of ids) {
    if (id in state.unreadIds) {
      localUnreadCount += 1
    } else if (
      id in state.readIds ||
      (state.postWatermarkReadIds && id in state.postWatermarkReadIds)
    ) {
      localReadCount += 1
    }
  }

  let nextUnread = thread.unreadCount
  if (localUnreadCount > 0) {
    nextUnread = Math.max(thread.unreadCount, localUnreadCount)
  } else if (
    localReadCount >= ids.length ||
    isCoveredByWatermark(state, thread.latestReceivedAt)
  ) {
    nextUnread = 0
  } else if (localReadCount > 0) {
    nextUnread = Math.max(0, thread.unreadCount - localReadCount)
  }

  if (nextUnread === thread.unreadCount) return thread
  return { ...thread, unreadCount: nextUnread }
}

export function applyGraphReadToDetail(detail: MailThreadDetail): MailThreadDetail {
  const state = getFolderState(loadStore(), detail.accountId, detail.folder)
  if (!state) return detail

  let changed = false
  const messages = detail.messages.map((msg) => {
    const isRead = isGraphMessageRead(detail.accountId, detail.folder, msg)
    if (isRead === msg.isRead) return msg
    changed = true
    return { ...msg, isRead }
  })
  return changed ? { ...detail, messages } : detail
}
