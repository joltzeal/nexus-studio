import { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  DialogModal,
  EmptyState,
  IconButton,
  Input,
  NavItem,
  Select,
} from '@proxyshard/shardx-ui-kit'
import {
  createEntityRefRecord,
  entityPointerKey,
  type EntityPickerGroup,
  type EntityRefRecord,
  type EntitySummary,
} from '@nexus/plugin-contracts/entity-ref'
import type { EntityRefTargetFilter } from '@nexus/plugin-contracts/account-pool'
import { NavExtensionsIcon, RefreshIcon, SearchIcon } from '../../../shared/icons'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import {
  discoverEntitySources,
  entityProvidersGateKey,
  queryEntityPickerItems,
  type DiscoveredEntitySource,
} from '../../../raccoon/plugins/entity-ref/client'
import { badgeColorForTone } from '../../../raccoon/plugins/entity-ref/tone'

function sourceKey(source: DiscoveredEntitySource): string {
  return `${source.pluginId}::${source.descriptor.entityType}`
}

export function EntityPickerModal({
  open,
  title,
  cardinality = 'one',
  filter,
  initialSelection = [],
  occupancyByPointerKey,
  onConfirm,
  onClose,
}: {
  open: boolean
  title: string
  cardinality?: 'one' | 'many'
  filter?: EntityRefTargetFilter | null
  initialSelection?: readonly EntityRefRecord[]
  occupancyByPointerKey?: Readonly<Record<string, number>>
  onConfirm: (selected: EntityRefRecord[]) => void
  onClose: () => void
}) {
  const plugins = usePluginCatalog((state) => state.plugins)
  const gateKey = useMemo(() => entityProvidersGateKey(plugins), [plugins])

  const [sources, setSources] = useState<DiscoveredEntitySource[]>([])
  const [activeSourceKey, setActiveSourceKey] = useState<string | null>(null)
  const [groupId, setGroupId] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [facetFilters, setFacetFilters] = useState<Record<string, string>>({})
  const [groups, setGroups] = useState<EntityPickerGroup[]>([])
  const [items, setItems] = useState<EntitySummary[]>([])
  const [total, setTotal] = useState(0)
  const [loadingSources, setLoadingSources] = useState(false)
  const [loadingItems, setLoadingItems] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const [selectedMap, setSelectedMap] = useState<Map<string, EntityRefRecord>>(() => {
    const map = new Map<string, EntityRefRecord>()
    for (const ref of initialSelection) {
      map.set(entityPointerKey(ref.pointer), ref)
    }
    return map
  })

  useEffect(() => {
    if (!open) return
    const map = new Map<string, EntityRefRecord>()
    for (const ref of initialSelection) {
      map.set(entityPointerKey(ref.pointer), ref)
    }
    setSelectedMap(map)
  }, [open, initialSelection])

  useEffect(() => {
    if (!open) return
    let active = true
    setLoadingSources(true)
    setError(null)
    void discoverEntitySources(plugins, filter)
      .then((found) => {
        if (!active) return
        setSources(found)
        setActiveSourceKey((current) => {
          if (current && found.some((s) => sourceKey(s) === current)) return current
          return found[0] ? sourceKey(found[0]) : null
        })
      })
      .catch((cause) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : '无法读取可用插件实体目录')
        }
      })
      .finally(() => {
        if (active) setLoadingSources(false)
      })
    return () => {
      active = false
    }
  }, [open, gateKey, filter, reloadTick, plugins])

  const activeSource = useMemo(
    () => sources.find((s) => sourceKey(s) === activeSourceKey) ?? null,
    [sources, activeSourceKey],
  )

  useEffect(() => {
    if (!open || !activeSource) {
      setGroups([])
      setItems([])
      setTotal(0)
      return
    }
    let active = true
    setLoadingItems(true)
    setError(null)
    const activeFilters = Object.fromEntries(
      Object.entries(facetFilters).filter(([, v]) => v !== ''),
    )
    void queryEntityPickerItems(activeSource, {
      groupId,
      keyword,
      filters: activeFilters,
      offset: 0,
      limit: 150,
    })
      .then((res) => {
        if (!active) return
        setGroups(res.groups)
        setItems(res.items)
        setTotal(res.total)
      })
      .catch((cause) => {
        if (active) {
          setItems([])
          setError(cause instanceof Error ? cause.message : '读取可选实体列表失败')
        }
      })
      .finally(() => {
        if (active) setLoadingItems(false)
      })
    return () => {
      active = false
    }
  }, [open, activeSource, groupId, keyword, facetFilters, reloadTick])

  const toggleItem = (summary: EntitySummary) => {
    const key = entityPointerKey(summary.pointer)
    const record = createEntityRefRecord(summary, new Date().toISOString())
    setSelectedMap((current) => {
      if (cardinality === 'one') {
        if (current.has(key)) return new Map()
        return new Map([[key, record]])
      }
      const next = new Map(current)
      if (next.has(key)) next.delete(key)
      else if (next.size < 20) next.set(key, record)
      return next
    })
  }

  return (
    <DialogModal
      open={open}
      size="lg"
      title={title}
      confirmLabel={`确认选择 (${selectedMap.size})`}
      cancelLabel="取消"
      isDisabled={loadingSources}
      bodyClassName="flex flex-col gap-3 py-inset"
      footerNote={
        cardinality === 'many' ? '支持跨分组多选（最多 20 项）' : '单击条目选择或取消'
      }
      onCancel={onClose}
      onClose={onClose}
      onConfirm={() => onConfirm([...selectedMap.values()])}
    >
      {error && (
        <Alert status="error" variant="lighter" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {sources.length === 0 && !loadingSources ? (
        <div className="list-tile flex min-h-[240px] items-center justify-center p-4">
          <EmptyState
            icon={<NavExtensionsIcon />}
            title="暂无可用的实体提供方插件"
            hint="请先安装并启动提供对应实体协议的插件（例如代理池、账号池等）。"
          />
        </div>
      ) : (
        <div className="flex min-h-[340px] max-h-[420px] overflow-hidden rounded-tile bg-bg-weak-50 p-1">
          <div className="flex w-[184px] shrink-0 flex-col gap-1 overflow-y-auto p-1.5">
            {sources.map((src) => {
              const sKey = sourceKey(src)
              const isActiveSource = sKey === activeSourceKey
              return (
                <div key={sKey} className="flex flex-col gap-0.5">
                  <div className="px-2 py-1 text-section-label text-text-soft-400">
                    {src.pluginName} / {src.descriptor.label}
                  </div>
                  <NavItem
                    icon={<NavExtensionsIcon className="size-3.5" />}
                    active={isActiveSource && groupId === null}
                    label="全部"
                    onClick={() => {
                      setActiveSourceKey(sKey)
                      setGroupId(null)
                      setFacetFilters({})
                    }}
                  />
                  {isActiveSource &&
                    groups.map((grp) => (
                      <NavItem
                        key={grp.id}
                        icon={<NavExtensionsIcon className="size-3.5" />}
                        active={groupId === grp.id}
                        label={`${grp.label} (${grp.count})`}
                        onClick={() => setGroupId(grp.id)}
                      />
                    ))}
                </div>
              )
            })}
          </div>

          <div className="flex min-w-0 flex-1 flex-col rounded-control bg-bg-white-0">
            <div className="flex flex-wrap items-center gap-2 p-2.5">
              <div className="min-w-[160px] flex-1">
                <Input
                  inputSize="xsmall"
                  leftIcon={<SearchIcon className="size-3.5" />}
                  placeholder="搜索名称、标识或属性..."
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                />
              </div>
              {activeSource?.descriptor.facets.map((facet) => (
                <div key={facet.key} className="w-[128px]">
                  <Select
                    size="xsmall"
                    aria-label={facet.label}
                    placeholder={facet.label}
                    value={facetFilters[facet.key] ?? ''}
                    options={[
                      { value: '', label: `${facet.label}: 全部` },
                      ...facet.options,
                    ]}
                    onChange={(val) =>
                      setFacetFilters((prev) => ({ ...prev, [facet.key]: val }))
                    }
                  />
                </div>
              ))}
              <IconButton
                size="xsmall"
                mode="stroke"
                label="刷新列表"
                icon={<RefreshIcon className="size-3.5" />}
                disabled={loadingItems}
                onClick={() => setReloadTick((n) => n + 1)}
              />
            </div>

            <div className="row-line flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-1.5">
              {items.length === 0 ? (
                <div className="flex flex-1 items-center justify-center p-4 text-secondary text-text-soft-400">
                  {loadingItems ? '正在读取实体列表...' : '没有匹配的记录'}
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {items.map((item) => {
                    const pKey = entityPointerKey(item.pointer)
                    const checked = selectedMap.has(pKey)
                    const occupancy = occupancyByPointerKey?.[pKey] ?? 0
                    return (
                      <div
                        key={pKey}
                        role="option"
                        tabIndex={0}
                        aria-selected={checked}
                        onClick={() => toggleItem(item)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            toggleItem(item)
                          }
                        }}
                        className={`focus-ring flex cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 py-1.5 transition-hover hover:bg-bg-hover ${
                          checked ? 'bg-bg-active' : ''
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Checkbox
                            checked={checked}
                            aria-label={`选择 ${item.title}`}
                            onChange={() => toggleItem(item)}
                          />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.group && (
                                <Badge
                                  size="small"
                                  color={badgeColorForTone(item.group.tone)}
                                >
                                  {item.group.label}
                                </Badge>
                              )}
                              <span className="truncate text-secondary font-medium text-text-strong-950">
                                {item.title}
                              </span>
                              {item.status && (
                                <Badge
                                  size="small"
                                  color={badgeColorForTone(item.status.tone)}
                                >
                                  {item.status.label}
                                </Badge>
                              )}
                            </div>
                            {item.subtitle && (
                              <span className="truncate text-micro text-text-sub-600">
                                {item.subtitle}
                              </span>
                            )}
                          </div>
                        </div>
                        {occupancy > 0 && (
                          <Badge size="small" color="gray">
                            {`已用 ${occupancy}`}
                          </Badge>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="row-line flex items-center justify-between px-3 py-1.5 text-micro text-text-soft-400">
              <span className="tabular-nums">{`显示 ${items.length} / 共 ${total} 条`}</span>
              {selectedMap.size > 0 && (
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  onClick={() => setSelectedMap(new Map())}
                >
                  清空已选
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </DialogModal>
  )
}
