import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  DataList,
  DialogModal,
  EmptyState,
  Input,
  SegmentControl,
  useLatched,
  usePresence,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  DeleteIcon,
  DownloadIcon,
  ExternalLinkIcon,
  InfoIcon,
  KeyIcon,
  NavExtensionsIcon,
  NavSettingsIcon,
  RefreshIcon,
  UploadIcon,
} from '../../shared/icons'
import { useT, type T } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { useListEndRoom } from '../../shared/ui/ListColumn'
import { LoadingRows } from '../../shared/ui/ListStates'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../shared/ui/peek'
import { PageHeader } from '../../widgets/PageHeader'
import { PluginConfigurationDialog } from './PluginConfigurationDialog'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginPageLayout,
  PluginPropertyRow,
  focusPluginRow,
  usePeekDismiss,
} from './PluginLayout'
import { PluginRowAction } from './PluginRowAction'
import { PluginNavigationIcon } from '../../raccoon/plugins/PluginNavigationIcon'
import { pluginApi } from '../../raccoon/plugins/api'
import { validatePluginCard } from '../../raccoon/plugins/license-card'
import { hasUsablePluginLicense } from '../../raccoon/plugins/licensing'
import type { ScriptPackView } from '@nexus/contracts/script-tasks'
import {
  formatScriptTaskError,
  pickScriptPackDirectory,
  scriptTasksApi,
} from '../../raccoon/plugins/script-tasks/api'
import { useWorkspace } from '../../raccoon/store'
import {
  ScriptPackRemoveModal,
  ScriptTaskPeekPanel,
  ScriptTaskRunModal,
  ScriptTasksListSection,
  flattenScriptTaskRows,
  useScriptTasksController,
  type ScriptTaskRow,
} from './script-tasks/ScriptTasksView'
import type {
  MarketEntry,
  MarketStatus,
  PluginLicenseStatus,
  PluginState,
  PluginView,
} from '../../raccoon/plugins/types'

type PluginRowTab = 'installed' | 'market'
type PluginTab = PluginRowTab | 'scripts'

const DEFAULT_OFFICIAL_MARKET_URL =
  (import.meta.env.VITE_OFFICIAL_MARKET_URL as string | undefined)?.trim() ||
  'https://market.ca-cqt.cfd/catalog-v2.json'
type PageStatus = 'loading' | 'ready' | 'error'

type PluginRow = {
  kind: PluginRowTab
  id: string
  name: string
  version: string
  capabilities: string[]
  description: string
  plugin: PluginView | null
  market: MarketEntry | null
}

function stateLabel(t: T, state: PluginState): string {
  switch (state) {
    case 'available':
      return t('raccoon.plugins.stateAvailable')
    case 'starting':
      return t('raccoon.profileDetails.stateStarting')
    case 'running':
      return t('raccoon.profileDetails.stateRunning')
    case 'retrying':
      return t('raccoon.plugins.stateRetrying')
    case 'unlicensed':
      return t('raccoon.plugins.stateUnlicensed')
  }
}

const STATE_COLORS: Record<
  PluginState,
  'gray' | 'information' | 'success' | 'warning'
> = {
  available: 'gray',
  starting: 'information',
  running: 'success',
  retrying: 'warning',
  unlicensed: 'warning',
}

function rowKey(row: PluginRow): string {
  return `${row.kind}:${row.id}`
}

