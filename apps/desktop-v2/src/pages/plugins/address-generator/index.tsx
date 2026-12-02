import { useEffect, useState } from 'react'
import {
  Alert,
  AlertModal,
  Button,
  DataList,
  EmptyState,
  SegmentControl,
  Select,
  Tooltip,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { PageBody, PageHeader } from '../../../widgets/PageHeader'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import {
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  RefreshIcon,
  SyncIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { PluginRowAction } from '../PluginRowAction'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import {
  addressApi,
  googleMapsKey,
} from '../../../raccoon/plugins/address-generator/client'
import {
  supportsAddressFeature,
  supportsAddressPage,
} from '../../../raccoon/plugins/address-generator/page-contract'
import {
  ADDRESS_PLUGIN_ID,
  addressKey,
  addressText,
  type Catalog,
  type Profile,
  type SavedProfile,
} from '../../../raccoon/plugins/address-generator/model'
import type { PickState } from '../../../raccoon/plugins/address-generator/picker-session'
import { usePluginTask } from '../usePluginTask'
import { AddressDetails } from './AddressDetails'
import { AddressPeek } from './AddressPeek'
import { LinkAccountDialog } from './LinkAccountDialog'
import { MapCanvas } from './MapCanvas'
import { LabelExtractor } from './LabelExtractor'
import { HelperTools } from './HelperTools'
import { supportsLabelExtraction } from '../../../raccoon/plugins/address-generator/labels'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'

export function AddressGeneratorPage({ onManage }: { onManage: () => void }) {
  const t = useT()
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === ADDRESS_PLUGIN_ID),
  )
  const accounts = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.vinted-accounts'),
  )
  const compatible = isNativeRaccoon() && supportsAddressPage(plugin)
  const canReadConfig = supportsAddressFeature(plugin, 'config')
  const canSave = supportsAddressFeature(plugin, 'saved')
  const canLink =
    canSave &&
    !!accounts &&
    accounts.enabled &&
    accounts.state === 'running' &&
    accounts.capabilities.includes('account.pool') &&
    accounts.granted.includes('account.pool') &&
    ['vinted.accounts.address.targets', 'vinted.accounts.address.set'].every((method) =>
      accounts.methods.includes(method),
    )
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [pluginMapsKey, setPluginMapsKey] = useState<string | null>(null)
  const [durable, setDurable] = useState(true)
  const [cityId, setCityId] = useState('')
  const [tab, setTab] = useState('map')
  const [picked, setPicked] = useState<PickState | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadEpoch, setLoadEpoch] = useState(0)
  const [listEpoch, setListEpoch] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [linking, setLinking] = useState<Profile | null>(null)
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<SavedProfile[]>([])
  const [saved, setSaved] = useState<{
    items: SavedProfile[]
    total: number
    storageDurable: boolean
  } | null>(null)
  const [listStatus, setListStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [exportPath, setExportPath] = useState<string | null>(null)
  const task = usePluginTask()

  useEffect(() => {
    if (!compatible) return
    let alive = true
    setLoading(true)
    setError(null)
    const configPromise = canReadConfig
      ? addressApi.config().catch(() => null)
      : Promise.resolve(null)
    void Promise.all([addressApi.catalog(), configPromise])
      .then(
        ([nextCatalog, nextConfig]) => {
          if (!alive) return
          setCatalog(nextCatalog)
          if (nextConfig) {
            setPluginMapsKey(nextConfig.apiKey)
            setDurable(nextConfig.storageDurable)
          }
          setCityId((current) =>
            nextCatalog.cities.some((city) => city.id === current)
              ? current
              : nextCatalog.cities[0]!.id,
          )
        },
        (cause) => {
          if (alive)
            setError(cause instanceof Error ? cause.message : '地址插件初始化失败')
        },
      )
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [compatible, canReadConfig, loadEpoch])

  useEffect(() => {
    if (!compatible || !canSave || tab !== 'saved') return
    let alive = true
    setListStatus('loading')
    setError(null)
    setSelected(new Set())
    void addressApi.listAll(query).then(
      (result) => {
        if (!alive) return
        setSaved(result)
        setListStatus('ready')
      },
      (cause) => {
        if (alive) {
          setError(cause instanceof Error ? cause.message : '保存列表读取失败')
          setListStatus('error')
        }
      },
    )
    return () => {
      alive = false
    }
  }, [compatible, canSave, tab, query, listEpoch])

  async function run(action: (active: () => boolean) => Promise<void>) {
    if (!compatible || !task.acquire()) return
    const token = task.begin()
    const active = () => task.current(token)
    setBusy(true)
    setError(null)
    try {
      await action(active)
    } catch (cause) {
      if (active()) setError(cause instanceof Error ? cause.message : '地址操作失败')
    } finally {
      task.release()
      if (active()) setBusy(false)
    }
  }

  function remember(item: SavedProfile, nextDurable: boolean) {
    setPicked((current) =>
      current?.profile && addressKey(current.profile) === addressKey(item)
        ? { status: 'ready', profile: item, error: null }
        : current,
    )
    setDurable(nextDurable)
    setListEpoch((value) => value + 1)
  }

  function copy(profile: Profile) {
    void run(async (active) => {
      await clip.write(addressText(profile))
      if (active()) toast.ok('地址已复制')
    })
  }

  const effectiveMapsKey = pluginMapsKey ?? googleMapsKey
  const city = catalog?.cities.find((item) => item.id === cityId)
  const profile = picked?.profile ?? null
  const savedRows = saved?.items ?? []
  const selectedItems = savedRows.filter((item) => selected.has(item.id))
  const activeSaved = savedRows.find((item) => item.id === openedId) ?? null
  const bottomInset = useListEndRoom(selectedItems.length > 0)
  const overCsvCap = selectedItems.length > 50

  const columns: DataListColumn<SavedProfile>[] = [
    {
      id: 'address',
      header: '地址',
      width: 'minmax(0,2fr)',
      cell: (item) => (
        <div className="min-w-0">
          <div className="truncate text-ui font-medium text-text-strong-950">
            {item.houseNumber} {item.street}
          </div>
          <div className="truncate text-help text-text-soft-400">
            {item.postalCode} / {item.city}
            {item.state ? `, ${item.state}` : ''} / {item.countryCode}
          </div>
        </div>
      ),
    },
    {
      id: 'identity',
      header: '资料',
      width: 'minmax(0,1fr)',
      cell: (item) => (
        <div className="min-w-0">
          <div className="truncate text-secondary text-text-strong-950">
            {item.firstName} {item.lastName}
          </div>
          <div className="truncate text-help text-text-soft-400">{item.username}</div>
        </div>
      ),
    },
    {
      id: 'precision',
      header: '精度',
      width: 'minmax(0,0.6fr)',
      cell: (item) => (
        <span className="text-secondary text-text-sub-600">
          {item.approximate ? '近似位置' : '建筑物'}
        </span>
      ),
    },
  ]

  function rowMenu(item: SavedProfile): MenuItem[] {
    return [
      {
        label: '复制完整地址',
        icon: <CopyIcon className="size-3.5" />,
        disabled: busy,
        onSelect: () => copy(item),
      },
      ...(canLink
        ? [
            {
              label: '关联 Vinted 账号',
              icon: <SyncIcon className="size-3.5" />,
              disabled: busy,
              onSelect: () => setLinking(item),
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '移除地址',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: busy,
        onSelect: () => setRemoving([item]),
      },
    ]
  }

  if (!compatible) {
    return (
      <PluginUnavailableView
        title="VInted helper"
        heading={
          isNativeRaccoon()
            ? 'VInted helper 尚不可用'
            : '请在桌面应用中使用 VInted helper'
        }
        hint="请安装、启用并授权 VInted helper；普通网页预览不调用插件或保存业务数据。"
        onManage={onManage}
      />
    )
  }

  return (
    <>
      <PageHeader
        title="VInted helper"
        count={tab === 'saved' && saved ? saved.total : undefined}
      />
      <PageBody scroll={false} className="relative">
        <HelperTools
          labels={
            supportsLabelExtraction(plugin) ? (
              <LabelExtractor
                key={JSON.stringify([
                  plugin?.installation,
                  plugin?.runtimeGeneration,
                  plugin?.version,
                ])}
              />
            ) : (
              <EmptyState
                title="面单提取接口尚不可用"
                hint="请更新并重新启动 VInted helper"
                action={{ label: '管理插件', onClick: onManage }}
              />
            )
          }
          address={
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
                <SegmentControl
                  semantics="tabs"
                  fit
                  size="xsmall"
                  aria-label="地址工具"
                  value={tab}
                  onChange={(value) => {
                    if (!busy) setTab(value)
                  }}
                  items={[
                    { value: 'map', label: '地图选点' },
                    {
                      value: 'saved',
                      label: '已保存地址',
                      ...(saved ? { count: saved.total } : {}),
                    },
                  ]}
                />
              </div>
              {error && (
                <Alert status="error" variant="lighter" onClose={() => setError(null)}>
                  {error}
                </Alert>
              )}
              {(!durable ||
                plugin?.storageDurable === false ||
                (tab === 'saved' && saved?.storageDurable === false)) && (
                <Alert status="warning" variant="lighter">
                  插件正在使用内存存储，地址在退出后会丢失
                </Alert>
              )}
              {loading ? (
                <LoadingRows card />
              ) : !catalog ? (
                <EmptyState
                  title="地址插件读取失败"
                  action={{
                    label: '重新读取',
                    onClick: () => setLoadEpoch((value) => value + 1),
                  }}
                />
              ) : tab === 'map' ? (
                <>
                  <PluginFilterRow label="地图定位条件">
                    <Select
                      className="w-[128px]!"
                      size="xsmall"
                      label="国家"
                      value={city?.country}
                      disabled={busy}
                      onChange={(country) => {
                        const first = catalog.cities.find(
                          (entry) => entry.country === country,
                        )
                        if (first) {
                          setCityId(first.id)
                          setPicked(null)
                        }
                      }}
                      options={catalog.countries.map((country) => ({
                        value: country.code,
                        label: country.label,
                      }))}
                    />
                    <Select
                      className="min-w-[176px] flex-1"
                      size="xsmall"
                      label="地图定位城市"
                      isSearchable
                      value={cityId}
                      disabled={busy}
                      onChange={(id) => {
                        setCityId(id)
                        setPicked(null)
                      }}
                      options={catalog.cities
                        .filter((item) => item.country === city?.country)
                        .map((entry) => ({ value: entry.id, label: entry.name }))}
                    />
                  </PluginFilterRow>
                  {!effectiveMapsKey ? (
                    <EmptyState
                      title="当前应用尚未配置地图服务"
                      hint="请更新至最新版 VInted helper 或使用已注入地图密钥的发行包。已保存地址仍可查看、复制和导出。"
                    />
                  ) : (
                    city && (
                      <div className="flex min-h-0 flex-1 flex-col gap-panel overflow-auto lg:flex-row">
                        <MapCanvas
                          apiKey={effectiveMapsKey}
                          city={city}
                          busy={busy}
                          prepare={addressApi.profile}
                          onPick={setPicked}
                        />
                        <aside
                          className="flex min-h-0 shrink-0 flex-col gap-4 rounded-panel bg-bg-raised p-4 shadow-(--shadow-xs) lg:w-[340px]"
                          aria-label="选点资料"
                        >
                          <div className="flex shrink-0 items-center justify-between gap-3">
                            <h2 className="m-0 text-panel-title text-text-strong-950">
                              选点资料
                            </h2>
                            <span className="text-help text-text-soft-400">
                              {profile && 'savedAt' in profile
                                ? '已保存'
                                : profile
                                  ? '尚未保存'
                                  : ''}
                            </span>
                          </div>
                          {picked?.status === 'loading' ? (
                            <p
                              className="m-0 text-secondary text-text-sub-600"
                              role="status"
                            >
                              正在解析地址并生成资料…
                            </p>
                          ) : picked?.error ? (
                            <Alert status="warning" variant="lighter">
                              {picked.error}
                            </Alert>
                          ) : profile ? (
                            <>
                              <div className="min-h-0 flex-1 overflow-y-auto">
                                <AddressDetails profile={profile} />
                              </div>
                              <div className="flex shrink-0 flex-col gap-3">
                                <div className="flex flex-wrap gap-2">
                                  <Button
                                    size="xsmall"
                                    disabled={busy || !canSave || 'savedAt' in profile}
                                    onClick={() =>
                                      void run(async (active) => {
                                        const result = await addressApi.save(profile)
                                        if (active()) {
                                          remember(result.item, result.storageDurable)
                                          toast.ok(
                                            result.created
                                              ? '地址已保存'
                                              : '该地址已保存，沿用原资料',
                                          )
                                        }
                                      })
                                    }
                                  >
                                    保存地址
                                  </Button>
                                  <Button
                                    size="xsmall"
                                    mode="stroke"
                                    variant="neutral"
                                    disabled={busy}
                                    onClick={() => copy(profile)}
                                  >
                                    复制地址
                                  </Button>
                                  <Button
                                    size="xsmall"
                                    mode="ghost"
                                    variant="neutral"
                                    disabled={busy || !canLink}
                                    onClick={() => setLinking(profile)}
                                  >
                                    关联账号
                                  </Button>
                                </div>
                                {!canSave && (
                                  <p className="m-0 text-help text-text-soft-400">
                                    更新插件后可保存地址
                                  </p>
                                )}
                                {!canLink && (
                                  <p className="m-0 text-help text-text-soft-400">
                                    启用并授权支持地址关联的 Vinted 账号池后可关联账号
                                  </p>
                                )}
                              </div>
                            </>
                          ) : (
                            <p className="m-0 text-secondary leading-relaxed text-text-soft-400">
                              放大地图后点击建筑物。解析到当前国家的门牌、街道、城市和邮编后，资料会显示在这里。
                            </p>
                          )}
                        </aside>
                      </div>
                    )
                  )}
                </>
              ) : !canSave ? (
                <EmptyState
                  title="当前插件不支持保存列表"
                  hint="更新地址插件后可查看与管理已保存地址"
                  action={{ label: '管理插件', onClick: onManage }}
                />
              ) : (
                <>
                  <PluginFilterRow label="已保存地址筛选">
                    <PluginSearch
                      pageShortcut
                      label="搜索地址"
                      aria-label="搜索已保存地址"
                      placeholder="搜索姓名、街道或城市"
                      value={query}
                      disabled={busy}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    <Button
                      size="xsmall"
                      mode="stroke"
                      variant="neutral"
                      leftIcon={<RefreshIcon className="size-3.5" />}
                      disabled={busy}
                      onClick={() => setListEpoch((value) => value + 1)}
                    >
                      刷新
                    </Button>
                  </PluginFilterRow>
                  {exportPath && (
                    <Alert
                      status="information"
                      variant="lighter"
                      onClose={() => setExportPath(null)}
                    >
                      CSV 已写入插件私有目录：
                      <span className="break-all">{exportPath}</span>
                    </Alert>
                  )}
                  <div className="relative flex min-h-0 flex-1 gap-panel">
                    <ListColumn>
                      <PluginBulkBar
                        count={selectedItems.length}
                        onClear={() => setSelected(new Set())}
                        onClosedWithFocus={() => focusPluginRow()}
                      >
                        {(narrow) => (
                          <>
                            <Tooltip
                              content={
                                overCsvCap ? '单次最多导出 50 条 CSV' : undefined
                              }
                            >
                              <span className="inline-flex">
                                <PluginBulkAction
                                  label="复制 CSV"
                                  icon={<CopyIcon className="size-3.5" />}
                                  narrow={narrow}
                                  keepLabel
                                  disabled={
                                    busy ||
                                    overCsvCap ||
                                    listStatus !== 'ready' ||
                                    !supportsAddressFeature(plugin, 'csv')
                                  }
                                  onClick={() =>
                                    void run(async (active) => {
                                      const csv = await addressApi.csv(selectedItems)
                                      if (!active()) return
                                      await clip.write(csv)
                                      if (active()) toast.ok('CSV 已复制')
                                    })
                                  }
                                />
                              </span>
                            </Tooltip>
                            <PluginBulkAction
                              label="写入 CSV 文件"
                              icon={<DownloadIcon className="size-3.5" />}
                              narrow={narrow}
                              disabled={
                                busy ||
                                overCsvCap ||
                                listStatus !== 'ready' ||
                                !supportsAddressFeature(plugin, 'export') ||
                                !saved?.storageDurable
                              }
                              onClick={() =>
                                void run(async (active) => {
                                  const path = await addressApi.export(selectedItems)
                                  if (active()) setExportPath(path)
                                })
                              }
                            />
                            <PluginBulkAction
                              label="移除"
                              icon={<DeleteIcon className="size-3.5" />}
                              narrow={narrow}
                              danger
                              keepLabel
                              disabled={busy || selectedItems.length === 0}
                              onClick={() => setRemoving(selectedItems)}
                            />
                          </>
                        )}
                      </PluginBulkBar>
                      <DataList<SavedProfile>
                        aria-label="已保存地址"
                        items={savedRows}
                        columns={columns}
                        getId={(item) => item.id}
                        getName={(item) => `${item.houseNumber} ${item.street}`}
                        selected={selected}
                        currentId={activeSaved?.id}
                        bottomInset={bottomInset}
                        openOnClick
                        onSelectedChange={(next) => {
                          if (!busy) setSelected(next)
                        }}
                        status={listStatus}
                        loading={<LoadingRows rowHeight={56} inGrid />}
                        rowHeight={56}
                        labels={{
                          selectAll: '选择全部地址',
                          select: (name) => `选择 ${name}`,
                          more: '更多地址操作',
                          actions: '操作',
                          selectedCount: (n) =>
                            t('bulkActionsBar.selectedCount', { n }),
                          selectionCleared: '已取消选择',
                        }}
                        empty={
                          <EmptyState
                            title="没有已保存地址"
                            hint="在地图上选取地址后，点击保存地址"
                          />
                        }
                        error={
                          <EmptyState
                            title="地址列表读取失败"
                            action={{
                              label: '重试',
                              onClick: () => setListEpoch((value) => value + 1),
                            }}
                          />
                        }
                        onOpen={(item) => {
                          if (!busy) setOpenedId(item.id)
                        }}
                        onDelete={(ids) => {
                          if (busy) return
                          const targets = savedRows.filter((item) =>
                            ids.includes(item.id),
                          )
                          if (targets.length > 0) setRemoving(targets)
                        }}
                        rowActions={(item) => (
                          <div className="flex items-center gap-1">
                            <PluginRowAction
                              label="复制地址"
                              icon={<CopyIcon className="size-3.5" />}
                              disabled={busy}
                              onClick={() => copy(item)}
                            />
                            <PluginRowAction
                              label="关联 Vinted 账号"
                              icon={<SyncIcon className="size-3.5" />}
                              disabled={busy || !canLink}
                              onClick={() => setLinking(item)}
                            />
                          </div>
                        )}
                        menuItems={rowMenu}
                      />
                    </ListColumn>
                    <AddressPeek
                      profile={activeSaved}
                      busy={busy}
                      canLink={canLink}
                      onClose={() => {
                        const prev = activeSaved?.id
                        setOpenedId(null)
                        focusPluginRow(prev)
                      }}
                      onCopy={copy}
                      onLink={setLinking}
                      onRemove={(item) => setRemoving([item])}
                    />
                  </div>
                </>
              )}
            </div>
          }
        />
      </PageBody>

      {linking && canLink && (
        <LinkAccountDialog
          profile={linking}
          onSaved={remember}
          onClose={() => setLinking(null)}
        />
      )}

      <AlertModal
        open={removing.length > 0}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoving([])
        }}
        status="warning"
        title={
          removing.length === 1
            ? '移除已保存地址'
            : `移除 ${removing.length} 条已保存地址`
        }
        description="仅从地址列表移除；账号池中已经关联的地址快照会保留"
        confirmLabel="移除"
        isLoading={busy}
        onCancel={() => {
          if (!busy) setRemoving([])
        }}
        onConfirm={() => {
          const targets = removing.slice()
          if (!targets.length) return
          void run(async (active) => {
            let removedCount = 0
            for (const target of targets) {
              const result = await addressApi.remove(target.id)
              if (result.removed) removedCount += 1
            }
            if (active()) {
              if (openedId && targets.some((item) => item.id === openedId)) {
                setOpenedId(null)
              }
              setRemoving([])
              setSelected(new Set())
              setListEpoch((value) => value + 1)
              toast.ok(
                targets.length === 1
                  ? removedCount > 0
                    ? '地址已移除'
                    : '该地址已不在保存列表'
                  : `已移除 ${removedCount} 条地址`,
              )
            }
          })
        }}
      />
    </>
  )
}
