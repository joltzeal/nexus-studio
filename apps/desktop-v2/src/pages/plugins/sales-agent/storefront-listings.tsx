import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  EmptyState,
  Input,
  Select,
  cn,
} from '@proxyshard/shardx-ui-kit'
import {
  AddIcon,
  AssistantIcon,
  CopyIcon,
  SearchIcon,
} from '../../../shared/icons'
import { clip } from '../../../shared/lib/clipboard'
import { toast as appToast } from '../../../shared/model/toast'
import { PropertySheet } from '../../../shared/ui/peek'
import { PluginPropertyRow } from '../PluginControls'
import {
  FIELD_CONTROL_CLASS,
  OUTLINE_BUTTON_CLASS,
  SELECT_CONTROL_CLASS,
  Skeleton,
} from './controls'
import { ImageOff } from './icons'
import {
  accountStatusColor,
  formatStoreMoney,
  listStoreListings,
  listingFlagLabels,
  listingStatusColor,
  listingStatusLabel,
  platformDisplayName,
  type StoreListing,
  type StoreShopItem,
} from './storefront-api'
import { useAgentQuery } from './use-query'

function statusDotClass(status: StoreShopItem['accountStatus']): string {
  const color = accountStatusColor(status)
  if (color === 'success') return 'bg-success-base'
  if (color === 'error') return 'bg-error-base'
  if (color === 'warning') return 'bg-warning-base'
  return 'bg-text-soft-400'
}

