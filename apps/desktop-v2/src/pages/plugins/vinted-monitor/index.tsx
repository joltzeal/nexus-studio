import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  Checkbox,
  DataList,
  EmptyState,
  Input,
  Modal,
  Pagination,
  Select,
  Textarea,
  Tooltip,
  useLatched,
  usePresence,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { HeaderMenu, PageHeader } from '../../../widgets/PageHeader'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import { PluginRowAction } from '../PluginRowAction'
import {
  LoadMoreSentinel,
  PluginBulkAction,
  PluginBulkBar,
  PluginPageLayout,
  PluginPropertyRow,
  PluginUnavailableView,
  focusPluginRow,
  usePeekDismiss,
} from '../PluginLayout'
import { AiImagePage, SourceImageHistoryDialog } from '../ai-image'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useT } from '../../../shared/i18n'
import { useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { toast } from '../../../shared/model/toast'
import { clip } from '../../../shared/lib/clipboard'
import { openExternalUrl } from '../../../raccoon/external-url'
import {
  ClockIcon,
  CopyIcon,
  DeleteIcon,
  EditIcon,
  ExternalLinkIcon,
  EyeIcon,
  PlayIcon,
  RegenerateIcon,
  SortAscIcon,
  SortDescIcon,
  StarOutlineIcon,
  UnstarIcon,
} from '../../../shared/icons'
import { supportsAiPage } from '../../../raccoon/plugins/ai-image/page-contract'
import type { AiImageHandoff } from '../../../raccoon/plugins/ai-image/types'
import {
  supportsVintedImages,
  supportsVintedMonitor,
  VINTED_PLUGIN_ID,
} from '../../../raccoon/plugins/vinted-monitor/page-contract'
import { loadVintedImage as imageLoader } from '../../../raccoon/plugins/vinted-monitor/image-transfer'
import { vintedMonitorApi } from '../../../raccoon/plugins/vinted-monitor/api'
import {
  unmutedFailures,
  useVintedMonitorAlerts,
  type MonitorFailureSummary,
} from '../../../raccoon/plugins/vinted-monitor/error-alerts'
import { emitMonitorDigestToast } from '../../../raccoon/plugins/vinted-monitor/error-watcher'
import {
  AVAILABILITY_LABELS,
  DEFAULT_FILTERS,
  EMPTY_FILTERS,
  VINTED_PAGE_SIZE,
  VINTED_PAGE_SIZES,
  errorMessage,
  formatRelativeUpdate,
  formatTime,
  itemFilterParams,
  itemHandoff,
  itemReferencePhotos,
  monitorKindLabel,
  RUN_STATUS_LABELS,
  type AvailabilityStatus,
  type FilterDraft,
  type Item,
  type ItemSummary,
  type Monitor,
  type MonitorInput,
  type MonitorProxy,
  type ProxyInput,
  type Run,
  type RunStatus,
  type VintedPageSize,
} from '../../../raccoon/plugins/vinted-monitor/model'

type Dialog =
  | { kind: 'monitors' }
  | { kind: 'monitor'; value: Monitor | null }
  | { kind: 'proxy'; value: MonitorProxy | null }
  | { kind: 'image'; item: ItemSummary }
  | { kind: 'runs'; monitor: Monitor }
  | { kind: 'remove-monitor'; monitor: Monitor }
  | { kind: 'remove-items'; items: ItemSummary[] }
  | { kind: 'handoff'; handoffs: AiImageHandoff[] }
  | { kind: 'history'; item: Item }
  | null

const blankMonitor: MonitorInput = {
  name: '',
  searchUrl: '',
  proxyId: null,
  intervalMinutes: 10,
  maxPages: 3,
  perPage: 20,
  enabled: true,
}
const blankProxy: ProxyInput = {
  name: '',
  scheme: 'http',
  host: '',
  port: 8080,
  username: '',
  enabled: true,
}
const RUNS_PAGE_SIZE = 20

function runStatusBadgeColor(
  status: RunStatus | null,
  enabled: boolean,
): 'gray' | 'information' | 'success' | 'warning' | 'error' {
  if (!enabled || status === null) return 'gray'
  switch (status) {
    case 'failed':
      return 'error'
    case 'partial':
    case 'interrupted':
      return 'warning'
    case 'success':
      return 'success'
    case 'running':
      return 'information'
  }
}

function message(cause: unknown) {
  return errorMessage(cause)
}

export function VintedMonitorPage({ onManage }: { onManage: () => void }) {
  const t = useT()
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((entry) => entry.id === VINTED_PLUGIN_ID),
  )
  const compatible = supportsVintedMonitor(plugin)
  const ready = isNativeRaccoon() && compatible
  const canImages = supportsVintedImages(plugin)
  const ai = usePluginCatalog((state) =>
    state.plugins.find((entry) => entry.id === 'studio.ai-image'),
  )
  const canAi = supportsAiPage(ai)
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [proxies, setProxies] = useState<MonitorProxy[]>([])
  const [defaultProxyId, setDefaultProxyId] = useState<string | null>(null)
  const [items, setItems] = useState<ItemSummary[]>([])
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(0)
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState<VintedPageSize>(VINTED_PAGE_SIZE)
  const [filters, setFilters] = useState<FilterDraft>(() => ({ ...DEFAULT_FILTERS }))
  const [dialog, setDialog] = useState<Dialog>(null)
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [reading, setReading] = useState(true)
  const hasRead = useRef(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const operation = useRef<AbortController | null>(null)
  const refreshSequence = useRef(0)
  const refresh = () => setRevision((current) => current + 1)
  const alertFailures = useVintedMonitorAlerts((state) => state.failures)
  const alertRecords = useVintedMonitorAlerts((state) => state.records)
  const pendingOpenMonitors = useVintedMonitorAlerts(
    (state) => state.pendingOpenMonitors,
  )
  const visibleAlerts = useMemo(
    () => unmutedFailures(alertFailures, alertRecords),
    [alertFailures, alertRecords],
  )

  useEffect(() => {
    if (!pendingOpenMonitors) return
    useVintedMonitorAlerts.getState().consumeOpenMonitors()
    setError(null)
    setDialog({ kind: 'monitors' })
  }, [pendingOpenMonitors])

  useEffect(() => {
    if (!ready) return
    const sequence = ++refreshSequence.current
    const initialRead = !hasRead.current
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      let delay = 15000
      try {
        const query = itemFilterParams(filters)
        const [monitorPage, proxyPage, itemPage] = await Promise.all([
          vintedMonitorApi.monitors(),
          vintedMonitorApi.proxies(),
          vintedMonitorApi.items({ ...query, page, pageSize }),
        ])
        if (sequence !== refreshSequence.current) return
        if (itemPage.totalPages > 0 && page >= itemPage.totalPages) {
          setPage(itemPage.totalPages - 1)
          return
        }
        if (itemPage.totalPages === 0 && page !== 0) {
          setPage(0)
          return
        }
        const needsRunFallback = monitorPage.items.some(
          (monitor) =>
            monitor.enabled &&
            (monitor.lastStatus === 'failed' || monitor.lastStatus === 'partial') &&
            monitor.consecutiveFailures === undefined &&
            monitor.lastError === undefined,
        )
        let recentRuns: Run[] | undefined
        if (needsRunFallback) {
          try {
            recentRuns = (
              await vintedMonitorApi.runs(undefined, { page: 0, pageSize: 50 })
            ).items
          } catch {
            recentRuns = undefined
          }
          if (sequence !== refreshSequence.current) return
        }
        useVintedMonitorAlerts
          .getState()
          .ingest(monitorPage.items, recentRuns, emitMonitorDigestToast)
        delay = monitorPage.items.some((monitor) => monitor.lastStatus === 'running')
          ? 3000
          : 15000
        setMonitors(monitorPage.items)
        setProxies(proxyPage.items)
        setDefaultProxyId(proxyPage.defaultProxyId)
        setItems(itemPage.items)
        setTotal(itemPage.total)
        setTotalPages(itemPage.totalPages)
        setLoaded(true)
        hasRead.current = true
        setReadError(null)
      } catch (cause) {
        if (sequence === refreshSequence.current) {
          const msg = message(cause)
          setReadError(msg)
          if (initialRead) {
            toast.fail({ title: '商品监控数据读取失败', detail: cause })
          }
        }
      } finally {
        if (sequence === refreshSequence.current) {
          if (initialRead) setReading(false)
          timer = setTimeout(() => void read(), delay)
        }
      }
    }
    if (initialRead) setReading(true)
    timer = setTimeout(() => void read(), 180)
    return () => {
      refreshSequence.current += 1
      clearTimeout(timer)
    }
  }, [ready, filters, page, pageSize, revision])

  useEffect(() => () => operation.current?.abort(), [])

  useEffect(() => {
    const available = new Set(items.map((item) => item.id))
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => available.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [items])

  async function mutate(
    action: (signal: AbortSignal) => Promise<unknown>,
    success?: string,
    reload = true,
  ): Promise<boolean> {
    if (operation.current) return false
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError(null)
    try {
      await action(controller.signal)
      if (controller.signal.aborted) return false
      if (success) toast.ok(success)
      if (reload) refresh()
      return true
    } catch (cause) {
      if (!controller.signal.aborted) {
        const msg = message(cause)
        setError(msg)
        toast.fail({ title: '商品监控操作失败', detail: cause })
      }
      return false
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const selectedItems = useMemo(
    () => items.filter((item) => selected.has(item.id)),
    [items, selected],
  )
  const activeSummary = useMemo(
    () => items.find((item) => item.id === openedId) ?? null,
    [items, openedId],
  )
  const bottomInset = useListEndRoom(selectedItems.length > 0)

  async function openBatch(targets = selectedItems) {
    if (targets.length === 0) return
    await mutate(
      async (signal) => {
        const handoffs: AiImageHandoff[] = []
        for (const summary of targets) {
          signal.throwIfAborted()
          const { item } = await vintedMonitorApi.getItem(summary.id)
          const photos = itemReferencePhotos(item).slice(0, 6)
          if (!photos.length)
            throw new Error(`「${item.title || item.externalId}」没有可用参考图。`)
          handoffs.push(itemHandoff(item, photos))
        }
        if (!signal.aborted && handoffs.length > 0)
          setDialog({ kind: 'handoff', handoffs })
      },
      undefined,
      false,
    )
  }

  async function starBatch(targets: ItemSummary[], starred: boolean) {
    if (targets.length === 0) return
    await mutate(
      async (signal) => {
        for (const item of targets) {
          signal.throwIfAborted()
          await vintedMonitorApi.starItem(item.id, starred)
        }
        setSelected(new Set())
      },
      starred ? `已收藏 ${targets.length} 件商品` : `已取消收藏 ${targets.length} 件商品`,
    )
  }

  if (!ready) {
    const title = !isNativeRaccoon()
      ? '请在桌面应用中使用 Vinted 监控'
      : plugin?.state === 'unlicensed'
        ? 'Vinted 监控插件需要激活'
        : plugin?.state === 'running'
          ? 'Vinted 监控插件接口需要更新'
          : 'Vinted 监控插件尚未就绪'
    return (
      <PluginUnavailableView
        title="Vinted 商品监控"
        heading={title}
        hint="请在桌面应用中启动已授权的监控插件。"
        onManage={onManage}
      />
    )
  }

  const selectedMonitor = filters.monitorId
  const filterUpdate = (patch: Partial<FilterDraft>) => {
    setFilters((current) => ({ ...current, ...patch }))
    setPage(0)
    setSelected(new Set())
  }
  const favouriteSort =
    filters.order === 'favourite_asc'
      ? 'ascending'
      : filters.order === 'favourite_desc'
        ? 'descending'
        : null

  const columns: DataListColumn<ItemSummary>[] = [
    {
      id: 'image',
      header: '图片',
      width: '60px',
      className: 'flex items-center justify-start',
      cell: (item) => (
        <div
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <ItemThumbnail
            itemId={item.id}
            url={item.imageUrl}
            enabled={canImages}
            load={imageLoader}
            onOpen={() => setDialog({ kind: 'image', item })}
          />
        </div>
      ),
    },
    {
      id: 'product',
      header: '商品',
      width: 'minmax(220px, 2fr)',
      className: 'text-left',
      cell: (item) => (
        <div className="flex min-w-0 flex-col items-start gap-0.5 text-left">
          <div className="flex min-w-0 max-w-full items-center gap-1.5">
            <Tooltip content={item.title || item.externalId} whenTruncated>
              <strong className="truncate text-ui font-medium text-text-strong-950">
                {item.title || item.externalId}
              </strong>
            </Tooltip>
            {item.starred && (
              <Badge size="small" color="warning">
                已收藏
              </Badge>
            )}
          </div>
          <span className="max-w-full truncate text-micro text-text-soft-400">
            {item.brand || '未标注品牌'} / {item.price || '价格未标注'} {item.currency}
          </span>
        </div>
      ),
    },
    {
      id: 'monitor',
      header: '监控',
      width: 'minmax(128px, 1fr)',
      className: 'text-left',
      cell: (item) => (
        <span className="block truncate text-left text-secondary text-text-sub-600">
          {monitors.find((monitor) => monitor.id === item.monitorId)?.name ??
            item.monitorId}
        </span>
      ),
    },
    {
      id: 'favourite',
      header: (
        <span
          data-sort="favourite"
          aria-sort={favouriteSort ?? 'none'}
          className="inline-flex items-center whitespace-nowrap"
        >
          <Button
            mode="link"
            variant="neutral"
            size="3xsmall"
            contentAlign="start"
            static
            className="shrink-0 whitespace-nowrap text-inherit!"
            rightIcon={
              favouriteSort === 'ascending' ? (
                <SortAscIcon className="size-3.5 text-text-sub-600" />
              ) : (
                <SortDescIcon
                  className={`size-3.5 ${
                    favouriteSort === 'descending' ? 'text-text-sub-600' : 'opacity-40'
                  }`}
                />
              )
            }
            aria-label={
              favouriteSort === 'descending'
                ? '收藏数已降序，点击改为升序'
                : favouriteSort === 'ascending'
                  ? '收藏数已升序，点击改为降序'
                  : '按收藏数降序排序'
            }
            onClick={() =>
              filterUpdate({
                order:
                  favouriteSort === 'descending' ? 'favourite_asc' : 'favourite_desc',
              })
            }
          >
            收藏
          </Button>
        </span>
      ),
      width: '88px',
      className: 'text-left',
      cell: (item) => (
        <span className="block text-left text-secondary tabular-nums text-text-sub-600">
          {item.favouriteCount ?? '—'}
        </span>
      ),
    },
    {
      id: 'collected',
      header: '采集时间',
      width: '168px',
      className: 'text-left',
      cell: (item) => (
        <span className="flex flex-col items-start gap-0.5 whitespace-nowrap text-left">
          <span className="text-secondary tabular-nums text-text-sub-600">
            {formatTime(item.collectedAt)}
          </span>
          <span className="text-micro text-text-soft-400">
            {formatRelativeUpdate(item.lastSeenAt)}
          </span>
        </span>
      ),
    },
  ]

  function rowMenu(item: ItemSummary): MenuItem[] {
    return [
      {
        label: '查看详情',
        icon: <EyeIcon className="size-3.5" />,
        onSelect: () => setOpenedId(item.id),
      },
      {
        label: item.starred ? '取消收藏' : '收藏商品',
        icon: item.starred ? (
          <UnstarIcon className="size-3.5" />
        ) : (
          <StarOutlineIcon className="size-3.5" />
        ),
        disabled: busy,
        onSelect: () =>
          void mutate(() => vintedMonitorApi.starItem(item.id, !item.starred)),
      },
      ...(canImages && canAi
        ? [
            {
              label: '生成商品场景',
              icon: <RegenerateIcon className="size-3.5" />,
              disabled: busy,
              onSelect: () => void openBatch([item]),
            },
          ]
        : []),
      ...(item.url
        ? [
            {
              label: '复制商品链接',
              icon: <CopyIcon className="size-3.5" />,
              onSelect: () =>
                void clip.write(item.url).then(() => toast.ok('商品链接已复制')),
            },
            {
              label: '查看原商品',
              icon: <ExternalLinkIcon className="size-3.5" />,
              onSelect: () => void openExternalUrl(item.url),
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '删除归档商品',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: busy,
        onSelect: () => {
          setError(null)
          setDialog({ kind: 'remove-items', items: [item] })
        },
      },
    ]
  }

  return (
    <>
      <PageHeader
        title="Vinted 商品监控"
        count={loaded ? total : undefined}
        actions={
          <>
            <Button
              size="xsmall"
              mode="ghost"
              variant="neutral"
              disabled={busy}
              onClick={() => void refresh()}
            >
              刷新
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => {
                setError(null)
                setDialog({ kind: 'monitors' })
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <span>监控配置 / {monitors.length}</span>
                {alertFailures.length > 0 && (
                  <Badge size="small" color="error">
                    {alertFailures.length} 异常
                  </Badge>
                )}
              </span>
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setDialog({ kind: 'proxy', value: null })}
            >
              采集代理 / {proxies.length}
            </Button>
            <Button
              size="xsmall"
              onClick={() => {
                setError(null)
                setDialog({ kind: 'monitor', value: null })
              }}
            >
              新建监控
            </Button>
            <HeaderMenu
              label="商品监控选项"
              items={[{ label: '管理插件', onSelect: onManage }]}
            />
          </>
        }
      />
      <PluginPageLayout
        filters={
          <div className="mb-2.5">
            <PluginFilterRow label="商品归档筛选">
              <PluginSearch
                pageShortcut
                aria-label="搜索商品"
                value={filters.keyword}
                maxLength={100}
                placeholder="标题、品牌、卖家或来源 ID"
                onChange={(event) => filterUpdate({ keyword: event.target.value })}
              />
              <Select
                className="w-[104px]!"
                size="xsmall"
                aria-label="监控来源"
                value={selectedMonitor}
                options={[
                  { value: '', label: '全部监控' },
                  ...monitors.map((monitor) => ({
                    value: monitor.id,
                    label: monitor.name,
                  })),
                ]}
                onChange={(value) => filterUpdate({ monitorId: value })}
              />
              <Select
                className="w-[88px]!"
                size="xsmall"
                aria-label="商品状态"
                value={filters.availabilityStatus}
                options={[
                  { value: '', label: '全部状态' },
                  ...Object.entries(AVAILABILITY_LABELS).map(([value, label]) => ({
                    value,
                    label,
                  })),
                ]}
                onChange={(value) => filterUpdate({ availabilityStatus: value })}
              />
              <Select
                className="w-[80px]!"
                size="xsmall"
                aria-label="收藏状态"
                value={filters.starred}
                options={[
                  { value: '', label: '全部' },
                  { value: 'true', label: '已收藏' },
                  { value: 'false', label: '未收藏' },
                ]}
                onChange={(value) => filterUpdate({ starred: value })}
              />
              <Select
                className="w-[120px]!"
                size="xsmall"
                aria-label="收藏数筛选"
                value={filters.favouriteCountOp}
                options={[
                  { value: '', label: '收藏数不限' },
                  { value: 'eq', label: '收藏数 =' },
                  { value: 'ne', label: '收藏数 ≠' },
                  { value: 'gt', label: '收藏数 >' },
                  { value: 'ge', label: '收藏数 ≥' },
                  { value: 'lt', label: '收藏数 <' },
                  { value: 'le', label: '收藏数 ≤' },
                  { value: 'between', label: '收藏数区间' },
                  { value: 'isNull', label: '收藏数未提供' },
                  { value: 'notNull', label: '收藏数已提供' },
                ]}
                onChange={(value) =>
                  filterUpdate(
                    value === '' || value === 'isNull' || value === 'notNull'
                      ? { favouriteCountOp: value, favouriteCount: '', favouriteCountEnd: '' }
                      : { favouriteCountOp: value },
                  )
                }
              />
              {filters.favouriteCountOp &&
                filters.favouriteCountOp !== 'isNull' &&
                filters.favouriteCountOp !== 'notNull' && (
                  <Input
                    wrapperClassName="w-[96px]!"
                    aria-label={
                      filters.favouriteCountOp === 'between' ? '收藏数下限' : '收藏数'
                    }
                    placeholder={
                      filters.favouriteCountOp === 'between' ? '下限' : '收藏数'
                    }
                    inputSize="xsmall"
                    type="number"
                    value={filters.favouriteCount}
                    onChange={(event) =>
                      filterUpdate({ favouriteCount: event.target.value })
                    }
                  />
                )}
              {filters.favouriteCountOp === 'between' && (
                <Input
                  wrapperClassName="w-[96px]!"
                  aria-label="收藏数上限"
                  placeholder="上限"
                  inputSize="xsmall"
                  type="number"
                  value={filters.favouriteCountEnd}
                  onChange={(event) =>
                    filterUpdate({ favouriteCountEnd: event.target.value })
                  }
                />
              )}
              <Select
                className="w-[96px]!"
                size="xsmall"
                aria-label="排序方式"
                value={filters.order}
                options={[
                  { value: 'collected_desc', label: '最近采集' },
                  { value: 'favourite_desc', label: '收藏最多' },
                  { value: 'favourite_asc', label: '收藏最少' },
                ]}
                onChange={(value) => filterUpdate({ order: value })}
              />
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                onClick={() => {
                  setFilters({ ...EMPTY_FILTERS })
                  setPage(0)
                  setSelected(new Set())
                }}
              >
                清除
              </Button>
            </PluginFilterRow>
          </div>
        }
        notice={
          visibleAlerts.length > 0 ? (
            <Alert
              status="warning"
              variant="lighter"
              className="mb-2.5 shrink-0"
              title={
                visibleAlerts.length === 1
                  ? `监控「${visibleAlerts[0]!.monitorName}」${
                      visibleAlerts[0]!.consecutiveFailures > 1
                        ? `已连续失败 ${visibleAlerts[0]!.consecutiveFailures} 次`
                        : '采集失败'
                    }`
                  : `当前有 ${visibleAlerts.length} 个监控配置持续异常（累计失败 ${visibleAlerts.reduce(
                      (sum, item) => sum + Math.max(1, item.consecutiveFailures),
                      0,
                    )} 次）`
              }
              action={
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="3xsmall"
                    mode="stroke"
                    variant="neutral"
                    onClick={() => {
                      setError(null)
                      setDialog({ kind: 'monitors' })
                    }}
                  >
                    查看异常配置
                  </Button>
                  <Button
                    size="3xsmall"
                    mode="ghost"
                    variant="neutral"
                    onClick={() => useVintedMonitorAlerts.getState().muteCurrent()}
                  >
                    暂不提醒
                  </Button>
                </div>
              }
            >
              {visibleAlerts.length === 1
                ? visibleAlerts[0]!.error
                : `最近异常：${visibleAlerts[0]!.monitorName} / ${visibleAlerts[0]!.error}`}
            </Alert>
          ) : null
        }
        list={
          <>
            <PluginBulkBar
              count={selectedItems.length}
              onClear={() => setSelected(new Set())}
              onClosedWithFocus={() => focusPluginRow()}
            >
              {(narrow) => (
                <>
                  {canImages && canAi && (
                    <PluginBulkAction
                      label="批量生图"
                      icon={<RegenerateIcon className="size-3.5" />}
                      narrow={narrow}
                      keepLabel
                      disabled={busy || reading || Boolean(readError)}
                      onClick={() => void openBatch(selectedItems)}
                    />
                  )}
                  <PluginBulkAction
                    label="收藏"
                    icon={<StarOutlineIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={busy || !selectedItems.some((item) => !item.starred)}
                    onClick={() =>
                      void starBatch(
                        selectedItems.filter((item) => !item.starred),
                        true,
                      )
                    }
                  />
                  <PluginBulkAction
                    label="取消收藏"
                    icon={<UnstarIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={busy || !selectedItems.some((item) => item.starred)}
                    onClick={() =>
                      void starBatch(
                        selectedItems.filter((item) => item.starred),
                        false,
                      )
                    }
                  />
                  <PluginBulkAction
                    label="删除归档"
                    icon={<DeleteIcon className="size-3.5" />}
                    narrow={narrow}
                    danger
                    keepLabel
                    disabled={busy}
                    onClick={() => {
                      setError(null)
                      setDialog({ kind: 'remove-items', items: selectedItems })
                    }}
                  />
                </>
              )}
            </PluginBulkBar>
            <DataList<ItemSummary>
              aria-label="商品归档"
              items={items}
              columns={columns}
              actionsWidth="96px"
              rowHeight={64}
              getId={(item) => item.id}
              getName={(item) => item.title || item.externalId}
              selected={selected}
              currentId={activeSummary?.id}
              bottomInset={bottomInset}
              openOnClick
              onOpen={(item) => setOpenedId(item.id)}
              onSelectedChange={(next) => {
                if (!busy) setSelected(next)
              }}
              onDelete={(ids) => {
                if (busy) return
                const targets = items.filter((item) => ids.includes(item.id))
                if (targets.length > 0) {
                  setError(null)
                  setDialog({ kind: 'remove-items', items: targets })
                }
              }}
              rowActions={(item) => (
                <div className="flex flex-nowrap items-center gap-1">
                  <PluginRowAction
                    label={item.starred ? '取消收藏' : '收藏商品'}
                    icon={
                      item.starred ? (
                        <UnstarIcon className="size-3.5" />
                      ) : (
                        <StarOutlineIcon className="size-3.5" />
                      )
                    }
                    disabled={busy}
                    onClick={() =>
                      void mutate(() =>
                        vintedMonitorApi.starItem(item.id, !item.starred),
                      )
                    }
                  />
                  <PluginRowAction
                    label="删除归档商品"
                    icon={<DeleteIcon className="size-3.5" />}
                    variant="error"
                    disabled={busy}
                    onClick={() => {
                      setError(null)
                      setDialog({ kind: 'remove-items', items: [item] })
                    }}
                  />
                </div>
              )}
              menuItems={rowMenu}
              labels={{
                selectAll: '选择全部商品',
                select: (name) => `选择 ${name}`,
                more: '更多商品操作',
                actions: '操作',
                selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                selectionCleared: '已取消选择',
              }}
              status={
                reading
                  ? 'loading'
                  : !loaded && readError
                    ? 'error'
                    : 'ready'
              }
              loading={<LoadingRows rowHeight={64} inGrid />}
              error={
                <EmptyState
                  title="商品归档读取失败"
                  hint={readError ?? undefined}
                  action={{ label: '重试', onClick: refresh }}
                />
              }
              empty={<EmptyState title="没有匹配的商品" />}
            />
          </>
        }
        footer={
          <div className="mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2">
            <span className="text-secondary tabular-nums text-text-sub-600">
              共 {total} 件 / 第 {totalPages > 0 ? page + 1 : 0} / {totalPages} 页
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {totalPages > 0 && (
                <Pagination
                  asLinks={false}
                  showInfo={false}
                  page={page + 1}
                  totalPages={totalPages}
                  onPageChange={(nextPage) => {
                    setPage(Math.max(0, nextPage - 1))
                    setSelected(new Set())
                  }}
                  className="w-auto!"
                />
              )}
              <Select
                className="w-[104px]!"
                size="xsmall"
                aria-label="每页商品数"
                value={String(pageSize)}
                options={VINTED_PAGE_SIZES.map((size) => ({
                  value: String(size),
                  label: `${size} 条/页`,
                }))}
                onChange={(nextValue) => {
                  const parsed = Number(nextValue)
                  if (parsed === 20 || parsed === 50) {
                    setPageSize(parsed)
                    setPage(0)
                    setSelected(new Set())
                  }
                }}
              />
            </div>
          </div>
        }
        peek={
          <MonitorItemPeek
            summary={activeSummary}
            revision={revision}
            canImages={canImages}
            canAi={canAi}
            busy={busy}
            onClose={() => {
              const prev = activeSummary?.id
              setOpenedId(null)
              focusPluginRow(prev)
            }}
            onChanged={refresh}
            onStar={(item) =>
              void mutate(() => vintedMonitorApi.starItem(item.id, !item.starred))
            }
            onRemove={(item) => {
              setError(null)
              setDialog({ kind: 'remove-items', items: [item] })
            }}
            onHandoff={(item, photos) =>
              setDialog({ kind: 'handoff', handoffs: [itemHandoff(item, photos)] })
            }
            onHistory={(item) => setDialog({ kind: 'history', item })}
          />
        }
      />

      {dialog?.kind === 'monitors' && (
        <MonitorListDialog
          monitors={monitors}
          failures={alertFailures}
          loaded={loaded}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          onCreate={() => {
            setError(null)
            setDialog({ kind: 'monitor', value: null })
          }}
          onEdit={(monitor) => {
            setError(null)
            setDialog({ kind: 'monitor', value: monitor })
          }}
          onRuns={(monitor) => setDialog({ kind: 'runs', monitor })}
          onRun={(monitor) => void mutate(() => vintedMonitorApi.runMonitor(monitor.id))}
          onRemove={(monitor) => {
            setError(null)
            setDialog({ kind: 'remove-monitor', monitor })
          }}
        />
      )}
      {dialog?.kind === 'monitor' && (
        <MonitorDialog
          value={dialog.value}
          proxies={proxies}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null)
            void refresh()
          }}
        />
      )}
      {dialog?.kind === 'proxy' && (
        <ProxyDialog
          value={dialog.value}
          proxies={proxies}
          defaultProxyId={defaultProxyId}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null)
            void refresh()
          }}
        />
      )}
      {dialog?.kind === 'runs' && (
        <RunDialog monitor={dialog.monitor} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'image' && (
        <Modal
          open
          size="lg"
          maxWidthClassName="max-w-[min(1120px,calc(100vw-2rem))]"
          title={dialog.item.title || '商品图片'}
          onClose={() => setDialog(null)}
        >
          <div data-image-preview className="flex items-center justify-center">
            <ControlledImage
              itemId={dialog.item.id}
              url={dialog.item.imageUrl}
              load={imageLoader}
              alt={dialog.item.title || '商品图片'}
              imageClassName="h-[70vh] max-h-[640px] min-h-[240px]"
            />
          </div>
        </Modal>
      )}
      {dialog?.kind === 'handoff' && (
        <Modal open size="lg" title="生成商品场景" onClose={() => setDialog(null)}>
          {dialog.handoffs.length > 1 && (
            <p className="text-secondary text-text-sub-600">
              当前商品：{dialog.handoffs[0]?.title} / 剩余 {dialog.handoffs.length} 件
            </p>
          )}
          <AiImagePage
            key={dialog.handoffs[0]?.source?.itemId}
            embedded
            onManage={onManage}
            handoff={dialog.handoffs[0]}
            loadVintedImage={imageLoader}
            onHandoffConsumed={(record) => {
              setDialog((current) => {
                if (current !== dialog) return current
                const remaining = current.handoffs.slice(1)
                return record && remaining.length
                  ? { kind: 'handoff', handoffs: remaining }
                  : null
              })
            }}
          />
        </Modal>
      )}
      {dialog?.kind === 'history' && (
        <SourceImageHistoryDialog
          onManage={onManage}
          onClose={() => setDialog(null)}
          source={{
            pluginId: VINTED_PLUGIN_ID,
            itemId: dialog.item.id,
            title: dialog.item.title,
            url: dialog.item.url,
          }}
        />
      )}
      {dialog?.kind === 'remove-monitor' && (
        <AlertModal
          open
          status="error"
          title="删除监控"
          description={
            error ?? `删除「${dialog.monitor.name}」？归档商品与运行记录会保留。`
          }
          confirmLabel="删除监控"
          isLoading={busy}
          onOpenChange={(open) => {
            if (!open && !operation.current) {
              setError(null)
              setDialog(null)
            }
          }}
          onConfirm={async () => {
            if (
              await mutate(async () => {
                const { removed } = await vintedMonitorApi.removeMonitor(
                  dialog.monitor.id,
                )
                toast.ok(removed ? '监控已删除' : '监控已不存在')
              })
            ) {
              if (filters.monitorId === dialog.monitor.id) filterUpdate({ monitorId: '' })
              setDialog(null)
            }
          }}
        />
      )}
      {dialog?.kind === 'remove-items' && (
        <AlertModal
          open
          status="error"
          title={
            dialog.items.length === 1
              ? '删除商品归档'
              : `删除 ${dialog.items.length} 件商品归档`
          }
          description={
            error ??
            (dialog.items.length === 1
              ? `删除「${dialog.items[0]?.title ?? ''}」归档？不会影响原平台商品。`
              : `删除选中的 ${dialog.items.length} 件归档商品？不会影响原平台商品。`)
          }
          confirmLabel="删除归档"
          isLoading={busy}
          onOpenChange={(open) => {
            if (!open && !operation.current) {
              setError(null)
              setDialog(null)
            }
          }}
          onConfirm={async () => {
            const targets = dialog.items.slice()
            if (
              await mutate(async (signal) => {
                let removedCount = 0
                for (const entry of targets) {
                  signal.throwIfAborted()
                  const { removed } = await vintedMonitorApi.removeItem(entry.id)
                  if (removed) removedCount += 1
                }
                toast.ok(
                  targets.length === 1
                    ? removedCount > 0
                      ? '商品归档已删除'
                      : '商品归档已不存在'
                    : `已删除 ${removedCount} 件商品归档`,
                )
              })
            ) {
              const deletedIds = new Set(targets.map((entry) => entry.id))
              if (openedId && deletedIds.has(openedId)) setOpenedId(null)
              setSelected((current) => {
                const next = new Set(current)
                for (const id of deletedIds) next.delete(id)
                return next
              })
              setDialog(null)
            }
          }}
        />
      )}
    </>
  )
}

function MonitorItemPeek({
  summary,
  revision,
  canImages,
  canAi,
  busy: pageBusy,
  onClose,
  onChanged,
  onStar,
  onRemove,
  onHandoff,
  onHistory,
}: {
  summary: ItemSummary | null
  revision: number
  canImages: boolean
  canAi: boolean
  busy: boolean
  onClose: () => void
  onChanged: () => void
  onStar: (summary: ItemSummary) => void
  onRemove: (summary: ItemSummary) => void
  onHandoff: (item: Item, photos: string[]) => void
  onHistory: (item: Item) => void
}) {
  const t = useT()
  const id = summary?.id ?? null
  const [loaded, setLoaded] = useState<{
    id: string
    item?: Item
    error?: string
  } | null>(null)
  const [status, setStatus] = useState<AvailabilityStatus>('pending')
  const [note, setNote] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [viewing, setViewing] = useState<string | undefined>(undefined)

  usePeekDismiss(summary !== null, onClose)

  useEffect(() => {
    if (!id) return
    let live = true
    void vintedMonitorApi
      .getItem(id)
      .then(({ item }) => {
        if (!live) return
        setLoaded({ id, item })
        setStatus(
          item.availabilityStatus === 'unknown'
            ? 'pending'
            : item.availabilityStatus,
        )
        setNote(item.statusNote ?? '')
        const photos = itemReferencePhotos(item)
        setPicked(photos.slice(0, 1))
        setViewing(photos[0])
      })
      .catch((cause) => {
        if (live) setLoaded({ id, error: message(cause) })
      })
    return () => {
      live = false
    }
  }, [id, revision])

  const presence = usePresence(id, { maxExitMs: 250 })
  const shown = useLatched(summary)
  if (!presence.mounted || !shown) return null

  const matching = loaded?.id === shown.id ? loaded : null
  const detail = matching?.item ?? null
  const photos = detail ? itemReferencePhotos(detail) : shown.imageUrl ? [shown.imageUrl] : []
  const currentViewing = viewing && photos.includes(viewing) ? viewing : photos[0]
  const sellerUrl = detail?.sellerProfile?.profileUrl ?? shown.sellerProfile?.profileUrl
  const locked = pageBusy || actionBusy

  const runAction = async (action: () => Promise<void>) => {
    if (locked) return
    setActionBusy(true)
    setActionError(null)
    try {
      await action()
    } catch (cause) {
      setActionError(message(cause))
    } finally {
      setActionBusy(false)
    }
  }

  const menuItems: MenuItem[] = [
    ...(canAi && detail
      ? [
          {
            label: '生图历史',
            icon: <ClockIcon className="size-3.5" />,
            disabled: locked,
            onSelect: () => onHistory(detail),
          },
        ]
      : []),
    ...(shown.url
      ? [
          {
            label: '复制商品链接',
            icon: <CopyIcon className="size-3.5" />,
            onSelect: () =>
              void clip.write(shown.url).then(() => toast.ok('商品链接已复制')),
          },
          {
            label: '查看原商品',
            icon: <ExternalLinkIcon className="size-3.5" />,
            onSelect: () => void runAction(() => openExternalUrl(shown.url)),
          },
        ]
      : []),
    ...(sellerUrl
      ? [
          {
            label: '查看卖家主页',
            icon: <ExternalLinkIcon className="size-3.5" />,
            onSelect: () => void runAction(() => openExternalUrl(sellerUrl)),
          },
        ]
      : []),
    ...(shown.userId
      ? [
          {
            label: '监控此卖家',
            disabled: locked,
            onSelect: () =>
              void runAction(async () => {
                const { created } = await vintedMonitorApi.monitorSeller(shown.id)
                toast.ok(created ? '已创建卖家监控' : '卖家监控已存在')
                onChanged()
              }),
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: '删除归档',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: locked,
      onSelect: () => onRemove(shown),
    },
  ]

  const titleText = shown.title || shown.externalId

  return (
    <PeekPanel kind="plugin" label={`${titleText} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {titleText}
          </h2>
        }
        status={
          <Badge size="small" color="gray">
            {AVAILABILITY_LABELS[shown.availabilityStatus]}
          </Badge>
        }
        extra={
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            leftIcon={
              shown.starred ? (
                <UnstarIcon className="size-3.5" />
              ) : (
                <StarOutlineIcon className="size-3.5" />
              )
            }
            disabled={locked}
            onClick={() => onStar(shown)}
          >
            {shown.starred ? '已收藏' : '收藏'}
          </Button>
        }
        primary={
          canImages && canAi && detail ? (
            <Button
              size="3xsmall"
              mode="lighter"
              variant="primary"
              leftIcon={<RegenerateIcon className="size-3.5" />}
              disabled={locked || picked.length === 0}
              onClick={() => onHandoff(detail, picked)}
            >
              生成场景
            </Button>
          ) : undefined
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        {(matching?.error || actionError) && (
          <PeekSection id="errors" title="读取与操作提示">
            <Alert status="error" variant="lighter">
              {actionError || matching?.error}
            </Alert>
          </PeekSection>
        )}

        <PeekSection id="gallery" title={`图库与参考图 (${photos.length})`}>
          {canImages && currentViewing ? (
            <ControlledImage
              key={currentViewing}
              itemId={shown.id}
              url={currentViewing}
              load={imageLoader}
              imageClassName="h-[240px]"
            />
          ) : !canImages ? (
            <Alert status="warning" variant="lighter">
              当前插件未提供图片传输方法。
            </Alert>
          ) : (
            <p className="m-0 text-secondary text-text-soft-400">暂无商品图片</p>
          )}
          {canImages && photos.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="图库与参考图"
            >
              {photos.map((url, index) => (
                <div key={url} className="flex items-center gap-1">
                  <Button
                    size="3xsmall"
                    mode={currentViewing === url ? 'stroke' : 'ghost'}
                    variant="neutral"
                    onClick={() => setViewing(url)}
                  >
                    图 {index + 1}
                  </Button>
                  {canAi && (
                    <Checkbox
                      label={`参考 ${index + 1}`}
                      checked={picked.includes(url)}
                      disabled={
                        locked || (!picked.includes(url) && picked.length >= 6)
                      }
                      onChange={(event) => {
                        const checked = event.target.checked
                        setPicked((current) =>
                          checked
                            ? [...current, url]
                            : current.filter((entry) => entry !== url),
                        )
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </PeekSection>

        <PeekSection id="info" title="商品与卖家">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="price"
                label="价格"
                value={`${shown.price || '未标注'} ${shown.currency}`.trim()}
              />
              <PluginPropertyRow
                id="brand"
                label="品牌"
                value={shown.brand || '未标注'}
                empty={!shown.brand}
                wrap
              />
              <PluginPropertyRow
                id="size"
                label="尺码 / 成色"
                value={`${shown.size || '未标注'} / ${shown.condition || '未标注'}`}
              />
              <PluginPropertyRow
                id="seller"
                label="卖家"
                value={shown.seller || '未知'}
                empty={!shown.seller}
                selectable={Boolean(shown.seller)}
              />
              <PluginPropertyRow
                id="stats"
                label="收藏 / 浏览"
                value={`${shown.favouriteCount ?? '—'} / ${shown.viewCount ?? '—'}`}
              />
              <PluginPropertyRow
                id="collected"
                label="采集时间"
                value={formatTime(shown.collectedAt)}
              />
              <PluginPropertyRow
                id="seen"
                label="最近可见"
                value={formatRelativeUpdate(shown.lastSeenAt)}
              />
            </div>
          </PropertySheet>
          {typeof detail?.detail.description === 'string' &&
            detail.detail.description.trim() && (
              <div className="rounded-control bg-bg-weak-50 p-3">
                <div className="mb-1 text-micro text-text-soft-400">商品描述</div>
                <p
                  data-selectable
                  className="m-0 whitespace-pre-wrap break-words text-secondary text-text-sub-600"
                >
                  {detail.detail.description}
                </p>
              </div>
            )}
        </PeekSection>

        <PeekSection id="review" title="人工状态复核">
          <Select
            size="xsmall"
            label="人工状态"
            value={status}
            disabled={locked}
            options={Object.entries(AVAILABILITY_LABELS)
              .filter(([value]) => value !== 'unknown')
              .map(([value, label]) => ({ value, label }))}
            onChange={(value) => setStatus(value as AvailabilityStatus)}
          />
          <Textarea
            label="复核备注"
            rows={3}
            value={note}
            disabled={locked}
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
          />
          <Button
            size="xsmall"
            className="self-start"
            disabled={locked}
            onClick={() =>
              void runAction(async () => {
                await vintedMonitorApi.reviewItem(
                  shown.id,
                  status === 'unknown' ? 'pending' : status,
                  note.trim(),
                )
                toast.saved('复核状态已保存')
                onChanged()
              })
            }
          >
            保存复核
          </Button>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}

function MonitorListDialog({
  monitors,
  failures,
  loaded,
  busy,
  error,
  onClose,
  onCreate,
  onEdit,
  onRuns,
  onRun,
  onRemove,
}: {
  monitors: Monitor[]
  failures: readonly MonitorFailureSummary[]
  loaded: boolean
  busy: boolean
  error: string | null
  onClose: () => void
  onCreate: () => void
  onEdit: (monitor: Monitor) => void
  onRuns: (monitor: Monitor) => void
  onRun: (monitor: Monitor) => void
  onRemove: (monitor: Monitor) => void
}) {
  const [onlyErrors, setOnlyErrors] = useState(false)
  const failureById = useMemo(
    () => new Map(failures.map((item) => [item.monitorId, item])),
    [failures],
  )
  const visibleMonitors = useMemo(() => {
    const list = onlyErrors
      ? monitors.filter((monitor) => failureById.has(monitor.id))
      : monitors
    if (!onlyErrors && failures.length === 0) return list
    return [...list].sort(
      (left, right) =>
        Number(failureById.has(right.id)) - Number(failureById.has(left.id)),
    )
  }, [failureById, failures.length, monitors, onlyErrors])

  return (
    <Modal
      open
      size="lg"
      title="监控配置"
      description={
        failures.length > 0
          ? `${monitors.length} 个采集任务 / ${failures.length} 个持续异常`
          : `${monitors.length} 个采集任务`
      }
      onClose={onClose}
      footer={
        <Button size="xsmall" onClick={onCreate} disabled={busy}>
          新建监控
        </Button>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
        {failures.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pb-1">
            <Button
              size="3xsmall"
              mode={onlyErrors ? 'ghost' : 'stroke'}
              variant="neutral"
              onClick={() => setOnlyErrors(false)}
            >
              全部 ({monitors.length})
            </Button>
            <Button
              size="3xsmall"
              mode={onlyErrors ? 'stroke' : 'ghost'}
              variant="neutral"
              onClick={() => setOnlyErrors(true)}
            >
              仅异常 ({failures.length})
            </Button>
          </div>
        )}
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
        {visibleMonitors.map((monitor) => {
          const failure = failureById.get(monitor.id)
          return (
            <div
              key={monitor.id}
              className="flex min-w-0 flex-col gap-2 rounded-control border border-stroke-soft-200 p-3"
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-body font-medium text-text-strong-950">
                    {monitor.name}
                  </div>
                  <div className="text-secondary text-text-sub-600">
                    {monitorKindLabel(monitor.kind)} / 每 {monitor.intervalMinutes} 分钟
                    {!monitor.enabled ? ' / 已停用' : ''}
                  </div>
                </div>
                <Badge
                  size="small"
                  color={runStatusBadgeColor(monitor.lastStatus, monitor.enabled)}
                >
                  {monitor.lastStatus ? RUN_STATUS_LABELS[monitor.lastStatus] : '未运行'}
                </Badge>
              </div>
              {failure && (
                <div className="rounded-chip bg-error-tint px-2 py-1.5 text-secondary text-error-text">
                  {failure.consecutiveFailures > 1
                    ? `连续失败 ${failure.consecutiveFailures} 次：`
                    : '最近异常：'}
                  {failure.error}
                </div>
              )}
              <div className="flex items-center justify-end gap-1">
                <PluginRowAction
                  label="运行监控"
                  icon={<PlayIcon className="size-3.5" />}
                  disabled={
                    busy ||
                    !monitor.enabled ||
                    monitors.some((entry) => entry.lastStatus === 'running')
                  }
                  onClick={() => onRun(monitor)}
                />
                <PluginRowAction
                  label="运行历史"
                  icon={<ClockIcon className="size-3.5" />}
                  disabled={busy}
                  onClick={() => onRuns(monitor)}
                />
                <PluginRowAction
                  label="编辑监控"
                  icon={<EditIcon className="size-3.5" />}
                  disabled={busy}
                  onClick={() => onEdit(monitor)}
                />
                <PluginRowAction
                  label="删除监控"
                  icon={<DeleteIcon className="size-3.5" />}
                  variant="error"
                  disabled={busy}
                  onClick={() => onRemove(monitor)}
                />
              </div>
            </div>
          )
        })}
        {!visibleMonitors.length && loaded && (
          <EmptyState
            title={onlyErrors ? '暂无异常监控' : '暂无监控配置'}
            hint={
              onlyErrors
                ? '当前没有处于失败状态的监控任务。'
                : '新建监控后，采集到的商品会出现在商品归档中。'
            }
            action={onlyErrors ? undefined : { label: '新建监控', onClick: onCreate }}
          />
        )}
        {!loaded && <p className="text-secondary text-text-sub-600">正在读取监控配置</p>}
      </div>
    </Modal>
  )
}

function MonitorDialog({
  value,
  proxies,
  onClose,
  onSaved,
}: {
  value: Monitor | null
  proxies: MonitorProxy[]
  onClose: () => void
  onSaved: () => void
}) {
  const [draft, setDraft] = useState<MonitorInput>(() =>
    value
      ? {
          id: value.id,
          name: value.name,
          searchUrl: value.searchUrl,
          proxyId: value.proxyId,
          intervalMinutes: value.intervalMinutes,
          maxPages: value.maxPages,
          perPage: value.perPage,
          enabled: value.enabled,
        }
      : { ...blankMonitor },
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [inspected, setInspected] = useState<string | null>(null)
  async function inspect() {
    setBusy(true)
    setError(null)
    setInspected(null)
    try {
      const result = await vintedMonitorApi.inspectUrl(draft.searchUrl.trim())
      setInspected(`${monitorKindLabel(result.kind)} / ${result.host}`)
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    setBusy(true)
    setError(null)
    try {
      await vintedMonitorApi.saveMonitor({
        ...draft,
        name: draft.name.trim(),
        searchUrl: draft.searchUrl.trim(),
      })
      onSaved()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      size="md"
      title={value ? '编辑监控' : '新建监控'}
      description="配置 Vinted 搜索或衣柜的定时采集。"
      onClose={onClose}
    >
      <div className="flex flex-col gap-3">
        <Input
          label="名称"
          inputSize="xsmall"
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
        <Input
          label="Vinted 搜索或衣柜 URL"
          inputSize="xsmall"
          value={draft.searchUrl}
          disabled={busy}
          onChange={(event) => {
            setDraft({ ...draft, searchUrl: event.target.value })
            setInspected(null)
          }}
        />
        <div className="flex items-center gap-2">
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            disabled={busy || !draft.searchUrl.trim()}
            onClick={() => void inspect()}
          >
            检查链接
          </Button>
          {inspected && (
            <span className="text-secondary text-text-sub-600">{inspected}</span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Input
            label="间隔（分钟）"
            inputSize="xsmall"
            type="number"
            value={String(draft.intervalMinutes)}
            onChange={(event) =>
              setDraft({ ...draft, intervalMinutes: Number(event.target.value) })
            }
          />
          <Input
            label="最多页数"
            inputSize="xsmall"
            type="number"
            value={String(draft.maxPages)}
            onChange={(event) =>
              setDraft({ ...draft, maxPages: Number(event.target.value) })
            }
          />
          <Input
            label="每页数量"
            inputSize="xsmall"
            type="number"
            value={String(draft.perPage)}
            onChange={(event) =>
              setDraft({ ...draft, perPage: Number(event.target.value) })
            }
          />
        </div>
        <Select
          size="xsmall"
          label="采集代理"
          value={draft.proxyId ?? ''}
          options={[
            { value: '', label: '继承默认代理' },
            ...proxies.map((proxy) => ({
              value: proxy.id,
              label: `${proxy.name} / ${proxy.enabled ? '启用' : '停用'}`,
            })),
          ]}
          onChange={(nextValue) => setDraft({ ...draft, proxyId: nextValue || null })}
        />
        <Checkbox
          checked={draft.enabled}
          label="启用定时采集"
          onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
        />
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
        <div className="flex justify-end gap-2 border-t border-stroke-soft-200 pt-3">
          <Button size="xsmall" mode="ghost" variant="neutral" onClick={onClose}>
            取消
          </Button>
          <Button size="xsmall" disabled={busy} onClick={() => void save()}>
            保存
          </Button>
        </div>
      </div>
    </Modal>
  )
}

function ProxyDialog({
  value,
  proxies,
  defaultProxyId,
  onClose,
  onSaved,
}: {
  value: MonitorProxy | null
  proxies: MonitorProxy[]
  defaultProxyId: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const [editing, setEditing] = useState<MonitorProxy | null>(value)
  const [draft, setDraft] = useState<ProxyInput>(() =>
    value
      ? {
          id: value.id,
          name: value.name,
          scheme: value.scheme,
          host: value.host,
          port: value.port,
          username: value.username,
          enabled: value.enabled,
        }
      : { ...blankProxy },
  )
  const [password, setPassword] = useState('')
  const [clearPassword, setClearPassword] = useState(false)
  const [deleting, setDeleting] = useState<MonitorProxy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  function selectProxy(proxy: MonitorProxy | null) {
    setEditing(proxy)
    setDraft(
      proxy
        ? {
            id: proxy.id,
            name: proxy.name,
            scheme: proxy.scheme,
            host: proxy.host,
            port: proxy.port,
            username: proxy.username,
            enabled: proxy.enabled,
          }
        : { ...blankProxy },
    )
    setPassword('')
    setClearPassword(false)
    setError(null)
  }
  async function save() {
    setBusy(true)
    setError(null)
    try {
      await vintedMonitorApi.saveProxy({
        ...draft,
        name: draft.name.trim(),
        host: draft.host.trim(),
        ...(clearPassword ? { password: '' } : password || !editing ? { password } : {}),
      })
      toast.saved('采集代理已保存')
      onSaved()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  async function remove(proxy: MonitorProxy) {
    setBusy(true)
    setError(null)
    try {
      const { removed } = await vintedMonitorApi.removeProxy(proxy.id)
      toast.ok(removed ? '采集代理已删除' : '采集代理已不存在')
      setDeleting(null)
      selectProxy(null)
      onSaved()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  async function makeDefault(proxy: MonitorProxy | null) {
    setBusy(true)
    setError(null)
    try {
      await vintedMonitorApi.setDefaultProxy(proxy?.id ?? null)
      toast.saved(proxy ? '默认采集代理已保存' : '已改为继承应用网络设置')
      onSaved()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Modal
        open
        size="lg"
        title={editing ? '编辑采集代理' : '新增采集代理'}
        onClose={onClose}
      >
        <div className="grid gap-4 md:grid-cols-[minmax(220px,1fr)_minmax(280px,1fr)]">
          <div className="flex flex-col gap-2">
            <div className="text-body font-medium text-text-strong-950">已配置代理</div>
            {proxies.map((proxy) => (
              <div
                key={proxy.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 p-2"
              >
                <Button
                  size="xsmall"
                  mode="ghost"
                  variant="neutral"
                  onClick={() => selectProxy(proxy)}
                >
                  {proxy.name}
                </Button>
                <div className="flex gap-1">
                  <Button
                    size="xsmall"
                    mode="ghost"
                    variant="neutral"
                    disabled={busy || !proxy.enabled || defaultProxyId === proxy.id}
                    onClick={() => void makeDefault(proxy)}
                  >
                    {defaultProxyId === proxy.id ? '默认' : '设默认'}
                  </Button>
                  <Button
                    size="xsmall"
                    mode="ghost"
                    variant="neutral"
                    disabled={busy || defaultProxyId === proxy.id}
                    onClick={() => setDeleting(proxy)}
                  >
                    删除
                  </Button>
                </div>
              </div>
            ))}
            {!proxies.length && (
              <span className="text-secondary text-text-soft-400">暂无代理</span>
            )}
            {defaultProxyId && (
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                disabled={busy}
                onClick={() => void makeDefault(null)}
              >
                继承应用网络设置
              </Button>
            )}
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => selectProxy(null)}
            >
              新增代理
            </Button>
          </div>
          <div className="flex flex-col gap-3">
            <Input
              label="名称"
              inputSize="xsmall"
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
            <div className="grid grid-cols-[100px_1fr_90px] gap-2">
              <Select
                size="xsmall"
                label="协议"
                value={draft.scheme}
                options={['http', 'https', 'socks5', 'socks5h'].map((entry) => ({
                  value: entry,
                  label: entry,
                }))}
                onChange={(next) =>
                  setDraft({ ...draft, scheme: next as ProxyInput['scheme'] })
                }
              />
              <Input
                label="主机"
                inputSize="xsmall"
                value={draft.host}
                onChange={(event) => setDraft({ ...draft, host: event.target.value })}
              />
              <Input
                label="端口"
                inputSize="xsmall"
                type="number"
                value={String(draft.port)}
                onChange={(event) =>
                  setDraft({ ...draft, port: Number(event.target.value) })
                }
              />
            </div>
            <Input
              label="用户名"
              inputSize="xsmall"
              value={draft.username}
              onChange={(event) => setDraft({ ...draft, username: event.target.value })}
            />
            <Input
              label="密码"
              inputSize="xsmall"
              type="password"
              value={password}
              placeholder={editing?.hasPassword ? '留空保持原密码' : ''}
              disabled={clearPassword}
              onChange={(event) => setPassword(event.target.value)}
            />
            {editing?.hasPassword && (
              <Checkbox
                label="清除已保存的密码"
                checked={clearPassword}
                onChange={(event) => setClearPassword(event.target.checked)}
              />
            )}
            <Checkbox
              label="启用代理"
              checked={draft.enabled}
              onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
            />
            {error && (
              <Alert status="error" variant="lighter">
                {error}
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button size="xsmall" mode="ghost" variant="neutral" onClick={onClose}>
                取消
              </Button>
              <Button size="xsmall" disabled={busy} onClick={() => void save()}>
                保存
              </Button>
            </div>
          </div>
        </div>
      </Modal>
      {deleting && (
        <AlertModal
          open
          status="error"
          title="删除采集代理"
          description={error ?? `删除「${deleting.name}」？`}
          confirmLabel="删除代理"
          isLoading={busy}
          onOpenChange={(open) => {
            if (!open && !busy) {
              setDeleting(null)
              setError(null)
            }
          }}
          onConfirm={() => void remove(deleting)}
        />
      )}
    </>
  )
}

function RunDialog({ monitor, onClose }: { monitor: Monitor; onClose: () => void }) {
  const [runs, setRuns] = useState<Run[]>([])
  const [total, setTotal] = useState(0)
  const [pagesLoaded, setPagesLoaded] = useState(1)
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const first = await vintedMonitorApi.runs(monitor.id, {
          page: 0,
          pageSize: RUNS_PAGE_SIZE,
        })
        if (!live) return
        const merged = [...first.items]
        const seen = new Set(merged.map((entry) => entry.id))
        const maxPage = Math.min(pagesLoaded, first.totalPages)
        for (let next = 1; next < maxPage; next += 1) {
          const extra = await vintedMonitorApi.runs(monitor.id, {
            page: next,
            pageSize: RUNS_PAGE_SIZE,
          })
          if (!live) return
          for (const entry of extra.items) {
            if (!seen.has(entry.id)) {
              seen.add(entry.id)
              merged.push(entry)
            }
          }
        }
        setRuns(merged)
        setTotal(first.total)
        setLoaded(true)
        setError(null)
        if (merged.some(({ status }) => status === 'running'))
          timer = setTimeout(() => void read(), 3000)
      } catch (cause) {
        if (live) setError(message(cause))
      }
    }
    void read()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [monitor.id, pagesLoaded, revision])

  return (
    <Modal open size="lg" title={`运行历史 / ${monitor.name}`} onClose={onClose}>
      <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-secondary tabular-nums text-text-soft-400">
            共 {total} 条记录
          </span>
          <Button
            size="3xsmall"
            mode="ghost"
            variant="neutral"
            onClick={() => setRevision((value) => value + 1)}
          >
            刷新
          </Button>
        </div>
        {runs.map((run) => (
          <div
            key={run.id}
            className="flex flex-col gap-1 border-b border-stroke-soft-200 py-2"
          >
            <span>
              {RUN_STATUS_LABELS[run.status]} / {formatTime(run.startedAt)}
            </span>
            <span className="text-secondary text-text-sub-600">
              {run.pages} 页 / 发现 {run.discovered} / 新增 {run.inserted} / 更新{' '}
              {run.updated} / 跳过 {run.skipped} / 失败 {run.failed} / 卖家失败{' '}
              {run.userFailed}
            </span>
            {run.finishedAt && (
              <span className="text-secondary text-text-sub-600">
                结束于 {formatTime(run.finishedAt)}
              </span>
            )}
            {run.truncated && (
              <span className="text-secondary text-text-sub-600">
                达到分页上限，结果不完整
              </span>
            )}
            {run.error && (
              <Alert status="warning" variant="lighter">
                {run.error}
              </Alert>
            )}
          </div>
        ))}
        {!loaded && !error && <p role="status">正在读取运行记录</p>}
        {loaded && total === 0 && !error && <EmptyState title="暂无运行记录" />}
        <LoadMoreSentinel
          hasMore={runs.length < total}
          onLoadMore={() => setPagesLoaded((value) => value + 1)}
        />
      </div>
    </Modal>
  )
}

function ItemThumbnail({
  itemId,
  url,
  enabled,
  load,
  onOpen,
}: {
  itemId: string
  url: string
  enabled: boolean
  load: (itemId: string, url: string, signal: AbortSignal) => Promise<Blob>
  onOpen: () => void
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [source, setSource] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setSource(null)
    setFailed(false)
    if (!enabled || !url) return
    const controller = new AbortController()
    let objectUrl: string | null = null
    const run = () => {
      void load(itemId, url, controller.signal)
        .then((blob) => {
          if (controller.signal.aborted) return
          objectUrl = URL.createObjectURL(blob)
          setSource(objectUrl)
        })
        .catch(() => {
          if (!controller.signal.aborted) setFailed(true)
        })
    }
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
              observer?.disconnect()
              run()
            }
          })
    if (observer && anchor.current) observer.observe(anchor.current)
    else run()
    return () => {
      observer?.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [enabled, itemId, load, url])
  return (
    <Button
      ref={anchor}
      data-image-thumbnail
      disabled={!source}
      aria-label={source ? '放大商品图片' : failed ? '商品图片读取失败' : '商品图片'}
      onClick={onOpen}
      variant="neutral"
      mode="ghost"
      size="3xsmall"
      static
      className="h-[48px]! w-[42px]! cursor-zoom-in overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-0! [&>span]:flex [&>span]:size-full [&>span]:items-center [&>span]:justify-center [&>span]:p-0!"
    >
      {source ? (
        <img
          src={source}
          alt=""
          className="size-full object-cover"
          draggable={false}
        />
      ) : (
        <span className="text-micro text-text-soft-400">
          {!enabled ? '不可用' : failed ? '失败' : '…'}
        </span>
      )}
    </Button>
  )
}

function ControlledImage({
  itemId,
  url,
  load,
  alt = '',
  imageClassName = 'h-[224px]',
}: {
  itemId: string
  url: string
  load: (itemId: string, url: string, signal: AbortSignal) => Promise<Blob>
  alt?: string
  imageClassName?: string
}) {
  const [source, setSource] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | null = null
    void load(itemId, url, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setSource(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [attempt, itemId, load, url])
  if (error)
    return (
      <Button
        size="xsmall"
        mode="stroke"
        variant="neutral"
        onClick={() => {
          setError(false)
          setSource(null)
          setAttempt((value) => value + 1)
        }}
      >
        图片加载失败，重试
      </Button>
    )
  return source ? (
    <img
      src={source}
      alt={alt}
      className={`${imageClassName} w-full rounded-control border border-stroke-soft-200 object-contain`}
      referrerPolicy="no-referrer"
      onError={() => setError(true)}
    />
  ) : (
    <div
      className={`${imageClassName} w-full rounded-control border border-stroke-soft-200 bg-bg-weak-50`}
      aria-label="图片加载中"
    />
  )
}
