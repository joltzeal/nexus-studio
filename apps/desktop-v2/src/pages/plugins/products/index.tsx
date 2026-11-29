import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  DataList,
  EmptyState,
  Tooltip,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  PRODUCTS_PLUGIN_ID,
  type Product,
  type ProductQuery,
  type ProductSummary,
} from '@nexus/plugin-contracts/products'
import {
  AI_IMAGE_CAPABILITY,
  AI_IMAGE_PLUGIN_ID,
} from '../../../raccoon/plugins/ai-image/types'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import {
  productApi,
  supportsProduct,
  supportsProductPage,
} from '../../../raccoon/plugins/products/api'
import { productError } from '../../../raccoon/plugins/products/form'
import {
  productTime,
  sourceLabels,
  statusLabels,
} from '../../../raccoon/plugins/products/model'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useT } from '../../../shared/i18n'
import { useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import { toast } from '../../../shared/model/toast'
import {
  AddIcon,
  ClockIcon,
  DeleteIcon,
  EditIcon,
  RefreshIcon,
  RegenerateIcon,
  UploadIcon,
} from '../../../shared/icons'
import { PageHeader } from '../../../widgets/PageHeader'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginPageLayout,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'
import { PluginRowAction } from '../PluginRowAction'
import { AiImportDialog } from './AiImportDialog'
import { ImportDialog } from './ImportDialog'
import { ProductEditor } from './ProductEditor'
import { ProductFilters } from './ProductFilters'
import { ProductImage } from './ProductImage'
import { ProductPeek } from './ProductPeek'
import { useDetailNavigation } from '../../../raccoon/plugins/detail-navigation'

type Panel =
  | { kind: 'edit'; product: Product | null }
  | { kind: 'remove'; products: ProductSummary[] }
  | { kind: 'import' | 'ai' }

type LoadedCatalog = {
  items: ProductSummary[]
  total: number
  storageDurable: boolean
}

async function fetchCatalog(query: ProductQuery): Promise<LoadedCatalog> {
  const pageSize = 50 as const
  const first = await productApi.list({ ...query, page: 1, pageSize })
  const items = [...first.items]
  const seen = new Set(items.map((item) => item.id))
  const pages = Math.max(1, Math.ceil(first.total / first.pageSize))
  for (let page = 2; page <= pages; page += 1) {
    const next = await productApi.list({ ...query, page, pageSize: first.pageSize })
    if (
      next.total !== first.total ||
      next.storageDurable !== first.storageDurable
    ) {
      throw new Error('商品列表在读取期间发生变化，请刷新后重试。')
    }
    for (const item of next.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
      }
    }
  }
  return {
    items,
    total: first.total,
    storageDurable: first.storageDurable,
  }
}

export function ProductsPage({ onManage }: { onManage: () => void }) {
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === PRODUCTS_PLUGIN_ID),
  )
  const ai = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === AI_IMAGE_PLUGIN_ID),
  )
  const native = isNativeRaccoon()
  if (!native || !supportsProductPage(plugin))
    return (
      <PluginUnavailableView
        title="商品管理"
        heading={native ? '商品插件尚不可用' : '请在桌面应用中使用商品管理'}
        hint={
          native
            ? (plugin?.lastError ??
              '请在插件中心检查运行状态和授权，或更新商品管理插件。')
            : '网页预览不提供商品库读写能力。'
        }
        onManage={onManage}
      />
    )
  const canImportAi = Boolean(
    plugin?.storageDurable &&
    supportsProduct(plugin, 'importAi') &&
    ai?.enabled &&
    ai.state === 'running' &&
    ai.storageDurable &&
    ai.capabilities.includes(AI_IMAGE_CAPABILITY) &&
    ai.granted.includes(AI_IMAGE_CAPABILITY) &&
    ['image.records.list', 'image.records.get', 'image.file.chunk'].every((method) =>
      ai.methods.includes(method),
    ),
  )
  return (
    <ProductCatalog
      canImportAi={canImportAi}
      storageDurable={plugin?.storageDurable === true}
    />
  )
}