async function openAssistantForListing(
  shop: StoreShopItem,
  listing: StoreListing,
): Promise<void> {
  const { useAssistant } = await import('../../../raccoon/assistant/store')
  useAssistant.getState().openWithPrompt(
    [
      `请帮我优化这件在售商品的标题、描述和定价建议：`,
      `店铺：${shop.displayName}（${platformDisplayName(listing.platformId)}）`,
      `商品标题：${listing.title}`,
      `售价：${formatStoreMoney(listing.price)}`,
      listing.brand ? `品牌：${listing.brand}` : '',
      listing.size ? `尺码：${listing.size}` : '',
      listing.condition ? `成色：${listing.condition}` : '',
      listing.description ? `当前描述：${listing.description}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

export function StorefrontListingsView({
  connectionId,
  shops,
  platformFilter,
  initialAccountId,
  initialListingId,
  revision,
  onPublishForShop,
}: {
  connectionId: string
  shops: readonly StoreShopItem[]
  platformFilter: string | null
  initialAccountId: string | null
  initialListingId: string | null
  revision: number
  onPublishForShop: (shop: StoreShopItem) => void
}) {
  const [accountSearch, setAccountSearch] = useState('')
  const [selectedShopKey, setSelectedShopKey] = useState<string | null>(null)
  const [listingSearch, setListingSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [selectedListingId, setSelectedListingId] = useState<string | null>(
    initialListingId,
  )
  const [activePhotoIndex, setActivePhotoIndex] = useState(0)

  useEffect(() => {
    if (!initialAccountId) return
    const match = shops.find((shop) => shop.accountId === initialAccountId)
    if (match) setSelectedShopKey(match.key)
  }, [initialAccountId, shops])

  useEffect(() => {
    if (initialListingId) setSelectedListingId(initialListingId)
  }, [initialListingId])

  const filteredShops = useMemo(() => {
    const q = accountSearch.trim().toLowerCase()
    if (!q) return shops
    return shops.filter((shop) =>
      `${shop.displayName} ${shop.accountLabel} ${shop.windowName}`
        .toLowerCase()
        .includes(q),
    )
  }, [shops, accountSearch])

  const activeShop = useMemo(() => {
    if (selectedShopKey) {
      const found = shops.find((shop) => shop.key === selectedShopKey)
      if (found) return found
    }
    return filteredShops[0] ?? shops[0] ?? null
  }, [shops, filteredShops, selectedShopKey])

  const listingsQuery = useAgentQuery(
    JSON.stringify([
      'store-listings',
      connectionId,
      activeShop?.platformId ?? platformFilter,
      activeShop?.accountId ?? null,
      statusFilter,
      revision,
    ]),
    () =>
      activeShop
        ? listStoreListings(connectionId, {
            platformId: activeShop.platformId,
            accountId: activeShop.accountId,
            status: statusFilter,
          })
        : Promise.resolve({ items: [] }),
  )

  const listings = useMemo(() => {
    const raw = listingsQuery.data?.items ?? []
    const q = listingSearch.trim().toLowerCase()
    if (!q) return raw
    return raw.filter((item) =>
      `${item.title} ${item.brand} ${item.size} ${item.category} ${item.condition}`
        .toLowerCase()
        .includes(q),
    )
  }, [listingsQuery.data, listingSearch])

  const activeListing = useMemo(() => {
    if (selectedListingId) {
      const found = listings.find((item) => item.id === selectedListingId)
      if (found) return found
    }
    return listings[0] ?? null
  }, [listings, selectedListingId])

  useEffect(() => {
    setActivePhotoIndex(0)
  }, [activeListing?.id])

  const currentPhoto =
    activeListing && activeListing.photos.length > 0
      ? (activeListing.photos[activePhotoIndex] ?? activeListing.photos[0])
      : null

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-2">
      {/* Column 1: Accounts */}
      <div
        aria-label="账号列表"
        className="list-tile flex min-h-0 w-[220px] shrink-0 flex-col overflow-hidden"
      >
        <div className="flex flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-section-label text-text-strong-950">账号</span>
            <Badge size="small" color="gray" variant="soft">
              {shops.length}
            </Badge>
          </div>
          <Input
            inputSize="xsmall"
            className={FIELD_CONTROL_CLASS}
            leftIcon={<SearchIcon className="size-3.5" />}
            aria-label="筛选账号"
            placeholder="搜索账号"
            value={accountSearch}
            onChange={(event) => setAccountSearch(event.target.value)}
          />
        </div>
        <div
          role="listbox"
          aria-label="店铺账号"
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {filteredShops.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4">
              <EmptyState title="暂无账号" />
            </div>
          ) : (
            filteredShops.map((shop) => {
              const selected = activeShop?.key === shop.key
              return (
                <div
                  key={shop.key}
                  role="option"
                  aria-selected={selected}
                  tabIndex={0}
                  onClick={() => {
                    setSelectedShopKey(shop.key)
                    setSelectedListingId(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedShopKey(shop.key)
                      setSelectedListingId(null)
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 py-2 outline-hidden focus-visible:outline-2',
                    selected ? 'bg-bg-active' : 'hover:bg-bg-hover',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-[6px] shrink-0 rounded-full',
                        statusDotClass(shop.accountStatus),
                      )}
                    />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-ui font-medium text-text-strong-950">
                        {shop.displayName}
                      </span>
                      <span className="truncate text-micro text-text-soft-400">
                        {platformDisplayName(shop.platformId)}
                        {shop.siteCode ? ` / ${shop.siteCode}` : ''}
                      </span>
                    </div>
                  </div>
                  <span className="shrink-0 text-micro text-text-sub-600 tabular-nums">
                    {shop.synced ? shop.activeListings : '—'}
                  </span>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Column 2: Listings for selected account */}
      <div
        aria-label="账号商品列表"
        className="list-tile flex min-h-0 w-[312px] shrink-0 flex-col overflow-hidden"
      >
        <div className="flex flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-section-label text-text-strong-950">
                {activeShop?.displayName ?? '商品'}
              </span>
              <Badge size="small" color="gray" variant="soft">
                {listings.length}
              </Badge>
            </div>
            {activeShop ? (
              <Button
                size="xsmall"
                mode="filled"
                variant="primary"
                leftIcon={<AddIcon className="size-3.5" />}
                disabled={!activeShop.canRun}
                onClick={() => onPublishForShop(activeShop)}
              >
                发布
              </Button>
            ) : null}
          </div>
          <Input
            inputSize="xsmall"
            className={FIELD_CONTROL_CLASS}
            leftIcon={<SearchIcon className="size-3.5" />}
            aria-label="搜索商品"
            placeholder="搜索标题、品牌或尺码"
            value={listingSearch}
            onChange={(event) => setListingSearch(event.target.value)}
          />
          <Select
            size="xsmall"
            aria-label="商品状态"
            className={cn('w-full', SELECT_CONTROL_CLASS)}
            value={statusFilter}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'active', label: '在售' },
              { value: 'reserved', label: '已预订' },
              { value: 'draft', label: '草稿' },
              { value: 'hidden', label: '已隐藏' },
              { value: 'closed', label: '已下架' },
            ]}
            onChange={setStatusFilter}
          />
        </div>

        <div
          role="listbox"
          aria-label="橱窗商品"
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {listingsQuery.loading && listings.length === 0 ? (
            <div className="flex flex-col gap-2 p-2">
              <Skeleton className="h-[64px] w-full" />
              <Skeleton className="h-[64px] w-full" />
              <Skeleton className="h-[64px] w-full" />
            </div>
          ) : listings.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4">
              <EmptyState title="暂无商品" />
            </div>
          ) : (
            listings.map((item) => {
              const selected = activeListing?.id === item.id
              const thumb = item.photos[0]?.url
              return (
                <div
                  key={`${item.platformId}:${item.accountId}:${item.id}`}
                  role="option"
                  aria-selected={selected}
                  tabIndex={0}
                  onClick={() => setSelectedListingId(item.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedListingId(item.id)
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center gap-2.5 rounded-control p-2 outline-hidden focus-visible:outline-2',
                    selected ? 'bg-bg-active' : 'hover:bg-bg-hover',
                  )}
                >
                  <div className="flex size-[48px] shrink-0 items-center justify-center overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-weak-50">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={item.title}
                        className="size-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <ImageOff className="size-3.5 text-text-soft-400" />
                    )}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {item.title}
                    </span>
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-secondary font-medium text-text-strong-950 tabular-nums">
                        {formatStoreMoney(item.price)}
                      </span>
                      <Badge size="small" color={listingStatusColor(item.status)}>
                        {listingStatusLabel(item.status)}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-micro text-text-soft-400">
                      <span className="truncate">
                        {[item.brand, item.size, item.condition]
                          .filter(Boolean)
                          .join(' / ') || '—'}
                      </span>
                      {item.viewCount !== null || item.favouriteCount !== null ? (
                        <span className="shrink-0 tabular-nums">
                          {item.viewCount ?? 0} 浏览 / {item.favouriteCount ?? 0} 收藏
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Column 3: Self-rendered Listing Detail */}
      <div
        aria-label="商品详情"
        className="list-tile flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {!activeListing || !activeShop ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState title="选择商品查看详情" />
          </div>
        ) : (
          <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-stroke-soft-200 px-4 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <h3 className="m-0 truncate text-section-title text-text-strong-950">
                  {activeListing.title}
                </h3>
                <Badge size="small" color={listingStatusColor(activeListing.status)}>
                  {listingStatusLabel(activeListing.status)}
                </Badge>
                <Badge size="small" color="gray" variant="soft">
                  {platformDisplayName(activeListing.platformId)}
                </Badge>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {activeListing.url ? (
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    className={OUTLINE_BUTTON_CLASS}
                    leftIcon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip.write(activeListing.url).then(
                        () => appToast.ok('已复制商品链接'),
                        () => appToast.err('复制失败'),
                      )
                    }
                  >
                    复制链接
                  </Button>
                ) : null}
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  className={OUTLINE_BUTTON_CLASS}
                  leftIcon={<AssistantIcon className="size-3.5" />}
                  onClick={() => void openAssistantForListing(activeShop, activeListing)}
                >
                  AI 优化
                </Button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
              {/* Gallery */}
              <div className="flex flex-col gap-2">
                <div className="flex h-[240px] w-full items-center justify-center overflow-hidden rounded-surface border border-stroke-soft-200 bg-bg-weak-50">
                  {currentPhoto ? (
                    <img
                      src={currentPhoto.fullUrl || currentPhoto.url}
                      alt={activeListing.title}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <ImageOff className="size-[28px] text-text-soft-400" />
                  )}
                </div>
                {activeListing.photos.length > 1 ? (
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {activeListing.photos.map((photo, index) => {
                      const active = index === activePhotoIndex
                      return (
                        <div
                          key={photo.id || `${photo.url}-${index}`}
                          role="option"
                          aria-selected={active}
                          tabIndex={0}
                          onClick={() => setActivePhotoIndex(index)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              setActivePhotoIndex(index)
                            }
                          }}
                          className={cn(
                            'size-[48px] shrink-0 cursor-pointer overflow-hidden rounded-control border outline-hidden focus-visible:outline-2',
                            active
                              ? 'border-stroke-strong-950'
                              : 'border-stroke-soft-200 hover:border-stroke-sub-300',
                          )}
                        >
                          <img
                            src={photo.url}
                            alt={`${activeListing.title} ${index + 1}`}
                            className="size-full object-cover"
                            loading="lazy"
                          />
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </div>

              {/* Price block */}
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="text-stat text-text-strong-950 tabular-nums">
                  {formatStoreMoney(activeListing.price)}
                </span>
                {activeListing.totalItemPrice ? (
                  <Badge size="small" color="gray" variant="soft">
                    买家实付 {formatStoreMoney(activeListing.totalItemPrice)}
                  </Badge>
                ) : null}
                {activeListing.serviceFee ? (
                  <Badge size="small" color="gray" variant="soft">
                    平台服务费 {formatStoreMoney(activeListing.serviceFee)}
                  </Badge>
                ) : null}
              </div>

              {/* Standard Fields */}
              <PropertySheet>
                <div className="flex flex-col gap-[2px]">
                  <PluginPropertyRow
                    id="listing-brand"
                    label="品牌"
                    value={activeListing.brand || '—'}
                  />
                  <PluginPropertyRow
                    id="listing-size"
                    label="尺码"
                    value={activeListing.size || '—'}
                  />
                  <PluginPropertyRow
                    id="listing-condition"
                    label="成色"
                    value={activeListing.condition || '—'}
                  />
                  <PluginPropertyRow
                    id="listing-category"
                    label="分类"
                    value={activeListing.category || '—'}
                  />
                  <PluginPropertyRow
                    id="listing-engagement"
                    label="浏览 / 收藏"
                    value={`${activeListing.viewCount ?? 0} 次浏览 / ${activeListing.favouriteCount ?? 0} 次收藏`}
                  />
                  <PluginPropertyRow
                    id="listing-flags"
                    label="状态标签"
                    value={
                      listingFlagLabels(
                        activeListing.flags,
                        activeListing.status,
                      ).join(' / ') || '—'
                    }
                  />
                  <PluginPropertyRow
                    id="listing-updated"
                    label="同步时间"
                    value={
                      activeListing.observedAt
                        ? new Date(activeListing.observedAt).toLocaleString()
                        : '—'
                    }
                  />
                </div>
              </PropertySheet>

              {/* Description */}
              {activeListing.description ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-section-label text-text-sub-600">商品描述</span>
                  <div
                    data-selectable="true"
                    className="tile whitespace-pre-wrap p-3 text-body text-text-strong-950"
                  >
                    {activeListing.description}
                  </div>
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