function checkedText(seconds: string | null): string {
  if (seconds === null) return '尚未检查'
  const at = Number(seconds)
  if (!Number.isFinite(at) || at <= 0) return '尚未检查'
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - at) / 60))
  if (minutes < 1) return '刚刚检查'
  if (minutes < 60) return `${minutes} 分钟前检查`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前检查`
  return `${Math.floor(hours / 24)} 天前检查`
}

function sizeText(bytes: number): string {
  if (bytes <= 0) return '—'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error
    ? cause.message
    : typeof cause === 'string'
      ? cause
      : '插件操作失败，请重试'
}

function capabilityText(capabilities: string[]): string {
  return capabilities.join(' / ') || '未声明能力'
}

function licenseText(status: PluginLicenseStatus | undefined): string {
  if (!status || status.state === 'inactive') return '需要激活'
  if (status.state === 'expired') return '授权已过期'
  if (status.state === 'invalid') return '授权无效'
  if (status.state === 'needsConnection') return '需要联网核验'
  return status.expiresAt
    ? `已激活至 ${new Date(status.expiresAt * 1000).toLocaleDateString()}`
    : '已激活'
}

function pluginCardError(value: string): string | null {
  return validatePluginCard(value)
}

export function PluginsPage({
  onOpenPlugin,
}: { onOpenPlugin?: (id: string) => void } = {}) {
  const t = useT()
  const ws = useWorkspace()
  const [tab, setTab] = useState<PluginTab>('installed')
  const scriptCtrl = useScriptTasksController(ws.connectionId)
  const [scriptOpenedKey, setScriptOpenedKey] = useState<string | null>(null)
  const [scriptRunTarget, setScriptRunTarget] = useState<ScriptTaskRow | null>(null)
  const [removingScriptPack, setRemovingScriptPack] = useState<ScriptPackView | null>(
    null,
  )
  const [status, setStatus] = useState<PageStatus>('loading')
  const [plugins, setPlugins] = useState<PluginView[]>([])
  const [market, setMarket] = useState<MarketStatus | null>(null)
  const [licenses, setLicenses] = useState<Record<string, PluginLicenseStatus>>({})
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [openedKey, setOpenedKey] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [replacing, setReplacing] = useState<MarketEntry | null>(null)
  const [removing, setRemoving] = useState<PluginView[]>([])
  const [storeOpen, setStoreOpen] = useState(false)
  const [configurationOpen, setConfigurationOpen] = useState(false)
  const [storeDraft, setStoreDraft] = useState('')
  const [storeError, setStoreError] = useState<string | null>(null)
  const [licenseTarget, setLicenseTarget] = useState<{
    id: string
    name: string
    state: PluginLicenseStatus | undefined
    marketSelection?: string
    installedSelection?: string
    catalogUrl?: string | null
  } | null>(null)
  const [cardDraft, setCardDraft] = useState('')
  const [licenseError, setLicenseError] = useState<string | null>(null)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const lastCatalog = useRef<string | null>(null)
  const lastMarket = useRef<string | null>(null)
  const lastLicenses = useRef<string | null>(null)
  const loadRequest = useRef<Promise<void> | null>(null)

  const load = useCallback(async () => {
    if (loadRequest.current) return loadRequest.current
    const request = Promise.all([
      pluginApi.list(),
      pluginApi.marketStatus(),
      pluginApi.licenseStatus(),
    ]).then(([catalog, store, entitlement]) => {
      const catalogSnapshot = JSON.stringify(catalog)
      const marketSnapshot = JSON.stringify(store)
      const licenseSnapshot = JSON.stringify(entitlement)
      if (lastCatalog.current !== catalogSnapshot) {
        lastCatalog.current = catalogSnapshot
        setPlugins(catalog)
        setCatalogRevision((revision) => revision + 1)
      }
      if (lastMarket.current !== marketSnapshot) {
        lastMarket.current = marketSnapshot
        setMarket(store)
      }
      if (lastLicenses.current !== licenseSnapshot) {
        lastLicenses.current = licenseSnapshot
        setLicenses(entitlement)
      }
    })
    loadRequest.current = request
    try {
      await request
    } finally {
      if (loadRequest.current === request) loadRequest.current = null
    }
  }, [])

  useEffect(() => {
    window.dispatchEvent(new Event('raccoon:plugin-catalog-changed'))
  }, [catalogRevision])

  const initialize = useCallback(async () => {
    setStatus('loading')
    setError(null)
    try {
      await load()
      setStatus('ready')
    } catch (cause) {
      setError(errorMessage(cause))
      setStatus('error')
    }
  }, [load])

  useEffect(() => {
    void initialize()
  }, [initialize])

  const pending = plugins.some(
    (plugin) => plugin.state === 'starting' || plugin.state === 'retrying',
  )
  useEffect(() => {
    if (!pending) return
    const timer = window.setInterval(() => {
      void load().catch(() => {})
    }, 3000)
    return () => window.clearInterval(timer)
  }, [pending, load])

  const installed = plugins.filter((plugin) => plugin.state !== 'available')
  const installedIds = new Set(
    installed
      .filter((plugin) => plugin.source !== 'workspace')
      .map((plugin) => plugin.id),
  )
  const updates = useMemo(
    () => new Map((market?.entries ?? []).map((entry) => [entry.id, entry])),
    [market?.entries],
  )
  const updateCount = (market?.entries ?? []).filter(
    (entry) => entry.state === 'update' && installedIds.has(entry.id),
  ).length
  const runningCount = installed.filter((plugin) => plugin.state === 'running').length
  const unlicensedCount = new Set([
    ...plugins
      .filter(
        (plugin) =>
          plugin.source !== 'workspace' &&
          plugin.licenseRequired &&
          !hasUsablePluginLicense(licenses[plugin.id]?.state),
      )
      .map((plugin) => plugin.id),
    ...(market?.entries ?? [])
      .filter(
        (entry) =>
          !plugins.some(
            (plugin) => plugin.id === entry.id && plugin.source === 'workspace',
          ) &&
          entry.licenseStatus !== null &&
          !hasUsablePluginLicense(entry.licenseStatus.state),
      )
      .map((entry) => entry.id),
  ]).size

  const unfilteredRows = useMemo<PluginRow[]>(() => {
    return tab === 'installed'
      ? plugins.map((plugin) => ({
          kind: 'installed' as const,
          id: plugin.id,
          name: plugin.name,
          version: plugin.version,
          capabilities: plugin.capabilities,
          description:
            plugin.lastError ??
            (plugin.state === 'available'
              ? '本地开发目录中发现的插件包'
              : capabilityText(plugin.capabilities)),
          plugin,
          market: updates.get(plugin.id) ?? null,
        }))
      : (market?.entries ?? []).map((entry) => ({
          kind: 'market' as const,
          id: entry.id,
          name: entry.name,
          version: entry.version,
          capabilities: entry.capabilities,
          description:
            entry.changelog || entry.description || capabilityText(entry.capabilities),
          plugin:
            plugins.find(
              (plugin) => plugin.id === entry.id && plugin.state !== 'available',
            ) ?? null,
          market: entry,
        }))
  }, [market?.entries, plugins, tab, updates])

  const rows = useMemo<PluginRow[]>(() => {
    const query = search.trim().toLowerCase()
    if (!query) return unfilteredRows
    return unfilteredRows.filter(
      (row) =>
        row.name.toLowerCase().includes(query) ||
        row.id.toLowerCase().includes(query) ||
        row.description.toLowerCase().includes(query) ||
        row.capabilities.some((capability) => capability.toLowerCase().includes(query)),
    )
  }, [search, unfilteredRows])

  useEffect(() => {
    const available = new Set(rows.map(rowKey))
    setSelected((prev) => {
      const next = new Set([...prev].filter((key) => available.has(key)))
      return next.size === prev.size ? prev : next
    })
  }, [rows])

  const activeRow = useMemo(
    () =>
      tab === 'scripts'
        ? null
        : (unfilteredRows.find((row) => rowKey(row) === openedKey) ?? null),
    [openedKey, tab, unfilteredRows],
  )
  const scriptRows = useMemo(
    () => flattenScriptTaskRows(scriptCtrl.packs, search),
    [scriptCtrl.packs, search],
  )
  const activeScriptRow = useMemo(
    () =>
      tab === 'scripts'
        ? (scriptRows.allRows.find((row) => row.key === scriptOpenedKey) ?? null)
        : null,
    [scriptOpenedKey, scriptRows.allRows, tab],
  )

  useEffect(() => {
    setScriptRunTarget(null)
    setRemovingScriptPack(null)
  }, [ws.connectionId])

  async function handleImportScriptPack() {
    if (busy !== null) return
    setBusy('import-script-pack')
    try {
      const dir = await pickScriptPackDirectory()
      if (!dir) return
      const imported = await scriptTasksApi.importDir(dir)
      await scriptCtrl.reload()
      toast.ok(t('raccoon.plugins.scriptPackImported', { name: imported.name }))
    } catch (cause) {
      toast.fail({
        title: t('raccoon.plugins.scriptPackImportFailed'),
        detail: formatScriptTaskError(cause),
      })
    } finally {
      setBusy(null)
    }
  }

  async function handleConfirmRemoveScriptPack() {
    if (!removingScriptPack || busy !== null) return
    const target = removingScriptPack
    setBusy('remove-script-pack')
    try {
      await scriptTasksApi.removePack(target.id)
      setRemovingScriptPack(null)
      if (scriptOpenedKey?.startsWith(`${target.id}:`)) {
        setScriptOpenedKey(null)
      }
      await scriptCtrl.reload()
      toast.ok(target.name)
    } catch (cause) {
      toast.fail({
        title: t('raccoon.plugins.actionFailed'),
        detail: formatScriptTaskError(cause),
      })
    } finally {
      setBusy(null)
    }
  }
  const closePeek = useCallback(() => {
    const key = openedKey
    setOpenedKey(null)
    focusPluginRow(key)
  }, [openedKey])
  usePeekDismiss(activeRow !== null, closePeek)

  async function run(
    key: string,
    action: () => Promise<void>,
    success?: string,
  ): Promise<boolean> {
    if (busy !== null) return false
    setBusy(key)
    try {
      await action()
      if (success) toast.ok(success)
      try {
        await load()
      } catch (cause) {
        toast.warn({
          title: t('raccoon.plugins.actionDoneRefreshFailed'),
          detail: cause,
        })
      }
      return true
    } catch (cause) {
      toast.fail({ title: t('raccoon.plugins.actionFailed'), detail: cause })
      return false
    } finally {
      setBusy(null)
    }
  }

  function openStore() {
    setStoreDraft(market?.storeUrl || DEFAULT_OFFICIAL_MARKET_URL)
    setStoreError(null)
    setStoreOpen(true)
  }

  function openLicense(row: PluginRow) {
    const entry = row.kind === 'market' ? row.market : null
    setLicenseTarget({
      id: row.id,
      name: row.name,
      state: entry ? (entry.licenseStatus ?? undefined) : licenses[row.id],
      marketSelection: entry?.selection,
      installedSelection: entry ? undefined : row.plugin?.installation || undefined,
      catalogUrl: entry ? market?.catalogUrl : undefined,
    })
    setCardDraft('')
    setLicenseError(null)
  }

  function installMarket(entry: MarketEntry, replacement?: string) {
    const verb = replacement ? '替换' : entry.state === 'update' ? '更新' : '安装'
    return run(
      `market:${entry.id}`,
      async () => {
        await pluginApi.installMarket(entry, replacement)
      },
      `已${verb} ${entry.name}`,
    )
  }

  function closeLicense() {
    setLicenseTarget(null)
    setCardDraft('')
    setLicenseError(null)
  }

  async function saveStore(url: string | null) {
    if (busy !== null) return
    setBusy('store')
    setStoreError(null)
    try {
      setMarket(await pluginApi.setMarketStore(url))
      setStoreOpen(false)
      toast.saved(
        url ? t('raccoon.plugins.storeUrlSaved') : t('raccoon.plugins.storeUrlCleared'),
      )
    } catch (cause) {
      setStoreError(errorMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  async function activate() {
    if (!licenseTarget || busy !== null) return
    const validationError = pluginCardError(cardDraft)
    if (validationError) {
      setLicenseError(validationError)
      return
    }
    const targetName = licenseTarget.name
    setBusy(`license:${licenseTarget.id}`)
    setLicenseError(null)
    try {
      const activated = await pluginApi.activate(
        licenseTarget.id,
        cardDraft,
        licenseTarget.marketSelection,
        licenseTarget.installedSelection,
      )
      if (!licenseTarget.marketSelection) {
        setLicenses((current) => ({ ...current, [licenseTarget.id]: activated }))
      }
      closeLicense()
      toast.ok(t('raccoon.plugins.activatedNamed', { name: targetName }))
      try {
        await load()
      } catch (cause) {
        toast.warn({
          title: t('raccoon.plugins.activatedRefreshFailed'),
          detail: cause,
        })
      }
    } catch (cause) {
      setLicenseError(errorMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  async function updateAll() {
    if (!market?.storeUrl || busy !== null) return
    setBusy('update-all')
    try {
      const freshMarket = await pluginApi.refreshMarket()
      const [freshPlugins, freshLicenses] = await Promise.all([
        pluginApi.list(),
        pluginApi.licenseStatus(),
      ])
      setMarket(freshMarket)
      setPlugins(freshPlugins)
      setLicenses(freshLicenses)
      const freshInstalledIds = new Set(
        freshPlugins
          .filter((plugin) => plugin.state !== 'available')
          .map((plugin) => plugin.id),
      )
      const availableUpdates = freshMarket.entries.filter(
        (entry) =>
          entry.state === 'update' &&
          freshInstalledIds.has(entry.id) &&
          !freshPlugins.some(
            (plugin) => plugin.id === entry.id && plugin.source === 'workspace',
          ),
      )
      const candidates = availableUpdates.filter(
        (entry) =>
          entry.licenseStatus === null ||
          hasUsablePluginLicense(entry.licenseStatus.state),
      )
      const skipped = availableUpdates.length - candidates.length
      if (candidates.length === 0) {
        toast.info(
          skipped > 0
            ? `有 ${skipped} 个更新需要先激活插件`
            : '当前没有可安装的更新',
        )
        return
      }
      const prog = toast.progress({
        title: `正在更新 0/${candidates.length} 个插件`,
        total: candidates.length,
      })
      const failures: string[] = []
      let updated = 0
      for (const [index, entry] of candidates.entries()) {
        prog.update(index, `正在更新 ${index + 1}/${candidates.length} / ${entry.name}`)
        try {
          await pluginApi.installMarket(entry)
          updated++
        } catch (cause) {
          failures.push(`${entry.name}：${errorMessage(cause)}`)
        }
      }
      let refreshFailure: string | null = null
      try {
        await load()
      } catch (cause) {
        refreshFailure = `刷新插件列表失败：${errorMessage(cause)}`
      }
      const messages = [...failures, ...(refreshFailure ? [refreshFailure] : [])]
      prog.done({
        title: `已更新 ${updated}/${candidates.length} 个插件${skipped > 0 ? `，另有 ${skipped} 个需要先激活` : ''}`,
        detail: messages.length > 0 ? messages.join('；') : undefined,
        failed: messages.length,
      })
    } catch (cause) {
      toast.fail({ title: t('raccoon.plugins.batchUpdateFailed'), detail: cause })
    } finally {
      setBusy(null)
    }
  }

  function needsLicense(row: PluginRow): boolean {
    return row.kind === 'market'
      ? row.market?.licenseStatus != null
      : row.plugin?.licenseRequired === true
  }

  function licensed(row: PluginRow): boolean {
    const state = row.kind === 'market' ? row.market?.licenseStatus : licenses[row.id]
    return !needsLicense(row) || hasUsablePluginLicense(state?.state)
  }

  const selectedRows = useMemo(
    () => rows.filter((row) => selected.has(rowKey(row))),
    [rows, selected],
  )
  const batchMarketTargets = useMemo(
    () =>
      selectedRows.filter(
        (row) =>
          row.plugin?.source !== 'workspace' &&
          licensed(row) &&
          row.market &&
          (row.kind === 'market'
            ? row.market.state === 'install' || row.market.state === 'update'
            : row.market.state === 'update'),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [licenses, selectedRows],
  )
  const batchLocalTargets = useMemo(
    () =>
      selectedRows.filter(
        (row) =>
          row.kind === 'installed' &&
          row.plugin?.state === 'available' &&
          Boolean(row.plugin.sourceDirectory) &&
          licensed(row),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [licenses, selectedRows],
  )
  const batchRemoveTargets = useMemo(
    () =>
      selectedRows
        .map((row) => row.plugin)
        .filter(
          (plugin): plugin is PluginView =>
            plugin !== null &&
            plugin.source !== 'workspace' &&
            plugin.state !== 'available',
        ),
    [selectedRows],
  )
  const bottomInset = useListEndRoom(selectedRows.length > 0)

  async function installBatchMarket() {
    if (batchMarketTargets.length === 0 || busy !== null) return
    setBusy('batch-market')
    const total = batchMarketTargets.length
    const prog = toast.progress({
      title: `正在处理 0/${total} 个插件`,
      total,
    })
    try {
      const failures: string[] = []
      let done = 0
      for (const [index, row] of batchMarketTargets.entries()) {
        if (!row.market) continue
        prog.update(index, `正在处理 ${index + 1}/${total} / ${row.name}`)
        try {
          await pluginApi.installMarket(row.market)
          done++
        } catch (cause) {
          failures.push(`${row.name}：${errorMessage(cause)}`)
        }
      }
      setSelected(new Set())
      try {
        await load()
      } catch (cause) {
        failures.push(`刷新插件列表失败：${errorMessage(cause)}`)
      }
      prog.done({
        title: `已处理 ${done}/${total} 个插件`,
        detail: failures.length > 0 ? failures.join('；') : undefined,
        failed: failures.length,
      })
    } finally {
      setBusy(null)
    }
  }

  async function installBatchLocal() {
    if (batchLocalTargets.length === 0 || busy !== null) return
    setBusy('batch-local')
    const total = batchLocalTargets.length
    const prog = toast.progress({
      title: `正在安装 0/${total} 个本地插件`,
      total,
    })
    try {
      const failures: string[] = []
      let done = 0
      for (const [index, row] of batchLocalTargets.entries()) {
        if (!row.plugin?.sourceDirectory) continue
        prog.update(index, `正在安装 ${index + 1}/${total} / ${row.name}`)
        try {
          await pluginApi.installLocal(row.plugin.sourceDirectory)
          done++
        } catch (cause) {
          failures.push(`${row.name}：${errorMessage(cause)}`)
        }
      }
      setSelected(new Set())
      try {
        await load()
      } catch (cause) {
        failures.push(`刷新插件列表失败：${errorMessage(cause)}`)
      }
      prog.done({
        title: `已安装 ${done}/${total} 个本地插件`,
        detail: failures.length > 0 ? failures.join('；') : undefined,
        failed: failures.length,
      })
    } finally {
      setBusy(null)
    }
  }

  function primaryAction(row: PluginRow) {
    if (row.plugin?.source === 'workspace') {
      return (
        <Badge size="small" color="information">
          {t('raccoon.plugins.workspaceDebugBadge')}
        </Badge>
      )
    }
    if (row.kind === 'market' && row.market?.state === 'replace') {
      const entry = row.market
      return (
        <PluginRowAction
          label={t('raccoon.plugins.replaceInstalled')}
          icon={<RefreshIcon className="size-3.5" />}
          disabled={busy !== null}
          onClick={() => setReplacing(entry)}
        />
      )
    }
    if (!licensed(row)) {
      return (
        <PluginRowAction
          label={t('raccoon.plugins.activatePlugin')}
          icon={<KeyIcon className="size-3.5" />}
          disabled={busy !== null}
          onClick={() => openLicense(row)}
        />
      )
    }
    if (row.kind === 'market' && row.market) {
      const entry = row.market
      if (entry.state === 'current')
        return (
          <Badge size="small" color="success">
            {t('raccoon.lab.installed')}
          </Badge>
        )
      return (
        <PluginRowAction
          label={
            entry.state === 'update'
              ? t('raccoon.plugins.updatePlugin')
              : t('raccoon.plugins.installPlugin')
          }
          icon={
            entry.state === 'update' ? (
              <RefreshIcon className="size-3.5" />
            ) : (
              <DownloadIcon className="size-3.5" />
            )
          }
          isLoading={busy === `market:${row.id}`}
          disabled={busy !== null}
          onClick={() => void installMarket(entry)}
        />
      )
    }
    if (row.plugin?.state === 'available') {
      return (
        <PluginRowAction
          label={t('raccoon.plugins.installLocalPlugin')}
          icon={<DownloadIcon className="size-3.5" />}
          isLoading={busy === `local:${row.id}`}
          disabled={busy !== null || !row.plugin.sourceDirectory}
          onClick={() =>
            void run(
              `local:${row.id}`,
              () =>
                pluginApi.installLocal(row.plugin?.sourceDirectory ?? '').then(() => {}),
              `已安装 ${row.name}`,
            )
          }
        />
      )
    }
    if (row.market?.state === 'update') {
      const entry = row.market
      return (
        <PluginRowAction
          label={t('raccoon.plugins.updatePlugin')}
          icon={<RefreshIcon className="size-3.5" />}
          isLoading={busy === `market:${row.id}`}
          disabled={busy !== null}
          onClick={() => void installMarket(entry)}
        />
      )
    }
    if (onOpenPlugin && row.plugin?.enabled)
      return (
        <PluginRowAction
          label={t('raccoon.plugins.openPluginPage')}
          icon={<ExternalLinkIcon className="size-3.5" />}
          onClick={() => onOpenPlugin(row.id)}
        />
      )
    return null
  }

  function menuItems(row: PluginRow): MenuItem[] {
    const items: MenuItem[] = [
      {
        label:
          row.kind === 'market'
            ? t('raccoon.plugins.viewReleaseInfo')
            : t('raccoon.plugins.viewManifest'),
        icon: <InfoIcon className="size-3.5" />,
        onSelect: () => setOpenedKey(rowKey(row)),
      },
    ]
    if (onOpenPlugin && row.plugin?.enabled) {
      items.push({
        label: t('raccoon.plugins.openPluginPage'),
        icon: <ExternalLinkIcon className="size-3.5" />,
        onSelect: () => onOpenPlugin(row.id),
      })
    }
    if (needsLicense(row)) {
      items.push({
        label: licensed(row)
          ? t('raccoon.plugins.viewLicense')
          : t('raccoon.plugins.activatePlugin'),
        icon: <KeyIcon className="size-3.5" />,
        onSelect: () => openLicense(row),
      })
    }
    if (
      row.plugin?.source !== 'workspace' &&
      row.plugin?.sourceDirectory &&
      row.plugin.state !== 'available'
    ) {
      items.push({
        label: t('raccoon.plugins.reinstallLocal'),
        icon: <RefreshIcon className="size-3.5" />,
        disabled: busy !== null || !licensed(row),
        onSelect: () =>
          void run(
            `reinstall:${row.id}`,
            () =>
              pluginApi.installLocal(row.plugin?.sourceDirectory ?? '').then(() => {}),
            `已重新安装 ${row.name}`,
          ),
      })
    }
    if (
      row.plugin &&
      row.plugin.source !== 'workspace' &&
      row.plugin.state !== 'available'
    ) {
      const target = row.plugin
      if (items.length > 0) items.push({ type: 'separator' })
      items.push({
        label: t('raccoon.plugins.uninstall'),
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: busy !== null,
        onSelect: () => setRemoving([target]),
      })
    }
    return items
  }

  const columns = useMemo<DataListColumn<PluginRow>[]>(
    () => [
      {
        id: 'plugin',
        header: t('raccoon.plugins.fallbackTitle'),
        width: 'minmax(220px,1.35fr)',
        className: 'text-left',
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-[32px] shrink-0 place-items-center rounded-control bg-bg-weak-50 text-icon-sub-600">
              <PluginNavigationIcon plugin={row.plugin} className="size-[16px]" />
            </span>
            <span className="flex min-w-0 flex-col">
              <strong className="truncate text-ui font-medium text-text-strong-950">
                {row.name}
              </strong>
              <code className="truncate text-micro text-text-soft-400">{row.id}</code>
            </span>
          </div>
        ),
      },
      {
        id: 'capabilities',
        header: t('raccoon.plugins.colCapabilities'),
        width: '180px',
        className: 'text-left',
        cell: (row) => (
          <span className="block truncate text-secondary text-text-sub-600">
            {capabilityText(row.capabilities)}
          </span>
        ),
      },
      {
        id: 'version',
        header: t('raccoon.plugins.colVersion'),
        width: '112px',
        className: 'text-left',
        cell: (row) => (
          <span className="flex flex-wrap items-center gap-1.5 text-secondary tabular-nums">
            v{row.version}
            {row.kind === 'installed' &&
              row.plugin?.source !== 'workspace' &&
              row.market?.state === 'update' && (
                <Badge size="small" color="information">
                  v{row.market.version}
                </Badge>
              )}
          </span>
        ),
      },
      ...(tab === 'installed'
        ? ([
            {
              id: 'status',
              header: t('raccoon.plugins.colStatus'),
              width: 'minmax(200px,1.5fr)',
              className: 'text-left',
              cell: (row: PluginRow) =>
                row.plugin ? (
                  <div className="flex min-w-0 flex-col items-start gap-1">
                    <Badge
                      size="small"
                      color={STATE_COLORS[row.plugin.state]}
                      dot={row.plugin.state === 'running'}
                    >
                      {stateLabel(t, row.plugin.state)}
                    </Badge>
                    {row.plugin.licenseRequired && (
                      <span className="truncate text-micro text-text-soft-400">
                        {licenseText(licenses[row.id])}
                      </span>
                    )}
                  </div>
                ) : null,
            },
          ] satisfies DataListColumn<PluginRow>[])
        : ([
            {
              id: 'description',
              header: t('raccoon.plugins.colDescription'),
              width: 'minmax(240px,1.8fr)',
              className: 'text-left',
              cell: (row: PluginRow) => (
                <span className="block line-clamp-2 text-secondary text-text-sub-600">
                  {row.description}
                </span>
              ),
            },
            {
              id: 'size',
              header: t('raccoon.plugins.colSize'),
              width: '84px',
              className: 'text-right',
              cell: (row: PluginRow) => (
                <span className="block truncate text-right text-micro tabular-nums text-text-soft-400">
                  {row.market ? sizeText(row.market.size) : ''}
                </span>
              ),
            },
          ] satisfies DataListColumn<PluginRow>[])),
    ],
    [licenses, t, tab],
  )

  const noMatch = search.trim() !== '' && rows.length === 0
  const empty =
    tab === 'installed' ? (
      <EmptyState
        icon={<NavExtensionsIcon />}
        title={
          noMatch
            ? t('raccoon.plugins.noMatchTitle', { q: search.trim() })
            : t('raccoon.plugins.emptyInstalledTitle')
        }
        hint={noMatch ? undefined : t('raccoon.plugins.emptyInstalledHint')}
        actions={
          noMatch ? (
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setSearch('')}
            >
              {t('raccoon.plugins.clearSearch')}
            </Button>
          ) : undefined
        }
      />
    ) : (
      <EmptyState
        icon={<NavExtensionsIcon />}
        title={
          noMatch
            ? t('raccoon.plugins.noMatchTitle', { q: search.trim() })
            : market?.storeUrl
              ? t('raccoon.plugins.emptyMarketTitle')
              : t('raccoon.plugins.unconfiguredMarketTitle')
        }
        hint={
          noMatch
            ? undefined
            : market?.storeUrl
              ? t('raccoon.plugins.emptyMarketHint')
              : t('raccoon.plugins.unconfiguredMarketHint')
        }
        action={
          !noMatch && !market?.storeUrl
            ? { label: t('raccoon.plugins.configureStore'), onClick: openStore }
            : undefined
        }
        actions={
          noMatch ? (
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setSearch('')}
            >
              {t('raccoon.plugins.clearSearch')}
            </Button>
          ) : undefined
        }
      />
    )

  return (
    <>
      <PageHeader
        title={t('sidebar.navPlugins')}
        count={
          tab === 'scripts'
            ? scriptCtrl.status === 'ready'
              ? search.trim()
                ? {
                    shown: scriptRows.filteredRows.length,
                    total: scriptRows.allRows.length,
                  }
                : scriptRows.filteredRows.length
              : undefined
            : status === 'ready'
              ? search.trim()
                ? { shown: rows.length, total: unfilteredRows.length }
                : rows.length
              : undefined
        }
        filter={{
          value: search,
          onChange: setSearch,
          placeholder: t('raccoon.plugins.searchPlaceholder'),
        }}
        actions={
          tab === 'scripts' ? (
            <>
              <Button
                size="xsmall"
                leftIcon={<UploadIcon className="size-3.5" />}
                isLoading={busy === 'import-script-pack'}
                disabled={busy !== null}
                onClick={() => void handleImportScriptPack()}
              >
                {t('raccoon.plugins.importScriptPack')}
              </Button>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                leftIcon={<RefreshIcon className="size-3.5" />}
                disabled={busy !== null}
                onClick={() => void scriptCtrl.reload()}
              >
                {t('raccoon.plugins.refreshScripts')}
              </Button>
            </>
          ) : (
            <>
              {tab === 'market' && updateCount > 0 && (
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  leftIcon={<DownloadIcon className="size-3.5" />}
                  isLoading={busy === 'update-all'}
                  disabled={busy !== null}
                  onClick={() => void updateAll()}
                >
                  {t('raccoon.plugins.updateAll')}
                </Button>
              )}
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                leftIcon={<NavSettingsIcon className="size-3.5" />}
                disabled={busy !== null}
                onClick={() => setConfigurationOpen(true)}
              >
                {t('raccoon.pluginConfig.title')}
              </Button>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                leftIcon={<RefreshIcon className="size-3.5" />}
                isLoading={busy === 'refresh'}
                disabled={busy !== null || !market?.storeUrl}
                onClick={() =>
                  void run(
                    'refresh',
                    async () => {
                      if (market?.storeUrl) setMarket(await pluginApi.refreshMarket())
                    },
                    '已检查插件市场更新',
                  )
                }
              >
                {t('raccoon.plugins.checkUpdates')}
              </Button>
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                disabled={busy !== null}
                onClick={openStore}
              >
                {t('raccoon.plugins.storeSettings')}
              </Button>
            </>
          )
        }
      />
      <PluginPageLayout
        filters={
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
            <SegmentControl
              fit
              size="xsmall"
              semantics="tabs"
              aria-label={t('raccoon.plugins.viewTabsAria')}
              value={tab}
              onChange={(value) => {
                setTab(value as PluginTab)
                setSelected(new Set())
                setOpenedKey(null)
                setScriptOpenedKey(null)
              }}
              items={[
                {
                  value: 'installed',
                  label: t('raccoon.lab.installed'),
                  count: installed.length,
                },
                {
                  value: 'market',
                  label: t('raccoon.plugins.tabMarket'),
                  count: market?.entries.length ?? 0,
                },
                {
                  value: 'scripts',
                  label: t('raccoon.plugins.tabScripts'),
                  count: scriptRows.allRows.length,
                },
              ]}
            />
            {tab !== 'scripts' && (
              <div
                className="flex flex-wrap items-center gap-4 text-secondary text-text-sub-600"
                aria-label={t('raccoon.plugins.overviewAria')}
              >
                <span>
                  <strong className="font-medium tabular-nums text-text-strong-950">
                    {runningCount}
                  </strong>{' '}
                  {t('raccoon.profileDetails.stateRunning')}
                </span>
                <span>
                  <strong className="font-medium tabular-nums text-text-strong-950">
                    {unlicensedCount}
                  </strong>{' '}
                  {t('raccoon.plugins.countPendingActivation')}
                </span>
                <span>
                  <strong className="font-medium tabular-nums text-text-strong-950">
                    {updateCount}
                  </strong>{' '}
                  {t('raccoon.plugins.updatableBadge')}
                </span>
                {market?.storeUrl && (
                  <span className="text-text-soft-400">
                    {checkedText(market.lastCheckedAt)}
                  </span>
                )}
              </div>
            )}
          </div>
        }
        notice={
          market?.lastError &&
          tab === 'market' &&
          (market.entries?.length ?? 0) === 0 ? (
            <Alert status="warning" variant="lighter" className="mb-2">
              {market.lastError}
            </Alert>
          ) : null
        }
        list={
          tab === 'scripts' ? (
            <ScriptTasksListSection
              allRows={scriptRows.allRows}
              rows={scriptRows.filteredRows}
              runs={scriptCtrl.runs}
              status={scriptCtrl.status}
              error={scriptCtrl.error}
              search={search}
              openedKey={scriptOpenedKey}
              onOpenKey={setScriptOpenedKey}
              onClearSearch={() => setSearch('')}
              onImportPack={() => void handleImportScriptPack()}
              onReload={() => void scriptCtrl.reload()}
              onRunRow={(row) => setScriptRunTarget(row)}
              onRemovePack={(pack) => setRemovingScriptPack(pack)}
            />
          ) : (
            <>
              <PluginBulkBar
                count={selectedRows.length}
                onClear={() => setSelected(new Set())}
                onClosedWithFocus={() => focusPluginRow()}
              >
                {(narrow) => (
                  <>
                    {batchMarketTargets.length > 0 && (
                      <PluginBulkAction
                        label={
                          tab === 'market'
                            ? t('raccoon.plugins.installOrUpdateSelected')
                            : t('raccoon.plugins.updateSelected')
                        }
                        icon={<DownloadIcon className="size-3.5" />}
                        narrow={narrow}
                        keepLabel
                        isLoading={busy === 'batch-market'}
                        disabled={busy !== null}
                        onClick={() => void installBatchMarket()}
                      />
                    )}
                    {batchLocalTargets.length > 0 && (
                      <PluginBulkAction
                        label={t('raccoon.plugins.installLocalPlugin')}
                        icon={<DownloadIcon className="size-3.5" />}
                        narrow={narrow}
                        isLoading={busy === 'batch-local'}
                        disabled={busy !== null}
                        onClick={() => void installBatchLocal()}
                      />
                    )}
                    {batchRemoveTargets.length > 0 && (
                      <PluginBulkAction
                        label={t('raccoon.plugins.uninstall')}
                        icon={<DeleteIcon className="size-3.5" />}
                        narrow={narrow}
                        danger
                        keepLabel
                        disabled={busy !== null}
                        onClick={() => setRemoving(batchRemoveTargets)}
                      />
                    )}
                  </>
                )}
              </PluginBulkBar>
              <DataList<PluginRow>
                aria-label={
                  tab === 'installed'
                    ? t('raccoon.plugins.installedListAria')
                    : t('raccoon.plugins.tabMarket')
                }
                items={rows}
                columns={columns}
                actionsWidth="104px"
                rowHeight={58}
                getId={rowKey}
                getName={(row) => row.name}
                selected={selected}
                onSelectedChange={(next) => {
                  if (busy === null) setSelected(next)
                }}
                currentId={activeRow ? rowKey(activeRow) : undefined}
                bottomInset={bottomInset}
                openOnClick
                onOpen={(row) => setOpenedKey(rowKey(row))}
                labels={{
                  selectAll: t('raccoon.plugins.selectAllPlugins'),
                  select: (name) => t('raccoon.plugins.selectPlugin', { name }),
                  more: t('raccoon.plugins.moreActions'),
                  actions: t('raccoon.plugins.colActions'),
                  selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                  selectionCleared: t('raccoon.plugins.selectionCleared'),
                }}
                status={status}
                loading={<LoadingRows rowHeight={58} inGrid />}
                error={
                  <EmptyState
                    icon={<NavExtensionsIcon />}
                    title={t('raccoon.plugins.loadCatalogFailed')}
                    hint={error ?? t('raccoon.plugins.tryAgainHint')}
                    action={{
                      label: t('raccoon.plugins.reload'),
                      onClick: () => void initialize(),
                    }}
                  />
                }
                empty={empty}
                rowActions={primaryAction}
                menuItems={(row) => menuItems(row)}
                className="[&_[data-cell=actions]>span]:!visible"
              />
            </>
          )
        }
        peek={
          tab === 'scripts' ? (
            <ScriptTaskPeekPanel
              row={activeScriptRow}
              runs={scriptCtrl.runs}
              onClose={() => setScriptOpenedKey(null)}
              onRun={(row) => setScriptRunTarget(row)}
              onCancelRun={(runId) => {
                void scriptTasksApi
                  .cancelRun(runId)
                  .then(() => scriptCtrl.reload())
                  .catch(() => {})
              }}
              onRemovePack={(pack) => setRemovingScriptPack(pack)}
            />
          ) : (
            <PluginCenterPeek
              row={activeRow}
              license={activeRow ? licenses[activeRow.id] : undefined}
              busy={busy}
              licensed={activeRow ? licensed(activeRow) : true}
              needsLicense={activeRow ? needsLicense(activeRow) : false}
              menuItems={menuItems}
              onClose={closePeek}
              onOpenPlugin={onOpenPlugin}
              onActivate={openLicense}
              onInstallMarket={(entry) => void installMarket(entry)}
              onReplace={setReplacing}
              onInstallLocal={(row) =>
                void run(
                  `local:${row.id}`,
                  () =>
                    pluginApi
                      .installLocal(row.plugin?.sourceDirectory ?? '')
                      .then(() => {}),
                  `已安装 ${row.name}`,
                )
              }
            />
          )
        }
      />

      <ScriptTaskRunModal
        target={scriptRunTarget}
        onClose={() => setScriptRunTarget(null)}
        onCompleted={(record) => {
          setScriptOpenedKey(`${record.packId}:${record.taskId}`)
          void scriptCtrl.reload()
        }}
      />

      <ScriptPackRemoveModal
        pack={removingScriptPack}
        busy={busy === 'remove-script-pack'}
        onCancel={() => setRemovingScriptPack(null)}
        onConfirm={() => void handleConfirmRemoveScriptPack()}
      />

      {configurationOpen && (
        <PluginConfigurationDialog onClose={() => setConfigurationOpen(false)} />
      )}

      <DialogModal
        className="shadow-(--shadow-dialog)"
        open={licenseTarget !== null}
        onOpenChange={(open) => {
          if (!open && busy?.startsWith('license:') !== true) closeLicense()
        }}
        title={t('raccoon.plugins.activateNamedTitle', {
          name: licenseTarget?.name ?? t('raccoon.plugins.fallbackTitle'),
        })}
        subtitle={
          licenseTarget
            ? `${licenseTarget.id} / ${licenseText(licenseTarget.state)}`
            : undefined
        }
        dirty={cardDraft.trim() !== ''}
        isLoading={busy?.startsWith('license:') === true}
        isDisabled={pluginCardError(cardDraft) !== null}
        confirmLabel={t('raccoon.plugins.activateShort')}
        onConfirm={() => void activate()}
        onCancel={closeLicense}
        footerNote={licenseError}
      >
        <div className="py-inset">
          {licenseTarget?.catalogUrl && (
            <p className="mb-2 break-all text-help text-text-soft-400">
              {t('raccoon.plugins.activateForStore', { url: licenseTarget.catalogUrl })}
            </p>
          )}
          <Input
            label={t('raccoon.plugins.licenseCardLabel')}
            placeholder="RAC-..."
            secret
            type="password"
            maxLength={128}
            value={cardDraft}
            error={
              cardDraft.trim() ? (pluginCardError(cardDraft) ?? undefined) : undefined
            }
            disabled={busy?.startsWith('license:') === true}
            onChange={(event) => {
              setCardDraft(event.target.value)
              setLicenseError(null)
            }}
          />
        </div>
      </DialogModal>

      <DialogModal
        className="shadow-(--shadow-dialog)"
        open={storeOpen}
        onOpenChange={(open) => {
          if (!open && busy !== 'store') setStoreOpen(false)
        }}
        title={t('raccoon.plugins.storeUrlTitle')}
        subtitle={t('raccoon.plugins.storeUrlSubtitle')}
        dirty={storeDraft !== (market?.storeUrl ?? '')}
        confirmLabel={t('raccoon.plugins.saveAndCheck')}
        isLoading={busy === 'store'}
        isDisabled={!storeDraft.trim()}
        onConfirm={() => void saveStore(storeDraft.trim())}
        onCancel={() => setStoreOpen(false)}
      >
        <div className="flex flex-col gap-3 py-inset">
          <Input
            label={t('raccoon.plugins.storeUrlInputLabel')}
            technical
            placeholder={DEFAULT_OFFICIAL_MARKET_URL}
            value={storeDraft}
            disabled={busy === 'store'}
            error={storeError ?? undefined}
            onChange={(event) => setStoreDraft(event.target.value)}
          />
          {market?.catalogUrl && (
            <p className="m-0 break-all text-help text-text-soft-400">
              Catalog / {market.catalogUrl}
            </p>
          )}
          {market?.storeUrl && (
            <Button
              className="self-start"
              size="xsmall"
              mode="ghost"
              variant="error"
              disabled={busy === 'store'}
              onClick={() => void saveStore(null)}
            >
              {t('raccoon.plugins.clearStoreUrl')}
            </Button>
          )}
        </div>
      </DialogModal>

      <AlertModal
        className="shadow-(--shadow-dialog)"
        open={replacing !== null}
        onOpenChange={(open) => {
          if (!open && !busy?.startsWith('market:')) setReplacing(null)
        }}
        status="warning"
        title={t('raccoon.plugins.replaceTitle', {
          name: replacing?.name ?? t('raccoon.plugins.fallbackTitle'),
        })}
        description={
          replacing
            ? t('raccoon.plugins.replaceDescription', {
                installed: replacing.installedVersion ?? '',
                source:
                  replacing.installedCatalogUrl ?? t('raccoon.plugins.unrecordedSource'),
                next: replacing.version,
              })
            : undefined
        }
        confirmLabel={
          replacing?.licenseStatus &&
          !hasUsablePluginLicense(replacing.licenseStatus.state)
            ? t('raccoon.plugins.activateNewFirst')
            : t('raccoon.plugins.confirmReplace')
        }
        isLoading={replacing !== null && busy === `market:${replacing.id}`}
        onConfirm={() => {
          const entry = replacing
          if (!entry?.replacesInstallation) return
          if (entry.licenseStatus && !hasUsablePluginLicense(entry.licenseStatus.state)) {
            setReplacing(null)
            setCardDraft('')
            setLicenseError(null)
            setLicenseTarget({
              id: entry.id,
              name: entry.name,
              state: entry.licenseStatus,
              marketSelection: entry.selection,
              catalogUrl: market?.catalogUrl,
            })
            return
          }
          void installMarket(entry, entry.replacesInstallation).then((installed) => {
            if (installed) setReplacing(null)
          })
        }}
        onCancel={() => setReplacing(null)}
      />

      <AlertModal
        className="shadow-(--shadow-dialog)"
        open={removing.length > 0}
        onOpenChange={(open) => {
          if (!open && busy?.startsWith('uninstall:') !== true) setRemoving([])
        }}
        status="error"
        title={
          removing.length === 1
            ? t('raccoon.plugins.uninstallOneTitle', {
                name: removing[0]?.name ?? t('raccoon.plugins.fallbackTitle'),
              })
            : t('raccoon.plugins.uninstallManyTitle', { n: removing.length })
        }
        description={t('raccoon.plugins.uninstallDescription')}
        confirmLabel={t('raccoon.plugins.uninstall')}
        isLoading={busy?.startsWith('uninstall:') === true}
        onConfirm={() => {
          const targets = removing.slice()
          if (targets.length === 0) return
          void run(
            `uninstall:${targets.map((item) => item.id).join(',')}`,
            async () => {
              for (const plugin of targets) {
                await pluginApi.uninstall(plugin.id)
              }
            },
            targets.length === 1
              ? `已卸载 ${targets[0].name}`
              : `已卸载 ${targets.length} 个插件`,
          ).then((removed) => {
            if (removed) {
              if (
                openedKey &&
                targets.some((item) => openedKey.endsWith(`:${item.id}`))
              ) {
                setOpenedKey(null)
              }
              setSelected(new Set())
              setRemoving([])
            }
          })
        }}
        onCancel={() => setRemoving([])}
      />
    </>
  )
}

function PluginCenterPeek({
  row,
  license,
  busy,
  licensed,
  needsLicense,
  menuItems,
  onClose,
  onOpenPlugin,
  onActivate,
  onInstallMarket,
  onReplace,
  onInstallLocal,
}: {
  row: PluginRow | null
  license: PluginLicenseStatus | undefined
  busy: string | null
  licensed: boolean
  needsLicense: boolean
  menuItems: (row: PluginRow) => MenuItem[]
  onClose: () => void
  onOpenPlugin?: (id: string) => void
  onActivate: (row: PluginRow) => void
  onInstallMarket: (entry: MarketEntry) => void
  onReplace: (entry: MarketEntry) => void
  onInstallLocal: (row: PluginRow) => void
}) {
  const t = useT()
  const presence = usePresence(row ? rowKey(row) : null, { maxExitMs: 250 })
  const shown = useLatched(row)
  if (!presence.mounted || !shown) return null

  const statusBadge = shown.plugin ? (
    <Badge
      size="small"
      color={STATE_COLORS[shown.plugin.state]}
      dot={shown.plugin.state === 'running'}
    >
      {stateLabel(t, shown.plugin.state)}
    </Badge>
  ) : shown.market?.state === 'current' ? (
    <Badge size="small" color="success">
      {t('raccoon.lab.installed')}
    </Badge>
  ) : shown.market?.state === 'update' ? (
    <Badge size="small" color="information">
      {t('raccoon.plugins.updatableBadge')}
    </Badge>
  ) : null

  const primary = (() => {
    if (shown.plugin?.source === 'workspace') return null
    if (shown.kind === 'market' && shown.market?.state === 'replace') {
      const entry = shown.market
      return (
        <Button
          size="3xsmall"
          mode="lighter"
          variant="primary"
          disabled={busy !== null}
          onClick={() => onReplace(entry)}
        >
          {t('raccoon.plugins.replaceShort')}
        </Button>
      )
    }
    if (!licensed) {
      return (
        <Button
          size="3xsmall"
          mode="lighter"
          variant="primary"
          leftIcon={<KeyIcon className="size-3.5" />}
          disabled={busy !== null}
          onClick={() => onActivate(shown)}
        >
          {t('raccoon.plugins.activateShort')}
        </Button>
      )
    }
    if (shown.kind === 'market' && shown.market && shown.market.state !== 'current') {
      const entry = shown.market
      return (
        <Button
          size="3xsmall"
          mode="lighter"
          variant="primary"
          leftIcon={<DownloadIcon className="size-3.5" />}
          isLoading={busy === `market:${shown.id}`}
          disabled={busy !== null}
          onClick={() => onInstallMarket(entry)}
        >
          {entry.state === 'update'
            ? t('raccoon.plugins.updateShort')
            : t('raccoon.plugins.installShort')}
        </Button>
      )
    }
    if (shown.plugin?.state === 'available') {
      return (
        <Button
          size="3xsmall"
          mode="lighter"
          variant="primary"
          leftIcon={<DownloadIcon className="size-3.5" />}
          isLoading={busy === `local:${shown.id}`}
          disabled={busy !== null || !shown.plugin.sourceDirectory}
          onClick={() => onInstallLocal(shown)}
        >
          {t('raccoon.plugins.installShort')}
        </Button>
      )
    }
    if (onOpenPlugin && shown.plugin?.enabled) {
      return (
        <Button
          size="3xsmall"
          mode="lighter"
          variant="primary"
          leftIcon={<ExternalLinkIcon className="size-3.5" />}
          onClick={() => onOpenPlugin(shown.id)}
        >
          {t('raccoon.plugins.openPageShort')}
        </Button>
      )
    }
    return null
  })()

  return (
    <PeekPanel
      kind="plugin"
      label={t('raccoon.plugins.peekLabel', { name: shown.name })}
      presence={presence}
    >
      <PeekHeader
        subject={rowKey(shown)}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.name}
          </h2>
        }
        status={statusBadge}
        primary={primary}
        menuItems={menuItems(shown)}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        {shown.plugin && (
          <PeekSection id="manifest" title={t('raccoon.plugins.manifestSectionTitle')}>
            <PropertySheet>
              <div className="flex flex-col gap-[2px]">
                <PluginPropertyRow
                  id="id"
                  label={t('raccoon.plugins.pluginIdLabel')}
                  value={shown.plugin.id}
                  mono
                  selectable
                />
                <PluginPropertyRow
                  id="version"
                  label={t('raccoon.plugins.colVersion')}
                  value={t('raccoon.plugins.versionDetail', {
                    version: shown.plugin.version,
                    api: shown.plugin.apiVersion,
                    minCore: shown.plugin.minCoreVersion,
                  })}
                  wrap
                />
                <PluginPropertyRow
                  id="state"
                  label={t('raccoon.profileDetails.runStatus')}
                  value={
                    shown.plugin.lastError
                      ? `${stateLabel(t, shown.plugin.state)} / ${shown.plugin.lastError}`
                      : stateLabel(t, shown.plugin.state)
                  }
                  wrap
                  selectable
                />
                {needsLicense && (
                  <PluginPropertyRow
                    id="license"
                    label={t('raccoon.plugins.licenseRowLabel')}
                    value={licenseText(license)}
                    wrap
                  />
                )}
                <PluginPropertyRow
                  id="capabilities"
                  label={t('raccoon.plugins.colCapabilities')}
                  value={capabilityText(shown.plugin.capabilities)}
                  wrap
                />
                <PluginPropertyRow
                  id="granted"
                  label={t('raccoon.plugins.grantedCapabilitiesLabel')}
                  value={
                    shown.plugin.granted.join(' / ') || t('raccoon.copyDialog.none')
                  }
                  empty={shown.plugin.granted.length === 0}
                  wrap
                />
                <PluginPropertyRow
                  id="methods"
                  label={t('raccoon.plugins.methodsLabel')}
                  value={
                    shown.plugin.methods.join(' / ') ||
                    t('raccoon.plugins.notReportedYet')
                  }
                  empty={shown.plugin.methods.length === 0}
                  wrap
                />
                <PluginPropertyRow
                  id="domains"
                  label={t('raccoon.plugins.networkDomainsLabel')}
                  value={
                    shown.plugin.permissions.networkDomains.join('、') ||
                    t('raccoon.plugins.notRequested')
                  }
                  empty={shown.plugin.permissions.networkDomains.length === 0}
                  wrap
                />
                <PluginPropertyRow
                  id="browser"
                  label={t('raccoon.plugins.browserAccessLabel')}
                  value={
                    shown.plugin.permissions.wantsBrowserAccess
                      ? t('raccoon.plugins.requested')
                      : t('raccoon.plugins.notRequested')
                  }
                />
                <PluginPropertyRow
                  id="storage"
                  label={t('raccoon.plugins.privateStorageLabel')}
                  value={
                    shown.plugin.storageDurable
                      ? t('raccoon.plugins.durableStorage')
                      : t('raccoon.plugins.ephemeralStorage')
                  }
                />
                <PluginPropertyRow
                  id="secrets"
                  label={t('raccoon.plugins.secretSlotsLabel')}
                  value={
                    shown.plugin.secretSlots.join('、') ||
                    t('raccoon.plugins.notRequested')
                  }
                  empty={shown.plugin.secretSlots.length === 0}
                  wrap
                />
              </div>
            </PropertySheet>
          </PeekSection>
        )}
        {shown.market && (
          <PeekSection id="market" title={t('raccoon.plugins.marketReleaseTitle')}>
            <PropertySheet>
              <div className="flex flex-col gap-[2px]">
                <PluginPropertyRow
                  id="market-version"
                  label={t('raccoon.plugins.marketVersionLabel')}
                  value={t('raccoon.plugins.versionDetail', {
                    version: shown.market.version,
                    api: shown.market.apiVersion,
                    minCore: shown.market.minCoreVersion,
                  })}
                  wrap
                />
                <PluginPropertyRow
                  id="install-state"
                  label={t('raccoon.plugins.installStateLabel')}
                  value={
                    shown.market.state === 'current'
                      ? t('raccoon.plugins.stateUpToDate')
                      : shown.market.state === 'replace'
                        ? t('raccoon.plugins.stateSameId', {
                            v:
                              shown.market.installedVersion ??
                              t('raccoon.plugins.unknownVersion'),
                          })
                        : shown.market.state === 'update'
                          ? t('raccoon.plugins.stateCanUpdateFrom', {
                              v:
                                shown.market.installedVersion ??
                                t('raccoon.plugins.unknownVersion'),
                            })
                          : t('raccoon.plugins.stateNotInstalled')
                  }
                  wrap
                />
                <PluginPropertyRow
                  id="size"
                  label={t('raccoon.plugins.sizeLabel')}
                  value={sizeText(shown.market.size)}
                />
                <PluginPropertyRow
                  id="market-capabilities"
                  label={t('raccoon.plugins.colCapabilities')}
                  value={capabilityText(shown.market.capabilities)}
                  wrap
                />
                <PluginPropertyRow
                  id="description"
                  label={t('raccoon.plugins.colDescription')}
                  value={shown.market.description || t('raccoon.copyDialog.none')}
                  empty={!shown.market.description}
                  wrap
                  selectable
                />
                <PluginPropertyRow
                  id="changelog"
                  label={t('raccoon.plugins.changelogLabel')}
                  value={shown.market.changelog || t('raccoon.copyDialog.none')}
                  empty={!shown.market.changelog}
                  wrap
                  selectable
                />
              </div>
            </PropertySheet>
          </PeekSection>
        )}
      </PeekBody>
    </PeekPanel>
  )
}