function ProductCatalog({
  canImportAi,
  storageDurable,
}: {
  canImportAi: boolean
  storageDurable: boolean
}) {
  const [query, setQuery] = useState<ProductQuery>({ query: '', page: 1, pageSize: 50 })
  const [reloadToken, setReloadToken] = useState(0)
  const [loaded, setLoaded] = useState<{
    key: string
    data?: LoadedCatalog
    error?: string
  } | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [operation, setOperation] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const active = useRef<AbortController | null>(null)

  const requestKey = JSON.stringify([
    query.query,
    query.status ?? null,
    query.publicationStatus ?? null,
    query.sourceKind ?? null,
    reloadToken,
  ])

  useDetailNavigation('product', (request) => {
    edit({ id: request.id })
  })
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(
      () =>
        void fetchCatalog(query)
          .then((data) => {
            if (live) setLoaded({ key: requestKey, data })
          })
          .catch((cause) => {
            if (live) setLoaded({ key: requestKey, error: productError(cause) })
          }),
      160,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [query, requestKey])

  const current = loaded?.key === requestKey ? loaded : null
  const data = current?.data
  const canWrite = storageDurable && loaded?.data?.storageDurable === true
  const readOnly = !storageDurable || loaded?.data?.storageDurable === false
  const refresh = () => setReloadToken((value) => value + 1)
  const rows = data?.items ?? []
  const selectedRows = rows.filter((row) => selected.has(row.id))
  const activeSummary = rows.find((row) => row.id === openedId) ?? null

  async function run(
    action: (signal: AbortSignal) => Promise<void>,
    requiresWrite = true,
  ) {
    if (active.current) {
      setError('当前商品操作尚未完成，请完成后重新打开关联记录。')
      return
    }
    if (requiresWrite && !canWrite) return
    const controller = new AbortController()
    active.current = controller
    setOperation(true)
    setError(null)
    try {
      await action(controller.signal)
    } catch (cause) {
      if (!controller.signal.aborted) setError(productError(cause))
    } finally {
      active.current = null
      if (!controller.signal.aborted) setOperation(false)
    }
  }

  function edit(row: Pick<ProductSummary, 'id'>) {
    void run(async (signal) => {
      const product = await productApi.get(row.id)
      if (!signal.aborted) setPanel({ kind: 'edit', product })
    }, false)
  }

  function removeProducts(targets: ProductSummary[]) {
    if (targets.length === 0) return
    void run(async (signal) => {
      const deletedIds = new Set<string>()
      const failures: string[] = []
      let removedCount = 0
      for (const item of targets) {
        if (signal.aborted) break
        try {
          const removed = await productApi.remove(item)
          deletedIds.add(item.id)
          if (removed) removedCount += 1
        } catch (cause) {
          failures.push(`${item.name}：${productError(cause)}`)
        }
      }
      if (signal.aborted) return
      if (deletedIds.size > 0) {
        setSelected((prev) => {
          const next = new Set(prev)
          for (const id of deletedIds) next.delete(id)
          return next
        })
        if (openedId && deletedIds.has(openedId)) setOpenedId(null)
      }
      setPanel(null)
      if (failures.length > 0) {
        setError(failures.join('；'))
        toast.warn({
          title: `已处理 ${deletedIds.size} / ${targets.length} 件商品`,
          detail: failures[0],
        })
      } else {
        toast.ok(
          targets.length === 1
            ? removedCount > 0
              ? '商品已删除'
              : '商品已不存在'
            : `已删除 ${removedCount} 件商品`,
        )
      }
      refresh()
    })
  }

  return (
    <>
      <PageHeader
        title="商品管理"
        count={data?.total}
        actions={
          <>
            <Button
              size="xsmall"
              mode="ghost"
              variant="neutral"
              leftIcon={<RefreshIcon className="size-3.5" />}
              disabled={operation}
              onClick={refresh}
            >
              刷新
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              leftIcon={<UploadIcon className="size-3.5" />}
              disabled={!canWrite || operation}
              onClick={() => setPanel({ kind: 'import' })}
            >
              导入资料
            </Button>
            <Tooltip
              content={!canImportAi ? '需要可用的 AI 生图插件和商品导入能力' : undefined}
            >
              <span className="inline-flex">
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  leftIcon={<RegenerateIcon className="size-3.5" />}
                  disabled={!canWrite || !canImportAi || operation}
                  onClick={() => setPanel({ kind: 'ai' })}
                >
                  从 AI 生图导入
                </Button>
              </span>
            </Tooltip>
            <Button
              size="xsmall"
              leftIcon={<AddIcon className="size-3.5" />}
              disabled={!canWrite || operation}
              onClick={() => setPanel({ kind: 'edit', product: null })}
            >
              新建商品
            </Button>
          </>
        }
      />
      <PluginPageLayout
        filters={
          <div className="mb-2.5">
            <ProductFilters query={query} onChange={setQuery} />
          </div>
        }
        notice={
          <>
            {readOnly && (
              <Alert status="warning" variant="lighter" className="mb-2">
                商品存储不可持久化，当前只读。
              </Alert>
            )}
            {error && panel?.kind !== 'remove' && (
              <Alert
                status="error"
                variant="lighter"
                className="mb-2"
                onClose={() => setError(null)}
              >
                {error}
              </Alert>
            )}
          </>
        }
        list={
          <ProductListSurface
            rows={rows}
            selected={selected}
            selectedRows={selectedRows}
            activeId={activeSummary?.id}
            canWrite={canWrite}
            operation={operation}
            status={!current ? 'loading' : current.error ? 'error' : 'ready'}
            loadError={current?.error ?? null}
            hasActiveFilters={Boolean(
              query.query ||
              query.status ||
              query.publicationStatus ||
              query.sourceKind,
            )}
            onRetry={refresh}
            onSelectedChange={(ids) => {
              if (!operation) setSelected(ids)
            }}
            onOpen={(row) => setOpenedId(row.id)}
            onEdit={edit}
            onRemove={(targets) => {
              setError(null)
              setPanel({ kind: 'remove', products: targets })
            }}
          />
        }
        peek={
          <ProductPeek
            summary={activeSummary}
            canWrite={canWrite}
            busy={operation}
            onClose={() => {
              const prev = activeSummary?.id
              setOpenedId(null)
              focusPluginRow(prev)
            }}
            onEdit={edit}
            onRemove={(target) => {
              setError(null)
              setPanel({ kind: 'remove', products: [target] })
            }}
          />
        }
      />
      {panel?.kind === 'edit' && (
        <ProductEditor
          product={panel.product}
          canWrite={canWrite}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null)
            toast.saved('商品已保存')
            refresh()
          }}
        />
      )}
      {panel?.kind === 'remove' && (
        <AlertModal
          open
          status="error"
          title={
            panel.products.length === 1
              ? '删除商品'
              : `删除 ${panel.products.length} 件商品`
          }
          description={
            panel.products.length === 1
              ? `删除「${panel.products[0]?.name ?? ''}」及其商品库发布记录？不会撤下平台上的刊登。${error ? `\n${error}` : ''}`
              : `删除选中的 ${panel.products.length} 件商品及其商品库发布记录？不会撤下平台上的刊登。${error ? `\n${error}` : ''}`
          }
          confirmLabel="删除商品"
          isLoading={operation}
          onOpenChange={(open) => {
            if (!open && !active.current) {
              setError(null)
              setPanel(null)
            }
          }}
          onConfirm={() => removeProducts(panel.products)}
        />
      )}
      {panel?.kind === 'import' && (
        <ImportDialog onClose={() => setPanel(null)} onImported={refresh} />
      )}
      {panel?.kind === 'ai' && (
        <AiImportDialog onClose={() => setPanel(null)} onImported={refresh} />
      )}
    </>
  )
}

