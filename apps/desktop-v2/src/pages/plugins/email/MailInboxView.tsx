import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Input,
  Select,
  Textarea,
  Tooltip,
} from '@proxyshard/shardx-ui-kit'
import {
  ArchiveIcon,
  BackIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  FolderIcon,
  KeyIcon,
  MessageIcon,
  PinIconApp,
  ReadMailIcon,
  ReceiveMailIcon,
  RefreshIcon,
  SearchIcon,
  SortAscIcon,
  StarOutlineIcon,
  UnpinIconApp,
  UnstarIcon,
} from '../../../shared/icons'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import { openExternalUrl } from '../../../raccoon/external-url'
import { emailApi } from '../../../raccoon/plugins/email/api'
import {
  applyGraphReadToDetail,
  applyGraphReadToThread,
  effectiveGraphUnreadCount,
  getGraphReadStateVersion,
  markGraphFolderAllRead,
  setGraphMessagesRead,
  subscribeGraphReadState,
} from '../../../raccoon/plugins/email/graph-read-state'
import {
  STATUS_LABELS,
  TRANSPORT_LABELS,
  TRANSPORT_SHORT_LABELS,
  formatFileSize,
  formatMailTime,
  formatRelativeMailTime,
  type MailFolderInfo,
  type MailMessageDetail,
  type MailThreadDetail,
  type MailThreadSummary,
  type MailboxView,
} from '../../../raccoon/plugins/email/model'
import { MailHtmlFrame } from './MailHtmlFrame'
import {
  EMAIL_FILTER_CHIP_ACTIVE,
  EMAIL_FILTER_CHIP_INACTIVE_SURFACE,
  EMAIL_FILTER_CHIP_INACTIVE_WEAK,
  EMAIL_INPUT_ON_SURFACE,
  EMAIL_INPUT_ON_WEAK,
  EMAIL_SELECT_ON_SURFACE,
  EMAIL_SELECT_ON_WEAK,
} from './field-styles'

type MailboxStatusFilter = 'all' | 'unread' | 'active' | 'issue' | 'pinned'
type MailboxSort = 'unread' | 'recent' | 'email'
type ListFilter = 'all' | 'unread' | 'otp' | 'attachment' | 'starred'
type ReplyMode = 'reply' | 'replyAll' | 'forward' | null

const LABEL_PALETTE = [
  'var(--label-blue)',
  'var(--label-orange)',
  'var(--label-green)',
  'var(--label-violet)',
  'var(--label-sky)',
  'var(--label-magenta)',
] as const

function accountAccent(mailbox: MailboxView): string {
  let hash = 0
  for (let i = 0; i < mailbox.id.length; i += 1) {
    hash = (hash * 31 + mailbox.id.charCodeAt(i)) | 0
  }
  return LABEL_PALETTE[Math.abs(hash) % LABEL_PALETTE.length]!
}

function accountInitial(mailbox: MailboxView): string {
  if (mailbox.provider === 'gmail') return 'G'
  if (mailbox.provider === 'microsoft') return 'O'
  return (mailbox.email[0] ?? 'M').toUpperCase()
}

function mailboxUnreadTotal(mailbox: MailboxView): { inbox: number; spam: number; total: number } {
  const isGraph = mailbox.transport === 'graph'
  const rawInbox = mailbox.reception.inbox?.unread ?? 0
  const rawSpam = mailbox.reception.junkemail?.unread ?? 0
  const inbox = isGraph
    ? (effectiveGraphUnreadCount(mailbox.id, 'inbox', rawInbox, mailbox.reception.inbox?.total) ??
      rawInbox)
    : rawInbox
  const spam = isGraph
    ? (effectiveGraphUnreadCount(
        mailbox.id,
        'junkemail',
        rawSpam,
        mailbox.reception.junkemail?.total,
      ) ?? rawSpam)
    : rawSpam
  return { inbox, spam, total: inbox + spam }
}

const SYSTEM_FOLDERS: readonly { id: string; label: string }[] = [
  { id: 'inbox', label: '收件箱' },
  { id: 'junkemail', label: '垃圾邮件' },
  { id: 'starred', label: '已加星标' },
  { id: 'sent', label: '已发送' },
  { id: 'drafts', label: '草稿箱' },
  { id: 'archive', label: '归档' },
  { id: 'trash', label: '回收站' },
]

const FOLDER_LABEL_MAP: Record<string, string> = {
  inbox: '收件箱',
  junkemail: '垃圾邮件',
  spam: '垃圾邮件',
  starred: '已加星标',
  sent: '已发送',
  drafts: '草稿箱',
  archive: '归档',
  trash: '回收站',
}

