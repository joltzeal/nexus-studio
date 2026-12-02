import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Select,
  Textarea,
  Tooltip,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { PageHeader } from '../../../widgets/PageHeader/PageHeader'
import { MorePluginFilters, PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import {
  AddIcon,
  CheckCircleIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  KeyIcon,
  ReadMailIcon,
  ReceiveMailIcon,
  RefreshIcon,
  SyncIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import { PluginRowAction } from '../PluginRowAction'
import { toast } from '../../../shared/model/toast'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import {
  EMAIL_PLUGIN_ID,
  STATUS_LABELS,
  formatMailTime,
  type MailTransport,
  type MailboxIdentity,
  type MailboxInput,
  type MailboxStatus,
  type MailboxView,
} from '../../../raccoon/plugins/email/model'
import { readMailboxImportFile } from '../../../raccoon/plugins/email/bulk'
import { emailApi, supportsEmailBase } from '../../../raccoon/plugins/email/api'
import { mailboxUnread } from '../../../raccoon/plugins/email/graph-read-state'
import { markAllMailboxRead } from '../../../raccoon/plugins/email/mark-all-read'
import { MailboxForm } from './MailboxForm'
import { MailboxPeek } from './MailboxPeek'
import { AuthorizationDialog } from './AuthorizationDialog'
import { MailReader } from './MailReader'
import { EmailSettings } from './EmailSettings'
import { BulkAccountsDialog } from './BulkAccountsDialog'
import { MailboxRelationDialog } from '../vinted-accounts/MailboxRelationDialog'
import {
  supportsAccountBase,
  supportsAccountOptional,
} from '../../../raccoon/plugins/vinted-accounts/api'
import { usePluginTask } from '../usePluginTask'
import { PluginFileUploadField, type SelectedUploadFileInfo } from '../PluginUploadField'
import {
  EMPTY_MAILBOX_ADVANCED_FILTERS,
  UNGROUPED_FILTER,
  filterMailboxRows,
  mailboxAdvancedFilterCount,
} from './mailbox-filters'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginPageLayout,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'

const ALL_MAILBOXES_PAGE_SIZE = 2000

export function EmailPage({ onManage }: { onManage: () => void }) {
  const t = useT()
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === EMAIL_PLUGIN_ID),
  )
  const compatible = supportsEmailBase(plugin) && isNativeRaccoon()
  const accountPlugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.vinted-accounts'),
  )
  const canAssociate =
    supportsAccountBase(accountPlugin) &&
    supportsAccountOptional(accountPlugin, 'mailbox')
  const canCreateAccounts =
    canAssociate && supportsAccountOptional(accountPlugin, 'mailboxImport')
  const canExport = emailApi.supports(plugin, 'export')
  const [linking, setLinking] = useState<MailboxView | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [durable, setDurable] = useState(true)
  const task = usePluginTask()
  const reads = useRef(0)
  const [items, setItems] = useState<MailboxView[]>([])
  const [hasLoaded, setHasLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<MailboxStatus | 'all'>('all')
  const [advanced, setAdvanced] = useState({ ...EMPTY_MAILBOX_ADVANCED_FILTERS })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const selectionRows = useRef(new Map<string, MailboxIdentity>())
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [exporting, setExporting] = useState<MailboxIdentity[] | null>(null)
  const exportIdentity = useRef<string | null>(null)
  const [creatingAccounts, setCreatingAccounts] = useState<MailboxIdentity[] | null>(null)
  const importRead = useRef(0)
  const importFileBusy = useRef(false)
  const [readingFile, setReadingFile] = useState(false)
  const [editing, setEditing] = useState<MailboxView | null | undefined>(undefined)
  const [deleting, setDeleting] = useState<MailboxIdentity[] | null>(null)
  const [reader, setReader] = useState<MailboxView | null>(null)
  const [authorizing, setAuthorizing] = useState<MailboxView | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importFileMeta, setImportFileMeta] = useState<SelectedUploadFileInfo | null>(
    null,
  )
  const [importTransport, setImportTransport] = useState<'graph' | 'imap'>('graph')
  const [importGroup, setImportGroup] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const filters = useRef({ query, status })
  useEffect(() => {
    filters.current = { query, status }
  }, [query, status])

  const refresh = useCallback(async () => {
    if (!compatible) return
    const latest = filters.current
    const request = ++reads.current
    const token = task.begin()
    setBusy(true)
    setError(null)
    try {
      const result = await emailApi.listMailboxes({
        query: latest.query,
        ...(latest.status === 'all' ? {} : { status: latest.status }),
        page: 1,
        pageSize: ALL_MAILBOXES_PAGE_SIZE,
      })
      if (!task.current(token) || request !== reads.current) return
      setItems(result.items)
      setHasLoaded(true)
      setDurable(result.storageDurable)
    } catch (cause) {
      if (task.current(token) && request === reads.current)
        setError(cause instanceof Error ? cause.message : '邮箱列表读取失败')
    } finally {
      if (task.current(token) && request === reads.current) setBusy(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compatible])

  useEffect(() => {
    void refresh()
    return () => {
      reads.current++
    }
  }, [query, status, compatible, refresh])

  useEffect(() => {
    if (!compatible) return
    const timer = window.setInterval(() => {
      if (
        !document.hidden &&
        !busy &&
        !editing &&
        !importOpen &&
        !reader &&
        !authorizing &&
        !deleting &&
        !linking &&
        !exporting &&
        !creatingAccounts
      )
        void refresh()
    }, 10_000)
    return () => window.clearInterval(timer)
  }, [
    compatible,
    busy,
    editing,
    importOpen,
    reader,
    authorizing,
    deleting,
    linking,
    exporting,
    creatingAccounts,
    refresh,
  ])

  const advancedCount = mailboxAdvancedFilterCount(advanced)
  const visibleItems = useMemo(
    () => filterMailboxRows(items, advanced),
    [items, advanced],
  )
  const groups = useMemo(
    () =>
      [...new Set(items.map((item) => item.group).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b, 'zh-CN'),
      ),
    [items],
  )
  useEffect(() => {
    selectionRows.current.clear()
    setSelected(new Set())
  }, [query, status, advanced])

  const activeMailbox = useMemo(
    () =>
      visibleItems.find((item) => item.id === openedId) ??
      items.find((item) => item.id === openedId) ??
      null,
    [items, openedId, visibleItems],
  )
  const bottomInset = useListEndRoom(selected.size > 0)

  async function markAllRead(row: MailboxView) {
    if (!row.enabled || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await markAllMailboxRead(row, emailApi, () => task.current(token))
      if (!result) return
      await refresh()
      if (!task.current(token)) return
      setNotice(
        `${row.email} / 已标记 ${result.updated} 封为已读${row.transport === 'graph' ? '（本机）' : ''}`,
      )
      if (result.failed || result.incomplete.length) {
        const problems = [
          ...(result.failed ? [`${result.failed} 封未更新`] : []),
          ...result.incomplete,
        ]
        setError((previous) => [previous, ...problems].filter(Boolean).join('；'))
      }
    } catch (cause) {
      if (task.current(token))
        setError(cause instanceof Error ? cause.message : '全部已读操作失败')
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  function rowMenu(row: MailboxView): MenuItem[] {
    return [
      {
        label: '读取邮件',
        icon: <ReadMailIcon className="size-3.5" />,
        disabled: !row.enabled,
        onSelect: () => setReader(row),
      },
      {
        label: '收取新邮件',
        icon: <ReceiveMailIcon className="size-3.5" />,
        disabled: !row.enabled || busy,
        onSelect: () => void queueSelected('receive', [row.id]),
      },
      {
        label: '刷新 Token',
        icon: <RefreshIcon className="size-3.5" />,
        disabled: !row.enabled || busy,
        onSelect: () => void queueSelected('refresh', [row.id]),
      },
      {
        label: '全部标记为已读',
        icon: <CheckCircleIcon className="size-3.5" />,
        disabled: !row.enabled || busy,
        onSelect: () => void markAllRead(row),
      },
      ...(canAssociate
        ? [
            {
              label: '关联 Vinted 账号',
              icon: <SyncIcon className="size-3.5" />,
              disabled: busy,
              onSelect: () => setLinking(row),
            },
          ]
        : []),
      ...(row.transport === 'graph'
        ? [
            {
              label: '授权邮箱',
              icon: <KeyIcon className="size-3.5" />,
              onSelect: () => setAuthorizing(row),
            },
          ]
        : []),
      {
        label: '编辑邮箱',
        icon: <EditIcon className="size-3.5" />,
        onSelect: () => setEditing(row),
      },
      { type: 'separator' },
      {
        label: '删除邮箱',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: busy,
        onSelect: () =>
          setDeleting([{ id: row.id, email: row.email, enabled: row.enabled }]),
      },
    ]
  }

  const columns: DataListColumn<MailboxView>[] = [
    {
      id: 'email',
      header: '邮箱',
      width: 'minmax(200px,1.4fr)',
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <strong className="truncate text-ui font-medium text-text-strong-950">
            {row.email}
          </strong>
          <span className="truncate text-micro text-text-soft-400">
            {row.transport === 'graph' ? 'Microsoft Graph' : 'OAuth IMAP'} /{' '}
            {row.note || '无备注'}
          </span>
        </span>
      ),
    },
    {
      id: 'status',
      header: '状态',
      width: 'minmax(150px,1fr)',
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <Badge
            size="small"
            color={
              row.status === 'active'
                ? 'success'
                : row.status === 'paused'
                  ? 'gray'
                  : row.status === 'error' || row.status === 'reauth-required'
                    ? 'error'
                    : 'warning'
            }
          >
            {STATUS_LABELS[row.status]}
          </Badge>
          <span className="max-w-full truncate text-micro text-text-soft-400">
            {row.lastError ??
              row.reception.lastError ??
              (row.enabled ? '已启用' : '已暂停')}
          </span>
        </span>
      ),
    },
    {
      id: 'group',
      header: '分组 / 添加时间',
      width: 'minmax(150px,.9fr)',
      cell: (row) => (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <Badge size="small" color={row.group ? 'primary' : 'gray'}>
            {row.group || '未分组'}
          </Badge>
          <span className="text-micro tabular-nums text-text-soft-400">
            {formatMailTime(row.createdAt)}
          </span>
        </span>
      ),
    },
    {
      id: 'counts',
      header: '未读',
      width: 'minmax(118px,.85fr)',
      cell: (row) => (
        <span className="text-secondary tabular-nums text-text-sub-600">
          收件箱 {mailboxUnread(row, 'inbox') ?? '—'} / 垃圾箱{' '}
          {mailboxUnread(row, 'junkemail') ?? '—'}
        </span>
      ),
    },
    {
      id: 'checked',
      header: '最近检查',
      width: 'minmax(140px,.9fr)',
      cell: (row) => (
        <span className="flex flex-col text-secondary text-text-sub-600">
          <span>{formatMailTime(row.reception.lastCheckedAt)}</span>
          <span className="text-micro text-text-soft-400">
            下次 {formatMailTime(row.reception.nextCheckAt)}
          </span>
        </span>
      ),
    },
  ]

  async function save(input: MailboxInput) {
    if (!task.acquire()) return
    const token = task.begin()
    reads.current++
    setBusy(true)
    setError(null)
    try {
      await emailApi.saveMailbox(input)
      if (!task.current(token)) return
      toast.saved('邮箱已保存')
      setEditing(undefined)
      await refresh()
    } catch (cause) {
      if (task.current(token))
        setError(cause instanceof Error ? cause.message : '邮箱保存失败')
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  async function remove() {
    if (!deleting?.length || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setBusy(true)
    setError(null)
    try {
      const result = await emailApi.removeMailboxes(
        deleting.map((item) => item.id),
        { supportsBatch: emailApi.supports(plugin, 'removeMany') },
      )
      if (!task.current(token)) return
      for (const item of deleting) selectionRows.current.delete(item.id)
      setSelected(new Set(selectionRows.current.keys()))
      if (openedId && deleting.some((item) => item.id === openedId)) setOpenedId(null)
      toast.ok(result.removed > 1 ? `已删除 ${result.removed} 个邮箱` : '邮箱已删除')
      setDeleting(null)
      setNotice(
        [
          `已从本机删除 ${result.removed} 个邮箱资料`,
          result.missing.length ? `${result.missing.length} 个邮箱已不存在` : null,
        ]
          .filter(Boolean)
          .join('；'),
      )
      await refresh()
    } catch (cause) {
      if (task.current(token))
        setError(cause instanceof Error ? cause.message : '邮箱删除失败')
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  async function importRows() {
    if (importFileBusy.current || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setBusy(true)
    setError(null)
    try {
      const result = await emailApi.importMailboxes(
        importText,
        importTransport,
        importGroup,
      )
      if (!task.current(token)) return
      setNotice(
        `导入 ${result.total} 行 / 新增 ${result.inserted} / 跳过 ${result.skipped} / 问题明细 ${result.errors.length}${result.errors.length === 50 ? '（最多显示 50 条）' : ''}`,
      )
      setImportText('')
      setImportFileMeta(null)
      setImportGroup('')
      setImportOpen(false)
      await refresh()
      if (result.errors.length)
        setError(
          result.errors.map((item) => `第 ${item.row} 行：${item.message}`).join('；'),
        )
    } catch (cause) {
      if (task.current(token))
        setError(cause instanceof Error ? cause.message : '邮箱导入失败')
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  async function queueSelected(kind: 'refresh' | 'receive', ids = [...selected]) {
    if (!ids.length || !task.acquire()) return
    const token = task.begin()
    reads.current++
    setBusy(true)
    try {
      const result =
        kind === 'refresh'
          ? await emailApi.queueRefresh(ids)
          : await emailApi.queueReceive(ids)
      if (!task.current(token)) return
      setNotice(`已排队 ${result.queued} 个，跳过 ${result.skipped} 个`)
      setSelected(new Set())
      selectionRows.current.clear()
      await refresh()
    } catch (cause) {
      if (task.current(token))
        setError(cause instanceof Error ? cause.message : '任务排队失败')
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  async function chooseImportFile(file: File | undefined) {
    if (!file || busy) return
    const request = ++importRead.current
    const token = task.begin()
    importFileBusy.current = true
    setReadingFile(true)
    setError(null)
    try {
      const text = await readMailboxImportFile(file)
      if (task.current(token) && request === importRead.current) {
        setImportText(text)
        setImportFileMeta({ name: file.name, size: file.size })
      }
    } catch (cause) {
      if (task.current(token) && request === importRead.current)
        setError(cause instanceof Error ? cause.message : '文件读取失败')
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
    setBusy(true)
    setError(null)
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
      setNotice(
        `已发起 ${result.total} 个邮箱的文本下载，请检查下载结果。Graph 与 IMAP 分文件保存。`,
      )
    } catch (cause) {
      if (task.current(token))
        setError(
          cause instanceof Error ? cause.message : '邮箱导出失败，请保留选择后重试',
        )
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  if (!compatible)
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

  const overBatchCap = selected.size > 100

  return (
    <>
      <PageHeader
        title="邮箱管理"
        count={
          !hasLoaded && busy
            ? undefined
            : visibleItems.length === items.length
              ? items.length
              : { shown: visibleItems.length, total: items.length }
        }
        actions={
          <>
            <Button
              size="xsmall"
              mode="ghost"
              variant="neutral"
              onClick={() => setSettingsOpen(true)}
            >
              收信设置
            </Button>
            <Button
              size="xsmall"
              mode="ghost"
              variant="neutral"
              disabled={busy}
              leftIcon={<RefreshIcon className="size-3.5" />}
              onClick={() => void refresh()}
            >
              刷新列表
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setImportOpen(true)}
            >
              批量导入
            </Button>
            <Button
              size="xsmall"
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={() => setEditing(null)}
            >
              添加邮箱
            </Button>
          </>
        }
      />
      <PluginPageLayout
        filters={
          <div className="mb-2.5">
            <PluginFilterRow label="邮箱筛选">
              <PluginSearch
                pageShortcut
                aria-label="搜索邮箱"
                placeholder="搜索邮箱、备注或分组"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Select
                className="w-[144px]!"
                aria-label="邮箱状态"
                size="xsmall"
                value={status}
                onChange={(value) => setStatus(value as MailboxStatus | 'all')}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'active', label: '正常' },
                  { value: 'pending', label: '待刷新' },
                  { value: 'reauth-required', label: '需重新授权' },
                  { value: 'error', label: '失败' },
                  { value: 'paused', label: '已暂停' },
                ]}
              />
              <MorePluginFilters label="邮箱高级筛选" count={advancedCount}>
                <PluginFilterRow label="邮箱高级条件">
                  <Select
                    className="w-[150px]!"
                    label="分组"
                    size="xsmall"
                    value={advanced.group}
                    options={[
                      { value: '', label: '全部分组' },
                      ...groups.map((group) => ({ value: group, label: group })),
                      { value: UNGROUPED_FILTER, label: '未分组' },
                    ]}
                    onChange={(value) =>
                      setAdvanced((current) => ({ ...current, group: value }))
                    }
                  />
                  <Select
                    className="w-[136px]!"
                    label="收信方式"
                    size="xsmall"
                    value={advanced.transport}
                    options={[
                      { value: '', label: '全部方式' },
                      { value: 'graph', label: 'Microsoft Graph' },
                      { value: 'imap', label: 'OAuth IMAP' },
                    ]}
                    onChange={(value) =>
                      setAdvanced((current) => ({
                        ...current,
                        transport: value as MailTransport | '',
                      }))
                    }
                  />
                  <Input
                    wrapperClassName="w-[142px]!"
                    inputSize="xsmall"
                    label="添加日期起"
                    type="date"
                    value={advanced.addedFrom}
                    max={advanced.addedTo || undefined}
                    onChange={(event) =>
                      setAdvanced((current) => ({
                        ...current,
                        addedFrom: event.target.value,
                      }))
                    }
                  />
                  <Input
                    wrapperClassName="w-[142px]!"
                    inputSize="xsmall"
                    label="添加日期止"
                    type="date"
                    value={advanced.addedTo}
                    min={advanced.addedFrom || undefined}
                    onChange={(event) =>
                      setAdvanced((current) => ({
                        ...current,
                        addedTo: event.target.value,
                      }))
                    }
                  />
                  <Button
                    size="xsmall"
                    mode="ghost"
                    variant="neutral"
                    disabled={!advancedCount}
                    onClick={() => setAdvanced({ ...EMPTY_MAILBOX_ADVANCED_FILTERS })}
                  >
                    重置高级筛选
                  </Button>
                </PluginFilterRow>
              </MorePluginFilters>
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                disabled={!query && status === 'all' && !advancedCount}
                onClick={() => {
                  setQuery('')
                  setStatus('all')
                  setAdvanced({ ...EMPTY_MAILBOX_ADVANCED_FILTERS })
                }}
              >
                清除筛选
              </Button>
            </PluginFilterRow>
          </div>
        }
        notice={
          <>
            {!durable && (
              <Alert status="warning" variant="lighter" className="mb-2">
                邮箱插件存储当前未持久化。
              </Alert>
            )}
            {error && (
              <Alert
                status="error"
                variant="lighter"
                className="mb-2"
                onClose={() => setError(null)}
              >
                {error}
              </Alert>
            )}
            {notice && (
              <Alert
                status="information"
                variant="lighter"
                className="mb-2"
                onClose={() => setNotice(null)}
              >
                {notice}
              </Alert>
            )}
          </>
        }
        list={
          <>
            <PluginBulkBar
              count={selected.size}
              onClear={() => {
                selectionRows.current.clear()
                setSelected(new Set())
              }}
              onClosedWithFocus={() => focusPluginRow()}
            >
              {(narrow) => (
                <>
                  <PluginBulkAction
                    label="收信"
                    icon={<ReceiveMailIcon className="size-3.5" />}
                    narrow={narrow}
                    keepLabel
                    disabled={busy || overBatchCap}
                    onClick={() => void queueSelected('receive')}
                  />
                  <PluginBulkAction
                    label="刷新 Token"
                    icon={<RefreshIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={busy || overBatchCap}
                    onClick={() => void queueSelected('refresh')}
                  />
                  <Tooltip
                    content={
                      !canCreateAccounts
                        ? '需要已运行并授权邮箱导入方法的 Vinted 账号池插件'
                        : overBatchCap
                          ? '每批最多操作 100 个邮箱'
                          : undefined
                    }
                  >
                    <span className="inline-flex">
                      <PluginBulkAction
                        label="创建账号"
                        icon={<SyncIcon className="size-3.5" />}
                        narrow={narrow}
                        disabled={busy || !canCreateAccounts || overBatchCap}
                        onClick={() => {
                          setError(null)
                          setCreatingAccounts([...selectionRows.current.values()])
                        }}
                      />
                    </span>
                  </Tooltip>
                  <Tooltip
                    content={
                      !canExport
                        ? '批量导出需要更新邮箱插件以启用导出方法'
                        : overBatchCap
                          ? '每批最多操作 100 个邮箱'
                          : undefined
                    }
                  >
                    <span className="inline-flex">
                      <PluginBulkAction
                        label="导出"
                        icon={<DownloadIcon className="size-3.5" />}
                        narrow={narrow}
                        disabled={busy || !canExport || overBatchCap}
                        onClick={() => {
                          setError(null)
                          exportIdentity.current = `${plugin?.version}:${plugin?.installation}:${plugin?.runtimeGeneration}`
                          setExporting([...selectionRows.current.values()])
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
                    disabled={busy}
                    onClick={() => setDeleting([...selectionRows.current.values()])}
                  />
                </>
              )}
            </PluginBulkBar>
            <DataList<MailboxView>
              aria-label="邮箱列表"
              items={visibleItems}
              columns={columns}
              rowHeight={56}
              getId={(row) => row.id}
              getName={(row) => row.email}
              labels={{
                selectAll: '选择全部邮箱',
                select: (email) => `选择 ${email}`,
                more: '更多邮箱操作',
                actions: '操作',
                selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                selectionCleared: '已取消选择',
              }}
              status={busy && !hasLoaded ? 'loading' : 'ready'}
              loading={<LoadingRows rowHeight={56} inGrid />}
              selected={selected}
              currentId={activeMailbox?.id}
              bottomInset={bottomInset}
              openOnClick
              onOpen={(row) => setOpenedId(row.id)}
              onSelectedChange={(ids) => {
                if (busy) return
                for (const row of visibleItems) {
                  if (ids.has(row.id))
                    selectionRows.current.set(row.id, {
                      id: row.id,
                      email: row.email,
                      enabled: row.enabled,
                    })
                  else selectionRows.current.delete(row.id)
                }
                setSelected(new Set(selectionRows.current.keys()))
              }}
              onDelete={(ids) => {
                if (busy) return
                const targets = items
                  .filter((row) => ids.includes(row.id))
                  .map(({ id, email, enabled }) => ({ id, email, enabled }))
                if (targets.length > 0) setDeleting(targets)
              }}
              rowActions={(row) => (
                <div className="flex items-center gap-1">
                  <PluginRowAction
                    label="读取邮件"
                    icon={<ReadMailIcon className="size-3.5" />}
                    disabled={!row.enabled}
                    onClick={() => setReader(row)}
                  />
                  <PluginRowAction
                    label="收取新邮件"
                    icon={<ReceiveMailIcon className="size-3.5" />}
                    disabled={!row.enabled || busy}
                    onClick={() => void queueSelected('receive', [row.id])}
                  />
                  <PluginRowAction
                    label="编辑邮箱"
                    icon={<EditIcon className="size-3.5" />}
                    onClick={() => setEditing(row)}
                  />
                </div>
              )}
              menuItems={rowMenu}
              empty={
                <EmptyState title="邮箱列表为空" hint="添加邮箱或按四段资料批量导入。" />
              }
            />
          </>
        }
        peek={
          <MailboxPeek
            mailbox={activeMailbox}
            busy={busy}
            canAssociate={canAssociate}
            onClose={() => {
              const prev = activeMailbox?.id
              setOpenedId(null)
              focusPluginRow(prev)
            }}
            onRead={setReader}
            onReceive={(row) => void queueSelected('receive', [row.id])}
            onRefreshToken={(row) => void queueSelected('refresh', [row.id])}
            onMarkAllRead={(row) => void markAllRead(row)}
            onAuthorize={setAuthorizing}
            onLinkAccount={setLinking}
            onEdit={setEditing}
            onDelete={(row) =>
              setDeleting([{ id: row.id, email: row.email, enabled: row.enabled }])
            }
          />
        }
      />
      {editing !== undefined && (
        <MailboxForm
          mailbox={editing}
          busy={busy}
          error={error}
          onClose={() => setEditing(undefined)}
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
            )}${deleting.length > 6 ? `\n…以及另外 ${deleting.length - 6} 个` : ''}${error ? `\n${error}` : ''}`}
          confirmLabel={deleting.length > 1 ? '批量删除' : '删除邮箱'}
          isLoading={busy}
          onOpenChange={(open) => {
            if (!open && !busy) setDeleting(null)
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
          isLoading={busy || readingFile}
          isDisabled={!importText.trim() || readingFile}
          confirmLabel="导入邮箱"
          onConfirm={() => void importRows()}
          onCancel={() => {
            if (!busy && !readingFile) {
              importRead.current++
              setImportOpen(false)
            }
          }}
          onOpenChange={(open) => {
            if (!open && !busy && !readingFile) {
              importRead.current++
              setImportOpen(false)
            }
          }}
        >
          <div className="flex flex-col gap-3 py-inset">
            {error && (
              <Alert status="error" variant="lighter">
                {error}
              </Alert>
            )}
            <Select
              label="收信方式"
              size="xsmall"
              value={importTransport}
              disabled={busy || readingFile}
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
              disabled={busy || readingFile}
              onChange={(event) => setImportGroup(event.target.value)}
              hint="留空为未分组；输入新名称会为整批邮箱创建并使用该分组"
            />
            <PluginFileUploadField
              label="选择 UTF-8 TXT 文件"
              title="拖入 UTF-8 TXT 邮箱凭据文件，或从本机选择"
              hint="支持 .txt 文本 / 每批最多 500 行 / 512 KiB"
              accept=".txt,text/plain"
              disabled={busy || readingFile}
              isLoading={readingFile}
              selectedFile={importFileMeta}
              onClear={() => {
                importRead.current++
                setImportFileMeta(null)
                setImportText('')
              }}
              onFiles={(files) => void chooseImportFile(files[0])}
            />
            <Textarea
              label="四段资料"
              rows={12}
              value={importText}
              disabled={busy || readingFile}
              onChange={(event) => {
                importRead.current++
                setImportFileMeta(null)
                setImportText(event.target.value)
              }}
              hint="支持换行分隔，每批最多 500 行 / 512 KiB"
            />
          </div>
        </DialogModal>
      )}
      {exporting && (
        <AlertModal
          open
          status="warning"
          title="导出邮箱凭据"
          description={`将下载明确选中的 ${exporting.length} 个邮箱的四段文本，包含邮箱密码、Client ID 和当前 Refresh token。请妥善保管下载文件。Graph 与 IMAP 分文件保存。${exporting.map((item) => `\n${item.email}`).join('')}${error ? `\n${error}` : ''}`}
          confirmLabel="确认下载含凭据文本"
          isLoading={busy}
          onConfirm={() => void exportSelected()}
          onOpenChange={(open) => {
            if (!open && !busy) setExporting(null)
          }}
        />
      )}
      {creatingAccounts && (
        <BulkAccountsDialog
          mailboxes={creatingAccounts}
          onClose={() => setCreatingAccounts(null)}
          onSuccess={(message) => {
            setNotice(message)
            setCreatingAccounts(null)
          }}
        />
      )}
      {reader && (
        <MailReader
          mailbox={reader}
          onClose={() => {
            setReader(null)
            void refresh()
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
            void refresh()
          }}
        />
      )}
    </>
  )
}
