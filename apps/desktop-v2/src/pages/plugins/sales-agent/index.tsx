import { use, useMemo, useState } from 'react'
import {
  Button,
  EmptyState,
  SegmentControl,
  Select,
} from '@proxyshard/shardx-ui-kit'
import { AddIcon } from '../../../shared/icons'
import { toast as appToast } from '../../../shared/model/toast'
import { PageBody, PageHeader } from '../../../widgets/PageHeader'
import { PluginUnavailableView } from '../PluginLayout'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import type { PluginView } from '../../../raccoon/plugins/types'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useDetailNavigation } from '../../../raccoon/plugins/detail-navigation'
import { assistantApi } from '../../../raccoon/assistant/api'
import { useNav } from '../../../shared/model/navigation'
import {
  FALLBACK_SITES,
  fetchSiteCatalog,
  listAccounts,
  siteLabel,
} from './accounts-api'
import { AccountDialog } from './account-dialog'
import { AccountImportDialog } from './account-import-dialog'
import {
  agentError,
  agentUnavailable,
  createAgentBatch,
  listAgentTargets,
} from './api'
import { OUTLINE_BUTTON_CLASS, SELECT_CONTROL_CLASS } from './controls'
import { emptyAgentDraft, setDraftWindows } from './assignment'
import { BatchRuns } from './batch-runs'
import { PatrolSchedulesPanel } from './schedules-panel'
import { OrderWatchPanel } from './order-watch-panel'
import { RetentionDialog } from './retention-dialog'
import { ReviewWorkbench, type RelatedAgentHistory } from './review-workbench'
import { useAgentQuery } from './use-query'
import type { EventStream } from './state'
import { AgentConnection } from './scope'
import {
  listStoreProfiles,
  mergeShopsWithAccounts,
  platformDisplayName,
  type StoreShopItem,
} from './storefront-api'
import { StorefrontShopsView } from './storefront-shops'
import { StorefrontListingsView } from './storefront-listings'
import { StorefrontInboxView } from './storefront-inbox'
import { TaskModal } from './task-modal'

type PrimaryTab = 'shops' | 'listings' | 'inbox' | 'automation'
type AutomationSubTab = 'runs' | 'schedules' | 'orders' | 'attention'

async function readProjectAiConfigured(): Promise<boolean> {
  if (!assistantApi.native) return false
  const [settings, providers] = await Promise.all([
    assistantApi.getSettings(),
    assistantApi.listProviders(),
  ])
  const byId = new Map(providers.filter((p) => p.enabled).map((p) => [p.id, p]))
  const primaryProvider = settings.primaryProviderId
    ? byId.get(settings.primaryProviderId)
    : undefined
  const primaryModel = settings.primaryModelId || primaryProvider?.models[0]?.id || null
  return Boolean(primaryProvider && primaryModel)
}

export function SalesAgentPage({
  connectionId,
  onManage,
}: {
  connectionId: string | null
  onManage: () => void
}) {
  const plugins = usePluginCatalog((state) => state.plugins)
  const plugin = plugins.find((item) => item.id === 'studio.sales-agent') ?? null
  const unavailable = !isNativeRaccoon()
    ? '需要在桌面应用中使用。'
    : agentUnavailable(plugin)
  if (unavailable) {
    return (
      <PluginUnavailableView
        title="Ecom Agent"
        heading="Ecom Agent 暂不可用"
        hint={unavailable}
        onManage={onManage}
      />
    )
  }
  return (
    <AgentConnection value={connectionId}>
      <SalesAgentWorkspace
        key={`${connectionId}:${plugin?.installation}:${plugin?.runtimeGeneration}`}
        plugins={plugins}
      />
    </AgentConnection>
  )
}

