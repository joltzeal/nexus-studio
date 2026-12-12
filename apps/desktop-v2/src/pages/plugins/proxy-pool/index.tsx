import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertModal, Button, DataList, EmptyState, IconButton, Tooltip, useLatched, type MenuItem } from '@proxyshard/shardx-ui-kit'
import { HeaderMenu, PageHeader } from '../../../widgets/PageHeader'
import { ProxyPageLayout } from '../../../widgets/ProxyList/ProxyPageLayout'
import { ProxyToolbarLayout } from '../../../widgets/ProxyList/ProxyToolbar'
import { useProfileUi } from '../../../entities/profile'
import { useHeldLoading } from '../../../shared/hooks/useHeldLoading'
import { AddIcon, CloseIcon, CopyIcon, DeleteIcon, EditIcon, KeyIcon, NavProxiesIcon, RefreshIcon, SearchIcon, StopIcon } from '../../../shared/icons'
import { clip } from '../../../shared/lib/clipboard'
import { useT } from '../../../shared/i18n'
import { refocusPageFilter } from '../../../shared/lib/focus'
import { toast } from '../../../shared/model/toast'
import { BulkBarFrame } from '../../../shared/ui/BulkBarFrame'
import { FilterChips } from '../../../shared/ui/filters'
import { useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadError, LoadingRows } from '../../../shared/ui/ListStates'
import { LIST_ROW_HEIGHT } from '../../../shared/ui/listMetrics'
import { nativeApi } from '../../../raccoon/api'
import { RaccoonWindowSchema, type RaccoonWindow } from '../../../raccoon/profile-metadata'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { listAllProxies, proxyPoolApi } from '../../../raccoon/plugins/proxy-pool/api'
import { supportsProxyPoolPage } from '../../../raccoon/plugins/proxy-pool/page-contract'
import { PROVIDER_MANAGEMENT_METHODS } from '../../../raccoon/plugins/proxy-pool/providers'
import {
  activeFilterCount,
  deriveFacets,
  EMPTY_FACETS,
  EMPTY_QUERY,
  errorMessage,
  PROXY_PLUGIN_ID,
  type ProxyConfig,
  type ProxyFacets,
  type ProxyGroup,
  type ProxyQuery,
  type ProxyRow,
  type Scheme,
} from '../../../raccoon/plugins/proxy-pool/model'
import { ProxyFormDialog } from './FormDialog'
import { ProxyBatchDialog } from './BatchDialog'
import { ProxyConfigDialog } from './ConfigDialog'
import { ProxySubscriptionDialog } from './SubscriptionDialog'
import { ProxyDetails } from './Details'
import { ProxyAssignDialog } from './AssignDialog'
import { ProvidersDialog } from './ProvidersDialog'
import { ProxyAdvancedFilterMenu, ProxyPoolFilterMenu, proxyPoolFilters } from './Filters'
import { useProxyPoolList } from './List'
import { runBoundedQueue } from './queue'
import {
  filterBoundPoolProfiles,
  findBoundPoolProfiles,
  formatBoundProfilesPreview,
  releaseBoundPoolProfiles,
} from './releaseBoundProfiles'
import { ProxyUrlsDialog, type ProxyUrlsRequest } from './UrlsDialog'

const CHECK_CONCURRENCY = 10

export function ProxyPoolPage({ onManage }: { onManage: () => void }) {
  const plugin = usePluginCatalog((state) => state.plugins.find((item) => item.id === PROXY_PLUGIN_ID))
  const native = isNativeRaccoon()
  const running = plugin?.state === 'running' && plugin.enabled
  if (!running || !supportsProxyPoolPage(plugin.methods)) {
    const heading = running
      ? '代理池接口需要更新'
      : plugin?.state === 'unlicensed' ? '代理池需要激活' : '代理池尚未就绪'
    return (
      <>
        <PageHeader title="代理池" actions={<Button size="xsmall" mode="stroke" variant="neutral" onClick={onManage}>管理插件</Button>} />
        <ProxyPageLayout
          list={<div className="list-tile flex flex-1 items-center justify-center">
            <EmptyState
              icon={<NavProxiesIcon />}
              title={heading}
              hint={plugin?.state === 'retrying' ? '宿主正在重试启动，请稍候' : plugin?.state === 'starting' ? '宿主正在启动插件' : '在插件中心检查安装、授权和版本'}
              action={{ label: '前往插件中心', onClick: onManage }}
            />
          </div>}
          peek={null}
        />
      </>
    )
  }

  return (
    <ProxyPoolInventory
      key={JSON.stringify([plugin.installation, plugin.runtimeGeneration])}
      native={native}
      canReadHistory={plugin.methods.includes('proxy.get')}
      canReadFacets={plugin.methods.includes('proxy.facets')}
      providersAvailable={native && PROVIDER_MANAGEMENT_METHODS.every((method) => plugin.methods.includes(method))}
    />
  )
}

