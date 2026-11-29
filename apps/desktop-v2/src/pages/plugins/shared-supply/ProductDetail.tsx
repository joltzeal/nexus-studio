import { useEffect, useState } from 'react'
import {
  Badge,
  Button,
  IconButton,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { CopyIcon, DeleteIcon, StarOutlineIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import {
  supplyProductText,
  supplyPublishedText,
  type SupplyFavorite,
  type SupplyProduct,
} from '../../../raccoon/plugins/shared-supply/model'
import { SupplyImageSession } from '../../../raccoon/plugins/shared-supply/image-session'
import { PluginPropertyRow, usePeekDismiss } from '../PluginLayout'
import { ProductImage } from './ProductGrid'

export function ProductDetail({
  product,
  favorite,
  session,
  imagesAvailable,
  favoritesAvailable,
  onClose,
  onFavorite,
  onRemove,
}: {
  product: SupplyProduct | null
  favorite: SupplyFavorite | null
  session: SupplyImageSession | null
  imagesAvailable: boolean
  favoritesAvailable: boolean
  onClose: () => void
  onFavorite: (product: SupplyProduct) => void
  onRemove: (favorite: SupplyFavorite) => void
}) {
  const t = useT()
  const [imageIndex, setImageIndex] = useState(0)
  const active = favorite ?? product
  usePeekDismiss(active !== null, onClose)

  useEffect(() => {
    setImageIndex(0)
  }, [active?.id])

  const presence = usePresence(active?.id ?? null, { maxExitMs: 250 })
  const shown = useLatched(active)
  const latchedFavorite = useLatched(active ? favorite : null)
  if (!presence.mounted || !shown) return null

  const title = shown.title.trim() || '未命名商品'
  const copy = async (text: string, label: string) => {
    try {
      await clip.write(text)
      toast.ok(`已复制${label}`)
    } catch {
      toast.err('复制失败，请检查剪贴板权限后重试')
    }
  }

  const menuItems: MenuItem[] = [
    {
      label: '复制标题',
      icon: <CopyIcon className="size-3.5" />,
      onSelect: () => void copy(shown.title, '标题'),
    },
    {
      label: '复制商品资料',
      icon: <CopyIcon className="size-3.5" />,
      onSelect: () => void copy(supplyProductText(shown), '商品资料'),
    },
    {
      label: '复制图片链接',
      icon: <CopyIcon className="size-3.5" />,
      disabled: shown.images.length === 0,
      onSelect: () => void copy(shown.images.join('\n'), '图片链接'),
    },
    ...(favoritesAvailable && latchedFavorite
      ? [
          { type: 'separator' as const },
          {
            label: '取消收藏',
            icon: <DeleteIcon className="size-3.5" />,
            danger: true,
            onSelect: () => onRemove(latchedFavorite),
          },
        ]
      : []),
  ]

  const currentImage = shown.images[imageIndex] ?? shown.images[0]

  return (
    <PeekPanel kind="plugin" label={`${title} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {title}
          </h2>
        }
        status={
          <Badge size="small" color="gray">
            ¥ {shown.price || '—'}
          </Badge>
        }
        primary={
          favoritesAvailable ? (
            latchedFavorite ? (
              <Button
                variant="neutral"
                mode="stroke"
                size="3xsmall"
                leftIcon={<DeleteIcon className="size-3.5" />}
                onClick={() => onRemove(latchedFavorite)}
              >
                取消收藏
              </Button>
            ) : (
              <Button
                mode="lighter"
                variant="primary"
                size="3xsmall"
                leftIcon={<StarOutlineIcon className="size-3.5" />}
                onClick={() => onFavorite(shown)}
              >
                收藏
              </Button>
            )
          ) : undefined
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="images" title={`商品图片 (${shown.images.length})`}>
          <div className="aspect-square overflow-hidden rounded-surface bg-bg-weak-50">
            {imagesAvailable && currentImage ? (
              <ProductImage url={currentImage} session={session} alt={title} />
            ) : (
              <span className="flex size-full items-center justify-center text-secondary text-text-soft-400">
                没有可用图片
              </span>
            )}
          </div>
          {shown.images.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {shown.images.map((url, index) => (
                <IconButton
                  key={url}
                  label={`查看商品图片 ${index + 1}`}
                  icon={
                    imagesAvailable ? (
                      <ProductImage
                        url={url}
                        session={session}
                        alt={`${title} ${index + 1}`}
                      />
                    ) : undefined
                  }
                  aria-pressed={index === imageIndex}
                  onClick={() => setImageIndex(index)}
                  className="size-[52px] shrink-0 overflow-hidden rounded-control bg-bg-weak-50 p-0"
                />
              ))}
            </div>
          )}
        </PeekSection>

        <PeekSection id="details" title="商品资料">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="price"
                label="供货价格"
                value={`¥ ${shown.price || '—'}`}
                empty={!shown.price}
              />
              <PluginPropertyRow
                id="published"
                label="发布时间"
                value={supplyPublishedText(shown)}
              />
              <PluginPropertyRow
                id="merchant"
                label="商户标识"
                value={shown.merchantId || '未提供'}
                empty={!shown.merchantId}
                mono={Boolean(shown.merchantId)}
                selectable={Boolean(shown.merchantId)}
              />
              <PluginPropertyRow
                id="image-count"
                label="图片数量"
                value={`${shown.images.length} 张`}
              />
            </div>
          </PropertySheet>
          <div className="rounded-control bg-bg-weak-50 p-3">
            <div className="mb-1 text-micro text-text-soft-400">商品描述</div>
            <p
              data-selectable
              className="m-0 whitespace-pre-wrap break-words text-secondary text-text-sub-600"
            >
              {shown.description || '暂无描述'}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              variant="neutral"
              mode="stroke"
              size="3xsmall"
              leftIcon={<CopyIcon className="size-3.5" />}
              onClick={() => void copy(supplyProductText(shown), '商品资料')}
            >
              复制资料
            </Button>
            <Button
              variant="neutral"
              mode="stroke"
              size="3xsmall"
              disabled={shown.images.length === 0}
              leftIcon={<CopyIcon className="size-3.5" />}
              onClick={() => void copy(shown.images.join('\n'), '图片链接')}
            >
              复制图片链接
            </Button>
          </div>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}

export { ProductImage }
