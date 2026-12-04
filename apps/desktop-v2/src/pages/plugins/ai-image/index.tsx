import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  AlertModal,
  Button,
  DataList,
  EmptyState,
  Modal,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { PageHeader } from '../../../widgets/PageHeader'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import {
  AddIcon,
  DeleteIcon,
  DownloadIcon,
  EyeIcon,
  UploadIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { toast } from '../../../shared/model/toast'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import {
  exportRecord,
  listAllRecords,
  listPresets,
  listProviders,
  listRecords,
  removeRecord,
} from '../../../raccoon/plugins/ai-image/api'
import { importGenerationProduct } from '../../../raccoon/plugins/ai-image/product-import'
import {
  supportsAiFeature,
  supportsAiPage,
} from '../../../raccoon/plugins/ai-image/page-contract'
import { handoffImages } from '../../../raccoon/plugins/ai-image/reference-transfer'
import { hasImageWork } from '../../../raccoon/plugins/ai-image/history-polling'
import {
  formatTime,
  message,
  recordTitle,
  statusText,
  type AiImageHandoff,
  type GenerationRecord,
  type GenerationSource,
  type GenerationSummary,
  type Provider,
  type ProviderCatalog,
  type RecordHistoryFilters,
  type RecordKind,
  type RecordStatus,
  type ScenePreset,
} from '../../../raccoon/plugins/ai-image/types'
import { GenerateDialog } from './GenerateDialog'
import { ProvidersDialog } from './ProvidersDialog'
import { RecordDetail, RecordPeek } from './RecordDetail'
import { RecordImage } from './RecordImage'
import { HistoryFilters } from './HistoryFilters'
import { PluginRowAction } from '../PluginRowAction'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginPageLayout,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'

const PRODUCT_IMPORT_METHODS = [
  'products.sources.find',
  'products.importAi',
  'products.upload.begin',
  'products.upload.chunk',
  'products.upload.finish',
  'products.upload.abort',
  'products.images.discard',
]

interface AiImagePageProps {
  onManage: () => void
  source?: GenerationSource
  handoff?: AiImageHandoff | null
  embedded?: boolean
  onHandoffConsumed?: (record?: GenerationRecord) => void
  loadVintedImage?: (itemId: string, url: string, signal: AbortSignal) => Promise<Blob>
}

export function AiImagePage(props: AiImagePageProps) {
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.ai-image'),
  )
  const handoffKey = useMemo(() => crypto.randomUUID(), [props.handoff])
  const lifecycle = JSON.stringify([
    plugin?.version,
    plugin?.enabled,
    plugin?.state,
    plugin?.installation,
    plugin?.runtimeGeneration,
    plugin?.methods,
    plugin?.granted,
    props.source?.pluginId,
    props.source?.itemId,
    handoffKey,
  ])
  return <AiImageContent key={lifecycle} {...props} />
}

