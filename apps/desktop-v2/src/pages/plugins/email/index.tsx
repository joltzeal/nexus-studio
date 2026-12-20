import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  DataList,
  DialogModal,
  EmptyState,
  Input,
  Modal,
  SegmentControl,
  Select,
  Textarea,
  Tooltip,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  AddIcon,
  CheckCircleIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  KeyIcon,
  NavExtensionsIcon,
  ReadMailIcon,
  ReceiveMailIcon,
  RefreshIcon,
  SearchIcon,
  SyncIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import {
  FilterChips,
  FilterMenu,
  type FilterChip,
  type FilterField,
} from '../../../shared/ui/filters'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import { useListLayout, type ListColumnDef } from '../../../shared/ui/listHeader'
import { LIST_ROW_HEIGHT } from '../../../shared/ui/listMetrics'
import { HeaderMenu, PageBody, PageHeader } from '../../../widgets/PageHeader'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import {
  EMAIL_PLUGIN_ID,
  STATUS_LABELS,
  TRANSPORT_LABELS,
  formatMailTime,
  type MailTransport,
  type MailboxIdentity,
  type MailboxInput,
  type MailboxStatus,
  type MailboxView,
} from '../../../raccoon/plugins/email/model'
import { readMailboxImportFile } from '../../../raccoon/plugins/email/bulk'
import {
  emailApi,
  supportsEmailBase,
  supportsEmailV2,
} from '../../../raccoon/plugins/email/api'
import {
  effectiveGraphUnreadCount,
  getGraphReadStateVersion,
  subscribeGraphReadState,
} from '../../../raccoon/plugins/email/graph-read-state'
import { markAllMailboxRead } from '../../../raccoon/plugins/email/mark-all-read'
import { MailboxRelationDialog } from './MailboxRelationDialog'
import { PersistentHorizontalScrollbar } from '../virtual-cards/PersistentHorizontalScrollbar'
import { PluginRowAction } from '../PluginRowAction'
import { usePluginTask } from '../usePluginTask'
import { PluginFileUploadField, type SelectedUploadFileInfo } from '../PluginUploadField'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'
import { UNGROUPED_FILTER } from './mailbox-filters'
import { EmailColumnsMenu } from './EmailColumnsMenu'
import { MailboxForm } from './MailboxForm'
import { MailboxPeek } from './MailboxPeek'
import { AuthorizationDialog } from './AuthorizationDialog'
import { AddMailboxDialog } from './AddMailboxDialog'
import { ComposeDialog } from './ComposeDialog'
import { MailInboxView } from './MailInboxView'
import { EmailSettings } from './EmailSettings'
import { BulkAccountsDialog } from './BulkAccountsDialog'

const LAYOUT_STORAGE_KEY = 'raccoon.email.layout.v1'
const LARGE_IMPORT_PREVIEW_LINE_CAP = 500
const MAX_SIZING_SAMPLE = 280

export type EmailColumnId =
  | 'email'
  | 'status'
  | 'unread'
  | 'group'
  | 'transport'
  | 'checkedAt'
  | 'note'
  | 'createdAt'

type UnreadFilterValue = 'has-unread' | 'zero' | 'unchecked'

interface MailboxRowItem {
  mailbox: MailboxView
  emailLower: string
  searchHaystack: string
  inboxUnread: number | null | undefined
  junkUnread: number | null | undefined
  totalUnread: number
  hasChecked: boolean
  statusRank: number
  checkedAtMs: number
  createdAtMs: number
  errorSummary: string | null
  mutating: boolean
  onOpenReader: (mailbox: MailboxView) => void
}

const STATUS_SORT_RANK: Record<MailboxStatus, number> = {
  'reauth-required': 0,
  error: 1,
  pending: 2,
  active: 3,
  paused: 4,
}

function fastCompareStr(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1
}

function copyEmailAddress(email: string) {
  void clip.write(email).then(
    () => toast.ok('邮箱地址已复制'),
    (cause) => toast.fail({ title: '复制失败', detail: cause }),
  )
}

function EmailAddressCell({
  email,
  hasUnread,
}: {
  email: string
  hasUnread: boolean
}) {
  const triggerCopy = (event: React.MouseEvent | React.KeyboardEvent) => {
    event.stopPropagation()
    copyEmailAddress(email)
  }

  return (
    <div className="flex max-w-full min-w-0 items-center gap-1.5">
      {hasUnread ? (
        <span
          aria-hidden="true"
          className="size-[6px] shrink-0 rounded-full bg-primary-base"
        />
      ) : null}
      <Tooltip warm={false} content={`点击复制邮箱: ${email}`}>
        <div
          role="button"
          tabIndex={0}
          data-selectable
          aria-label={`复制邮箱 ${email}`}
          onClick={triggerCopy}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              triggerCopy(event)
            }
          }}
          className="-mx-1 inline-flex max-w-full min-w-0 cursor-pointer items-center rounded-chip-sm px-1 py-0.5 transition-hover focus-ring hover:bg-bg-hover"
        >
          <span
            className={`min-w-0 truncate text-ui ${
              hasUnread
                ? 'font-medium text-text-strong-950'
                : 'text-text-strong-950'
            }`}
          >
            {email}
          </span>
        </div>
      </Tooltip>
    </div>
  )
}

function StatusCell({ row }: { row: MailboxRowItem }) {
  const { mailbox, errorSummary } = row
  const badgeColor =
    mailbox.status === 'active'
      ? 'success'
      : mailbox.status === 'paused'
        ? 'gray'
        : mailbox.status === 'error' || mailbox.status === 'reauth-required'
          ? 'error'
          : 'warning'

  const activityText = mailbox.refreshing
    ? '刷新中'
    : mailbox.receiving
      ? '收信中'
      : null

  const content = (
    <div className="inline-flex max-w-full min-w-0 items-center gap-1.5">
      <Badge size="small" color={badgeColor}>
        {STATUS_LABELS[mailbox.status]}
      </Badge>
      {activityText ? (
        <span className="truncate text-micro text-text-soft-400">{activityText}</span>
      ) : errorSummary ? (
        <span className="size-[6px] shrink-0 rounded-full bg-error-base" />
      ) : null}
    </div>
  )

  if (!errorSummary) return content
  return (
    <Tooltip warm={false} content={errorSummary}>
      {content}
    </Tooltip>
  )
}