function dependency(
  plugins: PluginView[],
  id: string,
  capability: string,
  methods: string[],
) {
  const plugin = plugins.find((item) => item.id === id)
  const name = id === 'studio.products' ? '商品管理' : '账号池'
  if (!plugin || plugin.state === 'available') return `${name}插件尚未安装。`
  if (!plugin.enabled || plugin.state !== 'running') return `${name}插件尚未运行。`
  if (!plugin.capabilities.includes(capability) || !plugin.granted.includes(capability))
    return `${name}插件缺少必要授权。`
  if (!plugin.storageDurable) return `${name}插件存储未就绪。`
  if (!methods.every((method) => plugin.methods.includes(method)))
    return `${name}插件需要更新。`
  return null
}

function SalesAgentWorkspace({ plugins }: { plugins: PluginView[] }) {
  const connectionId = use(AgentConnection)
  const [tab, setTab] = useState<PrimaryTab>('shops')
  const [automationTab, setAutomationTab] = useState<AutomationSubTab>('runs')
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [siteFilter, setSiteFilter] = useState<string>('all')
  const [taskModalOpen, setTaskModalOpen] = useState(false)
  const [accountDialogOpen, setAccountDialogOpen] = useState(false)
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [focusShopAccountId, setFocusShopAccountId] = useState<string | null>(null)
  const [draft, setDraft] = useState(emptyAgentDraft)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const [related, setRelated] = useState<RelatedAgentHistory | null>(null)
  const [revision, setRevision] = useState(0)
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null)
  const [focusAccountId, setFocusAccountId] = useState<string | null>(null)
  const [focusListingId, setFocusListingId] = useState<string | null>(null)
  const [busyShopKey, setBusyShopKey] = useState<string | null>(null)
  const [eventCache] = useState(() => new Map<string, EventStream>())
  const catalogError = usePluginCatalog((state) => state.error)

  const projectAi = useAgentQuery(`project-ai-state-${revision}`, () =>
    readProjectAiConfigured(),
  )

  useDetailNavigation('agent', (request) => {
    if (request.related) {
      setRelated({ kind: request.related, id: request.id })
      setTab('automation')
      setAutomationTab('attention')
    } else {
      setSelectedBatchId(request.batchId ?? request.id)
      setTab('automation')
      setAutomationTab('runs')
    }
  })

  useDetailNavigation('account', (request) => {
    setFocusShopAccountId(request.id)
    setTab('shops')
  })

  const accountsUnavailable = null
  const productsUnavailable =
    catalogError ??
    dependency(plugins, 'studio.products', 'product.catalog', [
      'products.list',
      'products.get',
      'products.images.read',
      'products.publications.record',
    ])
  const settingsUnavailable = projectAi.error
    ? 'AI 配置读取失败'
    : projectAi.loading
      ? '正在读取 AI 配置'
      : projectAi.data
        ? null
        : '请先在设置中配置默认 AI 模型'

  const openProjectAiSettings = () => {
    void useNav.getState().openSettings('assistant')
  }

  const activePlatform = platformFilter === 'all' ? null : platformFilter
  const activeSite = siteFilter === 'all' ? null : siteFilter

  const siteCatalogQuery = useAgentQuery('site-catalog', () => fetchSiteCatalog())
  const siteCatalog = siteCatalogQuery.data ?? FALLBACK_SITES

  const accountsQuery = useAgentQuery(
    JSON.stringify(['agent-accounts', connectionId, revision]),
    () => (connectionId ? listAccounts(connectionId) : Promise.resolve([])),
  )

  const storeQuery = useAgentQuery(
    JSON.stringify(['storefront-profiles', connectionId, revision]),
    () =>
      connectionId
        ? listStoreProfiles(connectionId)
        : Promise.resolve({ items: [], platforms: [] }),
    8000,
  )

  const targetsQuery = useAgentQuery(
    JSON.stringify(['storefront-targets', connectionId, revision]),
    () => (connectionId ? listAgentTargets(connectionId) : Promise.resolve([])),
  )

  const platforms = useMemo(() => {
    const set = new Set<string>(storeQuery.data?.platforms ?? [])
    for (const acct of accountsQuery.data ?? []) {
      if (acct.platformId) set.add(acct.platformId)
    }
    return [...set].sort()
  }, [storeQuery.data, accountsQuery.data])

  const availableSites = useMemo(() => {
    const seen = new Map<string, string>()
    for (const acct of accountsQuery.data ?? []) {
      if (activePlatform && acct.platformId !== activePlatform) continue
      const code = (acct.siteCode || '').trim().toUpperCase()
      if (code && !seen.has(code)) {
        seen.set(code, siteLabel(acct.platformId, code, siteCatalog))
      }
    }
    for (const prof of storeQuery.data?.items ?? []) {
      if (activePlatform && prof.platformId !== activePlatform) continue
      const code = (prof.siteCode || '').trim().toUpperCase()
      if (code && !seen.has(code)) {
        seen.set(code, siteLabel(prof.platformId, code, siteCatalog))
      }
    }
    return [...seen.entries()].map(([code, label]) => ({ code, label }))
  }, [accountsQuery.data, storeQuery.data, activePlatform, siteCatalog])

  const shops = useMemo(
    () =>
      mergeShopsWithAccounts(
        storeQuery.data?.items ?? [],
        accountsQuery.data ?? [],
        targetsQuery.data ?? [],
        activePlatform,
        activeSite,
      ),
    [storeQuery.data, accountsQuery.data, targetsQuery.data, activePlatform, activeSite],
  )

  async function triggerShopWarmup(shop: StoreShopItem): Promise<void> {
    if (!connectionId || busyShopKey || !shop.canRun) return
    setBusyShopKey(shop.key)
    try {
      const batch = await createAgentBatch(
        {
          operationId: crypto.randomUUID(),
          preset: 'warmup',
          confirmDirect: false,
          instruction: '',
          concurrency: 1,
          assignments: [
            {
              windowId: shop.windowId,
              productIds: [],
              overrides: [],
              messages: [],
            },
          ],
        },
        connectionId,
      )
      setSelectedBatchId(batch.id)
      setRevision((value) => value + 1)
      appToast.ok('已开始日常养号')
    } catch (cause) {
      appToast.fail({
        title: '启动养号失败',
        detail: agentError(cause),
      })
    } finally {
      setBusyShopKey(null)
    }
  }

  function openPublishForShop(shop: StoreShopItem) {
    setDraft(
      setDraftWindows(
        { ...emptyAgentDraft(), preset: 'post_listing' },
        [shop.windowId],
      ),
    )
    setTaskModalOpen(true)
  }

  return (
    <>
      <PageHeader
        title="Ecom Agent"
        actions={
          <Button
            size="xsmall"
            mode="filled"
            variant="primary"
            leftIcon={<AddIcon className="size-3.5" />}
            onClick={() => setTaskModalOpen(true)}
          >
            新建任务
          </Button>
        }
      />
      <PageBody scroll={false} className="relative">
        <div className="mb-stack-md flex shrink-0 flex-wrap items-center justify-between gap-2">
          <SegmentControl
            value={tab}
            onChange={(next) => {
              if (
                next === 'shops' ||
                next === 'listings' ||
                next === 'inbox' ||
                next === 'automation'
              ) {
                setTab(next)
              }
            }}
            semantics="tabs"
            size="xsmall"
            fit
            items={[
              { value: 'shops', label: '店铺总览' },
              { value: 'listings', label: '橱窗商品' },
              { value: 'inbox', label: '全部会话' },
              { value: 'automation', label: '任务中心' },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            {tab !== 'automation' && platforms.length > 0 ? (
              <SegmentControl
                value={platformFilter}
                onChange={(next) => {
                  setPlatformFilter(next)
                  setSiteFilter('all')
                }}
                size="xsmall"
                fit
                items={[
                  { value: 'all', label: '全部平台' },
                  ...platforms.map((platform) => ({
                    value: platform,
                    label: platformDisplayName(platform),
                  })),
                ]}
              />
            ) : null}

            {tab !== 'automation' && availableSites.length > 1 ? (
              <Select
                size="xsmall"
                aria-label="站点筛选"
                className={`w-[136px] ${SELECT_CONTROL_CLASS}`}
                value={siteFilter}
                options={[
                  { value: 'all', label: '全部站点' },
                  ...availableSites.map((site) => ({
                    value: site.code,
                    label: site.label,
                  })),
                ]}
                onChange={setSiteFilter}
              />
            ) : null}

            {tab === 'automation' ? (
              <>
                <SegmentControl
                  value={automationTab}
                  onChange={(next) => {
                    if (
                      next === 'runs' ||
                      next === 'schedules' ||
                      next === 'orders' ||
                      next === 'attention'
                    ) {
                      setAutomationTab(next)
                    }
                  }}
                  size="xsmall"
                  fit
                  items={[
                    { value: 'runs', label: '运行记录' },
                    { value: 'schedules', label: '定时计划' },
                    { value: 'orders', label: '订单监控' },
                    { value: 'attention', label: '待处理' },
                  ]}
                />
                {automationTab === 'runs' ? (
                  <Button
                    size="xsmall"
                    variant="neutral"
                    mode="stroke"
                    className={OUTLINE_BUTTON_CLASS}
                    onClick={() => setRetentionOpen(true)}
                  >
                    清理历史
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        {tab === 'shops' ? (
          <section
            role="tabpanel"
            aria-label="店铺总览"
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {connectionId ? (
              <StorefrontShopsView
                connectionId={connectionId}
                shops={shops}
                accounts={accountsQuery.data ?? []}
                targets={targetsQuery.data ?? []}
                siteCatalog={siteCatalog}
                loading={accountsQuery.loading || storeQuery.loading || targetsQuery.loading}
                error={accountsQuery.error ?? storeQuery.error ?? targetsQuery.error}
                busyShopKey={busyShopKey}
                focusAccountId={focusShopAccountId}
                onClearFocusAccount={() => setFocusShopAccountId(null)}
                onRetryLoad={() => setRevision((value) => value + 1)}
                onWarmupShop={(shop) => void triggerShopWarmup(shop)}
                onPublishForShop={openPublishForShop}
                onOpenListings={(shop) => {
                  setFocusAccountId(shop.accountId)
                  setFocusListingId(null)
                  setTab('listings')
                }}
                onOpenInbox={(shop) => {
                  setFocusAccountId(shop.accountId)
                  setTab('inbox')
                }}
                onNewTask={() => setTaskModalOpen(true)}
                onCreateAccount={() => {
                  setEditingAccountId(null)
                  setAccountDialogOpen(true)
                }}
                onImportAccounts={() => setImportDialogOpen(true)}
                onEditAccount={(accountId) => {
                  setEditingAccountId(accountId)
                  setAccountDialogOpen(true)
                }}
                onAccountDeleted={() => setRevision((value) => value + 1)}
              />
            ) : (
              <div className="list-tile flex flex-1 items-center justify-center">
                <EmptyState title="请先选择 Workspace" />
              </div>
            )}
          </section>
        ) : null}

        {tab === 'listings' ? (
          <section
            role="tabpanel"
            aria-label="橱窗商品"
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {connectionId ? (
              <StorefrontListingsView
                connectionId={connectionId}
                shops={shops}
                platformFilter={activePlatform}
                initialAccountId={focusAccountId}
                initialListingId={focusListingId}
                revision={revision}
                onPublishForShop={openPublishForShop}
              />
            ) : (
              <div className="list-tile flex flex-1 items-center justify-center">
                <EmptyState title="请先选择 Workspace" />
              </div>
            )}
          </section>
        ) : null}

        {tab === 'inbox' ? (
          <section
            role="tabpanel"
            aria-label="全部会话"
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {connectionId ? (
              <StorefrontInboxView
                connectionId={connectionId}
                shops={shops}
                platformFilter={activePlatform}
                initialAccountId={focusAccountId}
                revision={revision}
                onJumpToListing={(accountId, itemId) => {
                  setFocusAccountId(accountId)
                  setFocusListingId(itemId)
                  setTab('listings')
                }}
                onBatchCreated={(batchId) => {
                  setSelectedBatchId(batchId)
                  setRevision((value) => value + 1)
                }}
              />
            ) : (
              <div className="list-tile flex flex-1 items-center justify-center">
                <EmptyState title="请先选择 Workspace" />
              </div>
            )}
          </section>
        ) : null}

        {tab === 'automation' ? (
          <section
            role="tabpanel"
            aria-label="任务中心"
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
          >
            {automationTab === 'runs' ? (
              <BatchRuns
                connectionId={connectionId}
                selectedId={selectedBatchId}
                onSelect={setSelectedBatchId}
                revision={revision}
                eventCache={eventCache}
              />
            ) : null}

            {automationTab === 'schedules' ? (
              <PatrolSchedulesPanel
                connectionId={connectionId}
                onOpenBatch={(id) => {
                  setSelectedBatchId(id)
                  setRevision((value) => value + 1)
                  setAutomationTab('runs')
                }}
              />
            ) : null}

            {automationTab === 'orders' ? (
              <OrderWatchPanel connectionId={connectionId} revision={revision} />
            ) : null}

            {automationTab === 'attention' ? (
              <ReviewWorkbench
                key={
                  related ? `${related.kind}-${related.id}` : `all-${connectionId ?? 'none'}`
                }
                connectionId={connectionId}
                related={related}
                onClearRelated={() => setRelated(null)}
                onOpenBatch={(id) => {
                  setSelectedBatchId(id)
                  setAutomationTab('runs')
                }}
              />
            ) : null}
          </section>
        ) : null}
      </PageBody>

      <TaskModal
        open={taskModalOpen}
        onOpenChange={setTaskModalOpen}
        connectionId={connectionId}
        draft={draft}
        setDraft={setDraft}
        accountsUnavailable={accountsUnavailable}
        productsUnavailable={productsUnavailable}
        settingsUnavailable={settingsUnavailable}
        onSettings={openProjectAiSettings}
        onRuns={() => {
          setTab('automation')
          setAutomationTab('runs')
        }}
        onCreated={(batch) => {
          setSelectedBatchId(batch.id)
          setRevision((value) => value + 1)
          setDraft(emptyAgentDraft())
          setTab('automation')
          setAutomationTab('runs')
        }}
      />

      {connectionId ? (
        <AccountDialog
          open={accountDialogOpen}
          connectionId={connectionId}
          accountId={editingAccountId}
          siteCatalog={siteCatalog}
          targets={targetsQuery.data ?? []}
          onClose={() => setAccountDialogOpen(false)}
          onSaved={() => {
            appToast.ok(editingAccountId ? '已保存账号' : '已添加账号')
            setRevision((value) => value + 1)
          }}
        />
      ) : null}

      {connectionId ? (
        <AccountImportDialog
          open={importDialogOpen}
          connectionId={connectionId}
          existingAccountEmails={(accountsQuery.data ?? []).map((a) => a.account)}
          siteCatalog={siteCatalog}
          onClose={() => setImportDialogOpen(false)}
          onImported={(result) => {
            appToast.ok(
              `已导入 ${result.inserted} 条，更新 ${result.updated} 条${result.skipped > 0 ? `，跳过 ${result.skipped} 条` : ''}`,
            )
            setRevision((value) => value + 1)
          }}
        />
      ) : null}

      {retentionOpen ? (
        <RetentionDialog
          onClose={() => setRetentionOpen(false)}
          onCleaned={() => {
            setSelectedBatchId(null)
            setRevision((value) => value + 1)
          }}
        />
      ) : null}
    </>
  )
}