function ProductListSurface({
  rows,
  selected,
  selectedRows,
  activeId,
  canWrite,
  operation,
  status,
  loadError,
  hasActiveFilters,
  onRetry,
  onSelectedChange,
  onOpen,
  onEdit,
  onRemove,
}: {
  rows: ProductSummary[]
  selected: Set<string>
  selectedRows: ProductSummary[]
  activeId: string | undefined
  canWrite: boolean
  operation: boolean
  status: 'loading' | 'ready' | 'error'
  loadError: string | null
  hasActiveFilters: boolean
  onRetry: () => void
  onSelectedChange: (ids: Set<string>) => void
  onOpen: (row: ProductSummary) => void
  onEdit: (row: ProductSummary) => void
  onRemove: (rows: ProductSummary[]) => void
}) {
  const t = useT()
  const bottomInset = useListEndRoom(selectedRows.length > 0)

  const columns: DataListColumn<ProductSummary>[] = [
    {
      id: 'product',
      header: '商品',
      width: 'minmax(200px, 2.2fr)',
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-3">
          <div className="size-[40px] shrink-0 overflow-hidden rounded-control bg-bg-weak-50">
            <ProductImage key={row.cover?.id} image={row.cover} />
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <Tooltip whenTruncated content={row.name}>
              <strong className="truncate text-ui font-medium text-text-strong-950">
                {row.name}
              </strong>
            </Tooltip>
            <Tooltip whenTruncated content={row.title || row.category}>
              <span className="truncate text-micro text-text-sub-600">
                {row.title || row.category || '未填写标题'}
              </span>
            </Tooltip>
          </div>
        </div>
      ),
    },
    {
      id: 'price',
      header: '价格',
      width: 'minmax(84px, .7fr)',
      cell: (row) => (
        <span className="text-secondary tabular-nums text-text-strong-950">
          {row.price === null
            ? '未填写'
            : new Intl.NumberFormat('zh-CN', {
                style: 'currency',
                currency: row.currency,
              }).format(row.price)}
        </span>
      ),
    },
    {
      id: 'status',
      header: '准备 / 来源',
      width: 'minmax(112px, 1fr)',
      cell: (row) => (
        <div className="flex flex-col items-start gap-0.5">
          <Badge
            size="small"
            color={
              row.status === 'ready'
                ? 'success'
                : row.status === 'draft'
                  ? 'warning'
                  : 'gray'
            }
          >
            {statusLabels[row.status]}
          </Badge>
          <span className="text-micro text-text-soft-400">
            {sourceLabels[row.source.kind]}
          </span>
        </div>
      ),
    },
    {
      id: 'publication',
      header: '发布',
      width: 'minmax(120px, 1fr)',
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5 text-secondary">
          <span className="text-text-strong-950">
            {row.publicationCount ? `已发布 / ${row.publicationCount}` : '未发布'}
          </span>
          {row.latestPublication && (
            <Tooltip whenTruncated content={row.latestPublication.windowName}>
              <span className="truncate text-micro text-text-sub-600">
                {row.latestPublication.windowName}
              </span>
            </Tooltip>
          )}
        </div>
      ),
    },
    {
      id: 'updated',
      header: '更新于',
      width: 'minmax(128px, 1fr)',
      cell: (row) => (
        <span className="text-micro tabular-nums text-text-sub-600">
          {productTime(row.updatedAt)}
        </span>
      ),
    },
  ]

  function rowMenu(row: ProductSummary): MenuItem[] {
    return [
      {
        label: '查看详情与发布历史',
        icon: <ClockIcon className="size-3.5" />,
        onSelect: () => onOpen(row),
      },
      {
        label: '编辑商品',
        icon: <EditIcon className="size-3.5" />,
        disabled: !canWrite || operation,
        onSelect: () => onEdit(row),
      },
      { type: 'separator' },
      {
        label: '删除商品',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: !canWrite || operation,
        onSelect: () => onRemove([row]),
      },
    ]
  }

  return (
    <>
      <PluginBulkBar
        count={selectedRows.length}
        onClear={() => onSelectedChange(new Set())}
        onClosedWithFocus={() => focusPluginRow()}
      >
        {(narrow) => (
          <>
            {selectedRows.length === 1 && (
              <PluginBulkAction
                label="编辑"
                icon={<EditIcon className="size-3.5" />}
                narrow={narrow}
                disabled={!canWrite || operation}
                onClick={() => onEdit(selectedRows[0]!)}
              />
            )}
            <PluginBulkAction
              label="删除"
              icon={<DeleteIcon className="size-3.5" />}
              narrow={narrow}
              danger
              keepLabel
              disabled={!canWrite || operation || selectedRows.length === 0}
              onClick={() => onRemove(selectedRows)}
            />
          </>
        )}
      </PluginBulkBar>
      <DataList
        aria-label="商品列表"
        items={rows}
        columns={columns}
        rowHeight={56}
        getId={(row) => row.id}
        getName={(row) => row.name}
        labels={{
          selectAll: '全选商品',
          select: (name) => `选择 ${name}`,
          more: '更多商品操作',
          actions: '商品操作',
          selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
          selectionCleared: '已取消选择',
        }}
        status={status}
        loading={<LoadingRows rowHeight={56} inGrid />}
        error={
          loadError ? (
            <EmptyState
              title="无法读取商品"
              hint={loadError}
              action={{ label: '重试', onClick: onRetry }}
            />
          ) : undefined
        }
        empty={
          <EmptyState
            title={hasActiveFilters ? '没有匹配的商品' : '暂无商品'}
          />
        }
        selected={selected}
        currentId={activeId}
        bottomInset={bottomInset}
        openOnClick
        onOpen={onOpen}
        onSelectedChange={onSelectedChange}
        onDelete={(ids) => {
          if (!canWrite || operation) return
          const targets = rows.filter((row) => ids.includes(row.id))
          if (targets.length > 0) onRemove(targets)
        }}
        rowActions={(row) => (
          <div className="flex flex-nowrap items-center gap-1">
            <PluginRowAction
              label="编辑商品"
              icon={<EditIcon className="size-3.5" />}
              disabled={!canWrite || operation}
              onClick={() => onEdit(row)}
            />
            <PluginRowAction
              label="发布历史"
              icon={<ClockIcon className="size-3.5" />}
              onClick={() => onOpen(row)}
            />
          </div>
        )}
        menuItems={rowMenu}
      />
    </>
  )
}