function UnreadCell({ row }: { row: MailboxRowItem }) {
  const { mailbox, inboxUnread, junkUnread, hasChecked, onOpenReader } = row
  if (!hasChecked) {
    return <span className="text-secondary tabular-nums text-text-soft-400">—</span>
  }
  const inbox = inboxUnread ?? 0
  const junk = junkUnread ?? 0
  const tip = `收件箱未读 ${inboxUnread ?? '—'} / 垃圾箱未读 ${junkUnread ?? '—'}（点击读信）`

  const triggerOpen = (event: React.MouseEvent | React.KeyboardEvent) => {
    event.stopPropagation()
    if (mailbox.enabled) onOpenReader(mailbox)
  }

  return (
    <Tooltip warm={false} content={tip}>
      <div
        role="button"
        tabIndex={mailbox.enabled ? 0 : -1}
        aria-disabled={!mailbox.enabled || undefined}
        aria-label={`打开邮件阅读器 ${mailbox.email}`}
        onClick={triggerOpen}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            triggerOpen(event)
          }
        }}
        className={`-mx-1 inline-flex max-w-full min-w-0 items-center gap-1 rounded-chip-sm px-1 py-0.5 transition-hover focus-ring ${
          mailbox.enabled
            ? 'cursor-pointer hover:bg-bg-hover'
            : 'cursor-default opacity-50'
        }`}
      >
        {inbox > 0 ? (
          <Badge size="small" color="primary">
            {`收件 ${inbox}`}
          </Badge>
        ) : (
          <span className="text-secondary tabular-nums text-text-soft-400">0</span>
        )}
        {junk > 0 && (
          <Badge size="small" color="warning">
            {`垃圾 ${junk}`}
          </Badge>
        )}
      </div>
    </Tooltip>
  )
}

const OPTIONAL_COL = { shown: true, hideable: true, movable: true } as const