function triggerBlobDownload(filename: string, contentType: string, base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  const blob = new Blob([bytes], { type: contentType || 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename || 'attachment'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function MailInboxView({
  mailboxes,
  supportsV2,
  focusMailboxId,
  onClearFocus,
  onRefreshMailboxes,
  onOpenManageForMailbox,
  onOpenCompose,
  onAuthorize,
}: {
  mailboxes: readonly MailboxView[]
  supportsV2: boolean
  focusMailboxId: string | null
  onClearFocus: () => void
  onRefreshMailboxes: () => void
  onOpenManageForMailbox: (email: string) => void
  onOpenCompose: (accountId?: string, initialTo?: string) => void
  onAuthorize: (mailbox: MailboxView) => void
}) {
  // Column 1: 2-level drill-down state
  const [leftLevel, setLeftLevel] = useState<'mailboxes' | 'folders'>('mailboxes')
  const [activeAccountId, setActiveAccountId] = useState<string>('all')
  const [activeFolder, setActiveFolder] = useState<string>('inbox')

  // Level 1 filters (preserved across drill-down & back)
  const [mbSearch, setMbSearch] = useState('')
  const [mbGroup, setMbGroup] = useState('all')
  const [mbProtocol, setMbProtocol] = useState('all')
  const [mbStatus, setMbStatus] = useState<MailboxStatusFilter>('all')
  const [mbSort, setMbSort] = useState<MailboxSort>('unread')

  // Level 2 fetched folders
  const [folders, setFolders] = useState<MailFolderInfo[]>([])
  const [foldersBusy, setFoldersBusy] = useState(false)

  // Column 2: threads list state
  const [threads, setThreads] = useState<MailThreadSummary[]>([])
  const [threadsTotal, setThreadsTotal] = useState(0)
  const [threadsUnread, setThreadsUnread] = useState(0)
  const [threadsBusy, setThreadsBusy] = useState(false)
  const [threadsError, setThreadsError] = useState<string | null>(null)
  const [syncedAt, setSyncedAt] = useState<string | null>(null)
  const [threadSearch, setThreadSearch] = useState('')
  const [listFilter, setListFilter] = useState<ListFilter>('all')
  const [listSort, setListSort] = useState<'newest' | 'oldest'>('newest')
  const [selectedThreadKey, setSelectedThreadKey] = useState<string | null>(null)
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set())

  // Column 3: reader state
  const [detail, setDetail] = useState<MailThreadDetail | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [plainText, setPlainText] = useState(false)
  const [paperMode, setPaperMode] = useState(false)
  const [showRemoteImages, setShowRemoteImages] = useState(false)
  const [blockedImages, setBlockedImages] = useState(0)
  const [hoveredLink, setHoveredLink] = useState<string | null>(null)
  const [replyMode, setReplyMode] = useState<ReplyMode>(null)
  const [replyText, setReplyText] = useState('')
  const [sendingReply, setSendingReply] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [markingAllRead, setMarkingAllRead] = useState(false)

  const graphReadVersion = useSyncExternalStore(
    subscribeGraphReadState,
    getGraphReadStateVersion,
  )

  const threadKey = (t: MailThreadSummary) => `${t.accountId}::${t.folder}::${t.id}`
  const threadGeneration = useRef(0)
  const detailGeneration = useRef(0)

  const mailboxById = useMemo(
    () => new Map(mailboxes.map((m) => [m.id, m])),
    [mailboxes],
  )

  const groups = useMemo(() => {
    const set = new Set<string>()
    for (const m of mailboxes) if (m.group) set.add(m.group)
    return [...set].sort()
  }, [mailboxes])

  const filteredMailboxes = useMemo(() => {
    const q = mbSearch.trim().toLowerCase()
    const list = mailboxes.filter((m) => {
      if (mbGroup !== 'all' && m.group !== mbGroup) return false
      if (mbProtocol !== 'all' && m.transport !== mbProtocol) return false
      const u = mailboxUnreadTotal(m)
      if (mbStatus === 'unread' && u.total === 0) return false
      if (mbStatus === 'active' && m.status !== 'active') return false
      if (
        mbStatus === 'issue' &&
        m.status !== 'reauth-required' &&
        m.status !== 'error'
      )
        return false
      if (mbStatus === 'pinned' && !m.pinned) return false
      if (
        q &&
        !`${m.email} ${m.group} ${m.note} ${TRANSPORT_LABELS[m.transport]}`
          .toLowerCase()
          .includes(q)
      )
        return false
      return true
    })
    list.sort((a, b) => {
      if (mbSort === 'email') return a.email.localeCompare(b.email)
      if (mbSort === 'recent') {
        const ta = a.reception.lastCheckedAt ? Date.parse(a.reception.lastCheckedAt) : 0
        const tb = b.reception.lastCheckedAt ? Date.parse(b.reception.lastCheckedAt) : 0
        return tb - ta
      }
      const ua = mailboxUnreadTotal(a).total
      const ub = mailboxUnreadTotal(b).total
      if (ub !== ua) return ub - ua
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return a.email.localeCompare(b.email)
    })
    return list
    // eslint-disable-next-line react-hooks/exhaustive-deps -- graphReadVersion triggers local Graph unread recalculation
  }, [graphReadVersion, mailboxes, mbGroup, mbProtocol, mbSearch, mbSort, mbStatus])

  const hasMbFilters =
    Boolean(mbSearch.trim()) ||
    mbGroup !== 'all' ||
    mbProtocol !== 'all' ||
    mbStatus !== 'all'

  const activeMailbox =
    activeAccountId !== 'all' ? (mailboxById.get(activeAccountId) ?? null) : null

  const unifiedUnread = useMemo(
    () =>
      filteredMailboxes.reduce((sum, m) => sum + mailboxUnreadTotal(m).total, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- graphReadVersion triggers local Graph unread recalculation
    [filteredMailboxes, graphReadVersion],
  )

  const drillIntoMailbox = useCallback((id: string, folder = 'inbox') => {
    setActiveAccountId(id)
    setActiveFolder(folder)
    setLeftLevel('folders')
    setCheckedKeys(new Set())
    setReplyMode(null)
    setMoveOpen(false)
  }, [])

  // Handle jump from Mode B ("进入收件箱")
  useEffect(() => {
    if (!focusMailboxId) return
    if (mailboxById.has(focusMailboxId)) {
      drillIntoMailbox(focusMailboxId, 'inbox')
    }
    onClearFocus()
  }, [drillIntoMailbox, focusMailboxId, mailboxById, onClearFocus])

  // Load folders for Level 2
  useEffect(() => {
    if (leftLevel !== 'folders' || !activeMailbox || !activeMailbox.enabled) {
      setFolders([])
      return
    }
    let cancelled = false
    setFoldersBusy(true)
    if (supportsV2) {
      void emailApi
        .listFolders(activeMailbox.id, activeMailbox.email)
        .then((items) => {
          if (!cancelled) setFolders(items)
        })
        .catch(() => {
          if (!cancelled) setFolders([])
        })
        .finally(() => {
          if (!cancelled) setFoldersBusy(false)
        })
    } else {
      setFolders([
        {
          id: 'inbox',
          name: '收件箱',
          kind: 'inbox',
          total: activeMailbox.reception.inbox?.total ?? 0,
          unread: activeMailbox.reception.inbox?.unread ?? 0,
        },
        {
          id: 'junkemail',
          name: '垃圾邮件',
          kind: 'junkemail',
          total: activeMailbox.reception.junkemail?.total ?? 0,
          unread: activeMailbox.reception.junkemail?.unread ?? 0,
        },
      ])
      setFoldersBusy(false)
    }
    return () => {
      cancelled = true
    }
  }, [activeMailbox, leftLevel, supportsV2])

  const loadThreads = useCallback(
    async (refresh = false) => {
      const reqId = ++threadGeneration.current
      const targets =
        activeAccountId !== 'all'
          ? [activeAccountId]
          : filteredMailboxes.filter((m) => m.enabled).slice(0, 20).map((m) => m.id)

      if (!targets.length) {
        setThreads([])
        setThreadsTotal(0)
        setThreadsUnread(0)
        setThreadsError(null)
        return
      }

      setThreadsBusy(true)
      setThreadsError(null)
      const includesGraph = targets.some(
        (id) => mailboxById.get(id)?.transport === 'graph',
      )
      const requestReadState =
        listFilter === 'unread' && !includesGraph ? 'unread' : 'all'
      try {
        if (supportsV2) {
          const result = await emailApi.listThreads({
            accountIds: targets,
            folder: activeFolder,
            readState: requestReadState,
            hasOtp: listFilter === 'otp' ? true : undefined,
            hasAttachments: listFilter === 'attachment' ? true : undefined,
            starredOnly: listFilter === 'starred' ? true : undefined,
            query: threadSearch.trim(),
            sort: listSort,
            refresh,
            limit: 60,
            offset: 0,
          })
          if (reqId !== threadGeneration.current) return
          setThreads(result.items)
          setThreadsTotal(result.total)
          setThreadsUnread(result.unread)
          setSyncedAt(result.syncedAt)
        } else {
          // Graceful fallback when running against legacy 1.3.x plugin
          const targetId = targets[0]!
          const targetMailbox = mailboxById.get(targetId)
          if (!targetMailbox) return
          const folder = activeFolder === 'junkemail' ? 'junkemail' : 'inbox'
          const page = await emailApi.listMessages({
            accountId: targetId,
            expectedEmail: targetMailbox.email,
            folder,
            readState: requestReadState,
          })
          if (reqId !== threadGeneration.current) return
          const mapped: MailThreadSummary[] = page.items.map((item) => ({
            id: item.id,
            accountId: targetId,
            folder,
            subject: item.subject || '（无主题）',
            snippet: item.preview,
            participants: [item.from],
            latestReceivedAt: item.receivedAt,
            messageCount: 1,
            unreadCount: item.isRead ? 0 : 1,
            isStarred: Boolean(item.isStarred),
            hasAttachments: item.hasAttachments,
            otpCode: item.otpCode ?? null,
            messageIds: [item.id],
            labels: [folder],
          }))
          setThreads(mapped)
          setThreadsTotal(page.total)
          setThreadsUnread(page.unread)
          setSyncedAt(new Date().toISOString())
        }
      } catch (cause) {
        if (reqId === threadGeneration.current) {
          setThreadsError(cause instanceof Error ? cause.message : '邮件列表加载失败')
        }
      } finally {
        if (reqId === threadGeneration.current) setThreadsBusy(false)
      }
    },
    [
      activeAccountId,
      activeFolder,
      filteredMailboxes,
      listFilter,
      listSort,
      mailboxById,
      supportsV2,
      threadSearch,
    ],
  )

  useEffect(() => {
    void loadThreads(false)
  }, [loadThreads])

  const displayThreads = useMemo(() => {
    const mapped = threads.map((thread) => {
      const mailbox = mailboxById.get(thread.accountId)
      return mailbox?.transport === 'graph' ? applyGraphReadToThread(thread) : thread
    })
    return listFilter === 'unread' ? mapped.filter((t) => t.unreadCount > 0) : mapped
    // eslint-disable-next-line react-hooks/exhaustive-deps -- graphReadVersion triggers local Graph unread recalculation
  }, [graphReadVersion, listFilter, mailboxById, threads])

  const selectedThread = useMemo(
    () => displayThreads.find((t) => threadKey(t) === selectedThreadKey) ?? null,
    [displayThreads, selectedThreadKey],
  )

  const openThread = useCallback(
    async (thread: MailThreadSummary) => {
      const key = threadKey(thread)
      setSelectedThreadKey(key)
      setReplyMode(null)
      setReplyText('')
      setMoveOpen(false)
      setShowRemoteImages(false)
      setBlockedImages(0)
      setHoveredLink(null)
      const mailbox = mailboxById.get(thread.accountId)
      if (!mailbox) return
      const isGraph = mailbox.transport === 'graph'
      const effectiveThread = isGraph ? applyGraphReadToThread(thread) : thread

      const reqId = ++detailGeneration.current
      setDetailBusy(true)
      setDetailError(null)
      try {
        let nextDetail: MailThreadDetail
        if (supportsV2) {
          nextDetail = await emailApi.getThread({
            accountId: mailbox.id,
            expectedEmail: mailbox.email,
            folder: thread.folder,
            threadId: thread.id,
          })
        } else {
          const msg = await emailApi.getMessage({
            accountId: mailbox.id,
            expectedEmail: mailbox.email,
            folder: thread.folder,
            messageId: thread.messageIds[0] ?? thread.id,
          })
          nextDetail = {
            id: thread.id,
            accountId: mailbox.id,
            folder: thread.folder,
            subject: msg.subject || '（无主题）',
            labels: [thread.folder],
            messages: [msg],
          }
        }
        if (reqId !== detailGeneration.current) return
        setDetail(nextDetail)
        const latest = nextDetail.messages[nextDetail.messages.length - 1]
        setExpandedIds(latest ? new Set([latest.id]) : new Set())

        // Mark unread messages as read: Graph uses local read state; others write server
        if (effectiveThread.unreadCount > 0) {
          if (isGraph) {
            setGraphMessagesRead(
              mailbox.id,
              thread.folder,
              nextDetail.messages.map((m) => ({
                id: m.id,
                serverIsRead: m.isRead,
                receivedAt: m.receivedAt,
              })),
              true,
            )
          } else if (mailbox.capabilities.canModifyFlags) {
            const unreadIds = nextDetail.messages
              .filter((m) => !m.isRead)
              .map((m) => m.id)
            if (unreadIds.length) {
              void emailApi
                .setMessagesRead({
                  accountId: mailbox.id,
                  expectedEmail: mailbox.email,
                  folder: thread.folder,
                  messageIds: unreadIds,
                  isRead: true,
                })
                .then((res) => {
                  if (res.updatedIds.length) {
                    setThreads((curr) =>
                      curr.map((item) =>
                        threadKey(item) === key ? { ...item, unreadCount: 0 } : item,
                      ),
                    )
                    onRefreshMailboxes()
                  }
                })
                .catch(() => {})
            }
          }
        }
      } catch (cause) {
        if (reqId === detailGeneration.current) {
          setDetailError(cause instanceof Error ? cause.message : '邮件正文加载失败')
        }
      } finally {
        if (reqId === detailGeneration.current) setDetailBusy(false)
      }
    },
    [mailboxById, onRefreshMailboxes, supportsV2],
  )

  async function runThreadAction(
    targets: MailThreadSummary[],
    action: 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'delete' | 'move',
    targetFolder?: string,
  ) {
    if (!targets.length) return
    let ok = 0
    let graphOk = 0
    let remoteOk = 0
    for (const thread of targets) {
      const mailbox = mailboxById.get(thread.accountId)
      if (!mailbox) continue
      const messageIds = thread.messageIds.slice(0, 20)
      if (!messageIds.length) continue
      try {
        if (action === 'read' || action === 'unread') {
          if (mailbox.transport === 'graph') {
            setGraphMessagesRead(
              mailbox.id,
              thread.folder,
              messageIds.map((id) => ({ id, receivedAt: thread.latestReceivedAt })),
              action === 'read',
            )
            graphOk += 1
            ok += 1
            continue
          }
          await emailApi.setMessagesRead({
            accountId: mailbox.id,
            expectedEmail: mailbox.email,
            folder: thread.folder,
            messageIds,
            isRead: action === 'read',
          })
          setThreads((curr) =>
            curr.map((item) =>
              threadKey(item) === threadKey(thread)
                ? { ...item, unreadCount: action === 'read' ? 0 : item.messageCount }
                : item,
            ),
          )
          remoteOk += 1
        } else if (action === 'star' || action === 'unstar') {
          await emailApi.setMessagesStarred({
            accountId: mailbox.id,
            expectedEmail: mailbox.email,
            folder: thread.folder,
            messageIds,
            isStarred: action === 'star',
          })
          setThreads((curr) =>
            curr.map((item) =>
              threadKey(item) === threadKey(thread)
                ? { ...item, isStarred: action === 'star' }
                : item,
            ),
          )
        } else if (action === 'archive' || action === 'move') {
          const dest = action === 'archive' ? 'archive' : (targetFolder ?? 'inbox')
          await emailApi.moveMessages({
            accountId: mailbox.id,
            expectedEmail: mailbox.email,
            folder: thread.folder,
            targetFolder: dest,
            messageIds,
          })
          const removeKey = threadKey(thread)
          setThreads((curr) => curr.filter((item) => threadKey(item) !== removeKey))
          if (selectedThreadKey === removeKey) setDetail(null)
        } else if (action === 'delete') {
          await emailApi.deleteMessages({
            accountId: mailbox.id,
            expectedEmail: mailbox.email,
            folder: thread.folder,
            messageIds,
            permanent: thread.folder === 'trash',
          })
          const removeKey = threadKey(thread)
          setThreads((curr) => curr.filter((item) => threadKey(item) !== removeKey))
          if (selectedThreadKey === removeKey) setDetail(null)
        }
        ok += 1
      } catch (cause) {
        toast.err(cause instanceof Error ? cause.message : '操作失败')
      }
    }
    setCheckedKeys(new Set())
    if (remoteOk > 0) onRefreshMailboxes()
    if (ok > 0) {
      const localSuffix =
        (action === 'read' || action === 'unread') && graphOk > 0 && remoteOk === 0
          ? '（本机）'
          : ''
      const labelMap = {
        read: `已标为已读${localSuffix}`,
        unread: `已标为未读${localSuffix}`,
        star: '已加星标',
        unstar: '已取消星标',
        archive: '已归档',
        delete: '已删除',
        move: '已移动',
      }
      toast.ok(labelMap[action])
    }
  }

  async function handleMarkListAllRead() {
    if (markingAllRead) return
    setMarkingAllRead(true)
    let graphCount = 0
    let remoteCount = 0
    let remoteFailed = 0
    const updatedKeys = new Set<string>()
    const errors: string[] = []

    try {
      if (activeMailbox) {
        if (activeMailbox.transport === 'graph') {
          const info = folderCountById.get(activeFolder)
          const rawServerUnread =
            activeFolder === 'inbox'
              ? (info?.unread ?? activeMailbox.reception.inbox?.unread ?? threadsUnread)
              : activeFolder === 'junkemail'
                ? (info?.unread ?? activeMailbox.reception.junkemail?.unread ?? threadsUnread)
                : (info?.unread ?? threadsUnread)
          const messageIds = threads.flatMap((t) => t.messageIds)
          const latestReceivedAt = threads.reduce<string | null>((best, t) => {
            if (!t.latestReceivedAt) return best
            if (!best) return t.latestReceivedAt
            return Date.parse(t.latestReceivedAt) > Date.parse(best)
              ? t.latestReceivedAt
              : best
          }, null)
          markGraphFolderAllRead(activeMailbox.id, activeFolder, {
            messageIds,
            serverUnread: rawServerUnread,
            latestReceivedAt,
          })
          graphCount += 1
        } else {
          const ids = new Set<string>()
          for (const thread of displayThreads) {
            if (thread.unreadCount > 0) {
              for (const id of thread.messageIds) ids.add(id)
              updatedKeys.add(threadKey(thread))
            }
          }
          if (
            (activeFolder === 'inbox' || activeFolder === 'junkemail') &&
            !threadSearch.trim() &&
            (listFilter === 'all' || listFilter === 'unread')
          ) {
            const cursors = new Set<string>()
            let cursor: string | undefined
            for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
              const page = await emailApi.listMessages({
                accountId: activeMailbox.id,
                expectedEmail: activeMailbox.email,
                folder: activeFolder,
                readState: 'unread',
                ...(cursor ? { cursor } : {}),
              })
              for (const msg of page.items) {
                if (!msg.isRead) ids.add(msg.id)
              }
              cursor = page.nextCursor ?? undefined
              if (!cursor || cursors.has(cursor)) break
              cursors.add(cursor)
            }
          }
          const idList = [...ids]
          for (let start = 0; start < idList.length; start += 20) {
            const batch = await emailApi.setMessagesRead({
              accountId: activeMailbox.id,
              expectedEmail: activeMailbox.email,
              folder: activeFolder,
              messageIds: idList.slice(start, start + 20),
              isRead: true,
            })
            remoteCount += batch.updatedIds.length
            remoteFailed += batch.failures.length
          }
        }
      } else {
        // Unified inbox mode
        const grouped = new Map<
          string,
          { accountId: string; folder: string; threads: MailThreadSummary[] }
        >()
        for (const thread of displayThreads) {
          if (thread.unreadCount <= 0) continue
          const gKey = `${thread.accountId}::${thread.folder}`
          const entry = grouped.get(gKey) ?? {
            accountId: thread.accountId,
            folder: thread.folder,
            threads: [],
          }
          entry.threads.push(thread)
          grouped.set(gKey, entry)
        }

        const handledGraphAccounts = new Set<string>()
        for (const entry of grouped.values()) {
          const mailbox = mailboxById.get(entry.accountId)
          if (!mailbox) continue
          if (mailbox.transport === 'graph') {
            handledGraphAccounts.add(mailbox.id)
            const rawServerUnread =
              entry.folder === 'inbox'
                ? (mailbox.reception.inbox?.unread ?? 0)
                : entry.folder === 'junkemail'
                  ? (mailbox.reception.junkemail?.unread ?? 0)
                  : entry.threads.reduce((sum, t) => sum + t.unreadCount, 0)
            const messageIds = entry.threads.flatMap((t) => t.messageIds)
            const latestReceivedAt = entry.threads.reduce<string | null>((best, t) => {
              if (!t.latestReceivedAt) return best
              if (!best) return t.latestReceivedAt
              return Date.parse(t.latestReceivedAt) > Date.parse(best)
                ? t.latestReceivedAt
                : best
            }, null)
            markGraphFolderAllRead(mailbox.id, entry.folder, {
              messageIds,
              serverUnread: rawServerUnread,
              latestReceivedAt,
            })
            graphCount += 1
          } else {
            const ids = [...new Set(entry.threads.flatMap((t) => t.messageIds))]
            try {
              for (let start = 0; start < ids.length; start += 20) {
                const batch = await emailApi.setMessagesRead({
                  accountId: mailbox.id,
                  expectedEmail: mailbox.email,
                  folder: entry.folder,
                  messageIds: ids.slice(start, start + 20),
                  isRead: true,
                })
                remoteCount += batch.updatedIds.length
                remoteFailed += batch.failures.length
              }
              for (const t of entry.threads) updatedKeys.add(threadKey(t))
            } catch (cause) {
              errors.push(
                `${mailbox.email}: ${cause instanceof Error ? cause.message : '操作失败'}`,
              )
            }
          }
        }

        if (activeFolder === 'inbox' || activeFolder === 'junkemail') {
          for (const mailbox of filteredMailboxes) {
            if (!mailbox.enabled || mailbox.transport !== 'graph') continue
            if (handledGraphAccounts.has(mailbox.id)) continue
            const raw = mailbox.reception[activeFolder]?.unread ?? 0
            const eff =
              effectiveGraphUnreadCount(
                mailbox.id,
                activeFolder,
                raw,
                mailbox.reception[activeFolder]?.total,
              ) ?? raw
            if (eff > 0) {
              markGraphFolderAllRead(mailbox.id, activeFolder, {
                serverUnread: raw,
                latestReceivedAt: mailbox.reception.lastCheckedAt,
              })
              graphCount += 1
            }
          }
        }
      }

      if (updatedKeys.size > 0) {
        setThreads((curr) =>
          curr.map((item) =>
            updatedKeys.has(threadKey(item)) ? { ...item, unreadCount: 0 } : item,
          ),
        )
      }
      if (remoteCount > 0) {
        onRefreshMailboxes()
      }
      if (remoteFailed > 0 || errors.length > 0) {
        toast.warn({
          title: '部分邮件未标为已读',
          detail: [
            ...(remoteFailed > 0 ? [`${remoteFailed} 封失败`] : []),
            ...errors,
          ].join('；'),
        })
      } else if (graphCount > 0 && remoteCount === 0) {
        toast.ok('已将当前列表全部标为已读（本机）')
      } else {
        toast.ok('已将当前列表全部标为已读')
      }
    } catch (cause) {
      toast.err(cause instanceof Error ? cause.message : '全部已读操作失败')
    } finally {
      setMarkingAllRead(false)
    }
  }

  async function handleDownloadAttachment(
    mailbox: MailboxView,
    folder: string,
    messageId: string,
    attachmentId: string,
    fallbackName: string,
  ) {
    try {
      const payload = await emailApi.downloadAttachment({
        accountId: mailbox.id,
        expectedEmail: mailbox.email,
        folder,
        messageId,
        attachmentId,
      })
      triggerBlobDownload(
        payload.filename || fallbackName,
        payload.contentType,
        payload.contentBase64,
      )
      toast.ok(`已下载 ${payload.filename || fallbackName}`)
    } catch (cause) {
      toast.err(cause instanceof Error ? cause.message : '附件下载失败')
    }
  }

  async function handleSendReply() {
    if (!detail || !selectedThread || !replyText.trim()) return
    const mailbox = mailboxById.get(detail.accountId)
    const lastMsg = detail.messages[detail.messages.length - 1]
    if (!mailbox || !lastMsg) return

    setSendingReply(true)
    try {
      const to =
        replyMode === 'forward'
          ? []
          : [lastMsg.replyTo?.[0] ?? lastMsg.from]
      if (replyMode === 'forward') {
        onOpenCompose(mailbox.id, '')
        setReplyMode(null)
        return
      }
      const cc = replyMode === 'replyAll' ? (lastMsg.cc ?? []) : []
      const subject = detail.subject.toLowerCase().startsWith('re:')
        ? detail.subject
        : `Re: ${detail.subject}`
      await emailApi.sendMessage({
        accountId: mailbox.id,
        expectedEmail: mailbox.email,
        to,
        cc,
        subject,
        text: replyText.trim(),
        ...(detail.id && !detail.id.startsWith('ref:') && !detail.id.startsWith('subj:')
          ? { threadId: detail.id }
          : {}),
        ...(lastMsg.headers?.messageId
          ? {
              inReplyTo: lastMsg.headers.messageId,
              references: [
                ...(lastMsg.headers.references ?? []),
                lastMsg.headers.messageId,
              ],
            }
          : {}),
      })
      toast.ok('回复已发送')
      setReplyText('')
      setReplyMode(null)
      void openThread(selectedThread)
    } catch (cause) {
      toast.err(cause instanceof Error ? cause.message : '回复发送失败')
    } finally {
      setSendingReply(false)
    }
  }

  async function handleTogglePin(mailbox: MailboxView) {
    try {
      await emailApi.pinMailbox(mailbox.id, !mailbox.pinned)
      toast.ok(!mailbox.pinned ? '已设为常用置顶' : '已取消置顶')
      onRefreshMailboxes()
    } catch (cause) {
      toast.err(cause instanceof Error ? cause.message : '更新置顶状态失败')
    }
  }

  const activeIdx = activeMailbox
    ? filteredMailboxes.findIndex((m) => m.id === activeMailbox.id)
    : -1
  const currentMailboxDetail = detail ? (mailboxById.get(detail.accountId) ?? null) : null
  const displayDetail = useMemo(() => {
    if (!detail) return null
    return currentMailboxDetail?.transport === 'graph'
      ? applyGraphReadToDetail(detail)
      : detail
    // eslint-disable-next-line react-hooks/exhaustive-deps -- graphReadVersion triggers local Graph unread recalculation
  }, [currentMailboxDetail?.transport, detail, graphReadVersion])
  const detailOtp =
    displayDetail?.messages.find((m) => m.otpCode)?.otpCode ??
    selectedThread?.otpCode ??
    null
  const latestMessage = displayDetail?.messages[displayDetail.messages.length - 1] ?? null
  const customFolders = folders.filter((f) => f.kind === 'custom')
  const folderCountById = new Map(folders.map((f) => [f.id, f]))

  const localUnreadInList = useMemo(
    () => displayThreads.filter((t) => t.unreadCount > 0).length,
    [displayThreads],
  )
  const activeFolderEffectiveUnread = useMemo(() => {
    if (!activeMailbox) return 0
    const info = folderCountById.get(activeFolder)
    const raw =
      activeFolder === 'inbox'
        ? (info?.unread ?? activeMailbox.reception.inbox?.unread ?? 0)
        : activeFolder === 'junkemail'
          ? (info?.unread ?? activeMailbox.reception.junkemail?.unread ?? 0)
          : (info?.unread ?? 0)
    return activeMailbox.transport === 'graph'
      ? (effectiveGraphUnreadCount(activeMailbox.id, activeFolder, raw, info?.total) ?? raw)
      : raw
    // eslint-disable-next-line react-hooks/exhaustive-deps -- graphReadVersion triggers local Graph unread recalculation
  }, [activeFolder, activeMailbox, folders, graphReadVersion])
  const displayUnreadCount =
    activeMailbox?.transport === 'graph' && listFilter === 'all' && !threadSearch.trim()
      ? Math.max(localUnreadInList, activeFolderEffectiveUnread)
      : localUnreadInList
  const canMarkAllRead =
    displayUnreadCount > 0 ||
    (activeMailbox !== null &&
      (activeFolder === 'inbox' || activeFolder === 'junkemail') &&
      !threadSearch.trim() &&
      (listFilter === 'all' || listFilter === 'unread') &&
      activeFolderEffectiveUnread > 0) ||
    (activeMailbox === null &&
      (activeFolder === 'inbox' || activeFolder === 'junkemail') &&
      filteredMailboxes.some(
        (m) =>
          m.enabled &&
          m.transport === 'graph' &&
          (effectiveGraphUnreadCount(
            m.id,
            activeFolder,
            m.reception[activeFolder]?.unread ?? 0,
            m.reception[activeFolder]?.total,
          ) ??
            0) > 0,
      ))

  const checkedThreads = displayThreads.filter((t) => checkedKeys.has(threadKey(t)))

  const renderMessageBody = (msg: MailMessageDetail, mailbox: MailboxView) => {
    const attachments = msg.attachments ?? []
    return (
      <div className="min-w-0 px-3.5 py-3">
        {blockedImages > 0 && !plainText && (
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-1.5 text-micro text-text-sub-600">
            <span>
              {showRemoteImages
                ? '已加载远程图片（仅本次会话生效）'
                : `已默认拦截 ${blockedImages} 张远程图片以保护隐私`}
            </span>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="primary"
              onClick={() => setShowRemoteImages((v) => !v)}
            >
              {showRemoteImages ? '隐藏远程图片' : '加载远程图片'}
            </Button>
          </div>
        )}
        <MailHtmlFrame
          html={msg.html}
          body={msg.body}
          plainText={plainText}
          paperMode={paperMode}
          showRemoteImages={showRemoteImages}
          inlineImages={msg.inlineImages}
          onBlockedImagesChange={setBlockedImages}
          onOpenLink={(url) => {
            void openExternalUrl(url).then(
              () => toast.ok('已在系统浏览器打开链接'),
              () => toast.err('未能打开外部链接'),
            )
          }}
          onMailto={(addr) => onOpenCompose(mailbox.id, addr)}
          onHoverLink={setHoveredLink}
        />
        {msg.truncated && (
          <p className="mb-0 mt-2 text-micro text-text-soft-400">正文过长，已安全截断。</p>
        )}
        {attachments.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {attachments.map((att) => (
              <Button
                key={att.id}
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                className="h-auto w-full min-w-0 justify-start gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2 text-left"
                onClick={() =>
                  void handleDownloadAttachment(
                    mailbox,
                    detail?.folder ?? 'inbox',
                    msg.id,
                    att.id,
                    att.filename,
                  )
                }
              >
                <DownloadIcon className="size-3.5 shrink-0 text-text-sub-600" />
                <span className="min-w-0 flex-1 truncate text-secondary text-text-strong-950">
                  {att.filename}
                </span>
                <span className="shrink-0 text-micro tabular-nums text-text-soft-400">
                  {formatFileSize(att.size)}
                </span>
              </Button>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-white-0">
      {/* Column 1: Wide 2-Level Drill-Down Pane */}
      <aside className="flex w-[276px] shrink-0 flex-col overflow-hidden border-r border-stroke-soft-200 bg-bg-weak-50">
        {leftLevel === 'mailboxes' || !activeMailbox ? (
          <>
            <div className="flex shrink-0 flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  setActiveAccountId('all')
                  setActiveFolder('inbox')
                  setCheckedKeys(new Set())
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setActiveAccountId('all')
                    setActiveFolder('inbox')
                    setCheckedKeys(new Set())
                  }
                }}
                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-control border px-2.5 py-2 text-left transition-hover focus-ring ${
                  activeAccountId === 'all'
                    ? 'border-primary-base bg-bg-active text-text-strong-950'
                    : 'border-stroke-soft-200 bg-bg-white-0 text-text-strong-950 hover:bg-bg-hover'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-[28px] shrink-0 items-center justify-center rounded-full bg-primary-base text-micro font-medium text-static-white">
                    全
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-ui font-medium">全部邮箱 / 统一收件箱</div>
                    <div className="truncate text-micro text-text-soft-400">
                      {hasMbFilters
                        ? `当前筛选 / ${filteredMailboxes.length} 个邮箱`
                        : `共 ${filteredMailboxes.length} 个邮箱`}
                    </div>
                  </div>
                </div>
                {unifiedUnread > 0 && (
                  <Badge size="small" color="primary">
                    {unifiedUnread}
                  </Badge>
                )}
              </div>

              <Input
                className={EMAIL_INPUT_ON_WEAK}
                inputSize="xsmall"
                aria-label="搜索邮箱"
                leftIcon={<SearchIcon className="size-3.5" />}
                value={mbSearch}
                onChange={(event) => setMbSearch(event.target.value)}
                placeholder="搜索邮箱、分组或备注…"
              />

              <div className="grid grid-cols-2 gap-1.5">
                <Select
                  className={EMAIL_SELECT_ON_WEAK}
                  size="xsmall"
                  aria-label="分组筛选"
                  value={mbGroup}
                  onChange={setMbGroup}
                  options={[
                    { value: 'all', label: '全部分组' },
                    ...groups.map((g) => ({ value: g, label: g })),
                  ]}
                />
                <Select
                  className={EMAIL_SELECT_ON_WEAK}
                  size="xsmall"
                  aria-label="协议筛选"
                  value={mbProtocol}
                  onChange={setMbProtocol}
                  options={[
                    { value: 'all', label: '全部协议' },
                    { value: 'gmail_api', label: 'Gmail API' },
                    { value: 'graph', label: 'Outlook Graph' },
                    { value: 'imap', label: 'Outlook IMAP' },
                    { value: 'imap_smtp', label: '通用 IMAP' },
                  ]}
                />
              </div>

              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'unread', label: '有未读' },
                    { id: 'active', label: '正常' },
                    { id: 'issue', label: '异常' },
                    { id: 'pinned', label: '常用' },
                  ] as const
                ).map((chip) => (
                  <Button
                    key={chip.id}
                    size="3xsmall"
                    mode={mbStatus === chip.id ? 'lighter' : 'stroke'}
                    variant={mbStatus === chip.id ? 'primary' : 'neutral'}
                    className={
                      mbStatus === chip.id
                        ? EMAIL_FILTER_CHIP_ACTIVE
                        : EMAIL_FILTER_CHIP_INACTIVE_WEAK
                    }
                    onClick={() => setMbStatus(chip.id)}
                  >
                    {chip.label}
                  </Button>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 text-micro text-text-soft-400">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate tabular-nums">
                    {filteredMailboxes.length} / {mailboxes.length}
                  </span>
                  {hasMbFilters && (
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="primary"
                      className="shrink-0 px-1"
                      onClick={() => {
                        setMbSearch('')
                        setMbGroup('all')
                        setMbProtocol('all')
                        setMbStatus('all')
                      }}
                    >
                      重置
                    </Button>
                  )}
                </div>
                <Select
                  className={`w-[96px]! ${EMAIL_SELECT_ON_WEAK}`}
                  size="xsmall"
                  aria-label="邮箱排序"
                  value={mbSort}
                  onChange={(value) => setMbSort(value as MailboxSort)}
                  options={[
                    { value: 'unread', label: '未读优先' },
                    { value: 'recent', label: '最近检查' },
                    { value: 'email', label: '邮箱 A-Z' },
                  ]}
                />
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden divide-y divide-stroke-soft-200">
              {filteredMailboxes.length === 0 ? (
                <EmptyState title="没有匹配的邮箱" />
              ) : (
                filteredMailboxes.map((mailbox) => {
                  const u = mailboxUnreadTotal(mailbox)
                  const accent = accountAccent(mailbox)
                  const statusDot =
                    mailbox.status === 'active'
                      ? 'bg-success-base'
                      : mailbox.status === 'reauth-required'
                        ? 'bg-warning-base'
                        : mailbox.status === 'error'
                          ? 'bg-error-base'
                          : 'bg-text-soft-400'
                  return (
                    <div
                      key={mailbox.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => drillIntoMailbox(mailbox.id, 'inbox')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          drillIntoMailbox(mailbox.id, 'inbox')
                        }
                      }}
                      className={`flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-2.5 py-2 text-left transition-hover focus-ring hover:bg-bg-hover ${
                        activeAccountId === mailbox.id ? 'bg-bg-active' : ''
                      }`}
                    >
                      <div className="relative size-[32px] shrink-0">
                        <span
                          className="flex size-[32px] items-center justify-center rounded-full text-ui font-medium text-static-white"
                          style={{ backgroundColor: accent }}
                        >
                          {accountInitial(mailbox)}
                        </span>
                        <span
                          aria-label={STATUS_LABELS[mailbox.status]}
                          className={`absolute -bottom-0.5 -right-0.5 size-[10px] rounded-full border-2 border-bg-weak-50 ${statusDot}`}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <span
                            className={`truncate text-ui ${
                              u.total > 0
                                ? 'font-medium text-text-strong-950'
                                : 'text-text-strong-950'
                            }`}
                          >
                            {mailbox.email}
                          </span>
                          {mailbox.pinned && (
                            <PinIconApp className="size-[12px] shrink-0 text-warning-base" />
                          )}
                        </div>
                        <div className="mt-0.5 flex min-w-0 items-center gap-1 text-micro text-text-soft-400">
                          <span className="shrink-0 rounded-chip-sm border border-stroke-soft-200 bg-bg-white-0 px-1">
                            {TRANSPORT_SHORT_LABELS[mailbox.transport]}
                          </span>
                          {mailbox.group && (
                            <span className="truncate">{mailbox.group}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {u.inbox > 0 && (
                          <Badge size="small" color="primary">
                            {u.inbox}
                          </Badge>
                        )}
                        {u.spam > 0 && (
                          <Badge size="small" color="warning">
                            {`垃圾${u.spam}`}
                          </Badge>
                        )}
                        <ChevronRightIcon className="size-3.5 text-text-soft-400" />
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </>
        ) : (
          <>
            {/* Level 2: Drilled-In Selected Mailbox Folders */}
            <div className="flex h-[40px] shrink-0 items-center justify-between gap-1 border-b border-stroke-soft-200 bg-bg-white-0 px-2">
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                leftIcon={<BackIcon className="size-3.5" />}
                onClick={() => setLeftLevel('mailboxes')}
              >
                返回邮箱列表
              </Button>
              <div className="flex shrink-0 items-center gap-0.5">
                <span className="mr-1 text-micro tabular-nums text-text-soft-400">
                  {activeIdx >= 0 ? `${activeIdx + 1}/${filteredMailboxes.length}` : '—'}
                </span>
                <IconButton
                  size="3xsmall"
                  label="上一个邮箱"
                  disabled={activeIdx <= 0}
                  icon={<SortAscIcon className="size-3.5" />}
                  onClick={() => {
                    if (activeIdx > 0) {
                      drillIntoMailbox(filteredMailboxes[activeIdx - 1]!.id, 'inbox')
                    }
                  }}
                />
                <IconButton
                  size="3xsmall"
                  label="下一个邮箱"
                  disabled={activeIdx < 0 || activeIdx >= filteredMailboxes.length - 1}
                  icon={<ChevronDownIcon className="size-3.5" />}
                  onClick={() => {
                    if (activeIdx >= 0 && activeIdx < filteredMailboxes.length - 1) {
                      drillIntoMailbox(filteredMailboxes[activeIdx + 1]!.id, 'inbox')
                    }
                  }}
                />
              </div>
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
              <div className="flex min-w-0 items-start gap-2">
                <span
                  className="flex size-[32px] shrink-0 items-center justify-center rounded-full text-ui font-medium text-static-white"
                  style={{ backgroundColor: accountAccent(activeMailbox) }}
                >
                  {accountInitial(activeMailbox)}
                </span>
                <div className="min-w-0 flex-1">
                  <Tooltip warm={false} content="点击复制邮箱地址">
                    <span
                      role="button"
                      tabIndex={0}
                      data-selectable
                      onClick={() =>
                        void clip
                          .write(activeMailbox.email)
                          .then(() => toast.ok('邮箱地址已复制'))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          void clip
                            .write(activeMailbox.email)
                            .then(() => toast.ok('邮箱地址已复制'))
                        }
                      }}
                      className="block max-w-full cursor-pointer break-all text-left text-ui font-medium text-text-strong-950 hover:text-primary-text"
                    >
                      {activeMailbox.email}
                    </span>
                  </Tooltip>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <Badge size="small" color="gray">
                      {TRANSPORT_LABELS[activeMailbox.transport]}
                    </Badge>
                    {activeMailbox.group && (
                      <Badge size="small" color="gray">
                        {activeMailbox.group}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  className="flex-1"
                  size="xsmall"
                  variant="primary"
                  mode="filled"
                  leftIcon={<EditIcon className="size-3.5" />}
                  disabled={!activeMailbox.enabled || !activeMailbox.capabilities.canSend}
                  onClick={() => onOpenCompose(activeMailbox.id)}
                >
                  写邮件
                </Button>
                <IconButton
                  size="xsmall"
                  label="同步此邮箱"
                  icon={<RefreshIcon className="size-3.5" />}
                  onClick={() => void loadThreads(true)}
                />
                <IconButton
                  size="xsmall"
                  label={activeMailbox.pinned ? '取消置顶' : '设为常用置顶'}
                  icon={
                    activeMailbox.pinned ? (
                      <UnpinIconApp className="size-3.5" />
                    ) : (
                      <PinIconApp className="size-3.5" />
                    )
                  }
                  onClick={() => void handleTogglePin(activeMailbox)}
                />
              </div>

              {activeMailbox.status === 'reauth-required' && (
                <Button
                  size="3xsmall"
                  variant="neutral"
                  mode="stroke"
                  leftIcon={<KeyIcon className="size-3.5" />}
                  onClick={() => onAuthorize(activeMailbox)}
                >
                  重新授权此邮箱
                </Button>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-2">
              <div className="flex flex-col gap-0.5">
                {SYSTEM_FOLDERS.map((folder) => {
                  const info = folderCountById.get(folder.id)
                  const rawCount =
                    folder.id === 'inbox'
                      ? (info?.unread ?? activeMailbox.reception.inbox?.unread ?? 0)
                      : folder.id === 'junkemail'
                        ? (info?.unread ?? activeMailbox.reception.junkemail?.unread ?? 0)
                        : (info?.unread ?? info?.total ?? 0)
                  const isUnreadFolder =
                    folder.id === 'inbox' ||
                    folder.id === 'junkemail' ||
                    info?.unread !== undefined
                  const count =
                    activeMailbox.transport === 'graph' && isUnreadFolder
                      ? (effectiveGraphUnreadCount(
                          activeMailbox.id,
                          folder.id,
                          rawCount,
                          info?.total,
                        ) ?? rawCount)
                      : rawCount
                  const active = activeFolder === folder.id
                  return (
                    <div
                      key={folder.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setActiveFolder(folder.id)
                        setCheckedKeys(new Set())
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setActiveFolder(folder.id)
                          setCheckedKeys(new Set())
                        }
                      }}
                      className={`flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 text-ui transition-hover focus-ring ${
                        active
                          ? 'bg-bg-active font-medium text-text-strong-950'
                          : 'text-text-sub-600 hover:bg-bg-hover hover:text-text-strong-950'
                      }`}
                    >
                      <span className="truncate">{folder.label}</span>
                      {count > 0 && (
                        <Badge
                          size="small"
                          color={
                            folder.id === 'junkemail'
                              ? 'warning'
                              : folder.id === 'inbox'
                                ? 'primary'
                                : 'gray'
                          }
                        >
                          {count}
                        </Badge>
                      )}
                    </div>
                  )
                })}
              </div>

              {(customFolders.length > 0 || foldersBusy) && (
                <div className="mt-3">
                  <div className="px-2 pb-1 text-micro font-medium text-text-soft-400">
                    自定义文件夹 / 标签
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {foldersBusy && !customFolders.length ? (
                      <span className="px-2.5 py-1 text-micro text-text-soft-400">
                        加载目录…
                      </span>
                    ) : (
                      customFolders.map((folder) => {
                        const active = activeFolder === folder.id
                        const unreadBadge =
                          activeMailbox.transport === 'graph'
                            ? (effectiveGraphUnreadCount(
                                activeMailbox.id,
                                folder.id,
                                folder.unread,
                                folder.total,
                              ) ?? folder.unread)
                            : folder.unread
                        return (
                          <div
                            key={folder.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => {
                              setActiveFolder(folder.id)
                              setCheckedKeys(new Set())
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setActiveFolder(folder.id)
                                setCheckedKeys(new Set())
                              }
                            }}
                            className={`flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 text-ui transition-hover focus-ring ${
                              active
                                ? 'bg-bg-active font-medium text-text-strong-950'
                                : 'text-text-sub-600 hover:bg-bg-hover hover:text-text-strong-950'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <FolderIcon className="size-3.5 shrink-0" />
                              <span className="truncate">{folder.name}</span>
                            </span>
                            {unreadBadge > 0 && (
                              <span className="text-micro tabular-nums text-text-soft-400">
                                {unreadBadge}
                              </span>
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex h-[32px] shrink-0 items-center justify-between border-t border-stroke-soft-200 bg-bg-white-0 px-2.5 text-micro text-text-soft-400">
              <span className="truncate">
                {`检查: ${formatMailTime(activeMailbox.reception.lastCheckedAt)}`}
              </span>
              <Button
                size="3xsmall"
                mode="ghost"
                variant="primary"
                className="shrink-0"
                onClick={() => onOpenManageForMailbox(activeMailbox.email)}
              >
                管理表查看
              </Button>
            </div>
          </>
        )}
      </aside>

      {/* Column 2: High-Density Thread List */}
      <section className="flex w-[336px] shrink-0 flex-col overflow-hidden border-r border-stroke-soft-200 bg-bg-white-0">
        <div className="flex shrink-0 flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <h2 className="m-0 truncate text-panel-title text-text-strong-950">
                {FOLDER_LABEL_MAP[activeFolder] ??
                  folders.find((f) => f.id === activeFolder)?.name ??
                  activeFolder}
              </h2>
              <span className="shrink-0 text-micro tabular-nums text-text-soft-400">
                {`${displayUnreadCount} 未读`}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Tooltip
                warm={false}
                content={
                  activeMailbox?.transport === 'graph'
                    ? '将当前列表全部标为已读（本机）'
                    : '将当前列表全部标为已读'
                }
              >
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  disabled={threadsBusy || markingAllRead || !canMarkAllRead}
                  onClick={() => void handleMarkListAllRead()}
                >
                  {markingAllRead ? '处理中…' : '全部已读'}
                </Button>
              </Tooltip>
              <Select
                className={`w-[70px]! ${EMAIL_SELECT_ON_SURFACE}`}
                size="xsmall"
                aria-label="邮件排序"
                value={listSort}
                onChange={(value) => setListSort(value as 'newest' | 'oldest')}
                options={[
                  { value: 'newest', label: '最新' },
                  { value: 'oldest', label: '最早' },
                ]}
              />
              <IconButton
                size="xsmall"
                label="立即同步"
                disabled={threadsBusy}
                icon={
                  <RefreshIcon
                    className={`size-3.5 ${threadsBusy ? 'animate-spin' : ''}`}
                  />
                }
                onClick={() => void loadThreads(true)}
              />
            </div>
          </div>

          <Input
            className={EMAIL_INPUT_ON_SURFACE}
            inputSize="xsmall"
            aria-label="搜索邮件"
            leftIcon={<SearchIcon className="size-3.5" />}
            value={threadSearch}
            onChange={(event) => setThreadSearch(event.target.value)}
            placeholder="搜索主题、发件人、验证码…"
          />

          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'unread', label: '未读' },
                { id: 'otp', label: '含验证码' },
                { id: 'attachment', label: '含附件' },
                { id: 'starred', label: '星标' },
              ] as const
            ).map((pill) => (
              <Button
                key={pill.id}
                size="3xsmall"
                mode={listFilter === pill.id ? 'lighter' : 'stroke'}
                variant={listFilter === pill.id ? 'primary' : 'neutral'}
                className={
                  listFilter === pill.id
                    ? EMAIL_FILTER_CHIP_ACTIVE
                    : EMAIL_FILTER_CHIP_INACTIVE_SURFACE
                }
                onClick={() => setListFilter(pill.id)}
              >
                {pill.label}
              </Button>
            ))}
          </div>
        </div>

        {checkedThreads.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-stroke-soft-200 bg-bg-active px-2.5 py-1.5 text-micro">
            <span className="font-medium tabular-nums text-text-strong-950">
              {`已选 ${checkedThreads.length} 项`}
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                onClick={() => void runThreadAction(checkedThreads, 'read')}
              >
                已读
              </Button>
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                onClick={() => void runThreadAction(checkedThreads, 'star')}
              >
                标星
              </Button>
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                onClick={() => void runThreadAction(checkedThreads, 'archive')}
              >
                归档
              </Button>
              <Button
                size="3xsmall"
                mode="stroke"
                variant="error"
                onClick={() => void runThreadAction(checkedThreads, 'delete')}
              >
                删除
              </Button>
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                onClick={() => setCheckedKeys(new Set())}
              >
                取消
              </Button>
            </div>
          </div>
        )}

        {threadsError && (
          <div className="shrink-0 p-2">
            <Alert status="warning" variant="lighter">
              {threadsError}
            </Alert>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden divide-y divide-stroke-soft-200">
          {displayThreads.length === 0 ? (
            <EmptyState title={threadsBusy ? '同步邮件中…' : '当前视图没有邮件'} />
          ) : (
            displayThreads.map((thread) => {
              const key = threadKey(thread)
              const mailbox = mailboxById.get(thread.accountId)
              const accent = mailbox ? accountAccent(mailbox) : 'var(--label-blue)'
              const sender = thread.participants[0]
              const senderLabel = sender?.name || sender?.address || '未知发件人'
              const isSelected = selectedThreadKey === key
              const isChecked = checkedKeys.has(key)
              const isUnread = thread.unreadCount > 0

              return (
                <div
                  key={key}
                  onClick={() => void openThread(thread)}
                  className={`group relative flex min-w-0 cursor-pointer items-start gap-2 px-2.5 py-2 transition-hover ${
                    isSelected ? 'bg-bg-active' : 'hover:bg-bg-hover'
                  }`}
                >
                  <div
                    className="mt-0.5 shrink-0"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Checkbox
                      aria-label={`选择会话 ${thread.subject}`}
                      checked={isChecked}
                      onCheckedChange={(checked) => {
                        setCheckedKeys((prev) => {
                          const next = new Set(prev)
                          if (checked) next.add(key)
                          else next.delete(key)
                          return next
                        })
                      }}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1">
                        {isUnread && (
                          <span className="size-[6px] shrink-0 rounded-full bg-primary-base" />
                        )}
                        <span
                          className={`truncate text-ui ${
                            isUnread
                              ? 'font-medium text-text-strong-950'
                              : 'text-text-strong-950'
                          }`}
                        >
                          {senderLabel}
                        </span>
                        {thread.messageCount > 1 && (
                          <span className="shrink-0 text-micro tabular-nums text-text-soft-400">
                            {thread.messageCount}
                          </span>
                        )}
                        {thread.isStarred && (
                          <StarOutlineIcon className="size-[12px] shrink-0 text-warning-base" />
                        )}
                      </div>
                      <span className="shrink-0 text-micro tabular-nums text-text-soft-400">
                        {formatRelativeMailTime(thread.latestReceivedAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center justify-between gap-1.5">
                      <span
                        className={`truncate text-secondary ${
                          isUnread
                            ? 'font-medium text-text-strong-950'
                            : 'text-text-sub-600'
                        }`}
                      >
                        {thread.subject || '（无主题）'}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {thread.otpCode && (
                          <Badge size="small" color="primary">
                            码
                          </Badge>
                        )}
                        {thread.hasAttachments && (
                          <span className="text-micro text-text-soft-400">附件</span>
                        )}
                      </div>
                    </div>
                    {activeAccountId === 'all' && mailbox && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(event) => {
                          event.stopPropagation()
                          drillIntoMailbox(mailbox.id, thread.folder)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            event.stopPropagation()
                            drillIntoMailbox(mailbox.id, thread.folder)
                          }
                        }}
                        className="mt-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 truncate text-micro text-text-soft-400 hover:text-text-strong-950"
                      >
                        <span
                          className="size-[6px] shrink-0 rounded-full"
                          style={{ backgroundColor: accent }}
                        />
                        <span className="truncate">{mailbox.email}</span>
                      </span>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="flex h-[32px] shrink-0 items-center justify-between border-t border-stroke-soft-200 bg-bg-weak-50 px-2.5 text-micro text-text-soft-400">
          <span className="truncate">
            {syncedAt ? `同步于 ${formatRelativeMailTime(syncedAt)}` : '等待同步'}
          </span>
          <span className="shrink-0 tabular-nums">{`${threadsTotal} 个会话`}</span>
        </div>
      </section>

      {/* Column 3: Conversation Reader — STRICT ZERO HORIZONTAL SCROLLBAR */}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden overflow-x-hidden bg-bg-white-0">
        {/* Wrapped Toolbar (no overflow-x-auto!) */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-stroke-soft-200 bg-bg-weak-50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              leftIcon={<ArchiveIcon className="size-3.5" />}
              disabled={!selectedThread || !supportsV2}
              onClick={() =>
                selectedThread && void runThreadAction([selectedThread], 'archive')
              }
            >
              归档
            </Button>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              leftIcon={<FolderIcon className="size-3.5" />}
              disabled={!selectedThread || !supportsV2}
              onClick={() => setMoveOpen((v) => !v)}
            >
              移动
            </Button>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              leftIcon={
                selectedThread?.isStarred ? (
                  <UnstarIcon className="size-3.5" />
                ) : (
                  <StarOutlineIcon className="size-3.5" />
                )
              }
              disabled={!selectedThread || !supportsV2}
              onClick={() =>
                selectedThread &&
                void runThreadAction(
                  [selectedThread],
                  selectedThread.isStarred ? 'unstar' : 'star',
                )
              }
            >
              {selectedThread?.isStarred ? '取消星标' : '标星'}
            </Button>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              leftIcon={<ReadMailIcon className="size-3.5" />}
              disabled={!selectedThread}
              onClick={() =>
                selectedThread &&
                void runThreadAction(
                  [selectedThread],
                  selectedThread.unreadCount > 0 ? 'read' : 'unread',
                )
              }
            >
              {selectedThread?.unreadCount ? '标已读' : '标未读'}
            </Button>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="error"
              leftIcon={<DeleteIcon className="size-3.5" />}
              disabled={!selectedThread || !supportsV2}
              onClick={() =>
                selectedThread && void runThreadAction([selectedThread], 'delete')
              }
            >
              删除
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setPlainText((v) => !v)}
            >
              {plainText ? '富文本' : '纯文本'}
            </Button>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setPaperMode((v) => !v)}
            >
              {paperMode ? '跟随主题' : '原色纸面'}
            </Button>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setShowRemoteImages((v) => !v)}
            >
              {showRemoteImages ? '远程图:开' : '远程图:关'}
            </Button>
          </div>
        </div>

        {moveOpen && selectedThread && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-stroke-soft-200 bg-bg-white-0 px-3 py-2 text-micro">
            <span className="text-text-soft-400">移动到：</span>
            {['inbox', 'archive', 'junkemail', 'trash'].map((dest) => (
              <Button
                key={dest}
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                onClick={() => {
                  setMoveOpen(false)
                  void runThreadAction([selectedThread], 'move', dest)
                }}
              >
                {FOLDER_LABEL_MAP[dest] ?? dest}
              </Button>
            ))}
          </div>
        )}

        {/* Scrollable Reader Body — strictly overflow-x-hidden */}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4">
          {detailBusy ? (
            <EmptyState title="正在读取邮件会话…" />
          ) : detailError ? (
            <Alert status="warning" variant="lighter">
              {detailError}
            </Alert>
          ) : displayDetail && currentMailboxDetail ? (
            <div className="mx-auto flex min-w-0 max-w-3xl flex-col gap-3">
              <div className="min-w-0">
                <h1
                  data-selectable
                  className="m-0 break-words text-page-title text-text-strong-950"
                >
                  {displayDetail.subject || '（无主题）'}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-micro">
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      drillIntoMailbox(currentMailboxDetail.id, displayDetail.folder)
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        drillIntoMailbox(currentMailboxDetail.id, displayDetail.folder)
                      }
                    }}
                    className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-stroke-soft-200 bg-bg-weak-50 px-2 py-0.5 text-text-strong-950 transition-hover hover:bg-bg-hover"
                  >
                    <span
                      className="size-[8px] shrink-0 rounded-full"
                      style={{ backgroundColor: accountAccent(currentMailboxDetail) }}
                    />
                    <span data-selectable className="truncate">
                      {currentMailboxDetail.email}
                    </span>
                  </span>
                  <Badge size="small" color="gray">
                    {TRANSPORT_LABELS[currentMailboxDetail.transport]}
                  </Badge>
                  <Badge size="small" color="gray">
                    {FOLDER_LABEL_MAP[displayDetail.folder] ?? displayDetail.folder}
                  </Badge>
                </div>
              </div>

              {detailOtp && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge size="small" color="primary">
                      检测到验证码
                    </Badge>
                    <span
                      data-selectable
                      className="mono text-panel-title font-semibold text-text-strong-950"
                    >
                      {detailOtp}
                    </span>
                  </div>
                  <Button
                    size="3xsmall"
                    variant="primary"
                    mode="filled"
                    leftIcon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip
                        .write(detailOtp)
                        .then(() => toast.ok(`验证码 ${detailOtp} 已复制`))
                    }
                  >
                    复制验证码
                  </Button>
                </div>
              )}

              <div className="flex min-w-0 flex-col gap-2">
                {displayDetail.messages.map((msg) => {
                  const isExpanded = expandedIds.has(msg.id)
                  const toggle = () => {
                    setExpandedIds((prev) => {
                      const next = new Set(prev)
                      if (next.has(msg.id)) next.delete(msg.id)
                      else next.add(msg.id)
                      return next
                    })
                  }
                  const senderText = msg.from.name || msg.from.address || '未知发件人'

                  if (!isExpanded) {
                    return (
                      <div
                        key={msg.id}
                        role="button"
                        tabIndex={0}
                        onClick={toggle}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            toggle()
                          }
                        }}
                        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-left transition-hover hover:bg-bg-hover"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-ui font-medium text-text-strong-950">
                            {senderText}
                          </div>
                          <div className="truncate text-secondary text-text-soft-400">
                            {msg.preview || msg.body.slice(0, 80)}
                          </div>
                        </div>
                        <span className="shrink-0 text-micro tabular-nums text-text-soft-400">
                          {formatRelativeMailTime(msg.receivedAt)}
                        </span>
                      </div>
                    )
                  }

                  return (
                    <article
                      key={msg.id}
                      className="min-w-0 overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-white-0"
                    >
                      <div
                        onClick={toggle}
                        className="flex cursor-pointer flex-wrap items-start justify-between gap-2 border-b border-stroke-soft-200 bg-bg-weak-50 px-3.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              data-selectable
                              className="break-words text-ui font-medium text-text-strong-950"
                            >
                              {senderText}
                            </span>
                            {msg.from.address && (
                              <span
                                data-selectable
                                className="break-all text-micro text-text-soft-400"
                              >
                                {`<${msg.from.address}>`}
                              </span>
                            )}
                          </div>
                          <div
                            data-selectable
                            className="mt-0.5 break-all text-micro text-text-sub-600"
                          >
                            {`收件人：${
                              msg.to.map((r) => r.address).join(', ') || '—'
                            }`}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Tooltip warm={false} content="复制纯文本正文">
                            <IconButton
                              size="3xsmall"
                              label="复制正文"
                              icon={<CopyIcon className="size-3.5" />}
                              onClick={(event) => {
                                event.stopPropagation()
                                void clip
                                  .write(msg.body)
                                  .then(() => toast.ok('邮件正文已复制'))
                              }}
                            />
                          </Tooltip>
                          <span className="text-micro tabular-nums text-text-soft-400">
                            {formatMailTime(msg.receivedAt)}
                          </span>
                        </div>
                      </div>
                      {renderMessageBody(msg, currentMailboxDetail)}
                    </article>
                  )
                })}
              </div>
            </div>
          ) : (
            <EmptyState
              title="选择一封邮件开始阅读"
              hint="新渲染引擎支持完整链接点击、原生划选复制、附件下载与深浅色自适应。"
            />
          )}
        </div>

        {hoveredLink && (
          <div className="pointer-events-none absolute bottom-12 left-3 z-20 max-w-[90%] truncate rounded-control border border-stroke-soft-200 bg-bg-white-0 px-2.5 py-1 text-micro mono text-text-sub-600 shadow-sm">
            {hoveredLink}
          </div>
        )}

        {/* Quick Reply / Reply All / Forward Footer */}
        {displayDetail && currentMailboxDetail && latestMessage && (
          <div className="shrink-0 border-t border-stroke-soft-200 bg-bg-weak-50 px-4 py-2">
            {!replyMode ? (
              <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  leftIcon={<MessageIcon className="size-3.5" />}
                  disabled={!currentMailboxDetail.capabilities.canSend || !supportsV2}
                  onClick={() => setReplyMode('reply')}
                >
                  {`回复 ${latestMessage.from.name || latestMessage.from.address}`}
                </Button>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xsmall"
                    mode="ghost"
                    variant="neutral"
                    disabled={!currentMailboxDetail.capabilities.canSend || !supportsV2}
                    onClick={() => setReplyMode('replyAll')}
                  >
                    全部回复
                  </Button>
                  <Button
                    size="xsmall"
                    mode="ghost"
                    variant="neutral"
                    disabled={!currentMailboxDetail.capabilities.canSend || !supportsV2}
                    onClick={() => onOpenCompose(currentMailboxDetail.id, '')}
                  >
                    转发
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mx-auto flex max-w-3xl flex-col gap-2">
                <div className="flex items-center justify-between text-micro text-text-sub-600">
                  <span className="truncate">
                    {`${replyMode === 'replyAll' ? '全部回复' : '回复'} ${
                      latestMessage.from.address
                    }`}
                  </span>
                  <Button
                    size="3xsmall"
                    mode="ghost"
                    variant="neutral"
                    onClick={() => setReplyMode(null)}
                  >
                    收起
                  </Button>
                </div>
                <Textarea
                  className={EMAIL_INPUT_ON_WEAK}
                  aria-label="回复内容"
                  rows={3}
                  value={replyText}
                  disabled={sendingReply}
                  onChange={(event) => setReplyText(event.target.value)}
                  placeholder="输入回复内容…"
                />
                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    disabled={sendingReply}
                    onClick={() => setReplyMode(null)}
                  >
                    取消
                  </Button>
                  <Button
                    size="xsmall"
                    variant="primary"
                    mode="filled"
                    leftIcon={<ReceiveMailIcon className="size-3.5" />}
                    disabled={sendingReply || !replyText.trim()}
                    onClick={() => void handleSendReply()}
                  >
                    {sendingReply ? '发送中…' : '发送回复'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