function AiImageContent({
  onManage,
  source,
  handoff = null,
  embedded = false,
  onHandoffConsumed,
  loadVintedImage,
}: AiImagePageProps) {
  const t = useT()
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.ai-image'),
  )
  const product = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.products'),
  )
  const ready = isNativeRaccoon() && supportsAiPage(plugin)
  const canExport = supportsAiFeature(plugin, 'export')
  const hostBusy = hasImageWork(
    plugin?.status && typeof plugin.status === 'object' && !Array.isArray(plugin.status)
      ? (plugin.status as Record<string, unknown>)
      : null,
  )
  const canImport =
    !!product &&
    product.enabled &&
    product.state === 'running' &&
    product.storageDurable &&
    product.capabilities.includes('product.catalog') &&
    product.granted.includes('product.catalog') &&
    PRODUCT_IMPORT_METHODS.every((method) => product.methods.includes(method))
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null)
  const [presets, setPresets] = useState<ScenePreset[]>([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<RecordKind | 'all'>('all')
  const [filter, setFilter] = useState('all')
  const [epoch, setEpoch] = useState(0)
  const [history, setHistory] = useState<{
    key: string
    items?: GenerationSummary[]
    total?: number
    error?: string
  } | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [deletingIds, setDeletingIds] = useState<string[]>([])
  const [generating, setGenerating] = useState(!!handoff)
  const [configuring, setConfiguring] = useState(false)
  const [testing, setTesting] = useState<Provider | null>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const [visible, setVisible] = useState(() => !document.hidden)
  const active = useRef(false)
  const catalogRequest = useRef(0)
  const sourceKey = source ? `${source.pluginId}:${source.itemId}` : ''
  const key = JSON.stringify([query, kind, filter, sourceKey, epoch])
  const rows = history?.key === key ? history : null
  const items = rows?.items ?? []
  const initialImages = handoffImages(handoff)

  useEffect(() => {
    active.current = true
    const visibility = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      active.current = false
      catalogRequest.current++
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  const reloadModels = useCallback(async () => {
    const revision = ++catalogRequest.current
    try {
      const [next, scenes] = await Promise.all([listProviders(), listPresets()])
      if (!active.current || revision !== catalogRequest.current) return
      setCatalog(next)
      setPresets(scenes.presets)
    } catch (cause) {
      if (active.current && revision === catalogRequest.current) {
        toast.fail({ title: '读取模型配置失败', detail: message(cause) })
      }
      throw cause
    }
  }, [])

  useEffect(() => {
    if (ready) void reloadModels().catch(() => undefined)
  }, [ready, reloadModels])

  useEffect(() => {
    if (!ready || !visible) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const filters: RecordHistoryFilters = {
      ...(query.trim() ? { query: query.trim() } : {}),
      ...(kind !== 'all' ? { kind } : {}),
      ...(filter === 'queued'
        ? { activity: 'queued' }
        : filter === 'running'
          ? { activity: 'active' }
          : {}),
    }
    const status: RecordStatus | undefined =
      filter === 'all'
        ? undefined
        : filter === 'queued'
          ? 'running'
          : (filter as RecordStatus)
    async function load() {
      try {
        const [result, activity] = await Promise.all([
          listAllRecords(status, source, filters),
          listRecords(0, 1, 'running', source),
        ])
        if (cancelled) return
        setHistory({ key, items: result.items, total: result.total })
        if (
          activity.total > 0 ||
          hostBusy ||
          result.items.some((record) => record.outputVision?.status === 'running')
        )
          timer = setTimeout(() => void load(), 2500)
      } catch (cause) {
        if (!cancelled) setHistory({ key, error: message(cause) })
      }
    }
    timer = setTimeout(() => void load(), query ? 250 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [ready, visible, key, query, kind, filter, source, hostBusy])

  useEffect(() => {
    if (!rows?.items) return
    const available = new Set(rows.items.map((item) => item.id))
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => available.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [rows?.items])

  async function changed() {
    setEpoch((current) => current + 1)
    await reloadModels()
  }

  function submitted(record: GenerationRecord) {
    setGenerating(false)
    setTesting(null)
    setDetail(record.id)
    onHandoffConsumed?.(record)
    setEpoch((current) => current + 1)
  }

  const selectedRecords = useMemo(
    () => items.filter((item) => selected.has(item.id)),
    [items, selected],
  )
  const exportableRecords = useMemo(
    () => selectedRecords.filter((item) => item.outputs.length > 0),
    [selectedRecords],
  )
  const importableRecords = useMemo(
    () =>
      selectedRecords.filter(
        (item) =>
          item.status !== 'running' &&
          item.outputVision?.status !== 'running' &&
          item.outputs.length > 0,
      ),
    [selectedRecords],
  )
  const deletableIds = useMemo(
    () =>
      selectedRecords
        .filter(
          (item) =>
            item.status !== 'running' && item.outputVision?.status !== 'running',
        )
        .map((item) => item.id),
    [selectedRecords],
  )
  const bottomInset = useListEndRoom(selectedRecords.length > 0)

  async function exportBatch(targets: GenerationSummary[]) {
    if (!canExport || targets.length === 0 || batchBusy) return
    setBatchBusy(true)
    try {
      let exported = 0
      for (const item of targets) {
        await exportRecord(item.id)
        exported += 1
      }
      toast.ok(`已导出 ${exported} 个批次成片`)
    } catch (cause) {
      toast.fail({ title: '导出图片失败', detail: message(cause) })
    } finally {
      setBatchBusy(false)
    }
  }

  async function importBatch(targets: GenerationSummary[]) {
    if (!canImport || targets.length === 0 || batchBusy) return
    setBatchBusy(true)
    try {
      let imported = 0
      let skipped = 0
      for (const item of targets) {
        const res = await importGenerationProduct(item.id)
        if (res.alreadyImported) skipped += 1
        else imported += 1
      }
      toast.ok(
        skipped > 0
          ? `已导入 ${imported} 条，跳过已有 ${skipped} 条`
          : `已导入 ${imported} 条到商品库草稿`,
      )
    } catch (cause) {
      toast.fail({ title: '导入商品库失败', detail: message(cause) })
    } finally {
      setBatchBusy(false)
    }
  }

  async function confirmBatchDelete() {
    if (deletingIds.length === 0 || batchBusy) return
    setBatchBusy(true)
    try {
      const targets = deletingIds.slice()
      let removedCount = 0
      for (const id of targets) {
        const res = await removeRecord(id)
        if (res.removed) removedCount += 1
      }
      if (detail && targets.includes(detail)) setDetail(null)
      setDeletingIds([])
      setSelected(new Set())
      setEpoch((current) => current + 1)
      toast.ok(
        targets.length === 1
          ? '记录已删除'
          : `已删除 ${removedCount} 条生成记录`,
      )
    } catch (cause) {
      toast.fail({ title: '删除记录失败', detail: message(cause) })
    } finally {
      setBatchBusy(false)
    }
  }

  const columns: DataListColumn<GenerationSummary>[] = [
    {
      id: 'preview',
      header: '成片',
      width: '72px',
      cell: (record) =>
        record.outputs[0] ? (
          <RecordImage
            file={record.outputs[0]}
            alt={recordTitle(record)}
            className="h-[40px] w-[48px]"
          />
        ) : (
          <span className="text-secondary text-text-soft-400">—</span>
        ),
    },
    {
      id: 'title',
      header: '批次 / 商品',
      width: 'minmax(200px, 1fr)',
      cell: (record) => (
        <div className="min-w-0">
          <div className="truncate text-ui font-medium text-text-strong-950">
            {recordTitle(record)}
          </div>
          <div className="truncate text-help text-text-sub-600">
            {record.source?.title ?? record.id}
          </div>
        </div>
      ),
    },
    { id: 'status', header: '状态', width: '156px', cell: statusText },
    {
      id: 'count',
      header: '数量',
      width: '68px',
      cell: (record) => (
        <span className="text-secondary tabular-nums">
          {record.outputs.length}/{record.count}
        </span>
      ),
    },
    {
      id: 'model',
      header: '生图模型',
      width: '180px',
      cell: (record) => (
        <span className="truncate text-secondary text-text-sub-600">
          {record.providerName} / {record.imageModel}
        </span>
      ),
    },
    {
      id: 'time',
      header: '提交时间',
      width: '164px',
      cell: (record) => (
        <span className="text-secondary tabular-nums text-text-sub-600">
          {formatTime(record.createdAt)}
        </span>
      ),
    },
  ]

  function rowMenu(record: GenerationSummary): MenuItem[] {
    const running =
      record.status === 'running' || record.outputVision?.status === 'running'
    return [
      {
        label: '查看详情',
        icon: <EyeIcon className="size-3.5" />,
        onSelect: () => setDetail(record.id),
      },
      ...(canExport
        ? [
            {
              label: '导出图片',
              icon: <DownloadIcon className="size-3.5" />,
              disabled: batchBusy || record.outputs.length === 0,
              onSelect: () => void exportBatch([record]),
            },
          ]
        : []),
      ...(canImport
        ? [
            {
              label: '导入商品库',
              icon: <UploadIcon className="size-3.5" />,
              disabled: batchBusy || running || record.outputs.length === 0,
              onSelect: () => void importBatch([record]),
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '删除记录',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: batchBusy || running,
        onSelect: () => setDeletingIds([record.id]),
      },
    ]
  }

  if (!ready && !embedded) {
    return (
      <PluginUnavailableView
        title={source ? `生图历史 / ${source.title}` : 'AI 生图'}
        heading={isNativeRaccoon() ? 'AI 生图插件尚不可用' : '请在桌面应用中使用 AI 生图'}
        hint={plugin?.lastError ?? '请安装、启用并授权运行当前版本的 AI 生图插件。'}
        onManage={onManage}
      />
    )
  }

  const listNode = (
    <>
      <PluginBulkBar
        count={selectedRecords.length}
        onClear={() => setSelected(new Set())}
        onClosedWithFocus={() => focusPluginRow()}
      >
        {(narrow) => (
          <>
            {canExport && (
              <PluginBulkAction
                label="导出图片"
                icon={<DownloadIcon className="size-3.5" />}
                narrow={narrow}
                keepLabel
                isLoading={batchBusy}
                disabled={batchBusy || exportableRecords.length === 0}
                onClick={() => void exportBatch(exportableRecords)}
              />
            )}
            {canImport && (
              <PluginBulkAction
                label="导入商品库"
                icon={<UploadIcon className="size-3.5" />}
                narrow={narrow}
                disabled={batchBusy || importableRecords.length === 0}
                onClick={() => void importBatch(importableRecords)}
              />
            )}
            <PluginBulkAction
              label="删除记录"
              icon={<DeleteIcon className="size-3.5" />}
              narrow={narrow}
              danger
              keepLabel
              disabled={batchBusy || deletableIds.length === 0}
              onClick={() => setDeletingIds(deletableIds)}
            />
          </>
        )}
      </PluginBulkBar>
      <DataList<GenerationSummary>
        aria-label="AI 生图批次历史"
        items={items}
        rowHeight={56}
        getId={(record) => record.id}
        getName={recordTitle}
        columns={columns}
        selected={selected}
        currentId={detail ?? undefined}
        bottomInset={bottomInset}
        onSelectedChange={(next) => {
          if (!batchBusy) setSelected(next)
        }}
        onDelete={(ids) => {
          if (batchBusy) return
          const eligible = items
            .filter(
              (item) =>
                ids.includes(item.id) &&
                item.status !== 'running' &&
                item.outputVision?.status !== 'running',
            )
            .map((item) => item.id)
          if (eligible.length > 0) setDeletingIds(eligible)
        }}
        labels={{
          selectAll: '选择全部批次',
          select: (name) => `选择 ${name}`,
          more: '批次操作',
          actions: '操作',
          selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
          selectionCleared: '已取消选择',
        }}
        status={!rows ? 'loading' : rows.error ? 'error' : 'ready'}
        loading={<LoadingRows rowHeight={56} inGrid />}
        error={
          <EmptyState
            title="生成记录读取失败"
            hint={rows?.error ?? undefined}
            action={{
              label: '重试',
              onClick: () => setEpoch((current) => current + 1),
            }}
          />
        }
        empty={
          <EmptyState title="没有匹配的生成记录" hint="调整筛选，或创建新的生图任务" />
        }
        onOpen={(record) => setDetail(record.id)}
        openOnClick
        rowActions={(record) => (
          <PluginRowAction
            label="查看详情"
            icon={<EyeIcon className="size-3.5" />}
            onClick={() => setDetail(record.id)}
          />
        )}
        menuItems={rowMenu}
      />
    </>
  )

  const filtersNode = (
    <div className="mb-2.5">
      <HistoryFilters
        query={query}
        status={filter}
        kind={kind}
        pageShortcut={!embedded}
        onQuery={setQuery}
        onStatus={setFilter}
        onKind={setKind}
        onRefresh={() => {
          setEpoch((current) => current + 1)
          void reloadModels().catch(() => undefined)
        }}
      />
    </div>
  )

  const noticesNode = (
    <>
      {catalog && !catalog.storageDurable && (
        <Alert status="warning" variant="lighter" className="mb-2">
          插件存储仅本次运行有效，重启不会保留任务和配置
        </Alert>
      )}
      {catalog && catalog.modelConfigVersion !== 2 && (
        <Alert status="warning" variant="lighter" className="mb-2">
          模型配置版本不支持新任务，请更新插件；已有历史仍可查看
        </Alert>
      )}
    </>
  )

  return (
    <>
      {!embedded && (
        <PageHeader
          title={source ? `生图历史 / ${source.title}` : 'AI 生图'}
          count={rows?.total}
          actions={
            <>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={!ready || !catalog}
                onClick={() => setConfiguring(true)}
              >
                模型配置
              </Button>
              <Button
                size="xsmall"
                leftIcon={<AddIcon className="size-3.5" />}
                disabled={!ready || !catalog || catalog.modelConfigVersion !== 2}
                onClick={() => setGenerating(true)}
              >
                创建任务
              </Button>
            </>
          }
        />
      )}

      {embedded ? (
        <div className="flex h-[60vh] min-h-0 flex-col">
          {!ready ? (
            <EmptyState
              title={
                isNativeRaccoon()
                  ? 'AI 生图插件尚不可用'
                  : '请在桌面应用中使用 AI 生图'
              }
              hint={plugin?.lastError ?? '请安装、启用并授权运行当前版本的 AI 生图插件'}
              action={{ label: '管理插件', onClick: onManage }}
            />
          ) : (
            <>
              {filtersNode}
              {noticesNode}
              <ListColumn>{listNode}</ListColumn>
            </>
          )}
        </div>
      ) : (
        <PluginPageLayout
          filters={filtersNode}
          notice={noticesNode}
          list={listNode}
          peek={
            <RecordPeek
              id={detail}
              catalog={catalog}
              canExport={canExport}
              canImport={canImport}
              onClose={() => {
                const prev = detail
                setDetail(null)
                focusPluginRow(prev)
              }}
              onChanged={changed}
            />
          }
        />
      )}

      {ready && catalog && generating && (
        <GenerateDialog
          catalog={catalog}
          presets={presets}
          methods={plugin?.methods ?? []}
          initialImages={initialImages}
          initialPrompt={handoff?.initialPrompt}
          source={handoff?.source ?? source}
          loadVintedImage={loadVintedImage}
          onClose={() => {
            setGenerating(false)
            onHandoffConsumed?.()
          }}
          onModelsChanged={reloadModels}
          onSubmitted={submitted}
        />
      )}
      {ready && catalog && configuring && (
        <ProvidersDialog
          catalog={catalog}
          canTestImage={supportsAiFeature(plugin, 'testImage')}
          onClose={() => setConfiguring(false)}
          onChanged={reloadModels}
          onImageTest={setTesting}
        />
      )}
      {ready && catalog && testing && (
        <GenerateDialog
          catalog={catalog}
          presets={[]}
          methods={plugin?.methods ?? []}
          testProvider={testing}
          onClose={() => setTesting(null)}
          onModelsChanged={reloadModels}
          onSubmitted={submitted}
        />
      )}
      {embedded && ready && detail && (
        <RecordDetail
          key={detail}
          id={detail}
          catalog={catalog}
          canExport={canExport}
          canImport={canImport}
          onClose={() => setDetail(null)}
          onChanged={changed}
        />
      )}
      <AlertModal
        open={deletingIds.length > 0}
        status="warning"
        title={
          deletingIds.length === 1
            ? '删除生成记录及其插件图片？'
            : `删除 ${deletingIds.length} 条生成记录及其插件图片？`
        }
        description="已导出的图片和已导入的商品不会删除；此操作无法撤销。"
        confirmLabel="删除记录"
        confirmVariant="error"
        isLoading={batchBusy}
        onClose={() => {
          if (!batchBusy) setDeletingIds([])
        }}
        onConfirm={() => void confirmBatchDelete()}
      />
    </>
  )
}

export function SourceImageHistoryDialog({
  source,
  onClose,
  onManage,
}: {
  source: GenerationSource
  onClose: () => void
  onManage: () => void
}) {
  return (
    <Modal open size="lg" title={`生图历史 / ${source.title}`} onClose={onClose}>
      <AiImagePage source={source} embedded onManage={onManage} />
    </Modal>
  )
}