const EMAIL_COLUMNS: readonly ListColumnDef<EmailColumnId, MailboxRowItem>[] = [
  {
    id: 'email',
    title: () => '邮箱',
    need: 236,
    min: 168,
    max: 420,
    shown: true,
    hideable: false,
    movable: false,
    text: (row) => row.mailbox.email,
    compare: (a, b) => fastCompareStr(a.emailLower, b.emailLower),
    cell: (row) => (
      <EmailAddressCell
        email={row.mailbox.email}
        hasUnread={(row.inboxUnread ?? 0) > 0}
      />
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'status',
    title: () => '状态',
    need: 120,
    min: 96,
    max: 200,
    grow: 16,
    compare: (a, b) =>
      a.statusRank - b.statusRank || fastCompareStr(a.emailLower, b.emailLower),
    cell: (row) => <StatusCell row={row} />,
  },
  {
    ...OPTIONAL_COL,
    id: 'unread',
    title: () => '未读邮件',
    need: 120,
    min: 96,
    max: 196,
    grow: 16,
    compare: (a, b) =>
      a.totalUnread - b.totalUnread || fastCompareStr(a.emailLower, b.emailLower),
    cell: (row) => <UnreadCell row={row} />,
  },
  {
    ...OPTIONAL_COL,
    id: 'group',
    title: () => '分组',
    need: 116,
    min: 84,
    max: 220,
    text: (row) => row.mailbox.group,
    compare: (a, b) =>
      fastCompareStr(a.mailbox.group, b.mailbox.group) ||
      fastCompareStr(a.emailLower, b.emailLower),
    cell: (row) =>
      row.mailbox.group ? (
        <Badge size="small" color="gray">
          {row.mailbox.group}
        </Badge>
      ) : (
        <span className="text-secondary text-text-soft-400">—</span>
      ),
  },
  {
    ...OPTIONAL_COL,
    id: 'transport',
    title: () => '通道',
    need: 92,
    min: 78,
    max: 140,
    grow: 12,
    text: (row) => TRANSPORT_LABELS[row.mailbox.transport],
    compare: (a, b) => fastCompareStr(a.mailbox.transport, b.mailbox.transport),
    cell: (row) => (
      <span className="text-secondary text-text-sub-600">
        {TRANSPORT_LABELS[row.mailbox.transport]}
      </span>
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'checkedAt',
    title: () => '最近检查',
    need: 144,
    min: 112,
    max: 200,
    grow: 20,
    text: (row) => formatMailTime(row.mailbox.reception.lastCheckedAt),
    role: 'tabular',
    compare: (a, b) => a.checkedAtMs - b.checkedAtMs,
    cell: (row) => {
      const checked = formatMailTime(row.mailbox.reception.lastCheckedAt)
      const next = formatMailTime(row.mailbox.reception.nextCheckAt)
      const refreshed = formatMailTime(row.mailbox.lastRefreshedAt)
      return (
        <Tooltip
          warm={false}
          content={`下次检查: ${next} / 最近刷新 Token: ${refreshed}`}
        >
          <span className="block truncate text-secondary tabular-nums text-text-sub-600">
            {checked}
          </span>
        </Tooltip>
      )
    },
  },
  {
    ...OPTIONAL_COL,
    id: 'note',
    title: () => '备注',
    need: 168,
    min: 104,
    max: 380,
    fill: true,
    text: (row) => row.mailbox.note,
    role: 'secondary',
    compare: (a, b) => fastCompareStr(a.mailbox.note, b.mailbox.note),
  },
  {
    ...OPTIONAL_COL,
    id: 'createdAt',
    title: () => '添加时间',
    need: 144,
    min: 112,
    max: 200,
    grow: 20,
    shown: false,
    text: (row) => formatMailTime(row.mailbox.createdAt),
    role: 'tabular',
    compare: (a, b) => a.createdAtMs - b.createdAtMs,
  },
]

function sampleSizingRows(rows: readonly MailboxRowItem[]): readonly MailboxRowItem[] {
  if (rows.length <= MAX_SIZING_SAMPLE) return rows
  const picked = new Set<MailboxRowItem>()
  const head = Math.min(220, rows.length)
  for (let i = 0; i < head; i += 1) picked.add(rows[i]!)

  let longestEmail = rows[0]!
  let longestGroup = rows[0]!
  let longestNote = rows[0]!
  const stride = Math.max(1, Math.floor(rows.length / 40))
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!
    if (r.mailbox.email.length > longestEmail.mailbox.email.length) longestEmail = r
    if (r.mailbox.group.length > longestGroup.mailbox.group.length) longestGroup = r
    if (r.mailbox.note.length > longestNote.mailbox.note.length) longestNote = r
    if (i % stride === 0 && picked.size < MAX_SIZING_SAMPLE) picked.add(r)
  }
  picked.add(longestEmail)
  picked.add(longestGroup)
  picked.add(longestNote)
  return [...picked]
}

function mailboxListSignature(items: readonly MailboxView[], durable: boolean): string {
  let acc = `${durable ? 1 : 0}:${items.length}:`
  for (let i = 0; i < items.length; i += 1) {
    const m = items[i]!
    acc += `${m.id}|${m.updatedAt}|${m.status}|${m.refreshing ? 1 : 0}${m.receiving ? 1 : 0}|${m.reception.lastCheckedAt ?? ''}|${m.reception.inbox?.unread ?? -1}|${m.reception.junkemail?.unread ?? -1};`
  }
  return acc
}

export function EmailPage({ onManage }: { onManage: () => void }) {
  const t = useT()
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === EMAIL_PLUGIN_ID),
  )
  const compatible = supportsEmailBase(plugin) && isNativeRaccoon()
  const supportsV2 = supportsEmailV2(plugin)
  const canAssociate = isNativeRaccoon()
  const canCreateAccounts = isNativeRaccoon()
  const canExport = emailApi.supports(plugin, 'export')

  const [viewMode, setViewMode] = useState<'inbox' | 'manage'>(() => {
    try {
      const saved = localStorage.getItem('raccoon.email.mode.v2')
      return saved === 'manage' ? 'manage' : 'inbox'
    } catch {
      return 'inbox'
    }
  })
  const [focusMailboxId, setFocusMailboxId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [composeState, setComposeState] = useState<{
    accountId?: string | undefined
    initialTo?: string | undefined
  } | null>(null)

  const changeViewMode = useCallback((mode: 'inbox' | 'manage') => {
    setViewMode(mode)
    try {
      localStorage.setItem('raccoon.email.mode.v2', mode)
    } catch {
      // Ignore storage errors.
    }
  }, [])

  const [linking, setLinking] = useState<MailboxView | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [durable, setDurable] = useState(true)
  const task = usePluginTask()
  const reads = useRef(0)
  const lastSignatureRef = useRef('')

  const [items, setItems] = useState<MailboxView[]>([])
  const [hasLoaded, setHasLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [mutating, setMutating] = useState(false)

  const [keyword, setKeyword] = useState('')
  const deferredKeyword = useDeferredValue(keyword)
  const [filterOpen, setFilterOpen] = useState(false)
  const [statusFilter, setStatusFilter] = useState<MailboxStatus | null>(null)
  const [groupFilter, setGroupFilter] = useState<string | null>(null)
  const [transportFilter, setTransportFilter] = useState<MailTransport | null>(null)
  const [unreadFilter, setUnreadFilter] = useState<UnreadFilterValue | null>(null)

  const [loadError, setLoadError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [activeId, setActiveId] = useState<string | null>(null)
  const [openedId, setOpenedId] = useState<string | null>(null)

  const [exporting, setExporting] = useState<MailboxIdentity[] | null>(null)
  const exportIdentity = useRef<string | null>(null)
  const [creatingAccounts, setCreatingAccounts] = useState<MailboxIdentity[] | null>(null)
  const importRead = useRef(0)
  const importFileBusy = useRef(false)
  const [readingFile, setReadingFile] = useState(false)
  const [editing, setEditing] = useState<MailboxView | null | undefined>(undefined)
  const [deleting, setDeleting] = useState<MailboxIdentity[] | null>(null)
  const [authorizing, setAuthorizing] = useState<MailboxView | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importLineCount, setImportLineCount] = useState(0)
  const [importFileMeta, setImportFileMeta] = useState<SelectedUploadFileInfo | null>(
    null,
  )
  const [importTransport, setImportTransport] = useState<'graph' | 'imap'>('graph')
  const [importGroup, setImportGroup] = useState('')

  const refresh = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!compatible) return
      const silent = Boolean(options?.silent)
      const request = ++reads.current
      const token = task.begin()
      if (!silent) {
        setLoading(true)
        setLoadError(null)
      }
      try {
        const result = await emailApi.listAllMailboxes()
        if (!task.current(token) || request !== reads.current) return
        const sig = mailboxListSignature(result.items, result.storageDurable)
        if (sig !== lastSignatureRef.current) {
          lastSignatureRef.current = sig
          setItems(result.items)
          setDurable(result.storageDurable)
          setSelected((prev) => {
            if (prev.size === 0) return prev
            const valid = new Set(result.items.map((m) => m.id))
            let changed = false
            const next = new Set<string>()
            for (const id of prev) {
              if (valid.has(id)) next.add(id)
              else changed = true
            }
            return changed ? next : prev
          })
        }
        setLoadError(null)
        setHasLoaded(true)
      } catch (cause) {
        if (task.current(token) && request === reads.current && !silent) {
          const msg = cause instanceof Error ? cause.message : '邮箱列表读取失败'
          setLoadError(msg)
          toast.fail({ title: '邮箱列表读取失败', detail: cause })
        }
      } finally {
        if (task.current(token) && request === reads.current && !silent) {
          setLoading(false)
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compatible],
  )

  useEffect(() => {
    lastSignatureRef.current = ''
    void refresh()
    return () => {
      reads.current++
    }
  }, [compatible, refresh])

  useEffect(() => {
    if (!compatible) return
    const timer = window.setInterval(() => {
      if (
        !document.hidden &&
        !loading &&
        !mutating &&
        !editing &&
        !importOpen &&
        !addOpen &&
        !composeState &&
        !authorizing &&
        !deleting &&
        !linking &&
        !exporting &&
        !creatingAccounts
      ) {
        void refresh({ silent: true })
      }
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [
    compatible,
    loading,
    mutating,
    editing,
    importOpen,
    addOpen,
    composeState,
    authorizing,
    deleting,
    linking,
    exporting,
    creatingAccounts,
    refresh,
  ])

  const openReader = useCallback(
    (mailbox: MailboxView) => {
      setFocusMailboxId(mailbox.id)
      changeViewMode('inbox')
    },
    [changeViewMode],
  )

  const graphReadVersion = useSyncExternalStore(
    subscribeGraphReadState,
    getGraphReadStateVersion,
  )

  const allRowItems = useMemo<MailboxRowItem[]>(
    () =>
      items.map((mailbox) => {
        const isGraph = mailbox.transport === 'graph'
        const inboxUnread = isGraph
          ? effectiveGraphUnreadCount(
              mailbox.id,
              'inbox',
              mailbox.reception.inbox?.unread,
              mailbox.reception.inbox?.total,
            )
          : mailbox.reception.inbox?.unread
        const junkUnread = isGraph
          ? effectiveGraphUnreadCount(
              mailbox.id,
              'junkemail',
              mailbox.reception.junkemail?.unread,
              mailbox.reception.junkemail?.total,
            )
          : mailbox.reception.junkemail?.unread
        const hasChecked =
          mailbox.reception.inbox !== null || mailbox.reception.junkemail !== null
        const totalUnread = hasChecked ? (inboxUnread ?? 0) + (junkUnread ?? 0) : -1
        const emailLower = mailbox.email.toLowerCase()
        const checkedAtMs = mailbox.reception.lastCheckedAt
          ? Date.parse(mailbox.reception.lastCheckedAt) || 0
          : 0
        const createdAtMs = Date.parse(mailbox.createdAt) || 0
        return {
          mailbox,
          emailLower,
          searchHaystack: `${emailLower}\n${mailbox.group.toLowerCase()}\n${mailbox.note.toLowerCase()}`,
          inboxUnread,
          junkUnread,
          totalUnread,
          hasChecked,
          statusRank: STATUS_SORT_RANK[mailbox.status] ?? 9,
          checkedAtMs,
          createdAtMs,
          errorSummary: mailbox.lastError ?? mailbox.reception.lastError,
          mutating,
          onOpenReader: openReader,
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- graphReadVersion triggers local Graph unread recalculation
    [graphReadVersion, items, mutating, openReader],
  )

  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  )

  const facets = useMemo(() => {
    const statusCounts: Record<MailboxStatus, number> = {
      active: 0,
      pending: 0,
      'reauth-required': 0,
      error: 0,
      paused: 0,
    }
    const groupCounts = new Map<string, number>()
    let ungroupedCount = 0
    let graphCount = 0
    let imapCount = 0
    let hasUnreadCount = 0
    let zeroUnreadCount = 0
    let uncheckedCount = 0

    for (const row of allRowItems) {
      statusCounts[row.mailbox.status] = (statusCounts[row.mailbox.status] ?? 0) + 1
      if (row.mailbox.group) {
        groupCounts.set(
          row.mailbox.group,
          (groupCounts.get(row.mailbox.group) ?? 0) + 1,
        )
      } else {
        ungroupedCount += 1
      }
      if (row.mailbox.transport === 'graph') graphCount += 1
      else imapCount += 1

      if (!row.hasChecked) uncheckedCount += 1
      else if (row.totalUnread > 0) hasUnreadCount += 1
      else zeroUnreadCount += 1
    }

    const sortedGroups = [...groupCounts.entries()].sort((a, b) =>
      a[0].localeCompare(b[0], 'zh-CN'),
    )
    return {
      statusCounts,
      sortedGroups,
      ungroupedCount,
      graphCount,
      imapCount,
      hasUnreadCount,
      zeroUnreadCount,
      uncheckedCount,
    }
  }, [allRowItems])

  const filterFields = useMemo<FilterField[]>(
    () => [
      {
        id: 'status',
        label: '状态',
        current: statusFilter,
        set: (val) => setStatusFilter((val as MailboxStatus | null) ?? null),
        values: [
          { value: 'active', label: '正常', count: facets.statusCounts.active },
          {
            value: 'reauth-required',
            label: '需重新授权',
            count: facets.statusCounts['reauth-required'],
          },
          { value: 'error', label: '失败', count: facets.statusCounts.error },
          { value: 'pending', label: '待刷新', count: facets.statusCounts.pending },
          { value: 'paused', label: '已暂停', count: facets.statusCounts.paused },
        ],
      },
      {
        id: 'unread',
        label: '未读状态',
        current: unreadFilter,
        set: (val) => setUnreadFilter((val as UnreadFilterValue | null) ?? null),
        values: [
          {
            value: 'has-unread',
            label: '有未读邮件',
            count: facets.hasUnreadCount,
          },
          { value: 'zero', label: '无未读', count: facets.zeroUnreadCount },
          { value: 'unchecked', label: '尚未检查', count: facets.uncheckedCount },
        ],
      },
      {
        id: 'group',
        label: '分组',
        current: groupFilter,
        set: setGroupFilter,
        values: [
          ...facets.sortedGroups.map(([name, count]) => ({
            value: name,
            label: name,
            count,
          })),
          { value: UNGROUPED_FILTER, label: '未分组', count: facets.ungroupedCount },
        ],
      },
      {
        id: 'transport',
        label: '收信通道',
        current: transportFilter,
        set: (val) => setTransportFilter((val as MailTransport | null) ?? null),
        values: [
          { value: 'graph', label: 'Microsoft Graph', count: facets.graphCount },
          { value: 'imap', label: 'OAuth IMAP', count: facets.imapCount },
        ],
      },
    ],
    [facets, statusFilter, unreadFilter, groupFilter, transportFilter],
  )

  const filterChips = useMemo<FilterChip[]>(() => {
    const chips: FilterChip[] = []
    if (statusFilter) {
      chips.push({
        id: 'status',
        label: `状态: ${STATUS_LABELS[statusFilter]}`,
        onRemove: () => setStatusFilter(null),
      })
    }
    if (unreadFilter) {
      const unreadLabel =
        unreadFilter === 'has-unread'
          ? '有未读邮件'
          : unreadFilter === 'zero'
            ? '无未读'
            : '尚未检查'
      chips.push({
        id: 'unread',
        label: `未读: ${unreadLabel}`,
        onRemove: () => setUnreadFilter(null),
      })
    }
    if (groupFilter) {
      chips.push({
        id: 'group',
        label: `分组: ${groupFilter === UNGROUPED_FILTER ? '未分组' : groupFilter}`,
        onRemove: () => setGroupFilter(null),
      })
    }
    if (transportFilter) {
      chips.push({
        id: 'transport',
        label: `通道: ${transportFilter === 'graph' ? 'Microsoft Graph' : 'OAuth IMAP'}`,
        onRemove: () => setTransportFilter(null),
      })
    }
    return chips
  }, [statusFilter, unreadFilter, groupFilter, transportFilter])

  const clearDimensionFilters = useCallback(() => {
    setStatusFilter(null)
    setUnreadFilter(null)
    setGroupFilter(null)
    setTransportFilter(null)
  }, [])

  const activeFilterCount = filterChips.length

  const dimensionFilteredRows = useMemo(() => {
    if (!statusFilter && !unreadFilter && !groupFilter && !transportFilter) {
      return allRowItems
    }
    return allRowItems.filter((row) => {
      if (statusFilter && row.mailbox.status !== statusFilter) return false
      if (unreadFilter === 'has-unread' && row.totalUnread <= 0) return false
      if (unreadFilter === 'zero' && (!row.hasChecked || row.totalUnread !== 0))
        return false
      if (unreadFilter === 'unchecked' && row.hasChecked) return false
      if (groupFilter) {
        if (groupFilter === UNGROUPED_FILTER) {
          if (row.mailbox.group) return false
        } else if (row.mailbox.group !== groupFilter) {
          return false
        }
      }
      if (transportFilter && row.mailbox.transport !== transportFilter) return false
      return true
    })
  }, [allRowItems, statusFilter, unreadFilter, groupFilter, transportFilter])

  const filteredRowItems = useMemo(() => {
    const q = deferredKeyword.trim().toLowerCase()
    if (!q) return dimensionFilteredRows
    return dimensionFilteredRows.filter((row) => row.searchHaystack.includes(q))
  }, [dimensionFilteredRows, deferredKeyword])

  const sizingRows = useMemo(
    () => sampleSizingRows(dimensionFilteredRows),
    [dimensionFilteredRows],
  )

  const list = useListLayout({
    storageKey: LAYOUT_STORAGE_KEY,
    defs: EMAIL_COLUMNS,
    items: filteredRowItems,
    sizingRows,
    selectable: true,
    sortableHeaders: true,
    tail: 96,
    actionsLabel: t('profileTable.colActions'),
  })

  const dataListLayout = useMemo(
    () => ({
      ...list.layout,
      scroll: {
        ...list.layout.scroll,
        className: [list.layout.scroll?.className, 'scrollbar-x-custom']
          .filter(Boolean)
          .join(' '),
      },
    }),
    [list.layout],
  )

  const activeMailbox = useMemo(
    () => (openedId ? (itemById.get(openedId) ?? null) : null),
    [itemById, openedId],
  )

  const selectedIdentities = useMemo<MailboxIdentity[]>(() => {
    if (selected.size === 0) return []
    const out: MailboxIdentity[] = []
    for (const id of selected) {
      const m = itemById.get(id)
      if (m) out.push({ id: m.id, email: m.email, enabled: m.enabled })
    }
    return out
  }, [selected, itemById])

  const baseBottomInset = useListEndRoom(selected.size > 0)
  const bottomInset = Math.max(baseBottomInset, 12)

  const narrowed = keyword.trim() !== '' || activeFilterCount > 0
  const emptyInventory = hasLoaded && !loading && items.length === 0 && !narrowed

  async function markAllRead(row: MailboxView) {
    if (!row.enabled || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setMutating(true)
    try {
      const result = await markAllMailboxRead(row, emailApi, () => task.current(token))
      if (!result) return
      lastSignatureRef.current = ''
      await refresh()
      if (!task.current(token)) return
      const summary = `${row.email} / 已标记 ${result.updated} 封为已读${row.transport === 'graph' ? '（本机）' : ''}`
      if (result.failed || result.incomplete.length) {
        const problems = [
          ...(result.failed ? [`${result.failed} 封未更新`] : []),
          ...result.incomplete,
        ]
        toast.warn({ title: summary, detail: problems.join('；') })
      } else {
        toast.ok(summary)
      }
    } catch (cause) {
      if (task.current(token)) {
        toast.fail({ title: '全部已读操作失败', detail: cause })
      }
    } finally {
      task.release()
      if (task.current(token)) setMutating(false)
    }
  }

  const rowMenu = useCallback(
    (row: MailboxRowItem): MenuItem[] => {
      const m = row.mailbox
      return [
        {
          label: '读取邮件',
          icon: <ReadMailIcon className="size-3.5" />,
          disabled: !m.enabled,
          onSelect: () => openReader(m),
        },
        {
          label: '复制邮箱地址',
          icon: <CopyIcon className="size-3.5" />,
          onSelect: () => copyEmailAddress(m.email),
        },
        {
          label: '收取新邮件',
          icon: <ReceiveMailIcon className="size-3.5" />,
          disabled: !m.enabled || mutating,
          onSelect: () => void queueSelected('receive', [m.id]),
        },
        {
          label: '刷新 Token',
          icon: <RefreshIcon className="size-3.5" />,
          disabled: !m.enabled || mutating,
          onSelect: () => void queueSelected('refresh', [m.id]),
        },
        {
          label: '全部标记为已读',
          icon: <CheckCircleIcon className="size-3.5" />,
          disabled: !m.enabled || mutating,
          onSelect: () => void markAllRead(m),
        },
        ...(canAssociate
          ? [
              {
                label: '关联 Vinted 账号',
                icon: <SyncIcon className="size-3.5" />,
                disabled: mutating,
                onSelect: () => setLinking(m),
              },
            ]
          : []),
        ...(m.transport === 'graph'
          ? [
              {
                label: '授权邮箱',
                icon: <KeyIcon className="size-3.5" />,
                onSelect: () => setAuthorizing(m),
              },
            ]
          : []),
        {
          label: '编辑邮箱',
          icon: <EditIcon className="size-3.5" />,
          onSelect: () => {
            setFormError(null)
            setEditing(m)
          },
        },
        { type: 'separator' },
        {
          label: '删除邮箱',
          icon: <DeleteIcon className="size-3.5" />,
          danger: true,
          disabled: mutating,
          onSelect: () => setDeleting([{ id: m.id, email: m.email, enabled: m.enabled }]),
        },
      ]
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canAssociate, mutating],
  )

  async function save(input: MailboxInput) {
    if (!task.acquire()) return
    const token = task.begin()
    reads.current++
    setMutating(true)
    setFormError(null)
    try {
      await emailApi.saveMailbox(input)
      if (!task.current(token)) return
      toast.saved('邮箱已保存')
      setEditing(undefined)
      lastSignatureRef.current = ''
      await refresh()
    } catch (cause) {
      if (task.current(token)) {
        setFormError(cause instanceof Error ? cause.message : '邮箱保存失败')
      }
    } finally {
      task.release()
      if (task.current(token)) setMutating(false)
    }
  }

  async function remove() {
    if (!deleting?.length || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setMutating(true)
    try {
      const idsToDelete = deleting.map((item) => item.id)
      const deletedSet = new Set(idsToDelete)
      const result = await emailApi.removeMailboxes(idsToDelete, {
        supportsBatch: emailApi.supports(plugin, 'removeMany'),
      })
      if (!task.current(token)) return
      setSelected((prev) => {
        if (prev.size === 0) return prev
        const next = new Set<string>()
        for (const id of prev) {
          if (!deletedSet.has(id)) next.add(id)
        }
        return next
      })
      if (openedId && deletedSet.has(openedId)) setOpenedId(null)
      toast.ok(
        result.removed > 1 ? `已删除 ${result.removed} 个邮箱` : '邮箱已删除',
        result.missing.length > 0
          ? { detail: `${result.missing.length} 个邮箱已不存在` }
          : undefined,
      )
      setDeleting(null)
      lastSignatureRef.current = ''
      await refresh()
    } catch (cause) {
      if (task.current(token)) {
        toast.fail({ title: '邮箱删除失败', detail: cause })
      }
    } finally {
      task.release()
      if (task.current(token)) setMutating(false)
    }
  }

  async function importRows() {
    if (importFileBusy.current || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setMutating(true)
    try {
      const result = await emailApi.importMailboxes(
        importText,
        importTransport,
        importGroup,
      )
      if (!task.current(token)) return
      const summary = `导入 ${result.total} 行 / 新增 ${result.inserted} / 跳过 ${result.skipped}`
      setImportText('')
      setImportLineCount(0)
      setImportFileMeta(null)
      setImportGroup('')
      setImportOpen(false)
      lastSignatureRef.current = ''
      await refresh()
      if (result.errors.length > 0) {
        const previewErrors = result.errors
          .slice(0, 5)
          .map((item) => `第 ${item.row} 行：${item.message}`)
          .join('；')
        toast.warn({
          title: summary,
          detail:
            result.errors.length > 5
              ? `${previewErrors}（共 ${result.errors.length} 条问题明细）`
              : previewErrors,
        })
      } else {
        toast.ok(summary)
      }
    } catch (cause) {
      if (task.current(token)) {
        toast.fail({ title: '邮箱导入失败', detail: cause })
      }
    } finally {
      task.release()
      if (task.current(token)) setMutating(false)
    }
  }

  async function queueSelected(kind: 'refresh' | 'receive', ids = [...selected]) {
    if (!ids.length || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setMutating(true)
    try {
      const result =
        kind === 'refresh'
          ? await emailApi.queueRefresh(ids)
          : await emailApi.queueReceive(ids)
      if (!task.current(token)) return
      toast.ok(`已排队 ${result.queued} 个，跳过 ${result.skipped} 个`)
      if (ids.length > 1) setSelected(new Set())
      lastSignatureRef.current = ''
      await refresh()
    } catch (cause) {
      if (task.current(token)) {
        toast.fail({ title: '任务排队失败', detail: cause })
      }
    } finally {
      task.release()
      if (task.current(token)) setMutating(false)
    }
  }

  async function chooseImportFile(file: File | undefined) {
    if (!file || mutating) return
    const request = ++importRead.current
    const token = task.begin()
    importFileBusy.current = true
    setReadingFile(true)
    try {
      const text = await readMailboxImportFile(file)
      if (task.current(token) && request === importRead.current) {
        const lines = text
          .split(/\r?\n/u)
          .reduce((count, line) => (line.trim() ? count + 1 : count), 0)
        setImportText(text)
        setImportLineCount(lines)
        setImportFileMeta({ name: file.name, size: file.size })
      }
    } catch (cause) {
      if (task.current(token) && request === importRead.current) {
        toast.fail({ title: '文件读取失败', detail: cause })
      }
    } finally {
      if (request === importRead.current) {
        importFileBusy.current = false
        if (task.current(token)) setReadingFile(false)
      }
    }
  }

  async function exportSelected() {
    if (!exporting || !canExport || !task.acquire()) return
    const token = task.begin()
    const identity = exportIdentity.current
    const isCurrent = () => {
      const current = usePluginCatalog
        .getState()
        .plugins.find((item) => item.id === EMAIL_PLUGIN_ID)
      return (
        task.current(token) &&
        supportsEmailBase(current) &&
        emailApi.supports(current, 'export') &&
        `${current?.version}:${current?.installation}:${current?.runtimeGeneration}` ===
          identity
      )
    }
    setMutating(true)
    try {
      if (!isCurrent()) throw new Error('邮箱插件已变化，请关闭后重新确认导出')
      const result = await emailApi.exportMailboxes(exporting)
      if (!isCurrent()) throw new Error('邮箱插件已变化，请关闭后重新确认导出')
      for (const file of result.files) {
        const url = URL.createObjectURL(
          new Blob([file.text], { type: 'text/plain;charset=utf-8' }),
        )
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = file.filename
        try {
          anchor.click()
        } finally {
          window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        }
      }
      setExporting(null)
      toast.ok(`已发起 ${result.total} 个邮箱的文本下载`, {
        detail: 'Graph 与 IMAP 分文件保存，请检查下载结果。',
      })
    } catch (cause) {
      if (task.current(token)) {
        toast.fail({ title: '邮箱导出失败', detail: cause })
      }
    } finally {
      task.release()
      if (task.current(token)) setMutating(false)
    }
  }

  if (!compatible) {
    return (
      <PluginUnavailableView
        title="邮箱管理"
        heading={
          !isNativeRaccoon()
            ? '请在桌面应用中使用邮箱管理'
            : plugin?.state === 'unlicensed'
              ? '邮箱插件需要激活'
              : plugin?.state === 'running'
                ? '邮箱插件版本过旧，请在插件中心更新'
                : '邮箱插件尚未就绪'
        }
        hint={
          plugin?.state === 'running'
            ? '当前已安装的 studio.email 缺少部分方法，请前往插件中心检查更新。'
            : '请在插件中心检查插件安装、授权、运行状态和 email.provider 方法版本。'
        }
        onManage={onManage}
      />
    )
  }

  const overAccountCreateCap = selected.size > 100
  const overExportCap = selected.size > 2000
  const largeFileLoaded =
    importFileMeta !== null && importLineCount > LARGE_IMPORT_PREVIEW_LINE_CAP

  return (
    <>
      <PageHeader
        title="邮箱管理"
        count={
          viewMode === 'inbox' || (!hasLoaded && loading) || emptyInventory
            ? undefined
            : narrowed
              ? { shown: filteredRowItems.length, total: items.length }
              : items.length
        }
        filter={
          viewMode === 'inbox' || emptyInventory
            ? undefined
            : {
                value: keyword,
                onChange: setKeyword,
                placeholder: '搜索邮箱地址、分组或备注…',
              }
        }
        actions={
          <div className="flex flex-none items-center gap-2">
            <SegmentControl
              fit
              size="xsmall"
              semantics="tabs"
              aria-label="邮箱视图模式"
              value={viewMode}
              onChange={(value) => changeViewMode(value as 'inbox' | 'manage')}
              items={[
                { value: 'inbox', label: '收件箱' },
                { value: 'manage', label: '邮箱管理' },
              ]}
            />
            {viewMode === 'manage' && !emptyInventory && (
              <>
                <FilterMenu
                  open={filterOpen}
                  onOpenChange={setFilterOpen}
                  fields={filterFields}
                  activeCount={activeFilterCount}
                  label="筛选邮箱"
                  disabled={loading || mutating}
                />
                <EmailColumnsMenu
                  defs={EMAIL_COLUMNS}
                  api={list.api}
                  sort={list.sort}
                  onSortChange={list.setSort}
                  disabled={loading || mutating}
                />
              </>
            )}
            {viewMode === 'inbox' && (
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={mutating}
                leftIcon={<EditIcon className="size-3.5" />}
                onClick={() => setComposeState({})}
              >
                写邮件
              </Button>
            )}
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={mutating}
              leftIcon={<DownloadIcon className="size-3.5" />}
              onClick={() => setImportOpen(true)}
            >
              批量导入
            </Button>
            <HeaderMenu
              label="邮箱更多操作"
              items={[
                {
                  label: '刷新列表',
                  icon: <RefreshIcon className="size-3.5" />,
                  disabled: loading || mutating,
                  onSelect: () => {
                    lastSignatureRef.current = ''
                    void refresh()
                  },
                },
                {
                  label: '收信与刷新设置…',
                  disabled: mutating,
                  onSelect: () => setSettingsOpen(true),
                },
                ...(canExport
                  ? [
                      {
                        label:
                          selectedIdentities.length > 0
                            ? `导出已选邮箱（${selectedIdentities.length}）…`
                            : '导出当前筛选邮箱…',
                        icon: <DownloadIcon className="size-3.5" />,
                        disabled:
                          mutating ||
                          (selectedIdentities.length > 0
                            ? overExportCap
                            : filteredRowItems.length === 0 ||
                              filteredRowItems.length > 2000),
                        onSelect: () => {
                          exportIdentity.current = `${plugin?.version}:${plugin?.installation}:${plugin?.runtimeGeneration}`
                          const targets =
                            selectedIdentities.length > 0
                              ? selectedIdentities
                              : filteredRowItems.map(({ mailbox: m }) => ({
                                  id: m.id,
                                  email: m.email,
                                  enabled: m.enabled,
                                }))
                          setExporting(targets)
                        },
                      },
                    ]
                  : []),
              ]}
            />
            <Button
              size="xsmall"
              mode="filled"
              variant="primary"
              disabled={mutating}
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={() => {
                if (supportsV2) {
                  setAddOpen(true)
                } else {
                  setFormError(null)
                  setEditing(null)
                }
              }}
            >
              添加邮箱
            </Button>
          </div>
        }
      />

      <PageBody scroll={false} className="relative">
        {viewMode === 'inbox' ? (
          <MailInboxView
            mailboxes={items}
            supportsV2={supportsV2}
            focusMailboxId={focusMailboxId}
            onClearFocus={() => setFocusMailboxId(null)}
            onRefreshMailboxes={() => {
              lastSignatureRef.current = ''
              void refresh()
            }}
            onOpenManageForMailbox={(email) => {
              setKeyword(email)
              changeViewMode('manage')
            }}
            onOpenCompose={(accountId, initialTo) =>
              setComposeState({ accountId, initialTo })
            }
            onAuthorize={setAuthorizing}
          />
        ) : (
        <div className="relative flex min-h-0 flex-1 gap-panel">
          <ListColumn>
            <FilterChips chips={filterChips} onClear={clearDimensionFilters} />

            {!durable && (
              <Alert status="warning" variant="lighter" className="mb-2">
                邮箱插件存储当前未持久化。
              </Alert>
            )}

            <PluginBulkBar
              count={selected.size}
              onClear={() => setSelected(new Set())}
              onClosedWithFocus={() => focusPluginRow()}
            >
              {(narrow) => (
                <>
                  <PluginBulkAction
                    label="收信"
                    icon={<ReceiveMailIcon className="size-3.5" />}
                    narrow={narrow}
                    keepLabel
                    disabled={mutating}
                    onClick={() => void queueSelected('receive')}
                  />
                  <PluginBulkAction
                    label="刷新 Token"
                    icon={<RefreshIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={mutating}
                    onClick={() => void queueSelected('refresh')}
                  />
                  <Tooltip
                    content={
                      !canCreateAccounts
                        ? '需要已运行并授权邮箱导入方法的 Vinted 账号池插件'
                        : overAccountCreateCap
                          ? '单次最多为 100 个邮箱批量创建关联账号'
                          : undefined
                    }
                  >
                    <span className="inline-flex">
                      <PluginBulkAction
                        label="创建账号"
                        icon={<SyncIcon className="size-3.5" />}
                        narrow={narrow}
                        disabled={mutating || !canCreateAccounts || overAccountCreateCap}
                        onClick={() => {
                          setCreatingAccounts(selectedIdentities)
                        }}
                      />
                    </span>
                  </Tooltip>
                  <Tooltip
                    content={
                      !canExport
                        ? '批量导出需要更新邮箱插件以启用导出方法'
                        : overExportCap
                          ? '单次最多导出 2000 个邮箱'
                          : undefined
                    }
                  >
                    <span className="inline-flex">
                      <PluginBulkAction
                        label="导出"
                        icon={<DownloadIcon className="size-3.5" />}
                        narrow={narrow}
                        disabled={mutating || !canExport || overExportCap}
                        onClick={() => {
                          exportIdentity.current = `${plugin?.version}:${plugin?.installation}:${plugin?.runtimeGeneration}`
                          setExporting(selectedIdentities)
                        }}
                      />
                    </span>
                  </Tooltip>
                  <PluginBulkAction
                    label="删除"
                    icon={<DeleteIcon className="size-3.5" />}
                    narrow={narrow}
                    danger
                    keepLabel
                    disabled={mutating}
                    onClick={() => setDeleting(selectedIdentities)}
                  />
                </>
              )}
            </PluginBulkBar>

            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              <DataList<MailboxRowItem>
                aria-label="邮箱列表"
                status={
                  !hasLoaded && loading
                    ? 'loading'
                    : !hasLoaded && loadError
                      ? 'error'
                      : 'ready'
                }
                loading={<LoadingRows inGrid />}
                error={
                  <EmptyState
                    icon={<NavExtensionsIcon />}
                    title="邮箱列表读取失败"
                    hint={loadError ?? undefined}
                    action={{
                      label: '重试',
                      onClick: () => void refresh(),
                    }}
                  />
                }
                items={list.items}
                columns={list.columns}
                layout={dataListLayout}
                rowHeight={LIST_ROW_HEIGHT}
                getId={(row) => row.mailbox.id}
                getName={(row) => row.mailbox.email}
                selected={selected}
                activeId={activeId}
                onActiveChange={setActiveId}
                currentId={activeMailbox?.id}
                bottomInset={bottomInset}
                openOnClick
                onOpen={(row) => setOpenedId(row.mailbox.id)}
                onSelectedChange={(next) => {
                  if (!mutating) setSelected(next)
                }}
                onDelete={(ids) => {
                  if (mutating) return
                  const targets: MailboxIdentity[] = []
                  for (const id of ids) {
                    const m = itemById.get(id)
                    if (m) targets.push({ id: m.id, email: m.email, enabled: m.enabled })
                  }
                  if (targets.length > 0) setDeleting(targets)
                }}
                rowActions={(row) => (
                  <div className="flex items-center gap-1">
                    <PluginRowAction
                      label="读取邮件"
                      icon={<ReadMailIcon className="size-3.5" />}
                      disabled={!row.mailbox.enabled}
                      onClick={() => openReader(row.mailbox)}
                    />
                    <PluginRowAction
                      label="收取新邮件"
                      icon={<ReceiveMailIcon className="size-3.5" />}
                      disabled={!row.mailbox.enabled || mutating}
                      onClick={() => void queueSelected('receive', [row.mailbox.id])}
                    />
                    <PluginRowAction
                      label="编辑邮箱"
                      icon={<EditIcon className="size-3.5" />}
                      onClick={() => {
                        setFormError(null)
                        setEditing(row.mailbox)
                      }}
                    />
                  </div>
                )}
                menuItems={rowMenu}
                labels={{
                  selectAll: '选择全部当前邮箱',
                  select: (email) => `选择 ${email}`,
                  more: '更多邮箱操作',
                  actions: t('profileTable.colActions'),
                  selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                  selectionCleared: '已取消选择',
                }}
                empty={
                  keyword.trim() ? (
                    <EmptyState
                      icon={<SearchIcon />}
                      title={`未找到“${keyword.trim()}”`}
                      action={{ label: '清除搜索', onClick: () => setKeyword('') }}
                    />
                  ) : activeFilterCount > 0 ? (
                    <EmptyState
                      icon={<NavExtensionsIcon />}
                      title="没有符合筛选条件的邮箱"
                      action={{ label: '清除筛选', onClick: clearDimensionFilters }}
                    />
                  ) : (
                    <EmptyState
                      title="邮箱列表为空"
                      hint="添加邮箱或上传 UTF-8 TXT 四段资料批量导入。"
                    />
                  )
                }
              />
              <PersistentHorizontalScrollbar
                scrollRef={list.layout.scrollRef}
                gridRef={list.layout.gridRef}
                layoutKey={list.layout.template}
              />
            </div>
          </ListColumn>

          <MailboxPeek
            mailbox={activeMailbox}
            busy={mutating}
            canAssociate={canAssociate}
            onClose={() => {
              const prev = activeMailbox?.id
              setOpenedId(null)
              focusPluginRow(prev)
            }}
            onRead={openReader}
            onReceive={(row) => void queueSelected('receive', [row.id])}
            onRefreshToken={(row) => void queueSelected('refresh', [row.id])}
            onMarkAllRead={(row) => void markAllRead(row)}
            onAuthorize={setAuthorizing}
            onLinkAccount={setLinking}
            onEdit={(row) => {
              setFormError(null)
              setEditing(row)
            }}
            onDelete={(row) =>
              setDeleting([{ id: row.id, email: row.email, enabled: row.enabled }])
            }
          />
        </div>
        )}
      </PageBody>

      {editing !== undefined && (
        <MailboxForm
          mailbox={editing}
          busy={mutating}
          error={formError}
          onClose={() => {
            setFormError(null)
            setEditing(undefined)
          }}
          onSave={(input) => void save(input)}
        />
      )}
      {deleting && (
        <AlertModal
          open
          status="error"
          title={
            deleting.length > 1 ? `批量删除 ${deleting.length} 个邮箱` : '删除邮箱资料'
          }
          description={`将从本机删除 ${deleting.length} 个邮箱资料、凭据和任务，不会从 Microsoft 远端删除邮箱。${deleting
            .slice(0, 6)
            .map((item) => `\n${item.email}`)
            .join(
              '',
            )}${deleting.length > 6 ? `\n…以及另外 ${deleting.length - 6} 个` : ''}`}
          confirmLabel={deleting.length > 1 ? '批量删除' : '删除邮箱'}
          isLoading={mutating}
          onOpenChange={(open) => {
            if (!open && !mutating) setDeleting(null)
          }}
          onConfirm={() => void remove()}
        />
      )}
      {importOpen && (
        <DialogModal
          open
          title="批量导入 Microsoft 邮箱"
          subtitle="每行格式：邮箱----密码----client_id----refresh_token。密码仅作为资料保存，不用于登录。"
          size="lg"
          isLoading={mutating || readingFile}
          isDisabled={!importText.trim() || readingFile}
          confirmLabel={
            importLineCount > 0 ? `导入 ${importLineCount} 行邮箱` : '导入邮箱'
          }
          onConfirm={() => void importRows()}
          onCancel={() => {
            if (!mutating && !readingFile) {
              importRead.current++
              setImportOpen(false)
            }
          }}
          onOpenChange={(open) => {
            if (!open && !mutating && !readingFile) {
              importRead.current++
              setImportOpen(false)
            }
          }}
        >
          <div className="flex flex-col gap-3 py-inset">
            <Select
              label="收信方式"
              size="xsmall"
              value={importTransport}
              disabled={mutating || readingFile}
              onChange={(value) => setImportTransport(value as 'graph' | 'imap')}
              options={[
                { value: 'graph', label: 'Microsoft Graph' },
                { value: 'imap', label: 'OAuth IMAP' },
              ]}
            />
            <Input
              inputSize="xsmall"
              label="导入到分组"
              maxLength={64}
              value={importGroup}
              disabled={mutating || readingFile}
              onChange={(event) => setImportGroup(event.target.value)}
              hint="留空为未分组；输入新名称会为整批邮箱创建并使用该分组"
            />
            <PluginFileUploadField
              label="选择 UTF-8 TXT 文件"
              title="拖入 UTF-8 TXT 邮箱凭据文件，或从本机选择"
              hint="支持 .txt 文本 / 单次最多 10,000 行（自动分批导入）/ 8 MiB"
              accept=".txt,text/plain"
              disabled={mutating || readingFile}
              isLoading={readingFile}
              selectedFile={importFileMeta}
              onClear={() => {
                importRead.current++
                setImportFileMeta(null)
                setImportLineCount(0)
                setImportText('')
              }}
              onFiles={(files) => void chooseImportFile(files[0])}
            />
            {largeFileLoaded ? (
              <p className="m-0 rounded-control bg-bg-weak-50 px-3 py-2 text-secondary text-text-sub-600">
                {`已载入文件 ${importFileMeta.name}（共 ${importLineCount} 行有效资料），为保证大文件流畅响应已省略文本框预览，点击「导入 ${importLineCount} 行邮箱」即可自动分批写入。`}
              </p>
            ) : (
              <Textarea
                label="四段资料"
                rows={10}
                value={importText}
                disabled={mutating || readingFile}
                onChange={(event) => {
                  importRead.current++
                  setImportFileMeta(null)
                  setImportLineCount(0)
                  setImportText(event.target.value)
                }}
                hint="支持换行分隔，超出 400 行将自动分片提交"
              />
            )}
          </div>
        </DialogModal>
      )}
      {exporting && (
        <AlertModal
          open
          status="warning"
          title="导出邮箱凭据"
          description={`将下载明确选中的 ${exporting.length} 个邮箱的四段文本，包含邮箱密码、Client ID 和当前 Refresh token。请妥善保管下载文件。Graph 与 IMAP 分文件保存。${exporting
            .slice(0, 6)
            .map((item) => `\n${item.email}`)
            .join(
              '',
            )}${exporting.length > 6 ? `\n…以及另外 ${exporting.length - 6} 个` : ''}`}
          confirmLabel="确认下载含凭据文本"
          isLoading={mutating}
          onConfirm={() => void exportSelected()}
          onOpenChange={(open) => {
            if (!open && !mutating) setExporting(null)
          }}
        />
      )}
      {creatingAccounts && (
        <BulkAccountsDialog
          mailboxes={creatingAccounts}
          onClose={() => setCreatingAccounts(null)}
          onSuccess={(message) => {
            toast.ok(message)
            setCreatingAccounts(null)
          }}
        />
      )}
      {addOpen && (
        <AddMailboxDialog
          supportsV2={supportsV2}
          onClose={() => setAddOpen(false)}
          onSaved={() => {
            setAddOpen(false)
            lastSignatureRef.current = ''
            void refresh()
          }}
          onOpenOutlookImport={() => setImportOpen(true)}
        />
      )}
      {composeState && (
        <ComposeDialog
          mailboxes={items}
          defaultAccountId={composeState.accountId}
          initialTo={composeState.initialTo}
          onClose={() => setComposeState(null)}
          onSent={() => {
            setComposeState(null)
            void refresh({ silent: true })
          }}
        />
      )}
      {settingsOpen && (
        <Modal
          open
          title="收信与刷新设置"
          onOpenChange={(open) => {
            if (!open) setSettingsOpen(false)
          }}
        >
          <EmailSettings disabled={!compatible} />
        </Modal>
      )}
      {linking && canAssociate && (
        <MailboxRelationDialog
          mailbox={{ id: linking.id, email: linking.email, enabled: linking.enabled }}
          onClose={() => setLinking(null)}
          onSaved={() => toast.saved('账号邮箱关系已保存')}
        />
      )}
      {authorizing && (
        <AuthorizationDialog
          mailboxId={authorizing.id}
          email={authorizing.email}
          onClose={() => setAuthorizing(null)}
          onAuthorized={() => {
            setAuthorizing(null)
            lastSignatureRef.current = ''
            void refresh()
          }}
        />
      )}
    </>
  )
}
