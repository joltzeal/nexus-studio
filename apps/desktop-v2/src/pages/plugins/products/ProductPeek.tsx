import { useEffect, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import type {
  Product,
  ProductPublication,
  ProductSummary,
} from '@nexus/plugin-contracts/products'
import { DeleteIcon, EditIcon, ExternalLinkIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { toast } from '../../../shared/model/toast'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { AgentHistoryAction } from '../../../raccoon/plugins/AgentHistoryAction'
import {
  listAllProductPublications,
  openPublication,
  productApi,
} from '../../../raccoon/plugins/products/api'
import { productError } from '../../../raccoon/plugins/products/form'
import {
  productTime,
  sourceLabels,
  statusLabels,
} from '../../../raccoon/plugins/products/model'
import { PluginPropertyRow, usePeekDismiss } from '../PluginLayout'
import { ProductImage } from './ProductImage'

const STATUS_COLORS: Record<
  ProductSummary['status'],
  'gray' | 'success' | 'warning'
> = {
  draft: 'warning',
  ready: 'success',
  archived: 'gray',
}

export function ProductPeek({
  summary,
  canWrite,
  busy,
  onClose,
  onEdit,
  onRemove,
}: {
  summary: ProductSummary | null
  canWrite: boolean
  busy: boolean
  onClose: () => void
  onEdit: (summary: ProductSummary) => void
  onRemove: (summary: ProductSummary) => void
}) {
  const t = useT()
  const id = summary?.id ?? null
  const revision = summary?.revision ?? null
  const [detailState, setDetailState] = useState<{
    id: string
    product?: Product
    error?: string
  } | null>(null)
  const [historyState, setHistoryState] = useState<{
    id: string
    items?: ProductPublication[]
    error?: string
  } | null>(null)
  const [historyReload, setHistoryReload] = useState(0)

  usePeekDismiss(summary !== null, onClose)

  useEffect(() => {
    if (!id) return
    let live = true
    void productApi
      .get(id)
      .then((product) => {
        if (live) setDetailState({ id, product })
      })
      .catch((cause) => {
        if (live) setDetailState({ id, error: productError(cause) })
      })
    return () => {
      live = false
    }
  }, [id, revision])

  useEffect(() => {
    if (!id) return
    let live = true
    void listAllProductPublications(id)
      .then((page) => {
        if (live) setHistoryState({ id, items: page.items })
      })
      .catch((cause) => {
        if (live) setHistoryState({ id, error: productError(cause) })
      })
    return () => {
      live = false
    }
  }, [id, revision, historyReload])

  const presence = usePresence(id, { maxExitMs: 250 })
  const shown = useLatched(summary)
  if (!presence.mounted || !shown) return null

  const matchingDetail = detailState?.id === shown.id ? detailState : null
  const detail = matchingDetail?.product ?? null
  const matchingHistory = historyState?.id === shown.id ? historyState : null

  const priceText =
    shown.price === null
      ? '未填写'
      : new Intl.NumberFormat('zh-CN', {
          style: 'currency',
          currency: shown.currency,
        }).format(shown.price)

  const menuItems: MenuItem[] = [
    {
      label: '编辑商品',
      icon: <EditIcon className="size-3.5" />,
      disabled: !canWrite || busy,
      onSelect: () => onEdit(shown),
    },
    { type: 'separator' },
    {
      label: '删除商品',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: !canWrite || busy,
      onSelect: () => onRemove(shown),
    },
  ]

  const images = detail ? detail.images : shown.cover ? [shown.cover] : []

  return (
    <PeekPanel kind="plugin" label={`${shown.name} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.name}
          </h2>
        }
        status={
          <Badge size="small" color={STATUS_COLORS[shown.status]}>
            {statusLabels[shown.status]}
          </Badge>
        }
        extra={
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            data-peek-edit
            leftIcon={<EditIcon className="size-3.5" />}
            disabled={!canWrite || busy}
            onClick={() => onEdit(shown)}
          >
            {t('peek.edit')}
          </Button>
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        {images.length > 0 && (
          <PeekSection id="images" title={`商品图片 (${shown.imageCount})`}>
            <div className="grid grid-cols-4 gap-2">
              {images.map((image) => (
                <div
                  key={image.id}
                  className="size-[72px] overflow-hidden rounded-control bg-bg-weak-50"
                >
                  <ProductImage image={image} />
                </div>
              ))}
            </div>
          </PeekSection>
        )}

        <PeekSection id="details" title="商品资料">
          {matchingDetail?.error && (
            <Alert status="error" variant="lighter">
              {matchingDetail.error}
            </Alert>
          )}
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="title"
                label="标题"
                value={shown.title || '未填写'}
                empty={!shown.title}
                wrap
                selectable
              />
              <PluginPropertyRow
                id="price"
                label="价格"
                value={priceText}
                empty={shown.price === null}
              />
              <PluginPropertyRow
                id="category"
                label="分类"
                value={shown.category || '未填写'}
                empty={!shown.category}
                wrap
              />
              {detail && (
                <>
                  <PluginPropertyRow
                    id="sku"
                    label="SKU"
                    value={detail.sku || '未填写'}
                    empty={!detail.sku}
                    mono
                  />
                  <PluginPropertyRow
                    id="brand"
                    label="品牌"
                    value={detail.brand || '未填写'}
                    empty={!detail.brand}
                    wrap
                  />
                  <PluginPropertyRow
                    id="size"
                    label="尺码"
                    value={detail.size || '未填写'}
                    empty={!detail.size}
                  />
                  <PluginPropertyRow
                    id="condition"
                    label="成色"
                    value={detail.condition || '未填写'}
                    empty={!detail.condition}
                  />
                  <PluginPropertyRow
                    id="tags"
                    label="标签"
                    value={detail.tags.join(' / ') || '未填写'}
                    empty={detail.tags.length === 0}
                    wrap
                  />
                  {detail.note ? (
                    <PluginPropertyRow
                      id="note"
                      label="内部备注"
                      value={detail.note}
                      wrap
                    />
                  ) : null}
                </>
              )}
              <PluginPropertyRow
                id="source"
                label="商品来源"
                value={sourceLabels[shown.source.kind]}
              />
              <PluginPropertyRow
                id="revision"
                label="修订版本"
                value={`v${shown.revision}`}
              />
              <PluginPropertyRow
                id="updated"
                label="更新于"
                value={productTime(shown.updatedAt)}
              />
            </div>
          </PropertySheet>
          {detail?.description && (
            <div className="rounded-control bg-bg-weak-50 p-3">
              <div className="mb-1 text-micro text-text-soft-400">商品描述</div>
              <p
                data-selectable
                className="m-0 whitespace-pre-line break-words text-secondary text-text-sub-600"
              >
                {detail.description}
              </p>
            </div>
          )}
        </PeekSection>

        <PeekSection
          id="publications"
          title={`发布历史 (${shown.publicationCount})`}
          action={<AgentHistoryAction kind="product" id={shown.id} />}
        >
          {!matchingHistory ? (
            <p role="status" className="m-0 text-secondary text-text-soft-400">
              正在读取发布历史…
            </p>
          ) : matchingHistory.error ? (
            <div className="flex flex-col items-start gap-2">
              <Alert status="error" variant="lighter">
                {matchingHistory.error}
              </Alert>
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                onClick={() => setHistoryReload((value) => value + 1)}
              >
                重试
              </Button>
            </div>
          ) : !matchingHistory.items?.length ? (
            <p className="m-0 text-secondary text-text-soft-400">暂无发布记录</p>
          ) : (
            <ol className="m-0 flex list-none flex-col divide-y divide-stroke-soft-200 p-0">
              {matchingHistory.items.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 text-secondary text-text-sub-600"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="break-all font-medium text-text-strong-950">
                      {entry.platform} / {entry.listingId}
                    </strong>
                    <Button
                      size="3xsmall"
                      mode="stroke"
                      variant="neutral"
                      leftIcon={<ExternalLinkIcon className="size-3.5" />}
                      onClick={() =>
                        void openPublication(entry).catch(() =>
                          toast.err('无法打开刊登链接'),
                        )
                      }
                    >
                      打开链接
                    </Button>
                  </div>
                  <span className="break-all text-micro text-text-soft-400">
                    Profile：{entry.windowName} / {entry.windowId}
                  </span>
                  <span className="text-micro tabular-nums text-text-soft-400">
                    发布于 {productTime(entry.publishedAt)} / 商品修订{' '}
                    {entry.productRevision}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
