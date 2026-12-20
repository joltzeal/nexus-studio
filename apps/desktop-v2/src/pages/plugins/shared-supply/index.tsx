import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Button,
  EmptyState,
  SegmentControl,
  Select,
} from '@proxyshard/shardx-ui-kit'
import {
  BuildingIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  RefreshIcon,
  SearchIcon,
  StarOutlineIcon,
} from '../../../shared/icons'
import { clip } from '../../../shared/lib/clipboard'
import { useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingCards } from '../../../shared/ui/ListStates'
import { toast } from '../../../shared/model/toast'
import { PageHeader } from '../../../widgets/PageHeader'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import {
  LoadMoreSentinel,
  PluginBulkAction,
  PluginBulkBar,
  PluginPageLayout,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import {
  sharedSupplyApi,
  sharedSupplyRpc,
} from '../../../raccoon/plugins/shared-supply/api'
import { SupplyImageSession } from '../../../raccoon/plugins/shared-supply/image-session'
import { createSupplyImageReader } from '../../../raccoon/plugins/shared-supply/image-transfer'
import { supportsSharedSupplyFeature } from '../../../raccoon/plugins/shared-supply/page-contract'
import {
  supplyMerchantLocation,
  supplyMerchantTitle,
  supplyMessage,
  supplyProductText,
  type SupplyCategory,
  type SupplyFavorite,
  type SupplyMerchant,
  type SupplyProduct,
} from '../../../raccoon/plugins/shared-supply/model'
import { ProductGrid, ProductImage } from './ProductGrid'
import { ProductDetail } from './ProductDetail'
import { PluginImageUploadField } from '../PluginUploadField'

type Section = 'browse' | 'search' | 'image' | 'favorites'

const tabs = [
  { value: 'browse', label: '分类浏览' },
  { value: 'search', label: '搜索商品' },
  { value: 'image', label: '以图搜图' },
  { value: 'favorites', label: '我的收藏' },
]

async function prepareSearchImage(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('只支持 JPEG、PNG、WebP 图片。')
  if (file.size === 0 || file.size > 5 * 1024 * 1024)
    throw new Error('图片不能超过 5 MB。')
  if (typeof createImageBitmap !== 'function') throw new Error('当前环境无法处理图片。')
  const image = await createImageBitmap(file)
  try {
    if (
      Math.min(image.width, image.height) < 100 ||
      Math.max(image.width, image.height) > 8000
    )
      throw new Error('图片边长需在 100 至 8000 像素之间。')
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('当前环境无法处理图片。')
    let scale = Math.min(1, 1800 / Math.max(image.width, image.height))
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (attempt > 0 && attempt % 4 === 0) scale *= 0.8
      canvas.width = Math.max(100, Math.round(image.width * scale))
      canvas.height = Math.max(100, Math.round(image.height * scale))
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const quality = [0.88, 0.78, 0.68, 0.58][attempt % 4]
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality),
      )
      if (blob === null) continue
      if (Math.ceil(blob.size / 3) * 4 > 700 * 1024) continue
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let binary = ''
      for (let offset = 0; offset < bytes.length; offset += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
      return btoa(binary)
    }
    throw new Error('图片过大，无法压缩到插件接口可接受的范围。')
  } finally {
    image.close()
  }
}