function ProxyPoolInventory({ native, canReadHistory, canReadFacets, providersAvailable }: {
  native: boolean
  canReadHistory: boolean
  canReadFacets: boolean
  providersAvailable: boolean
}) {
  const t = useT()
  const [query, setQuery] = useState<ProxyQuery>(EMPTY_QUERY)
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<ProxyRow[]>([])
  const [total, setTotal] = useState(0)
  const [unfilteredTotal, setUnfilteredTotal] = useState<number | null>(null)
  const [groups, setGroups] = useState<ProxyGroup[]>([])
  const [facets, setFacets] = useState<ProxyFacets>(EMPTY_FACETS)
  const [config, setConfig] = useState<ProxyConfig | null>(null)
  const [profiles, setProfiles] = useState<RaccoonWindow[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [checkingIds, setCheckingIds] = useState<ReadonlySet<string> | null>(null)
  const [stoppingCheck, setStoppingCheck] = useState(false)
  const [form, setForm] = useState<{ editing: ProxyRow | null } | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false)
  const [providerPanel, setProviderPanel] = useState<{ accountId?: string } | null>(null)
  const [opened, setOpened] = useState<ProxyRow | null>(null)
  const [assigning, setAssigning] = useState<ProxyRow | null>(null)
  const [deleting, setDeleting] = useState<string[]>([])
  const [urls, setUrls] = useState<ProxyUrlsRequest | null>(null)
  const sequence = useRef(0)
  const profileRead = useRef(0)
  const mounted = useRef(false)
  const mutation = useRef(false)
  const stopCheckRef = useRef(false)
  const hasRowsRef = useRef(false)
  hasRowsRef.current = rows.length > 0

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stopCheckRef.current = true
      sequence.current++
      profileRead.current++
    }
  }, [])

  useEffect(() => {
    if (query.keyword === search.trim()) return
    const timer = window.setTimeout(() => {
      sequence.current++
      setLoading(true)
      setSelected(new Set())
      setQuery((current) => ({ ...current, keyword: search.trim(), offset: 0 }))
    }, 250)
    return () => clearTimeout(timer)
  }, [query.keyword, search])

  const refreshProfiles = useCallback(async () => {
    if (!native) return
    const request = ++profileRead.current
    try {
      const result = RaccoonWindowSchema.array().parse(await nativeApi.call('browser_window_list', { connectionId: null }))
      if (mounted.current && profileRead.current === request) setProfiles(result)
    } catch {
      if (mounted.current && profileRead.current === request) setProfiles(null)
    }
  }, [native])

  const refresh = useCallback(async () => {
    const request = ++sequence.current
    setLoading(true)
    setError(null)
    try {
      const [nextRows, nextGroups, nextConfig, nextFacets] = await Promise.all([
        listAllProxies(query, { advanced: canReadFacets }),
        proxyPoolApi.groups(),
        proxyPoolApi.config(),
        canReadFacets ? proxyPoolApi.facets().catch(() => null) : Promise.resolve(null),
      ])
      if (!mounted.current || request !== sequence.current) return
      setRows(nextRows)
      setTotal(nextRows.length)
      if (!activeFilterCount(query)) setUnfilteredTotal(nextRows.length)
      setGroups(nextGroups)
      setConfig(nextConfig)
      setFacets(nextFacets ?? deriveFacets(nextRows))
      const available = new Set(nextRows.map((row) => row.id))
      setSelected((previous) => new Set([...previous].filter((id) => available.has(id))))
    } catch (cause) {
      if (mounted.current && request === sequence.current) {
        const message = errorMessage(cause)
        setError(message)
        if (hasRowsRef.current) {
          toast.fail({ title: '代理列表刷新失败', detail: cause })
        }
        return message
      }
    } finally {
      if (mounted.current && request === sequence.current) setLoading(false)
    }
  }, [canReadFacets, query])

  const latestRefresh = useRef(refresh)
  useEffect(() => {
    latestRefresh.current = refresh
    void refresh()
  }, [refresh])
  useEffect(() => { void refreshProfiles() }, [refreshProfiles])

  function patchQuery(patch: Partial<ProxyQuery>) {
    if (mutation.current) return
    sequence.current++
    setLoading(true)
    setSelected(new Set())
    setQuery((current) => ({ ...current, offset: 0, ...patch }))
  }

  async function saved() {
    toast.saved('代理池已保存')
    await latestRefresh.current()
  }

  async function run(action: () => Promise<void>, success: string) {
    if (mutation.current) return
    mutation.current = true
    setBusy(true)
    try {
      await action()
      toast.ok(success)
      if (mounted.current) await latestRefresh.current()
    } catch (cause) {
      if (mounted.current) toast.fail({ title: '代理操作失败', detail: cause })
    } finally {
      mutation.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function stopCheck() {
    if (checkingIds === null || stopCheckRef.current) return
    stopCheckRef.current = true
    setStoppingCheck(true)
  }

  async function check(candidates: readonly ProxyRow[], scheme: Scheme | null = null) {
    if (mutation.current || locked) return
    const ids = [...new Set(candidates.filter((row) => row.enabled).map((row) => row.id))]
    if (ids.length === 0) return
    if (!native) {
      toast.warn({ title: '请在桌面应用中检测代理', detail: '网页预览提供示例库存' })
      return
    }
    stopCheckRef.current = false
    setStoppingCheck(false)
    mutation.current = true
    setBusy(true)
    setError(null)
    const active = new Set<string>()
    setCheckingIds(new Set())
    let started = 0
    let passed = 0
    let failed = 0
    let unconfirmed = 0
    let lastError = ''
    const updateRow = (id: string, row: ProxyRow | null) => {
      if (!mounted.current || row === null) return
      setRows((current) => current.map((item) => item.id === id ? row : item))
    }
    const worker = async (id: string) => {
      started++
      active.add(id)
      if (mounted.current) setCheckingIds(new Set(active))
      try {
        const result = await proxyPoolApi.check(id, scheme)
        if (!result.saved) {
          unconfirmed++
        } else if (!result.ok) {
          failed++
        } else {
          passed++
        }
        if (result.row) {
          updateRow(id, result.row)
        } else if (result.saved && canReadHistory) {
          try {
            updateRow(id, await proxyPoolApi.get(Number(id)))
          } catch {
            // The final refresh reconciles any row the plugin did not return.
          }
        }
      } catch (cause) {
        unconfirmed++
        lastError = errorMessage(cause)
      } finally {
        active.delete(id)
        if (mounted.current) setCheckingIds(new Set(active))
      }
    }
    try {
      await runBoundedQueue(ids, {
        concurrency: CHECK_CONCURRENCY,
        shouldContinue: () => mounted.current && !stopCheckRef.current,
        run: worker,
      })
      if (!mounted.current) return
      const stopped = stopCheckRef.current
      const readError = await latestRefresh.current()
      if (!mounted.current) return
      const detail =
        lastError ||
        readError ||
        (failed ? '打开代理详情查看失败原因' : '部分检测结果未保存，可重新检测')
      if (stopped) {
        const title = `已停止批量检测 / 已检测 ${started}/${ids.length} 条，${passed} 条通过${failed ? ` / ${failed} 条失败` : ''}${unconfirmed ? ` / ${unconfirmed} 条结果未确认` : ''}`
        if (failed || unconfirmed || readError) toast.warn({ title, detail })
        else toast.info(title)
      } else {
        const title = `代理检测完成 / ${passed} 条通过${failed ? ` / ${failed} 条失败` : ''}${unconfirmed ? ` / ${unconfirmed} 条结果未确认` : ''}`
        if (failed || unconfirmed || readError) toast.warn({ title, detail })
        else toast.ok(title)
      }
    } finally {
      stopCheckRef.current = false
      mutation.current = false
      if (mounted.current) {
        setStoppingCheck(false)
        setBusy(false)
        setCheckingIds(null)
      }
    }
  }

  const locked = busy || loading || search.trim() !== query.keyword
  const selectedRows = rows.filter((row) => selected.has(row.id))
  const selectedIds = selectedRows.map((row) => row.id)
  const canDeleteSelection = selectedRows.length > 0
  const canCheckSelection = selectedRows.some((row) => row.enabled)
  const shownSelection = useLatched(selectedIds.length > 0 ? selectedIds.length : null)
  const bottomInset = useListEndRoom(selectedIds.length > 0)
  const firstLoad = useHeldLoading(loading && config === null)
  const empty = !loading && !error && total === 0 && activeFilterCount(query) === 0 && !search.trim()
  const activeRow = rows.find((row) => row.id === opened?.id) ?? opened
  const defaultId = config?.defaultEndpointId ?? null
  const profileLinks = useMemo(() => {
    if (!profiles) return null
    const byEndpoint = new Map<string, { id: string; name: string; connectionId: string; followsDefault: boolean }[]>()
    for (const profile of profiles) {
      if (profile.proxyMode !== 'plugin' || profile.proxyPlugin !== PROXY_PLUGIN_ID) continue
      const endpoint = profile.proxyEndpoint === null ? defaultId : String(profile.proxyEndpoint)
      if (!endpoint) continue
      const link = { id: profile.id, name: profile.name, connectionId: profile.connectionId, followsDefault: profile.proxyEndpoint === null }
      const using = byEndpoint.get(endpoint)
      if (using) using.push(link)
      else byEndpoint.set(endpoint, [link])
    }
    return byEndpoint
  }, [defaultId, profiles])
  const profileCounts = useMemo(() => profileLinks && new Map([...profileLinks].map(([id, list]) => [id, list.length])), [profileLinks])
  const deletingBoundProfiles = useMemo(
    () => (profiles && deleting.length > 0 ? filterBoundPoolProfiles(profiles, deleting, defaultId) : []),
    [defaultId, deleting, profiles],
  )
  const groupName = useCallback((row: ProxyRow) => row.origin
    ? '服务商订阅'
    : row.groupId === null ? '未分组' : groups.find((group) => String(group.id) === row.groupId)?.name ?? '分组未知', [groups])
  const list = useProxyPoolList({ rows, defaultId, groupName, profileCounts, checking: checkingIds ?? undefined })
  const { fields, chips, basicCount } = proxyPoolFilters(query, groups, facets, patchQuery)

  function edit(row: ProxyRow) {
    if (row.origin) {
      if (providersAvailable) setProviderPanel({ accountId: row.origin.accountId })
    } else setForm({ editing: row })
  }

  function focusList(id?: string) {
    requestAnimationFrame(() => {
      const target = id ? list.layout.scrollRef.current?.querySelector<HTMLElement>(`[data-row-id="${id}"]`) : null
      if (target) target.focus({ preventScroll: true })
      else list.layout.scrollRef.current?.querySelector<HTMLElement>('[data-row-id][tabindex="0"]')?.focus({ preventScroll: true })
    })
  }

  function rowMenu(row: ProxyRow): MenuItem[] {
    return [
      {
        label: row.origin ? '管理服务商订阅' : '编辑代理',
        icon: <EditIcon className="size-3.5" />,
        disabled: locked || (!!row.origin && !providersAvailable),
        onSelect: () => edit(row),
      },
      ...(native ? [{ label: '分配给 Profile', disabled: locked || !row.enabled, onSelect: () => setAssigning(row) }] : []),
      ...row.schemes.map((scheme) => ({
        label: `检测 ${scheme.toUpperCase()}`,
        disabled: locked || !row.enabled,
        onSelect: () => { void check([row], scheme) },
      })),
      {
        label: '复制代理 URL',
        icon: <CopyIcon className="size-3.5" />,
        disabled: locked,
        onSelect: () => setUrls({ ids: [row.id], scheme: row.schemes.length === 1 ? row.schemes[0] : null }),
      },
      {
        label: '复制密码',
        icon: <KeyIcon className="size-3.5" />,
        disabled: locked || !row.password,
        onSelect: () => {
          if (!row.password) return
          void clip.write(row.password).then(
            () => toast.ok('已复制密码'),
            () => toast.fail({ title: '复制密码失败' }),
          )
        },
      },
      {
        label: '设为默认代理',
        disabled: locked || !row.enabled || !config || defaultId === row.id,
        onSelect: () => {
          if (config) void run(async () => {
            await proxyPoolApi.saveConfig({
              defaultEndpointId: row.id,
              riskEnabled: config.risk.enabled,
              riskCacheSeconds: config.risk.cacheSeconds,
            })
          }, '默认代理已保存')
        },
      },
      { type: 'separator' },
      {
        label: row.origin ? '从本地移除' : '删除代理',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: locked,
        onSelect: () => setDeleting([row.id]),
      },
    ]
  }

  const noRows = inventoryEmptyState({
    query,
    clearSearch: () => { setSearch(''); refocusPageFilter() },
    clearFilters: () => patchQuery({ ...EMPTY_QUERY, keyword: query.keyword, limit: query.limit }),
    add: () => setForm({ editing: null }),
  })

  return (
    <>
      <PageHeader
        title="代理池"
        count={firstLoad || empty ? undefined : activeFilterCount(query) && unfilteredTotal !== null && total <= unfilteredTotal ? { shown: total, total: unfilteredTotal } : total}
        filter={empty ? undefined : { value: search, onChange: setSearch, placeholder: '名称或主机' }}
        actions={
          <ProxyToolbarLayout>
            {!empty && <ProxyPoolFilterMenu fields={fields} count={basicCount} disabled={busy} />}
            {!empty && canReadFacets && <ProxyAdvancedFilterMenu query={query} facets={facets} disabled={busy} onChange={patchQuery} />}
            {!empty && !canReadFacets && (
              <Tooltip content="当前插件版本不支持高级筛选，请在插件中心更新代理池插件">
                <span className="inline-flex">
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    disabled
                    aria-description="更新代理池插件后启用高级筛选"
                  >
                    高级筛选
                  </Button>
                </span>
              </Tooltip>
            )}
            {!empty && list.display}
            {checkingIds !== null && (
              <Button
                size="xsmall"
                mode="stroke"
                variant="error"
                disabled={stoppingCheck}
                isLoading={stoppingCheck}
                leftIcon={<StopIcon className="size-3.5" />}
                onClick={stopCheck}
              >
                {stoppingCheck ? '正在停止…' : '停止检测'}
              </Button>
            )}
            <HeaderMenu
              label="代理池选项"
              items={[
                { label: '刷新', icon: <RefreshIcon className="size-3.5" />, disabled: locked, onSelect: () => { void refresh(); void refreshProfiles() } },
                ...(native ? [{ label: providersAvailable ? '代理服务商' : '代理服务商（需更新插件）', disabled: locked || !providersAvailable, onSelect: () => setProviderPanel({}) }] : []),
                { label: 'Clash 订阅', disabled: locked, onSelect: () => setSubscriptionsOpen(true) },
                { label: '配置', disabled: locked || !config, onSelect: () => setConfigOpen(true) },
              ]}
            />
            <Button size="xsmall" mode="stroke" variant="neutral" disabled={locked} onClick={() => setBatchOpen(true)}>批量添加</Button>
            <Button size="xsmall" mode="filled" variant="primary" leftIcon={<AddIcon className="size-3.5" />} disabled={locked} onClick={() => setForm({ editing: null })}>添加代理</Button>
          </ProxyToolbarLayout>
        }
      />
      <ProxyPageLayout
        filters={<FilterChips chips={chips} onClear={() => patchQuery({ ...EMPTY_QUERY, keyword: query.keyword, limit: query.limit })} />}
        notice={
          !native ? (
            <p className="m-0 mb-2 text-secondary text-text-soft-400">
              网页预览 / 示例库存仅用于界面演示
            </p>
          ) : null
        }
        list={
          <>
            <BulkBarFrame open={selectedIds.length > 0} label={t('bulkActionsBar.selectedCount', { n: shownSelection ?? 0 })} onClosedWithFocus={() => focusList()}>
              {(narrow) => (
                <>
                  <span className="mr-1.5 text-secondary font-medium text-text-strong-950 tabular-nums">{t('bulkActionsBar.selectedCount', { n: shownSelection ?? 0 })}</span>
                  {checkingIds !== null ? (
                    <BulkAction label={stoppingCheck ? '正在停止…' : '停止检测'} icon={<StopIcon className="size-3.5" />} narrow={narrow} danger keepLabel disabled={stoppingCheck} onClick={stopCheck} />
                  ) : (
                    <BulkAction label="检测选中" icon={<RefreshIcon className="size-3.5" />} narrow={narrow} keepLabel disabled={locked || !canCheckSelection} onClick={() => { void check(selectedRows) }} />
                  )}
                  <BulkAction label="复制 URL" icon={<CopyIcon className="size-3.5" />} narrow={narrow} disabled={locked} onClick={() => setUrls({ ids: selectedIds, scheme: null })} />
                  <BulkAction label="加入订阅" icon={<AddIcon className="size-3.5" />} narrow={narrow} disabled={locked} onClick={() => setSubscriptionsOpen(true)} />
                  <BulkAction label="删除" icon={<DeleteIcon className="size-3.5" />} narrow={narrow} danger keepLabel disabled={locked || !canDeleteSelection} onClick={() => setDeleting(selectedIds)} />
                  <IconButton label="取消选择" icon={<CloseIcon className="size-3.5" />} size="3xsmall" onClick={() => setSelected(new Set())} />
                </>
              )}
            </BulkBarFrame>
            <DataList
              aria-label="代理池库存"
              items={list.items}
              columns={list.columns}
              layout={list.layout}
              getId={({ proxy }) => proxy.id}
              getName={({ proxy }) => proxy.name}
              rowHeight={LIST_ROW_HEIGHT}
              status={firstLoad ? 'loading' : error && rows.length === 0 ? 'error' : 'ready'}
              loading={<LoadingRows inGrid />}
              error={<LoadError what="代理库存" error={error} onRetry={() => { void refresh() }} />}
              empty={noRows}
              selected={selected}
              currentId={activeRow?.id}
              bottomInset={bottomInset}
              onSelectedChange={(next) => { if (!locked) setSelected(next) }}
              onOpen={({ proxy }) => setOpened(proxy)}
              openOnClick
              onDelete={(ids) => {
                if (!locked && ids.every((id) => rows.some((row) => row.id === id))) setDeleting(ids)
              }}
              menuItems={({ proxy }) => [{ label: '连接详情', onSelect: () => setOpened(proxy) }, ...rowMenu(proxy)]}
              labels={{
                selectAll: '全选',
                select: (name) => t('proxyList.select', { name }),
                more: t('profileRowActions.moreActions'),
                actions: t('proxyList.colActions'),
                selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                selectionCleared: '已取消选择',
              }}
            />
          </>
        }
        peek={
          <ProxyDetails
            row={activeRow}
            canReadHistory={canReadHistory}
            groupName={groupName}
            checking={!!activeRow && (checkingIds?.has(activeRow.id) ?? false)}
            locked={locked}
            canEdit={(row) => !row.origin || providersAvailable}
            profiles={profileLinks && activeRow ? profileLinks.get(activeRow.id) ?? [] : null}
            onSelectProfile={(id) => {
              const link = activeRow && profileLinks?.get(activeRow.id)?.find((item) => item.id === id)
              if (!link) return
              void selectNativeWorkspace(link.connectionId, { section: 'profiles' }).then(async (moved) => {
                if (moved) await useProfileUi.getState().showInList(id)
              }).catch((cause) => toast.fail({ title: 'Profile 加载失败', detail: cause }))
            }}
            menuItems={rowMenu}
            onClose={() => { setOpened(null); focusList(activeRow?.id) }}
            onEdit={edit}
            onCheck={(row) => { void check([row]) }}
          />
        }
      />
      {form && <ProxyFormDialog editing={form.editing} groups={groups} onClose={() => setForm(null)} onSaved={saved} />}
      {batchOpen && <ProxyBatchDialog groups={groups} onClose={() => setBatchOpen(false)} onSaved={saved} />}
      {configOpen && config && <ProxyConfigDialog config={config} onClose={() => setConfigOpen(false)} onSaved={saved} />}
      {subscriptionsOpen && <ProxySubscriptionDialog groups={groups} selectedIds={selectedIds} onClose={() => setSubscriptionsOpen(false)} />}
      {providerPanel && providersAvailable && <ProvidersDialog initialAccountId={providerPanel.accountId} onClose={() => setProviderPanel(null)} onInventoryChanged={() => { void latestRefresh.current(); void refreshProfiles() }} />}
      {assigning && <ProxyAssignDialog row={assigning} onClose={() => { setAssigning(null); void refreshProfiles() }} />}
      {urls && <ProxyUrlsDialog request={urls} onClose={() => setUrls(null)} />}
      <AlertModal
        open={deleting.length > 0}
        status="error"
        title={
          deletingBoundProfiles.length > 0
            ? `删除 ${deleting.length} 条代理并释放绑定`
            : `删除 ${deleting.length} 条代理`
        }
        description={
          deletingBoundProfiles.length > 0
            ? `当前有 ${deletingBoundProfiles.length} 个配置正在使用所选代理（${formatBoundProfilesPreview(deletingBoundProfiles)}）。确认删除后将自动释放这些配置的代理绑定（恢复为直连），且不会修改服务商账户或远端订阅。`
            : '仅从本地代理池移除记录及密码，不会修改服务商账户或远端订阅。若存在关联配置，确认后将自动释放其代理绑定。'
        }
        confirmLabel={deletingBoundProfiles.length > 0 ? '释放绑定并删除' : '删除代理'}
        isLoading={busy}
        onOpenChange={(open) => { if (!open && !busy) setDeleting([]) }}
        onConfirm={() => {
          if (mutation.current) return
          const targets = deleting.slice()
          mutation.current = true
          setBusy(true)
          setError(null)
          void (async () => {
            try {
              const liveBound = native
                ? await findBoundPoolProfiles(targets, { defaultEndpointId: defaultId })
                : []
              const releasedCount =
                liveBound.length > 0 ? await releaseBoundPoolProfiles(liveBound) : 0
              await proxyPoolApi.remove(targets)
              if (opened && targets.includes(opened.id)) setOpened(null)
              setDeleting([])
              setSelected(new Set())
              toast.ok(
                releasedCount > 0
                  ? `代理已删除，已自动释放 ${releasedCount} 个配置的代理绑定`
                  : '代理已删除',
              )
              if (mounted.current) {
                await Promise.all([latestRefresh.current(), refreshProfiles()])
              }
            } catch (cause) {
              if (mounted.current) setDeleting([])
              const inUse =
                !!cause &&
                typeof cause === 'object' &&
                'code' in cause &&
                (cause as { code?: unknown }).code === 'PROXY_IN_USE'
              toast.fail({
                title: inUse ? '代理正在被 Profile 使用，无法删除' : '删除代理失败',
                detail: cause,
              })
            } finally {
              mutation.current = false
              if (mounted.current) setBusy(false)
            }
          })()
        }}
      />
    </>
  )
}

function BulkAction({ label, icon, narrow, keepLabel = false, disabled, danger, onClick }: {
  label: string
  icon: React.ReactNode
  narrow: boolean
  keepLabel?: boolean
  disabled: boolean
  danger?: boolean
  onClick: () => void
}) {
  const variant = danger ? 'error' : 'neutral'
  const iconOnly = narrow && !keepLabel
  const button = (
    <Button
      size="3xsmall"
      variant={variant}
      mode="ghost"
      aria-label={label}
      leftIcon={icon}
      onlyIcon={iconOnly}
      disabled={disabled}
      onClick={onClick}
    >
      {iconOnly ? null : label}
    </Button>
  )
  return iconOnly ? <Tooltip content={label}>{button}</Tooltip> : button
}

function inventoryEmptyState({ query, clearSearch, clearFilters, add }: {
  query: ProxyQuery
  clearSearch: () => void
  clearFilters: () => void
  add: () => void
}) {
  if (query.keyword) return <EmptyState icon={<SearchIcon />} title={`未找到“${query.keyword}”`} action={{ label: '清除搜索', onClick: clearSearch }} />
  if (activeFilterCount(query)) return <EmptyState icon={<NavProxiesIcon />} title="没有符合条件的代理" action={{ label: '清除筛选', onClick: clearFilters }} />
  return <EmptyState icon={<NavProxiesIcon />} title="尚未添加代理" action={{ label: '新增代理', icon: <AddIcon />, onClick: add }} />
}