export function SharedSupplyPage({ onManage }: { onManage: () => void }) {
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.shared-supply'),
  )
  const ready = isNativeRaccoon() && supportsSharedSupplyFeature(plugin, 'base')
  const imagesAvailable = supportsSharedSupplyFeature(plugin, 'images')
  const favoritesAvailable = supportsSharedSupplyFeature(plugin, 'favorites')
  const [reload, setReload] = useState(0)
  const [imageSession, setImageSession] = useState<SupplyImageSession | null>(null)
  useEffect(() => {
    const session =
      ready && imagesAvailable
        ? new SupplyImageSession(createSupplyImageReader(sharedSupplyRpc))
        : null
    setImageSession(session)
    return () => session?.dispose()
  }, [ready, imagesAvailable, reload])

  const [section, setSection] = useState<Section>('browse')
  const [categories, setCategories] = useState<SupplyCategory[]>([])
  const [category, setCategory] = useState('')
  const [merchants, setMerchants] = useState<SupplyMerchant[]>([])
  const [merchant, setMerchant] = useState('')
  const [merchantPage, setMerchantPage] = useState(0)
  const [merchantMore, setMerchantMore] = useState(false)
  const [products, setProducts] = useState<SupplyProduct[]>([])
  const [productPage, setProductPage] = useState(0)
  const [productMore, setProductMore] = useState(false)
  const [query, setQuery] = useState('')
  const [searchDraft, setSearchDraft] = useState('')
  const [searchPage, setSearchPage] = useState(0)
  const [searchRows, setSearchRows] = useState<SupplyProduct[]>([])
  const [searchMore, setSearchMore] = useState(false)
  const [imageRows, setImageRows] = useState<SupplyProduct[]>([])
  const [favorites, setFavorites] = useState<SupplyFavorite[]>([])
  const [selected, setSelected] = useState<SupplyProduct | null>(null)
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [lookupPending, setLookupPending] = useState(false)
  const [searchPending, setSearchPending] = useState(false)
  const [imagePending, setImagePending] = useState(false)
  const [imageSearched, setImageSearched] = useState(false)
  const [searchedImage, setSearchedImage] = useState<{
    name: string
    previewUrl: string | null
  } | null>(null)
  const searchedPreviewRef = useRef<string | null>(null)
  const [favoritesDurable, setFavoritesDurable] = useState<boolean | null>(null)
  const [searchRevision, setSearchRevision] = useState(0)
  const imageRequest = useRef(0)
  const favoriteRequest = useRef(0)
  useEffect(() => {
    return () => {
      if (searchedPreviewRef.current) {
        URL.revokeObjectURL(searchedPreviewRef.current)
        searchedPreviewRef.current = null
      }
    }
  }, [])
  const favoriteIds = useMemo(
    () => new Set(favorites.map((item) => item.id)),
    [favorites],
  )

  useEffect(() => {
    if (!ready) return
    let live = true
    void sharedSupplyApi
      .catalog()
      .then(({ categories: nextCategories }) => {
        if (!live) return
        setCategories(nextCategories)
        setCategory((current) =>
          nextCategories.some((item) => item.id === current)
            ? current
            : (nextCategories[0]?.id ?? ''),
        )
      })
      .catch((cause: unknown) => {
        if (live) {
          toast.fail({ title: '读取共享货源分类失败', detail: supplyMessage(cause) })
        }
      })
    return () => {
      live = false
    }
  }, [ready, reload])

  useEffect(() => {
    if (!ready || !favoritesAvailable) return
    let live = true
    const request = ++favoriteRequest.current
    void sharedSupplyApi
      .favorites()
      .then(({ items, storageDurable }) => {
        if (!live || request !== favoriteRequest.current) return
        setFavorites(items)
        setFavoritesDurable(storageDurable)
      })
      .catch((cause: unknown) => {
        if (live) {
          toast.fail({ title: '读取货源收藏失败', detail: supplyMessage(cause) })
        }
      })
    return () => {
      live = false
    }
  }, [ready, favoritesAvailable, reload])

  useEffect(() => {
    if (!ready || category === '') return
    let live = true
    setLoading(true)
    void sharedSupplyApi
      .stores(category, merchantPage)
      .then((result) => {
        if (!live) return
        setMerchants((prev) => {
          if (merchantPage === 0) return result.items
          const seen = new Set(prev.map((item) => item.uid))
          return [...prev, ...result.items.filter((item) => !seen.has(item.uid))]
        })
        setMerchantMore(result.hasMore)
        if (merchantPage === 0) {
          setMerchant((current) =>
            result.items.some((item) => item.uid === current)
              ? current
              : result.items[0]?.uid || '',
          )
        }
      })
      .catch((cause: unknown) => {
        if (live) {
          toast.fail({ title: '读取商户列表失败', detail: supplyMessage(cause) })
        }
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [ready, category, merchantPage, reload])

  useEffect(() => {
    if (!ready || merchant === '') return
    let live = true
    setLookupPending(true)
    void sharedSupplyApi
      .products(merchant, productPage)
      .then((result) => {
        if (!live) return
        setProducts((prev) => {
          if (productPage === 0) return result.items
          const seen = new Set(prev.map((item) => item.id))
          return [...prev, ...result.items.filter((item) => !seen.has(item.id))]
        })
        setProductMore(result.hasMore)
      })
      .catch((cause: unknown) => {
        if (live) {
          toast.fail({ title: '读取商户商品失败', detail: supplyMessage(cause) })
        }
      })
      .finally(() => {
        if (live) setLookupPending(false)
      })
    return () => {
      live = false
    }
  }, [ready, merchant, productPage, reload])

  const submitSearch = (event: FormEvent) => {
    event.preventDefault()
    const next = searchDraft.trim()
    if (next === '') return
    setSearchRows([])
    setSearchMore(false)
    setCheckedIds(new Set())
    setQuery(next)
    setSearchPage(0)
    setSearchRevision((current) => current + 1)
  }

  useEffect(() => {
    if (!ready || query === '') return
    let live = true
    setSearchPending(true)
    void sharedSupplyApi
      .search(query, searchPage)
      .then((result) => {
        if (!live) return
        setSearchRows((prev) => {
          if (searchPage === 0) return result.items
          const seen = new Set(prev.map((item) => item.id))
          return [...prev, ...result.items.filter((item) => !seen.has(item.id))]
        })
        setSearchMore(result.hasMore)
      })
      .catch((cause: unknown) => {
        if (live) {
          toast.fail({ title: '搜索共享货源失败', detail: supplyMessage(cause) })
        }
      })
      .finally(() => {
        if (live) setSearchPending(false)
      })
    return () => {
      live = false
    }
  }, [ready, query, searchPage, searchRevision, reload])

  const activeProducts: SupplyProduct[] =
    section === 'browse'
      ? products
      : section === 'search'
        ? searchRows
        : section === 'image'
          ? imageRows
          : favorites

  useEffect(() => {
    const available = new Set(activeProducts.map((item) => item.id))
    setCheckedIds((prev) => {
      const next = new Set([...prev].filter((id) => available.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [activeProducts])

  const selectedBatch = useMemo(
    () => activeProducts.filter((item) => checkedIds.has(item.id)),
    [activeProducts, checkedIds],
  )
  const selectedFavoritesBatch = useMemo(
    () => favorites.filter((item) => checkedIds.has(item.id)),
    [checkedIds, favorites],
  )
  const bottomInset = useListEndRoom(selectedBatch.length > 0)

  const toggleChecked = (product: SupplyProduct, checked: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(product.id)
      else next.delete(product.id)
      return next
    })
  }

  const saveFavorite = async (product: SupplyProduct) => {
    try {
      const result = await sharedSupplyApi.addFavorite(product)
      favoriteRequest.current += 1
      setFavorites((current) => [
        result.item,
        ...current.filter((item) => item.id !== result.item.id),
      ])
      toast.ok(result.alreadySaved ? '收藏已更新' : '已收藏')
    } catch (cause) {
      toast.fail({ title: '收藏商品失败', detail: supplyMessage(cause) })
    }
  }

  const saveFavoritesBatch = async (targets: SupplyProduct[]) => {
    if (!targets.length || batchBusy) return
    setBatchBusy(true)
    try {
      let savedCount = 0
      for (const item of targets) {
        const res = await sharedSupplyApi.addFavorite(item)
        favoriteRequest.current += 1
        setFavorites((current) => [
          res.item,
          ...current.filter((entry) => entry.id !== res.item.id),
        ])
        savedCount += 1
      }
      setCheckedIds(new Set())
      toast.ok(`已收藏 ${savedCount} 件商品`)
    } catch (cause) {
      toast.fail({ title: '批量收藏失败', detail: supplyMessage(cause) })
    } finally {
      setBatchBusy(false)
    }
  }

  const removeFavorite = async (favorite: SupplyFavorite) => {
    try {
      const result = await sharedSupplyApi.removeFavorite(favorite.favoriteId)
      favoriteRequest.current += 1
      setFavorites((current) =>
        current.filter((item) => item.favoriteId !== favorite.favoriteId),
      )
      if (selected?.id === favorite.id) setSelected(null)
      toast.ok(result.removed ? '已取消收藏' : '该商品已不在收藏中')
    } catch (cause) {
      toast.fail({ title: '取消收藏失败', detail: supplyMessage(cause) })
    }
  }

  const removeFavoritesBatch = async (targets: SupplyFavorite[]) => {
    if (!targets.length || batchBusy) return
    setBatchBusy(true)
    try {
      const removedIds = new Set<string>()
      for (const fav of targets) {
        await sharedSupplyApi.removeFavorite(fav.favoriteId)
        removedIds.add(fav.favoriteId)
      }
      favoriteRequest.current += 1
      setFavorites((current) =>
        current.filter((item) => !removedIds.has(item.favoriteId)),
      )
      if (selected && targets.some((fav) => fav.id === selected.id)) setSelected(null)
      setCheckedIds(new Set())
      toast.ok(`已取消 ${targets.length} 件收藏`)
    } catch (cause) {
      toast.fail({ title: '批量取消收藏失败', detail: supplyMessage(cause) })
    } finally {
      setBatchBusy(false)
    }
  }

  const exportCsv = async () => {
    try {
      const result = await sharedSupplyApi.favoritesCsv()
      await clip.write(result.text)
      toast.ok(`已复制 ${result.count} 条收藏 CSV`)
    } catch (cause) {
      toast.fail({ title: '复制收藏 CSV 失败', detail: supplyMessage(cause) })
    }
  }

  const updateSearchedPreview = (file: File | null) => {
    if (searchedPreviewRef.current) {
      URL.revokeObjectURL(searchedPreviewRef.current)
      searchedPreviewRef.current = null
    }
    if (!file) {
      setSearchedImage(null)
      return
    }
    const previewUrl =
      typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null
    searchedPreviewRef.current = previewUrl
    setSearchedImage({ name: file.name, previewUrl })
  }

  const imageSearch = async (files: File[]) => {
    const file = files[0]
    if (!file) return
    const request = ++imageRequest.current
    updateSearchedPreview(file)
    setImagePending(true)
    setCheckedIds(new Set())
    try {
      const data = await prepareSearchImage(file)
      if (request !== imageRequest.current) return
      const { items } = await sharedSupplyApi.imageSearch(data)
      if (request !== imageRequest.current) return
      setImageRows(items)
      setImageSearched(true)
    } catch (cause) {
      if (request === imageRequest.current) {
        toast.fail({ title: '以图搜图失败', detail: supplyMessage(cause) })
      }
    } finally {
      if (request === imageRequest.current) setImagePending(false)
    }
  }

  useEffect(
    () => () => {
      imageRequest.current += 1
    },
    [ready],
  )

  if (!ready) {
    return (
      <PluginUnavailableView
        title="共享货源"
        heading={isNativeRaccoon() ? '共享货源插件暂不可用' : '请在桌面应用中使用共享货源'}
        hint="请在插件中心启用并启动共享货源插件。"
        onManage={onManage}
      />
    )
  }

  const selectedFavorite = selected
    ? (favorites.find((item) => item.id === selected.id) ?? null)
    : null
  const currentMerchant = merchants.find((item) => item.uid === merchant)

  return (
    <>
      <PageHeader
        title="共享货源"
        count={
          section === 'favorites'
            ? favorites.length
            : activeProducts.length > 0
              ? activeProducts.length
              : undefined
        }
        actions={
          <Button
            variant="neutral"
            mode="stroke"
            size="xsmall"
            leftIcon={<RefreshIcon className="size-3.5" />}
            onClick={() => {
              setMerchantPage(0)
              setProductPage(0)
              setSearchPage(0)
              setReload((current) => current + 1)
            }}
          >
            刷新
          </Button>
        }
      />
      <PluginPageLayout
        filters={
          <div className="mb-2.5 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentControl
                fit
                size="xsmall"
                semantics="tabs"
                items={tabs.map((tab) =>
                  tab.value === 'favorites'
                    ? { ...tab, count: favorites.length }
                    : tab,
                )}
                value={section}
                onChange={(value) => {
                  setSection(value as Section)
                  setCheckedIds(new Set())
                }}
                aria-label="共享货源分区"
              />
              {section === 'favorites' && (
                <div className="flex items-center gap-2">
                  {(favoritesDurable === false || plugin?.storageDurable === false) && (
                    <span className="text-secondary text-text-soft-400">
                      仅本次运行有效
                    </span>
                  )}
                  <Button
                    variant="neutral"
                    mode="stroke"
                    size="xsmall"
                    disabled={!favoritesAvailable || favorites.length === 0}
                    leftIcon={<DownloadIcon className="size-3.5" />}
                    onClick={() => void exportCsv()}
                  >
                    复制全部收藏 CSV
                  </Button>
                </div>
              )}
            </div>
            {section === 'search' && (
              <PluginFilterRow label="搜索货源" onSubmit={submitSearch}>
                <PluginSearch
                  pageShortcut
                  label="搜索关键词"
                  value={searchDraft}
                  maxLength={100}
                  onChange={(event) => setSearchDraft(event.target.value)}
                />
                <Button
                  type="submit"
                  size="xsmall"
                  leftIcon={<SearchIcon className="size-3.5" />}
                  isLoading={searchPending && searchPage === 0}
                >
                  搜索
                </Button>
              </PluginFilterRow>
            )}
            {section === 'image' && (
              <PluginImageUploadField
                ariaLabel="以图搜图上传"
                inputAriaLabel="选择搜索图片"
                title="拖入商品图片到此处，自动检索相似货源"
                hint="支持 JPEG、PNG、WebP / 单张不超过 5 MB / 边长 100–8000 px"
                buttonLabel="上传图片搜索"
                replaceButtonLabel="更换搜索图片"
                accept="image/jpeg,image/png,image/webp"
                limit={1}
                isLoading={imagePending}
                previewUrl={searchedImage?.previewUrl ?? null}
                selectedImageName={searchedImage?.name ?? null}
                onFiles={(files) => void imageSearch(files)}
                onClear={() => {
                  imageRequest.current += 1
                  setImagePending(false)
                  setImageRows([])
                  setImageSearched(false)
                  updateSearchedPreview(null)
                }}
              />
            )}
          </div>
        }
        notice={
          !imagesAvailable ? (
            <Alert status="warning" variant="lighter" className="mb-2">
              当前插件不支持受控图片传输，商品文字资料仍可浏览和复制。
            </Alert>
          ) : null
        }
        list={
          <>
            <PluginBulkBar
              count={selectedBatch.length}
              onClear={() => setCheckedIds(new Set())}
              onClosedWithFocus={() => focusPluginRow()}
            >
              {(narrow) => (
                <>
                  {favoritesAvailable && section !== 'favorites' && (
                    <PluginBulkAction
                      label="批量收藏"
                      icon={<StarOutlineIcon className="size-3.5" />}
                      narrow={narrow}
                      keepLabel
                      isLoading={batchBusy}
                      disabled={batchBusy}
                      onClick={() => void saveFavoritesBatch(selectedBatch)}
                    />
                  )}
                  <PluginBulkAction
                    label="复制资料"
                    icon={<CopyIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={batchBusy}
                    onClick={() =>
                      void clip
                        .write(selectedBatch.map(supplyProductText).join('\n\n'))
                        .then(() => toast.ok('已复制选中商品资料'))
                    }
                  />
                  <PluginBulkAction
                    label="复制图片链接"
                    icon={<CopyIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={
                      batchBusy ||
                      !selectedBatch.some((item) => item.images.length > 0)
                    }
                    onClick={() =>
                      void clip
                        .write(
                          selectedBatch.flatMap((item) => item.images).join('\n'),
                        )
                        .then(() => toast.ok('已复制图片链接'))
                    }
                  />
                  {favoritesAvailable && selectedFavoritesBatch.length > 0 && (
                    <PluginBulkAction
                      label="取消收藏"
                      icon={<DeleteIcon className="size-3.5" />}
                      narrow={narrow}
                      danger
                      keepLabel
                      isLoading={batchBusy}
                      disabled={batchBusy}
                      onClick={() => void removeFavoritesBatch(selectedFavoritesBatch)}
                    />
                  )}
                </>
              )}
            </PluginBulkBar>

            {section === 'browse' && (
              <div className="tile grid min-h-0 flex-1 grid-cols-[minmax(176px,224px)_minmax(0,1fr)] p-3">
                <section
                  aria-label="商户列表"
                  className="flex min-h-0 min-w-0 flex-col gap-2 border-r border-stroke-soft-200 pr-3"
                >
                  <Select
                    className="[&>[role=combobox]]:border [&>[role=combobox]]:border-stroke-soft-200 [&>[role=combobox]:not([aria-disabled=true])]:hover:border-stroke-sub-300"
                    size="xsmall"
                    label="商品分类"
                    value={category}
                    options={categories.map((item) => ({
                      value: item.id,
                      label: item.name,
                    }))}
                    onChange={(value) => {
                      if (value === category) return
                      setCategory(value)
                      setMerchantPage(0)
                      setProductPage(0)
                      setMerchant('')
                      setMerchants([])
                      setProducts([])
                      setCheckedIds(new Set())
                      setLookupPending(false)
                      setMerchantMore(false)
                      setProductMore(false)
                    }}
                  />
                  <h2 className="m-0 text-panel-title text-text-strong-950">
                    商户{' '}
                    <span className="text-secondary text-text-soft-400 tabular-nums">
                      {merchants.length}
                    </span>
                  </h2>
                  <div className="min-h-0 flex-1 overflow-y-auto p-1.5 -m-1.5">
                    {loading && merchants.length === 0 ? (
                      <p role="status" className="m-0 text-secondary text-text-sub-600">
                        正在读取商户…
                      </p>
                    ) : merchants.length === 0 ? (
                      <p className="m-0 text-secondary text-text-sub-600">暂无商户</p>
                    ) : (
                      <>
                        {merchants.map((item) => (
                          <Button
                            key={item.uid}
                            mode="ghost"
                            variant="neutral"
                            contentAlign="start"
                            aria-pressed={merchant === item.uid}
                            className="mb-1 h-[44px]! w-full aria-pressed:bg-bg-active"
                            onClick={() => {
                              if (merchant === item.uid) return
                              setMerchant(item.uid)
                              setProductPage(0)
                              setProducts([])
                              setCheckedIds(new Set())
                              setLookupPending(true)
                              setProductMore(false)
                            }}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="grid size-[28px] shrink-0 place-items-center overflow-hidden rounded-control bg-bg-weak-50">
                                {imagesAvailable && item.iconUrl ? (
                                  <ProductImage
                                    url={item.iconUrl}
                                    session={imageSession}
                                    alt=""
                                    compact
                                  />
                                ) : (
                                  <BuildingIcon className="size-3.5 text-text-soft-400" />
                                )}
                              </span>
                              <span className="flex min-w-0 flex-col text-left">
                                <span className="truncate">
                                  {supplyMerchantTitle(item)}
                                </span>
                                {supplyMerchantLocation(item) && (
                                  <span className="truncate text-help text-text-soft-400">
                                    {supplyMerchantLocation(item)}
                                  </span>
                                )}
                              </span>
                            </span>
                          </Button>
                        ))}
                        <LoadMoreSentinel
                          hasMore={merchantMore && merchantPage < 1000}
                          loading={loading}
                          disabled={loading}
                          onLoadMore={() => setMerchantPage((value) => value + 1)}
                        />
                      </>
                    )}
                  </div>
                </section>
                <section
                  aria-label="商户货源"
                  className="flex min-h-0 min-w-0 flex-col gap-2 pl-3"
                >
                  <h2 className="m-0 shrink-0 truncate text-panel-title text-text-strong-950">
                    {currentMerchant ? supplyMerchantTitle(currentMerchant) : '商品'}
                  </h2>
                  <div
                    className="min-h-0 flex-1 overflow-y-auto p-1.5 -m-1.5"
                    style={bottomInset ? { paddingBottom: bottomInset } : undefined}
                  >
                    {(loading && merchants.length === 0) ||
                    (lookupPending && products.length === 0) ? (
                      <LoadingCards height={220} minWidth={180} />
                    ) : merchant === '' ? (
                      <EmptyState title="请选择商户" />
                    ) : (
                      <>
                        <ProductGrid
                          products={products}
                          session={imageSession}
                          imagesAvailable={imagesAvailable}
                          favorites={favoriteIds}
                          favoritesAvailable={favoritesAvailable}
                          selectedIds={checkedIds}
                          currentId={selected?.id}
                          onToggleSelect={toggleChecked}
                          onOpen={setSelected}
                          onFavorite={(product) => void saveFavorite(product)}
                        />
                        <LoadMoreSentinel
                          hasMore={productMore && productPage < 1000}
                          loading={lookupPending}
                          disabled={lookupPending}
                          onLoadMore={() => setProductPage((value) => value + 1)}
                        />
                      </>
                    )}
                  </div>
                </section>
              </div>
            )}

            {section === 'search' && (
              <div
                className="min-h-0 flex-1 overflow-y-auto"
                style={bottomInset ? { paddingBottom: bottomInset } : undefined}
              >
                {query === '' ? (
                  <div className="list-tile flex h-full items-center justify-center">
                    <EmptyState title="输入关键词开始搜索" />
                  </div>
                ) : searchPending && searchRows.length === 0 ? (
                  <LoadingCards height={220} minWidth={180} />
                ) : (
                  <>
                    <ProductGrid
                      products={searchRows}
                      session={imageSession}
                      imagesAvailable={imagesAvailable}
                      favorites={favoriteIds}
                      favoritesAvailable={favoritesAvailable}
                      selectedIds={checkedIds}
                      currentId={selected?.id}
                      onToggleSelect={toggleChecked}
                      onOpen={setSelected}
                      onFavorite={(product) => void saveFavorite(product)}
                    />
                    <LoadMoreSentinel
                      hasMore={searchMore && searchPage < 1000}
                      loading={searchPending}
                      disabled={searchPending}
                      onLoadMore={() => setSearchPage((value) => value + 1)}
                    />
                  </>
                )}
              </div>
            )}

            {section === 'image' && (
              <div
                className="min-h-0 flex-1 overflow-y-auto"
                style={bottomInset ? { paddingBottom: bottomInset } : undefined}
              >
                {imagePending ? (
                  <LoadingCards height={220} minWidth={180} />
                ) : imageRows.length === 0 ? (
                  <div className="list-tile flex h-full items-center justify-center">
                    <EmptyState
                      title={imageSearched ? '没有匹配商品' : '选择图片查看相似商品'}
                    />
                  </div>
                ) : (
                  <ProductGrid
                    products={imageRows}
                    session={imageSession}
                    imagesAvailable={imagesAvailable}
                    favorites={favoriteIds}
                    favoritesAvailable={favoritesAvailable}
                    selectedIds={checkedIds}
                    currentId={selected?.id}
                    onToggleSelect={toggleChecked}
                    onOpen={setSelected}
                    onFavorite={(product) => void saveFavorite(product)}
                  />
                )}
              </div>
            )}

            {section === 'favorites' && (
              <div
                className="min-h-0 flex-1 overflow-y-auto"
                style={bottomInset ? { paddingBottom: bottomInset } : undefined}
              >
                {favoritesAvailable ? (
                  favorites.length === 0 ? (
                    <div className="list-tile flex h-full items-center justify-center">
                      <EmptyState title="暂无收藏商品" />
                    </div>
                  ) : (
                    <ProductGrid
                      products={favorites}
                      session={imageSession}
                      imagesAvailable={imagesAvailable}
                      favorites={favoriteIds}
                      favoritesAvailable={favoritesAvailable}
                      selectedIds={checkedIds}
                      currentId={selected?.id}
                      onToggleSelect={toggleChecked}
                      onOpen={setSelected}
                      onFavorite={(product) => void saveFavorite(product)}
                    />
                  )
                ) : (
                  <div className="list-tile flex h-full items-center justify-center">
                    <EmptyState title="当前插件未提供收藏方法" />
                  </div>
                )}
              </div>
            )}
          </>
        }
        peek={
          <ProductDetail
            product={selected}
            favorite={selectedFavorite}
            session={imageSession}
            imagesAvailable={imagesAvailable}
            favoritesAvailable={favoritesAvailable}
            onClose={() => {
              const prev = selected?.id
              setSelected(null)
              focusPluginRow(prev)
            }}
            onFavorite={(product) => void saveFavorite(product)}
            onRemove={(favorite) => void removeFavorite(favorite)}
          />
        }
      />
    </>
  )
}
