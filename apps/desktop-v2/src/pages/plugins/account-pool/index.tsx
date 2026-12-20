import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  DataList,
  EmptyState,
  SegmentControl,
  Tooltip,
  cn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  formatAccountFieldDisplay,
  resolveAccountPrimaryTitle,
  resolveAccountStatusBadge,
  resolveAccountSubtitle,
  type AccountEntityRecord,
  type FieldDefinition,
  type PlatformDefinition,
  type ProfileBindingRecord,
} from '@nexus/plugin-contracts/account-pool'
import {
  entityPointerKey,
  type EntityRefRecord,
  type SemanticTone,
} from '@nexus/plugin-contracts/entity-ref'
import { useProfileUi } from '../../../entities/profile'
import { ProxyDisplayControl } from '../../../features/manage-proxies/ui/ProxyDisplayMenu'
import { labelColor } from '../../../shared/constants'
import {
  AddIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  ExternalLinkIcon,
  EyeIcon,
  KeyIcon,
  NavBrowsersIcon,
  NavExtensionsIcon,
  RefreshIcon,
  ReplaceLinkIcon,
  SearchIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip, copySecret } from '../../../shared/lib/clipboard'
import { columnChoices, setShown } from '../../../shared/lib/tableColumns'
import { useNow } from '../../../shared/lib/useNow'
import { toast } from '../../../shared/model/toast'
import {
  FilterChips,
  FilterMenu,
  type FilterChip,
  type FilterField,
} from '../../../shared/ui/filters'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import { useListLayout, type ListColumnDef } from '../../../shared/ui/listHeader'
import { LIST_ROW_HEIGHT } from '../../../shared/ui/listMetrics'
import { HeaderMenu, PageBody, PageHeader } from '../../../widgets/PageHeader'
import { openExternalUrl } from '../../../raccoon/external-url'
import {
  MAX_BATCH_PROFILES,
  ProfileBatchDialog,
  type ProfileBatchTarget,
} from '../../../raccoon/profile-batch'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useWorkspace, workspace } from '../../../raccoon/store'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import {
  DEFAULT_GENERIC_ACCOUNT_POOL_ID,
  createAccountPoolClient,
  supportsGenericAccountPool,
} from '../../../raccoon/plugins/account-pool/api'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { pluginUiIdentity } from '../../../raccoon/plugins/ui-session'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'
import { PluginRowAction } from '../PluginRowAction'
import {
  EntityCell,
  EntityPickerModal,
  entityProvidersGateKey,
  labelColorIdForTone,
  resolveEntityReferences,
  useEntityFocusNavigation,
  type LiveEntityResolution,
} from '../entity-ref'
import { PersistentHorizontalScrollbar } from '../virtual-cards/PersistentHorizontalScrollbar'
import {
  AccountPoolPeek,
  type LinkedProfileSummary,
} from './AccountPoolPeek'
import { AccountProfileBindModal } from './AccountProfileBindModal'
import { AccountSpreadsheetModal } from './AccountSpreadsheetModal'
import { DynamicAccountModal } from './DynamicAccountModal'
import { PlatformSchemaModal } from './PlatformSchemaModal'
import { computeTotpCodeSync } from './totpPreview'

function extractRefs(val: unknown): EntityRefRecord[] {
  if (!val || typeof val !== 'object') return []
  if (Array.isArray(val)) {
    return val.filter(
      (item): item is EntityRefRecord =>
        typeof item === 'object' && item !== null && 'pointer' in item,
    )
  }
  return 'pointer' in val ? [val as EntityRefRecord] : []
}

function formatReadableDatetime(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? raw : new Date(ms).toLocaleString()
}

function ToneChip({
  label,
  tone,
}: {
  label: string
  tone?: SemanticTone | null
}) {
  const colorId = labelColorIdForTone(tone)
  return (
    <span
      style={colorId ? ({ '--label': labelColor(colorId) } as CSSProperties) : undefined}
      className={cn(
        'forced-edge inline-flex max-w-full min-w-0 shrink items-center rounded-chip-sm px-1.5 py-0.5 align-middle text-secondary',
        colorId ? 'label-chip' : 'bg-bg-on-tile text-text-sub-600',
      )}
    >
      <span className="truncate">{label}</span>
    </span>
  )
}

function SecretMaskedCell({
  value,
  label,
  copyable,
}: {
  value: string | null
  label: string
  copyable: boolean
}) {
  if (!value) {
    return <span className="text-secondary text-text-soft-400">—</span>
  }
  return (
    <div className="group/cell flex min-w-0 items-center gap-1">
      <span className="mono min-w-0 truncate text-secondary text-text-soft-400">
        ••••••••
      </span>
      {copyable && (
        <span className="shrink-0 opacity-0 transition-hover group-hover/cell:opacity-100 group-focus-within/cell:opacity-100">
          <PluginRowAction
            label={`复制 ${label}`}
            icon={<CopyIcon className="size-3.5" />}
            onClick={() => {
              void copySecret(value).then(
                () => toast.ok(`${label}已复制`),
                (cause) => toast.fail({ title: `${label}复制失败`, detail: cause }),
              )
            }}
          />
        </span>
      )}
    </div>
  )
}

/**
 * Renders live 6-digit OTP code + subtle countdown timer for `totp` fields.
 * Never renders or copies the raw Base32 secret.
 */
function TotpInlineCell({
  seed,
  label,
  copyable,
  nowMs,
}: {
  seed: string | null
  label: string
  copyable: boolean
  nowMs: number
}) {
  if (!seed) {
    return <span className="text-secondary text-text-soft-400">—</span>
  }
  const otp = computeTotpCodeSync(seed, nowMs)
  if (!otp) {
    return (
      <Badge size="small" color="error">
        密钥格式有误
      </Badge>
    )
  }

  const triggerCopy = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation()
    if (!copyable) return
    void clip.write(otp.code).then(
      () => toast.ok(`${label}动态码已复制`),
      (cause) => toast.fail({ title: '复制动态码失败', detail: cause }),
    )
  }

  return (
    <div className="flex min-w-0 items-center">
      <Tooltip
        warm={false}
        content={
          copyable
            ? `点击复制 ${label} 动态码 (${otp.remainingSeconds}s 后刷新)`
            : `${otp.remainingSeconds}s 后刷新`
        }
      >
        <div
          role={copyable ? 'button' : undefined}
          tabIndex={copyable ? 0 : undefined}
          data-totp-cell
          aria-label={copyable ? `复制${label}动态验证码 ${otp.code}` : undefined}
          onClick={copyable ? triggerCopy : undefined}
          onKeyDown={
            copyable
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    triggerCopy(e)
                  }
                }
              : undefined
          }
          className={cn(
            '-mx-1.5 inline-flex items-center gap-1.5 rounded-chip-sm px-1.5 py-0.5 tabular-nums transition-hover focus-ring',
            copyable && 'cursor-pointer hover:bg-bg-hover',
          )}
        >
          <span className="mono text-secondary font-medium text-text-strong-950">
            {otp.formatted}
          </span>
          <span
            data-totp-countdown
            data-expiring={otp.remainingSeconds <= 5 ? '' : undefined}
            className={
              otp.remainingSeconds <= 5
                ? 'rounded-chip-sm bg-error-tint px-1 py-0.5 text-micro font-semibold text-error-text'
                : 'text-micro text-text-soft-400'
            }
          >
            {`${otp.remainingSeconds}s`}
          </span>
        </div>
      </Tooltip>
    </div>
  )
}

function AccountLinkedProfilesCell({
  items,
  disabled,
  onManage,
}: {
  items: readonly LinkedProfileSummary[]
  disabled: boolean
  onManage: () => void
}) {
  if (items.length === 0) {
    return (
      <Button
        size="3xsmall"
        mode="ghost"
        variant="neutral"
        static
        disabled={disabled}
        className="-mx-1 text-secondary text-text-soft-400 hover:text-text-sub-600"
        onClick={(e) => {
          e.stopPropagation()
          onManage()
        }}
      >
        未关联
      </Button>
    )
  }

  const primary = items[0]!
  return (
    <div className="flex max-w-full min-w-0 items-center gap-1 overflow-hidden">
      <Tooltip
        warm={false}
        content={
          primary.connectionId
            ? `点击跳转窗口配置: ${primary.profileName}`
            : primary.profileName
        }
      >
        <Button
          size="3xsmall"
          mode="stroke"
          variant="neutral"
          static
          disabled={disabled}
          leftIcon={<NavBrowsersIcon className="size-3.5" />}
          onClick={(e) => {
            e.stopPropagation()
            if (primary.connectionId) {
              void selectNativeWorkspace(primary.connectionId, {
                section: 'profiles',
              }).then((moved) => {
                if (moved) {
                  useProfileUi.getState().openPeek(primary.profileId)
                }
              })
            } else {
              onManage()
            }
          }}
        >
          <span className="block max-w-[120px] truncate">{primary.profileName}</span>
        </Button>
      </Tooltip>
      {items.length > 1 && (
        <Button
          size="3xsmall"
          mode="ghost"
          variant="neutral"
          static
          disabled={disabled}
          className="shrink-0 tabular-nums"
          onClick={(e) => {
            e.stopPropagation()
            onManage()
          }}
        >
          {`+${items.length - 1}`}
        </Button>
      )}
    </div>
  )
}

export function AccountPoolPage({
  pluginId = DEFAULT_GENERIC_ACCOUNT_POOL_ID,
  connectionId = null,
  onManage,
}: {
  pluginId?: string
  connectionId?: string | null
  onManage: () => void
}) {
  const nowMs = useNow(1000)
  const native = isNativeRaccoon()
  const plugins = usePluginCatalog((state) => state.plugins)
  const plugin = plugins.find((item) => item.id === pluginId)
  const providerGate = useMemo(() => entityProvidersGateKey(plugins), [plugins])
  const workspaceState = useWorkspace()

  const identity = plugin ? (pluginUiIdentity(plugin) ?? undefined) : undefined
  const client = useMemo(
    () => createAccountPoolClient(pluginId, identity),
    [pluginId, identity],
  )
  const ready = native && supportsGenericAccountPool(plugin)

  const [platforms, setPlatforms] = useState<PlatformDefinition[]>([])
  const [accounts, setAccounts] = useState<AccountEntityRecord[]>([])
  const [bindings, setBindings] = useState<ProfileBindingRecord[]>([])
  const [storageDurable, setStorageDurable] = useState(true)
  const [resolutions, setResolutions] = useState<Record<string, LiveEntityResolution>>({})

  const [activePlatformTab, setActivePlatformTab] = useState<string>('all')
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<string | null>(null)
  const [bindingFilter, setBindingFilter] = useState<'bound' | 'unbound' | null>(null)
  const [totpFilter, setTotpFilter] = useState<'has_totp' | 'no_totp' | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [schemaModal, setSchemaModal] = useState<{
    open: boolean
    platform: PlatformDefinition | null
  }>({ open: false, platform: null })
  const [accountModal, setAccountModal] = useState<{
    open: boolean
    account: AccountEntityRecord | null
  }>({ open: false, account: null })
  const [spreadsheetOpen, setSpreadsheetOpen] = useState(false)
  const [bindingAccount, setBindingAccount] = useState<AccountEntityRecord | null>(null)
  const [removingAccounts, setRemovingAccounts] = useState<AccountEntityRecord[]>([])
  const [removingPlatform, setRemovingPlatform] = useState<PlatformDefinition | null>(
    null,
  )
  const [quickPickState, setQuickPickState] = useState<{
    account: AccountEntityRecord
    platform: PlatformDefinition
    field: FieldDefinition
  } | null>(null)
  const [batchEntityPickField, setBatchEntityPickField] = useState<{
    platform: PlatformDefinition
    field: FieldDefinition
  } | null>(null)
  const [batchProfilesTargets, setBatchProfilesTargets] = useState<
    ProfileBatchTarget[] | null
  >(null)
  const [mutating, setMutating] = useState(false)

  const refresh = useCallback(async () => {
    if (!ready) return
    setLoading(true)
    setError(null)
    try {
      const data = await client.listAllAccounts()
      setPlatforms(data.platforms)
      setAccounts(data.accounts)
      setBindings(data.bindings)
      setStorageDurable(data.storageDurable)
      setLoadedOnce(true)
      setError(null)
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev
        const valid = new Set(data.accounts.map((a) => a.id))
        const next = new Set<string>()
        for (const id of prev) {
          if (valid.has(id)) next.add(id)
        }
        return next
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '账号池数据读取失败')
      toast.fail({ title: '账号池数据读取失败', detail: cause })
    } finally {
      setLoading(false)
    }
  }, [ready, client])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (accounts.length === 0) {
      setResolutions({})
      return
    }
    const platformMap = new Map(platforms.map((p) => [p.id, p]))
    const allRefs: EntityRefRecord[] = []
    for (const acc of accounts) {
      const plat = platformMap.get(acc.platformId)
      if (!plat) continue
      for (const f of plat.fields) {
        if (f.type === 'entity_ref') {
          allRefs.push(...extractRefs(acc.values[f.id]))
        }
      }
    }
    if (allRefs.length === 0) {
      setResolutions({})
      return
    }
    let active = true
    void resolveEntityReferences(plugins, allRefs).then((resolved) => {
      if (active) setResolutions(resolved)
    })
    return () => {
      active = false
    }
  }, [accounts, platforms, plugins, providerGate])

  const clearDimensionFilters = useCallback(() => {
    setStatusFilter(null)
    setBindingFilter(null)
    setTotpFilter(null)
  }, [])

  useEntityFocusNavigation(
    pluginId,
    useCallback(
      (pointer) => {
        setActivePlatformTab('all')
        setKeyword('')
        clearDimensionFilters()
        setOpenedId(pointer.entityId)
        focusPluginRow(pointer.entityId)
      },
      [clearDimensionFilters],
    ),
  )

  const platformById = useMemo(
    () => new Map(platforms.map((p) => [p.id, p])),
    [platforms],
  )

  const selectedPlatform =
    activePlatformTab === 'all' ? null : (platformById.get(activePlatformTab) ?? null)

  useEffect(() => {
    if (activePlatformTab !== 'all' && !platformById.has(activePlatformTab)) {
      setActivePlatformTab('all')
    }
  }, [activePlatformTab, platformById])

  const accountCountsByPlatform = useMemo(() => {
    const counts = new Map<string, number>()
    for (const a of accounts) {
      counts.set(a.platformId, (counts.get(a.platformId) ?? 0) + 1)
    }
    return counts
  }, [accounts])

  const occupancyByPointerKey = useMemo(() => {
    const map: Record<string, number> = {}
    for (const acc of accounts) {
      const plat = platformById.get(acc.platformId)
      if (!plat) continue
      for (const f of plat.fields) {
        if (f.type !== 'entity_ref') continue
        for (const ref of extractRefs(acc.values[f.id])) {
          const k = entityPointerKey(ref.pointer)
          map[k] = (map[k] ?? 0) + 1
        }
      }
    }
    return map
  }, [accounts, platformById])

  const linkedProfilesByAccount = useMemo(() => {
    const profileMap = new Map(workspaceState.profiles.map((p) => [p.id, p]))
    const connMap = new Map(workspaceState.connections.map((c) => [c.id, c.name]))
    const result = new Map<string, LinkedProfileSummary[]>()

    for (const b of bindings) {
      const p = profileMap.get(b.windowId)
      const list = result.get(b.accountId) ?? []
      list.push({
        profileId: b.windowId,
        profileName: p?.name ?? `Profile ${b.windowId.slice(0, 8)}`,
        connectionId: p?.connectionId ?? null,
        workspaceName: p ? (connMap.get(p.connectionId) ?? null) : null,
      })
      result.set(b.accountId, list)
    }
    return result
  }, [bindings, workspaceState.profiles, workspaceState.connections])

  const accountHasTotp = useCallback(
    (acc: AccountEntityRecord, plat: PlatformDefinition): boolean =>
      plat.fields.some(
        (f) =>
          f.type === 'totp' &&
          typeof acc.values[f.id] === 'string' &&
          (acc.values[f.id] as string).length > 0,
      ),
    [],
  )

  const tabAccounts = useMemo(
    () =>
      accounts.filter((acc) => {
        if (!platformById.has(acc.platformId)) return false
        if (selectedPlatform && acc.platformId !== selectedPlatform.id) return false
        return true
      }),
    [accounts, platformById, selectedPlatform],
  )

  const filteredAccounts = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return tabAccounts.filter((acc) => {
      const plat = platformById.get(acc.platformId)
      if (!plat) return false
      if (statusFilter && acc.statusCode !== statusFilter) return false
      const boundCount = linkedProfilesByAccount.get(acc.id)?.length ?? 0
      if (bindingFilter === 'bound' && boundCount === 0) return false
      if (bindingFilter === 'unbound' && boundCount > 0) return false
      if (totpFilter !== null) {
        const has2fa = accountHasTotp(acc, plat)
        if (totpFilter === 'has_totp' && !has2fa) return false
        if (totpFilter === 'no_totp' && has2fa) return false
      }
      if (q) {
        const hitPlatform = plat.name.toLowerCase().includes(q)
        const hitProfile = (linkedProfilesByAccount.get(acc.id) ?? []).some((p) =>
          p.profileName.toLowerCase().includes(q),
        )
        const hitField = plat.fields.some((f) => {
          if (f.type === 'secret' || f.type === 'totp') return false
          const text = formatAccountFieldDisplay(f, acc.values[f.id])
          return text ? text.toLowerCase().includes(q) : false
        })
        if (!hitPlatform && !hitProfile && !hitField) return false
      }
      return true
    })
  }, [
    tabAccounts,
    platformById,
    statusFilter,
    bindingFilter,
    totpFilter,
    keyword,
    linkedProfilesByAccount,
    accountHasTotp,
  ])

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === openedId) ?? null,
    [accounts, openedId],
  )
  const activeAccountPlatform = activeAccount
    ? (platformById.get(activeAccount.platformId) ?? null)
    : null

  const selectedAccounts = useMemo(
    () => accounts.filter((a) => selectedIds.has(a.id)),
    [accounts, selectedIds],
  )

  const sharedBatchPlatform = useMemo(() => {
    if (selectedAccounts.length === 0) return null
    const firstId = selectedAccounts[0]!.platformId
    if (selectedAccounts.some((a) => a.platformId !== firstId)) return null
    return platformById.get(firstId) ?? null
  }, [selectedAccounts, platformById])

  const copyPlain = useCallback((text: string, label: string) => {
    void clip.write(text).then(
      () => toast.ok(`${label}已复制`),
      (cause) => toast.fail({ title: `${label}复制失败`, detail: cause }),
    )
  }, [])

  const quickUpdateEntityField = useCallback(
    async (
      acc: AccountEntityRecord,
      plat: PlatformDefinition,
      field: FieldDefinition,
      nextVal: EntityRefRecord | EntityRefRecord[] | null,
      confirmShared = false,
    ) => {
      setMutating(true)
      try {
        const res = await client.saveAccount({
          id: acc.id,
          platformId: plat.id,
          statusCode: acc.statusCode,
          values: {
            ...acc.values,
            [field.id]: nextVal,
          },
          expectedRevision: acc.revision,
          confirmSharedEntities: confirmShared,
        })
        if (res.outcome === 'shared_entity_conflict') {
          toast.info(
            `所选关联项已被 ${res.conflicts[0]?.conflictingAccountTitles.join('、')} 使用，请在编辑窗口确认共用`,
          )
          setAccountModal({ open: true, account: acc })
          return
        }
        toast.saved('关联已更新')
        await refresh()
      } catch (cause) {
        toast.fail({ title: '更新关联失败', detail: cause })
      } finally {
        setMutating(false)
      }
    },
    [client, refresh],
  )

  if (!native) {
    return (
      <PluginUnavailableView
        title={plugin?.name ?? '账号池'}
        heading="网页预览未连接原生插件进程"
        hint="账号池不会在浏览器预览中伪造本地私有存储结果；请在 Raccoon 桌面工作台中启用插件后创建平台与账号。"
        onManage={onManage}
      />
    )
  }

  if (!ready) {
    return (
      <PluginUnavailableView
        title={plugin?.name ?? '账号池'}
        heading="账号池插件未就绪"
        hint="请确认插件已启用并完成启动握手，且支持动态平台与实体引用协议。"
        onManage={onManage}
      />
    )
  }

  return (
    <>
      <AccountPoolTabView
        key={selectedPlatform?.id ?? 'all'}
        title={plugin?.name ?? '账号池'}
        platforms={platforms}
        platformById={platformById}
        selectedPlatform={selectedPlatform}
        activePlatformTab={activePlatformTab}
        onChangePlatformTab={(next) => {
          setActivePlatformTab(next)
          setStatusFilter(null)
        }}
        accounts={accounts}
        tabAccounts={tabAccounts}
        filteredAccounts={filteredAccounts}
        accountCountsByPlatform={accountCountsByPlatform}
        linkedProfilesByAccount={linkedProfilesByAccount}
        resolutions={resolutions}
        nowMs={nowMs}
        keyword={keyword}
        onChangeKeyword={setKeyword}
        statusFilter={statusFilter}
        onChangeStatusFilter={setStatusFilter}
        totpFilter={totpFilter}
        onChangeTotpFilter={setTotpFilter}
        bindingFilter={bindingFilter}
        onChangeBindingFilter={setBindingFilter}
        onClearDimensionFilters={clearDimensionFilters}
        accountHasTotp={accountHasTotp}
        storageDurable={storageDurable}
        error={error}
        loading={loading}
        loadedOnce={loadedOnce}
        mutating={mutating}
        selectedIds={selectedIds}
        onSelectedChange={setSelectedIds}
        selectedAccounts={selectedAccounts}
        sharedBatchPlatform={sharedBatchPlatform}
        activeAccount={activeAccount}
        activeAccountPlatform={activeAccountPlatform}
        onOpenAccount={(id) => setOpenedId(id)}
        onClosePeek={() => {
          const prev = activeAccount?.id
          setOpenedId(null)
          focusPluginRow(prev)
        }}
        onRefresh={() => void refresh()}
        onOpenCreatePlatform={() => setSchemaModal({ open: true, platform: null })}
        onOpenEditPlatform={(plat) => setSchemaModal({ open: true, platform: plat })}
        onRequestDeletePlatform={(plat) => setRemovingPlatform(plat)}
        onOpenSpreadsheet={() => setSpreadsheetOpen(true)}
        onOpenAccountModal={(acc) => setAccountModal({ open: true, account: acc })}
        onOpenBindingModal={(acc) => setBindingAccount(acc)}
        onRequestDeleteAccounts={(targets) => setRemovingAccounts(targets)}
        onOpenQuickPick={(state) => setQuickPickState(state)}
        onQuickUpdateEntityField={quickUpdateEntityField}
        onOpenBatchEntityPick={(state) => setBatchEntityPickField(state)}
        onOpenBatchProfiles={(targets) => setBatchProfilesTargets(targets)}
        copyPlain={copyPlain}
      />

      {schemaModal.open && (
        <PlatformSchemaModal
          open={schemaModal.open}
          platform={schemaModal.platform}
          accountCount={
            schemaModal.platform
              ? (accountCountsByPlatform.get(schemaModal.platform.id) ?? 0)
              : 0
          }
          onClose={() => setSchemaModal({ open: false, platform: null })}
          onDeletePlatform={(platId) => {
            const found = platformById.get(platId)
            if (found) setRemovingPlatform(found)
          }}
          onSave={async (input) => {
            const res = await client.savePlatform(input)
            toast.saved('平台配置已保存')
            await refresh()
            setActivePlatformTab(res.platform.id)
          }}
        />
      )}

      {accountModal.open && platforms.length > 0 && (
        <DynamicAccountModal
          open={accountModal.open}
          platforms={platforms}
          initialPlatformId={selectedPlatform?.id ?? platforms[0]!.id}
          account={accountModal.account}
          resolutions={resolutions}
          occupancyByPointerKey={occupancyByPointerKey}
          onClose={() => setAccountModal({ open: false, account: null })}
          onSubmit={async (input) => {
            const res = await client.saveAccount(input)
            if (res.outcome === 'saved') {
              toast.saved(input.id ? '账号修改已保存' : '账号已创建')
              await refresh()
            }
            return res
          }}
        />
      )}

      {spreadsheetOpen && platforms.length > 0 && (
        <AccountSpreadsheetModal
          open={spreadsheetOpen}
          platforms={platforms}
          initialPlatformId={selectedPlatform?.id ?? platforms[0]!.id}
          selectedAccountIds={[...selectedIds]}
          client={client}
          onImported={() => {
            toast.saved('表格导入已提交')
            void refresh()
          }}
          onClose={() => setSpreadsheetOpen(false)}
        />
      )}

      {bindingAccount && (
        <AccountProfileBindModal
          open
          accountId={bindingAccount.id}
          accountTitle={
            platformById.has(bindingAccount.platformId)
              ? resolveAccountPrimaryTitle(
                  platformById.get(bindingAccount.platformId)!,
                  bindingAccount,
                )
              : bindingAccount.id
          }
          connectionId={connectionId}
          bindings={bindings}
          linkedProfiles={linkedProfilesByAccount.get(bindingAccount.id) ?? []}
          client={client}
          onSaved={() => {
            toast.saved('窗口配置关联已更新')
            void refresh()
          }}
          onClose={() => setBindingAccount(null)}
        />
      )}

      {quickPickState && (
        <EntityPickerModal
          open
          title={`关联 ${quickPickState.field.label}`}
          cardinality={quickPickState.field.entityRefConfig?.cardinality ?? 'one'}
          filter={quickPickState.field.entityRefConfig?.filter ?? null}
          initialSelection={extractRefs(
            quickPickState.account.values[quickPickState.field.id],
          )}
          occupancyByPointerKey={occupancyByPointerKey}
          onClose={() => setQuickPickState(null)}
          onConfirm={(chosen) => {
            const { account, platform, field } = quickPickState
            setQuickPickState(null)
            const cardinality = field.entityRefConfig?.cardinality ?? 'one'
            void quickUpdateEntityField(
              account,
              platform,
              field,
              cardinality === 'one' ? (chosen[0] ?? null) : chosen,
            )
          }}
        />
      )}

      {batchEntityPickField && (
        <EntityPickerModal
          open
          title={`批量分配 ${batchEntityPickField.field.label} (${selectedAccounts.length} 个账号)`}
          cardinality={batchEntityPickField.field.entityRefConfig?.cardinality ?? 'one'}
          filter={batchEntityPickField.field.entityRefConfig?.filter ?? null}
          occupancyByPointerKey={occupancyByPointerKey}
          onClose={() => setBatchEntityPickField(null)}
          onConfirm={(chosen) => {
            const { platform, field } = batchEntityPickField
            setBatchEntityPickField(null)
            const cardinality = field.entityRefConfig?.cardinality ?? 'one'
            const nextVal = cardinality === 'one' ? (chosen[0] ?? null) : chosen
            setMutating(true)
            void client
              .batchUpdate({
                accountIds: selectedAccounts.map((a) => a.id),
                entityFieldPatch: {
                  platformId: platform.id,
                  fieldId: field.id,
                  value: nextVal,
                  confirmSharedEntities: true,
                },
              })
              .then(
                () => {
                  toast.saved('已完成批量实体关联更新')
                  return refresh()
                },
                (cause) => toast.fail({ title: '批量更新失败', detail: cause }),
              )
              .finally(() => setMutating(false))
          }}
        />
      )}

      {batchProfilesTargets && (
        <ProfileBatchDialog
          open
          targets={batchProfilesTargets}
          defaultConnectionId={connectionId}
          settings={
            sharedBatchPlatform?.name === 'Vinted' ||
            sharedBatchPlatform?.name === 'Poshmark'
              ? { platform: sharedBatchPlatform.name }
              : undefined
          }
          onOpenChange={(open) => {
            if (!open) setBatchProfilesTargets(null)
          }}
          onBind={async (targetId, profileId) => {
            const res = await client.bindProfile(targetId, profileId, true)
            if (res.outcome !== 'bound') {
              throw new Error('无法完成新建窗口配置的账号绑定')
            }
          }}
          onResults={async (items) => {
            const doneIds = new Set(
              items.filter((i) => i.status === 'complete').map((i) => i.targetId),
            )
            setSelectedIds((prev) => {
              const next = new Set<string>()
              for (const id of prev) {
                if (!doneIds.has(id)) next.add(id)
              }
              return next
            })
            await Promise.all([refresh(), workspace.refresh()])
          }}
        />
      )}

      <AlertModal
        open={removingAccounts.length > 0}
        status="error"
        title={
          removingAccounts.length === 1
            ? '删除账号'
            : `删除 ${removingAccounts.length} 个账号`
        }
        description="删除账号将同步清除其与浏览器窗口配置的绑定关系；已关联的其他插件原数据（如代理节点或虚拟卡）本身不会被删除。"
        confirmLabel="删除账号"
        isLoading={mutating}
        onOpenChange={(open) => {
          if (!open && !mutating) setRemovingAccounts([])
        }}
        onConfirm={() => {
          const ids = removingAccounts.map((a) => a.id)
          setMutating(true)
          void client
            .removeAccounts(ids)
            .then(
              () => {
                setRemovingAccounts([])
                if (openedId && ids.includes(openedId)) setOpenedId(null)
                toast.saved('账号已删除')
                return refresh()
              },
              (cause) => toast.fail({ title: '删除账号失败', detail: cause }),
            )
            .finally(() => setMutating(false))
        }}
      />

      <AlertModal
        open={removingPlatform !== null}
        status="error"
        title={removingPlatform ? `删除平台「${removingPlatform.name}」` : '删除平台'}
        description={
          removingPlatform
            ? `该操作不可撤销，将一并移除该平台下的 ${accountCountsByPlatform.get(removingPlatform.id) ?? 0} 个账号及其所有窗口配置绑定。`
            : undefined
        }
        confirmLabel="确认删除平台"
        isLoading={mutating}
        onOpenChange={(open) => {
          if (!open && !mutating) setRemovingPlatform(null)
        }}
        onConfirm={() => {
          if (!removingPlatform) return
          const targetId = removingPlatform.id
          setMutating(true)
          void client
            .removePlatform(targetId, true)
            .then(
              () => {
                setRemovingPlatform(null)
                setActivePlatformTab('all')
                toast.saved('平台配置已删除')
                return refresh()
              },
              (cause) => toast.fail({ title: '删除平台失败', detail: cause }),
            )
            .finally(() => setMutating(false))
        }}
      />
    </>
  )
}

function AccountPoolTabView({
  title,
  platforms,
  platformById,
  selectedPlatform,
  activePlatformTab,
  onChangePlatformTab,
  accounts,
  tabAccounts,
  filteredAccounts,
  accountCountsByPlatform,
  linkedProfilesByAccount,
  resolutions,
  nowMs,
  keyword,
  onChangeKeyword,
  statusFilter,
  onChangeStatusFilter,
  totpFilter,
  onChangeTotpFilter,
  bindingFilter,
  onChangeBindingFilter,
  onClearDimensionFilters,
  accountHasTotp,
  storageDurable,
  error,
  loading,
  loadedOnce,
  mutating,
  selectedIds,
  onSelectedChange,
  selectedAccounts,
  sharedBatchPlatform,
  activeAccount,
  activeAccountPlatform,
  onOpenAccount,
  onClosePeek,
  onRefresh,
  onOpenCreatePlatform,
  onOpenEditPlatform,
  onRequestDeletePlatform,
  onOpenSpreadsheet,
  onOpenAccountModal,
  onOpenBindingModal,
  onRequestDeleteAccounts,
  onOpenQuickPick,
  onQuickUpdateEntityField,
  onOpenBatchEntityPick,
  onOpenBatchProfiles,
  copyPlain,
}: {
  title: string
  platforms: readonly PlatformDefinition[]
  platformById: ReadonlyMap<string, PlatformDefinition>
  selectedPlatform: PlatformDefinition | null
  activePlatformTab: string
  onChangePlatformTab: (next: string) => void
  accounts: readonly AccountEntityRecord[]
  tabAccounts: readonly AccountEntityRecord[]
  filteredAccounts: readonly AccountEntityRecord[]
  accountCountsByPlatform: ReadonlyMap<string, number>
  linkedProfilesByAccount: ReadonlyMap<string, readonly LinkedProfileSummary[]>
  resolutions: Readonly<Record<string, LiveEntityResolution>>
  nowMs: number
  keyword: string
  onChangeKeyword: (next: string) => void
  statusFilter: string | null
  onChangeStatusFilter: (next: string | null) => void
  totpFilter: 'has_totp' | 'no_totp' | null
  onChangeTotpFilter: (next: 'has_totp' | 'no_totp' | null) => void
  bindingFilter: 'bound' | 'unbound' | null
  onChangeBindingFilter: (next: 'bound' | 'unbound' | null) => void
  onClearDimensionFilters: () => void
  accountHasTotp: (acc: AccountEntityRecord, plat: PlatformDefinition) => boolean
  storageDurable: boolean
  error: string | null
  loading: boolean
  loadedOnce: boolean
  mutating: boolean
  selectedIds: ReadonlySet<string>
  onSelectedChange: (next: Set<string>) => void
  selectedAccounts: readonly AccountEntityRecord[]
  sharedBatchPlatform: PlatformDefinition | null
  activeAccount: AccountEntityRecord | null
  activeAccountPlatform: PlatformDefinition | null
  onOpenAccount: (id: string) => void
  onClosePeek: () => void
  onRefresh: () => void
  onOpenCreatePlatform: () => void
  onOpenEditPlatform: (plat: PlatformDefinition) => void
  onRequestDeletePlatform: (plat: PlatformDefinition) => void
  onOpenSpreadsheet: () => void
  onOpenAccountModal: (acc: AccountEntityRecord | null) => void
  onOpenBindingModal: (acc: AccountEntityRecord) => void
  onRequestDeleteAccounts: (targets: AccountEntityRecord[]) => void
  onOpenQuickPick: (state: {
    account: AccountEntityRecord
    platform: PlatformDefinition
    field: FieldDefinition
  }) => void
  onQuickUpdateEntityField: (
    acc: AccountEntityRecord,
    plat: PlatformDefinition,
    field: FieldDefinition,
    nextVal: EntityRefRecord | EntityRefRecord[] | null,
  ) => Promise<void>
  onOpenBatchEntityPick: (state: {
    platform: PlatformDefinition
    field: FieldDefinition
  }) => void
  onOpenBatchProfiles: (targets: ProfileBatchTarget[]) => void
  copyPlain: (text: string, label: string) => void
}) {
  const t = useT()
  const [filterOpen, setFilterOpen] = useState(false)
  const baseBottomInset = useListEndRoom(selectedIds.size > 0)
  const bottomInset = Math.max(baseBottomInset, 12)

  const renderFieldCell = useCallback(
    (
      row: AccountEntityRecord,
      plat: PlatformDefinition,
      field: FieldDefinition,
      isTitleCol: boolean,
    ) => {
      const val = row.values[field.id]

      if (field.type === 'secret') {
        return (
          <SecretMaskedCell
            value={typeof val === 'string' ? val : null}
            label={field.label}
            copyable={field.copyable}
          />
        )
      }

      if (field.type === 'totp') {
        return (
          <TotpInlineCell
            seed={typeof val === 'string' && val.length > 0 ? val : null}
            label={field.label}
            copyable={field.copyable}
            nowMs={nowMs}
          />
        )
      }

      if (field.type === 'entity_ref') {
        const cardinality = field.entityRefConfig?.cardinality ?? 'one'
        return (
          <div
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="flex min-w-0 items-center"
          >
            <EntityCell
              value={
                val as
                  | EntityRefRecord
                  | readonly EntityRefRecord[]
                  | null
                  | undefined
              }
              resolutions={resolutions}
              emptyLabel="未关联"
              disabled={mutating}
              onPick={() =>
                onOpenQuickPick({
                  account: row,
                  platform: plat,
                  field,
                })
              }
              onUnlinkOne={(target) => {
                if (cardinality === 'one') {
                  void onQuickUpdateEntityField(row, plat, field, null)
                } else {
                  const remaining = extractRefs(val).filter(
                    (r) =>
                      entityPointerKey(r.pointer) !==
                      entityPointerKey(target.pointer),
                  )
                  void onQuickUpdateEntityField(row, plat, field, remaining)
                }
              }}
            />
          </div>
        )
      }

      if (field.type === 'boolean') {
        const boolVal = Boolean(val)
        return (
          <ToneChip label={boolVal ? '是' : '否'} tone={boolVal ? 'success' : 'neutral'} />
        )
      }

      if (field.type === 'select') {
        if (typeof val !== 'string' || !val) {
          return <span className="text-secondary text-text-soft-400">—</span>
        }
        const opt = field.options.find((o) => o.value === val)
        const text = opt?.label ?? val
        return (
          <div className="group/cell flex min-w-0 items-center gap-1">
            <ToneChip label={text} tone={opt?.tone ?? 'neutral'} />
            {field.copyable && (
              <span className="shrink-0 opacity-0 transition-hover group-hover/cell:opacity-100 group-focus-within/cell:opacity-100">
                <PluginRowAction
                  label={`复制 ${field.label}`}
                  icon={<CopyIcon className="size-3.5" />}
                  onClick={() => copyPlain(text, field.label)}
                />
              </span>
            )}
          </div>
        )
      }

      if (field.type === 'multi_select') {
        const selected = Array.isArray(val) ? (val as string[]) : []
        if (selected.length === 0) {
          return <span className="text-secondary text-text-soft-400">—</span>
        }
        return (
          <div className="flex min-w-0 items-center gap-1 overflow-hidden">
            {selected.slice(0, 2).map((v) => {
              const opt = field.options.find((o) => o.value === v)
              return (
                <ToneChip
                  key={v}
                  label={opt?.label ?? v}
                  tone={opt?.tone ?? 'neutral'}
                />
              )
            })}
            {selected.length > 2 && (
              <span className="shrink-0 text-micro text-text-sub-600 tabular-nums">
                {`+${selected.length - 2}`}
              </span>
            )}
          </div>
        )
      }

      const formatted =
        field.type === 'datetime'
          ? formatReadableDatetime(val)
          : formatAccountFieldDisplay(field, val)

      if (!formatted) {
        return <span className="text-secondary text-text-soft-400">—</span>
      }

      return (
        <div className="group/cell flex min-w-0 items-center gap-1">
          <Tooltip content={formatted} whenTruncated warm={false}>
            <span
              className={`min-w-0 truncate ${
                field.type === 'number' || field.type === 'url' ? 'mono ' : ''
              }${
                isTitleCol
                  ? 'text-ui text-text-strong-950'
                  : 'text-secondary text-text-sub-600'
              }`}
            >
              {formatted}
            </span>
          </Tooltip>
          <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-hover group-hover/cell:opacity-100 group-focus-within/cell:opacity-100">
            {field.type === 'url' && typeof val === 'string' && (
              <PluginRowAction
                label={`打开 ${field.label}`}
                icon={<ExternalLinkIcon className="size-3.5" />}
                onClick={() => {
                  void openExternalUrl(val).catch((cause) =>
                    toast.fail({ title: '打开链接失败', detail: cause }),
                  )
                }}
              />
            )}
            {field.copyable && (
              <PluginRowAction
                label={`复制 ${field.label}`}
                icon={<CopyIcon className="size-3.5" />}
                onClick={() => copyPlain(formatted, field.label)}
              />
            )}
          </span>
        </div>
      )
    },
    [nowMs, resolutions, mutating, copyPlain, onOpenQuickPick, onQuickUpdateEntityField],
  )

  const columnDefs = useMemo<readonly ListColumnDef<string, AccountEntityRecord>[]>(() => {
    const optional = { shown: true, hideable: true, movable: true } as const

    if (selectedPlatform) {
      const titleField = selectedPlatform.fields.find(
        (f) => f.id === selectedPlatform.displayRule.titleFieldId,
      )
      const otherFields = selectedPlatform.fields.filter((f) => f.id !== titleField?.id)
      const orderedFields = titleField ? [titleField, ...otherFields] : otherFields

      const fieldCols: ListColumnDef<string, AccountEntityRecord>[] = orderedFields.map(
        (field, idx) => ({
          id: `field_${field.id}`,
          title: () => field.label,
          need:
            idx === 0
              ? 188
              : field.type === 'totp'
                ? 136
                : field.type === 'secret'
                  ? 112
                  : field.type === 'entity_ref'
                    ? 176
                    : 144,
          min: idx === 0 ? 132 : 84,
          max: idx === 0 ? 340 : 320,
          shown: true,
          hideable: idx !== 0,
          movable: idx !== 0,
          text:
            field.type === 'secret' || field.type === 'totp' || field.type === 'entity_ref'
              ? undefined
              : (row) => formatAccountFieldDisplay(field, row.values[field.id]) ?? '',
          compare:
            field.type === 'secret' || field.type === 'totp' || field.type === 'entity_ref'
              ? undefined
              : (a, b) =>
                  (formatAccountFieldDisplay(field, a.values[field.id]) ?? '').localeCompare(
                    formatAccountFieldDisplay(field, b.values[field.id]) ?? '',
                  ),
          cell: (row) => renderFieldCell(row, selectedPlatform, field, idx === 0),
        }),
      )

      return [
        ...fieldCols,
        {
          ...optional,
          id: 'status',
          title: () => '状态',
          need: 92,
          min: 72,
          max: 148,
          compare: (a, b) => a.statusCode.localeCompare(b.statusCode),
          cell: (row) => {
            const st = resolveAccountStatusBadge(selectedPlatform, row.statusCode)
            return <ToneChip label={st.label} tone={st.tone} />
          },
        },
        {
          ...optional,
          id: 'profiles',
          title: () => '窗口配置',
          need: 136,
          min: 96,
          max: 240,
          compare: (a, b) =>
            (linkedProfilesByAccount.get(a.id)?.length ?? 0) -
            (linkedProfilesByAccount.get(b.id)?.length ?? 0),
          cell: (row) => (
            <AccountLinkedProfilesCell
              items={linkedProfilesByAccount.get(row.id) ?? []}
              disabled={mutating}
              onManage={() => onOpenBindingModal(row)}
            />
          ),
        },
        {
          ...optional,
          id: 'updatedAt',
          title: () => '最近更新',
          need: 148,
          min: 108,
          max: 220,
          fill: true,
          role: 'tabular',
          text: (row) => new Date(row.updatedAt).toLocaleString(),
          compare: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
        },
      ]
    }

    return [
      {
        id: 'primary',
        title: () => '主账号标识',
        need: 204,
        min: 140,
        max: 340,
        shown: true,
        hideable: false,
        movable: false,
        text: (row) => {
          const plat = platformById.get(row.platformId)
          return plat ? resolveAccountPrimaryTitle(plat, row) : row.id
        },
        compare: (a, b) => {
          const pa = platformById.get(a.platformId)
          const pb = platformById.get(b.platformId)
          const ta = pa ? resolveAccountPrimaryTitle(pa, a) : a.id
          const tb = pb ? resolveAccountPrimaryTitle(pb, b) : b.id
          return ta.localeCompare(tb)
        },
        cell: (row) => {
          const plat = platformById.get(row.platformId)
          const primaryText = plat ? resolveAccountPrimaryTitle(plat, row) : row.id
          const subText = plat ? resolveAccountSubtitle(plat, row) : null
          return (
            <div className="group/cell flex min-w-0 items-center gap-1">
              <div className="flex min-w-0 flex-col">
                <Tooltip content={primaryText} whenTruncated warm={false}>
                  <span className="truncate text-ui text-text-strong-950">
                    {primaryText}
                  </span>
                </Tooltip>
                {subText && (
                  <span className="truncate text-micro text-text-sub-600">{subText}</span>
                )}
              </div>
              <span className="shrink-0 opacity-0 transition-hover group-hover/cell:opacity-100 group-focus-within/cell:opacity-100">
                <PluginRowAction
                  label="复制主账号标识"
                  icon={<CopyIcon className="size-3.5" />}
                  onClick={() => copyPlain(primaryText, '主账号标识')}
                />
              </span>
            </div>
          )
        },
      },
      {
        ...optional,
        id: 'platform',
        title: () => '平台',
        need: 112,
        min: 80,
        max: 200,
        compare: (a, b) =>
          (platformById.get(a.platformId)?.name ?? '').localeCompare(
            platformById.get(b.platformId)?.name ?? '',
          ),
        cell: (row) => {
          const plat = platformById.get(row.platformId)
          return (
            <ToneChip
              label={plat?.name ?? '未知平台'}
              tone={plat?.accentTone ?? 'neutral'}
            />
          )
        },
      },
      {
        ...optional,
        id: 'totpAndAuth',
        title: () => '2FA 与凭据',
        need: 148,
        min: 112,
        max: 240,
        cell: (row) => {
          const plat = platformById.get(row.platformId)
          if (!plat) return <span className="text-secondary text-text-soft-400">—</span>
          const firstTotp = plat.fields.find(
            (f) =>
              f.type === 'totp' &&
              typeof row.values[f.id] === 'string' &&
              (row.values[f.id] as string).length > 0,
          )
          const firstSecret = plat.fields.find(
            (f) =>
              f.type === 'secret' &&
              typeof row.values[f.id] === 'string' &&
              (row.values[f.id] as string).length > 0,
          )
          if (firstTotp) {
            return (
              <TotpInlineCell
                seed={row.values[firstTotp.id] as string}
                label={firstTotp.label}
                copyable={firstTotp.copyable}
                nowMs={nowMs}
              />
            )
          }
          if (firstSecret) {
            return (
              <SecretMaskedCell
                value={row.values[firstSecret.id] as string}
                label={firstSecret.label}
                copyable={firstSecret.copyable}
              />
            )
          }
          return <span className="text-secondary text-text-soft-400">—</span>
        },
      },
      {
        ...optional,
        id: 'relations',
        title: () => '跨插件关联',
        need: 184,
        min: 120,
        max: 320,
        cell: (row) => {
          const plat = platformById.get(row.platformId)
          if (!plat) return null
          const entityFields = plat.fields.filter((f) => f.type === 'entity_ref')
          if (entityFields.length === 0) {
            return <span className="text-secondary text-text-soft-400">—</span>
          }
          const firstField = entityFields[0]!
          const allRefs = entityFields.flatMap((f) => extractRefs(row.values[f.id]))
          return (
            <div
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              className="flex min-w-0 items-center"
            >
              <EntityCell
                value={allRefs}
                resolutions={resolutions}
                emptyLabel="未关联"
                disabled={mutating}
                onPick={() =>
                  onOpenQuickPick({
                    account: row,
                    platform: plat,
                    field: firstField,
                  })
                }
                onUnlinkOne={(target) => {
                  const targetKey = entityPointerKey(target.pointer)
                  for (const f of entityFields) {
                    const currentRefs = extractRefs(row.values[f.id])
                    if (
                      currentRefs.some((r) => entityPointerKey(r.pointer) === targetKey)
                    ) {
                      const cardMode = f.entityRefConfig?.cardinality ?? 'one'
                      const next =
                        cardMode === 'one'
                          ? null
                          : currentRefs.filter(
                              (r) => entityPointerKey(r.pointer) !== targetKey,
                            )
                      void onQuickUpdateEntityField(row, plat, f, next)
                      break
                    }
                  }
                }}
              />
            </div>
          )
        },
      },
      {
        ...optional,
        id: 'status',
        title: () => '状态',
        need: 92,
        min: 72,
        max: 148,
        compare: (a, b) => a.statusCode.localeCompare(b.statusCode),
        cell: (row) => {
          const plat = platformById.get(row.platformId)
          const st = plat
            ? resolveAccountStatusBadge(plat, row.statusCode)
            : { code: row.statusCode, label: row.statusCode, tone: 'neutral' as const }
          return <ToneChip label={st.label} tone={st.tone} />
        },
      },
      {
        ...optional,
        id: 'profiles',
        title: () => '窗口配置',
        need: 136,
        min: 96,
        max: 240,
        compare: (a, b) =>
          (linkedProfilesByAccount.get(a.id)?.length ?? 0) -
          (linkedProfilesByAccount.get(b.id)?.length ?? 0),
        cell: (row) => (
          <AccountLinkedProfilesCell
            items={linkedProfilesByAccount.get(row.id) ?? []}
            disabled={mutating}
            onManage={() => onOpenBindingModal(row)}
          />
        ),
      },
      {
        ...optional,
        id: 'updatedAt',
        title: () => '最近更新',
        need: 148,
        min: 108,
        max: 220,
        fill: true,
        role: 'tabular',
        text: (row) => new Date(row.updatedAt).toLocaleString(),
        compare: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
      },
    ]
  }, [
    selectedPlatform,
    platformById,
    nowMs,
    resolutions,
    mutating,
    linkedProfilesByAccount,
    copyPlain,
    onOpenQuickPick,
    onQuickUpdateEntityField,
    onOpenBindingModal,
    renderFieldCell,
  ])

  const layoutStorageKey = `raccoon.account-pool.layout.v1.${selectedPlatform?.id ?? 'all'}`
  const list = useListLayout({
    storageKey: layoutStorageKey,
    defs: columnDefs,
    items: filteredAccounts,
    sizingRows: tabAccounts,
    selectable: true,
    sortableHeaders: true,
    tail: 36,
    actionsLabel: t('profileTable.colActions'),
  })

  const dataListLayout = useMemo(
    () => ({
      ...list.layout,
      scroll: {
        ...list.layout.scroll,
        className: [list.layout.scroll?.className, 'scrollbar-x-custom']
          .filter(Boolean)
          .join(' '),
      },
    }),
    [list.layout],
  )

  const displayControl = (
    <ProxyDisplayControl
      sort={list.sort ? `${list.sort.id}:${list.sort.dir}` : 'default'}
      onSort={(value) => {
        const col = columnDefs.find(
          ({ id, compare }) => compare && value.startsWith(`${id}:`),
        )
        list.setSort(
          col
            ? {
                id: col.id,
                dir: value.endsWith(':descending') ? 'descending' : 'ascending',
              }
            : null,
        )
      }}
      sortOptions={[
        { value: 'default', label: t('profileFilterBar.orderAdded') },
        ...columnDefs
          .filter((col) => col.compare)
          .flatMap((col) => [
            { value: `${col.id}:ascending`, label: `${col.title(t)} ↑` },
            { value: `${col.id}:descending`, label: `${col.title(t)} ↓` },
          ]),
      ]}
      choices={columnChoices(columnDefs, list.api.set, list.table, t)}
      onToggle={(id, shown) => list.api.setSet(setShown(columnDefs, list.api.set, id, shown))}
      changed={!list.api.pristine}
      onReset={list.api.reset}
    />
  )

  const { filterFields, filterChips, activeFilterCount } = useMemo(() => {
    const statusCountMap = new Map<string, number>()
    let hasTotpCount = 0
    let boundCount = 0
    for (const acc of tabAccounts) {
      statusCountMap.set(acc.statusCode, (statusCountMap.get(acc.statusCode) ?? 0) + 1)
      const plat = platformById.get(acc.platformId)
      if (plat && accountHasTotp(acc, plat)) hasTotpCount++
      if ((linkedProfilesByAccount.get(acc.id)?.length ?? 0) > 0) boundCount++
    }

    const statusChoices = selectedPlatform
      ? selectedPlatform.statusOptions.map((s) => ({ code: s.code, label: s.label }))
      : (() => {
          const seen = new Map<string, string>()
          for (const p of platforms) {
            for (const s of p.statusOptions) {
              if (!seen.has(s.code)) seen.set(s.code, s.label)
            }
          }
          return [...seen.entries()].map(([code, label]) => ({ code, label }))
        })()

    const fields: FilterField[] = [
      {
        id: 'status',
        label: '账号状态',
        current: statusFilter,
        set: onChangeStatusFilter,
        values: statusChoices.map((s) => ({
          value: s.code,
          label: s.label,
          count: statusCountMap.get(s.code) ?? 0,
        })),
      },
      {
        id: 'totp',
        label: '2FA 验证',
        current: totpFilter,
        set: (v) => onChangeTotpFilter(v as 'has_totp' | 'no_totp' | null),
        values: [
          { value: 'has_totp', label: '已配置 2FA', count: hasTotpCount },
          {
            value: 'no_totp',
            label: '未配置 2FA',
            count: tabAccounts.length - hasTotpCount,
          },
        ],
      },
      {
        id: 'binding',
        label: '窗口配置',
        current: bindingFilter,
        set: (v) => onChangeBindingFilter(v as 'bound' | 'unbound' | null),
        values: [
          { value: 'bound', label: '已关联窗口配置', count: boundCount },
          {
            value: 'unbound',
            label: '未关联窗口配置',
            count: tabAccounts.length - boundCount,
          },
        ],
      },
    ]

    const chips: FilterChip[] = fields.flatMap((field) => {
      if (field.current === null) return []
      const matched = field.values.find((v) => v.value === field.current)
      return [
        {
          id: field.id,
          label: `${field.label} / ${matched?.label ?? field.current}`,
          onRemove: () => field.set(null),
        },
      ]
    })

    return {
      filterFields: fields,
      filterChips: chips,
      activeFilterCount: chips.length,
    }
  }, [
    tabAccounts,
    platforms,
    selectedPlatform,
    platformById,
    linkedProfilesByAccount,
    accountHasTotp,
    statusFilter,
    totpFilter,
    bindingFilter,
    onChangeStatusFilter,
    onChangeTotpFilter,
    onChangeBindingFilter,
  ])

  const rowMenu = useCallback(
    (row: AccountEntityRecord): MenuItem[] => {
      const plat = platformById.get(row.platformId)
      const firstTotp = plat?.fields.find(
        (f) =>
          f.type === 'totp' &&
          typeof row.values[f.id] === 'string' &&
          (row.values[f.id] as string).length > 0,
      )
      const firstSecret = plat?.fields.find(
        (f) =>
          f.type === 'secret' &&
          typeof row.values[f.id] === 'string' &&
          (row.values[f.id] as string).length > 0,
      )

      const extraCopyItems: MenuItem[] = []
      if (firstTotp) {
        extraCopyItems.push({
          label: `复制 ${firstTotp.label} 动态码`,
          icon: <CopyIcon className="size-3.5" />,
          onSelect: () => {
            const otp = computeTotpCodeSync(row.values[firstTotp.id] as string, Date.now())
            if (otp) copyPlain(otp.code, `${firstTotp.label}动态码`)
            else toast.fail({ title: '2FA 密钥格式有误，无法生成动态码' })
          },
        })
      }
      if (firstSecret) {
        extraCopyItems.push({
          label: `复制 ${firstSecret.label}`,
          icon: <KeyIcon className="size-3.5" />,
          onSelect: () => {
            void copySecret(row.values[firstSecret.id] as string).then(
              () => toast.ok(`${firstSecret.label}已复制`),
              (cause) => toast.fail({ title: '复制失败', detail: cause }),
            )
          },
        })
      }

      return [
        {
          label: '查看详情',
          icon: <EyeIcon className="size-3.5" />,
          onSelect: () => onOpenAccount(row.id),
        },
        ...extraCopyItems,
        {
          label: '编辑账号',
          icon: <EditIcon className="size-3.5" />,
          onSelect: () => onOpenAccountModal(row),
        },
        {
          label: '管理窗口配置关联',
          icon: <NavBrowsersIcon className="size-3.5" />,
          onSelect: () => onOpenBindingModal(row),
        },
        { type: 'separator' },
        {
          label: '删除账号',
          danger: true,
          icon: <DeleteIcon className="size-3.5" />,
          onSelect: () => onRequestDeleteAccounts([row]),
        },
      ]
    },
    [
      platformById,
      copyPlain,
      onOpenAccount,
      onOpenAccountModal,
      onOpenBindingModal,
      onRequestDeleteAccounts,
    ],
  )

  const narrowed = keyword.trim() !== '' || activeFilterCount > 0
  const noPlatforms = loadedOnce && !loading && platforms.length === 0
  const emptyTab = loadedOnce && !loading && tabAccounts.length === 0 && !narrowed

  return (
    <>
      <PageHeader
        title={title}
        count={
          loadedOnce && !loading && platforms.length > 0 && !emptyTab
            ? narrowed
              ? { shown: filteredAccounts.length, total: tabAccounts.length }
              : tabAccounts.length
            : undefined
        }
        filter={
          noPlatforms || emptyTab
            ? undefined
            : {
                value: keyword,
                onChange: onChangeKeyword,
                placeholder: '搜索账号标识、字段内容或已关联窗口…',
              }
        }
        actions={
          <div className="flex items-center flex-none gap-2">
            {platforms.length > 0 && !emptyTab && (
              <>
                <FilterMenu
                  open={filterOpen}
                  onOpenChange={setFilterOpen}
                  fields={filterFields}
                  activeCount={activeFilterCount}
                  label="筛选账号"
                  disabled={loading || mutating}
                />
                {displayControl}
              </>
            )}

            {platforms.length > 0 && (
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={mutating}
                leftIcon={<DownloadIcon className="size-3.5" />}
                onClick={onOpenSpreadsheet}
              >
                导入 / 导出
              </Button>
            )}

            <HeaderMenu
              label="账号池更多操作"
              items={[
                {
                  label: '刷新列表',
                  icon: <RefreshIcon className="size-3.5" />,
                  disabled: loading || mutating,
                  onSelect: onRefresh,
                },
                {
                  label: '新建平台…',
                  icon: <AddIcon className="size-3.5" />,
                  disabled: mutating,
                  onSelect: onOpenCreatePlatform,
                },
                ...(selectedPlatform
                  ? [
                      {
                        label: `编辑平台「${selectedPlatform.name}」…`,
                        icon: <EditIcon className="size-3.5" />,
                        disabled: mutating,
                        onSelect: () => onOpenEditPlatform(selectedPlatform),
                      },
                      { type: 'separator' as const },
                      {
                        label: `删除平台「${selectedPlatform.name}」…`,
                        danger: true,
                        icon: <DeleteIcon className="size-3.5" />,
                        disabled: mutating,
                        onSelect: () => onRequestDeletePlatform(selectedPlatform),
                      },
                    ]
                  : []),
              ]}
            />

            {platforms.length === 0 ? (
              <Button
                size="xsmall"
                mode="filled"
                variant="primary"
                disabled={mutating}
                leftIcon={<AddIcon className="size-3.5" />}
                onClick={onOpenCreatePlatform}
              >
                新建平台
              </Button>
            ) : (
              <Button
                size="xsmall"
                mode="filled"
                variant="primary"
                disabled={mutating}
                leftIcon={<AddIcon className="size-3.5" />}
                onClick={() => onOpenAccountModal(null)}
              >
                新建账号
              </Button>
            )}
          </div>
        }
      />

      <PageBody scroll={false} className="relative">
        <div className="relative flex min-h-0 flex-1 gap-panel">
          <ListColumn>
            {platforms.length > 0 && (
              <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
                <div className="-m-1 min-w-0 overflow-x-auto p-1">
                  <SegmentControl
                    size="xsmall"
                    fit
                    semantics="tabs"
                    aria-label="自定义平台切换"
                    value={activePlatformTab}
                    items={[
                      { value: 'all', label: '全部平台', count: accounts.length },
                      ...platforms.map((p) => ({
                        value: p.id,
                        label: p.name,
                        count: accountCountsByPlatform.get(p.id) ?? 0,
                      })),
                    ]}
                    onChange={onChangePlatformTab}
                  />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {selectedPlatform && (
                    <Button
                      size="2xsmall"
                      mode="ghost"
                      variant="neutral"
                      leftIcon={<EditIcon className="size-3.5" />}
                      onClick={() => onOpenEditPlatform(selectedPlatform)}
                    >
                      编辑平台
                    </Button>
                  )}
                  <Button
                    size="2xsmall"
                    mode="stroke"
                    variant="neutral"
                    leftIcon={<AddIcon className="size-3.5" />}
                    onClick={onOpenCreatePlatform}
                  >
                    新建平台
                  </Button>
                </div>
              </div>
            )}

            <FilterChips chips={filterChips} onClear={onClearDimensionFilters} />

            {!storageDurable && (
              <Alert status="warning" variant="lighter" className="mb-2">
                当前账号池未挂载持久化目录，应用重启后数据不会保留。
              </Alert>
            )}

            {!loadedOnce && error ? (
              <div className="list-tile flex min-h-0 flex-1 items-center justify-center">
                <EmptyState
                  icon={<NavExtensionsIcon />}
                  title="账号池数据读取失败"
                  hint={error}
                  action={{
                    label: '重试',
                    onClick: onRefresh,
                  }}
                />
              </div>
            ) : noPlatforms ? (
              <div className="list-tile flex min-h-0 flex-1 items-center justify-center">
                <EmptyState
                  icon={<NavExtensionsIcon />}
                  title="尚未创建任何平台"
                  hint="自由创建任意业务平台（如配置账号、密码、2FA 动态验证码及关联代理池/虚拟卡），无需任何硬编码。"
                  action={{
                    label: '创建第一个平台',
                    icon: <AddIcon className="size-3.5" />,
                    onClick: onOpenCreatePlatform,
                  }}
                />
              </div>
            ) : (
              <>
                <PluginBulkBar
                  count={selectedAccounts.length}
                  onClear={() => onSelectedChange(new Set())}
                  onClosedWithFocus={() => focusPluginRow()}
                >
                  {(narrow) => {
                    const firstEntityField = sharedBatchPlatform?.fields.find(
                      (f) => f.type === 'entity_ref',
                    )
                    return (
                      <>
                        {sharedBatchPlatform && firstEntityField && (
                          <PluginBulkAction
                            label={`批量设置 ${firstEntityField.label}`}
                            icon={<ReplaceLinkIcon className="size-3.5" />}
                            narrow={narrow}
                            disabled={mutating}
                            onClick={() =>
                              onOpenBatchEntityPick({
                                platform: sharedBatchPlatform,
                                field: firstEntityField,
                              })
                            }
                          />
                        )}
                        <PluginBulkAction
                          label="批量建窗口"
                          icon={<NavBrowsersIcon className="size-3.5" />}
                          narrow={narrow}
                          keepLabel
                          disabled={
                            mutating ||
                            selectedAccounts.length === 0 ||
                            selectedAccounts.length > MAX_BATCH_PROFILES
                          }
                          onClick={() => {
                            onOpenBatchProfiles(
                              selectedAccounts.map((acc) => {
                                const plat = platformById.get(acc.platformId)
                                const label = plat
                                  ? resolveAccountPrimaryTitle(plat, acc)
                                  : acc.id
                                return {
                                  id: acc.id,
                                  name: plat ? `${plat.name} - ${label}` : label,
                                }
                              }),
                            )
                          }}
                        />
                        <PluginBulkAction
                          label="复制主账号"
                          icon={<CopyIcon className="size-3.5" />}
                          narrow={narrow}
                          onClick={() => {
                            const lines = selectedAccounts.map((acc) => {
                              const plat = platformById.get(acc.platformId)
                              return plat ? resolveAccountPrimaryTitle(plat, acc) : acc.id
                            })
                            copyPlain(lines.join('\n'), `${lines.length} 个主账号`)
                          }}
                        />
                        <PluginBulkAction
                          label="删除"
                          icon={<DeleteIcon className="size-3.5" />}
                          narrow={narrow}
                          danger
                          keepLabel
                          disabled={mutating}
                          onClick={() => onRequestDeleteAccounts([...selectedAccounts])}
                        />
                      </>
                    )
                  }}
                </PluginBulkBar>

                <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                  <DataList<AccountEntityRecord>
                    aria-label="账号池列表"
                    items={list.items}
                    columns={list.columns}
                    layout={dataListLayout}
                    rowHeight={LIST_ROW_HEIGHT}
                    getId={(row) => row.id}
                    getName={(row) => {
                      const plat = platformById.get(row.platformId)
                      return plat ? resolveAccountPrimaryTitle(plat, row) : row.id
                    }}
                    selected={selectedIds}
                    currentId={activeAccount?.id}
                    bottomInset={bottomInset}
                    openOnClick
                    onOpen={(row) => onOpenAccount(row.id)}
                    onSelectedChange={(next) => {
                      if (!mutating) onSelectedChange(next)
                    }}
                    onDelete={(ids) => {
                      if (mutating) return
                      const targets = accounts.filter((a) => ids.includes(a.id))
                      if (targets.length > 0) onRequestDeleteAccounts(targets)
                    }}
                    menuItems={rowMenu}
                    labels={{
                      selectAll: t('profileTable.selectAll'),
                      select: (name) => `选择 ${name}`,
                      more: t('profileRowActions.moreActions'),
                      actions: t('profileTable.colActions'),
                      selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                      selectionCleared: '已取消选择',
                    }}
                    status={!loadedOnce && loading ? 'loading' : 'ready'}
                    loading={<LoadingRows rowHeight={LIST_ROW_HEIGHT} inGrid />}
                    empty={
                      keyword.trim() ? (
                        <EmptyState
                          icon={<SearchIcon />}
                          title={`未找到“${keyword.trim()}”`}
                          action={{
                            label: '清除搜索',
                            onClick: () => onChangeKeyword(''),
                          }}
                        />
                      ) : activeFilterCount > 0 ? (
                        <EmptyState
                          icon={<NavExtensionsIcon />}
                          title="没有符合筛选条件的账号"
                          action={{
                            label: '清除筛选',
                            onClick: onClearDimensionFilters,
                          }}
                        />
                      ) : (
                        <EmptyState
                          icon={<NavExtensionsIcon />}
                          title="当前暂无账号"
                          hint="点击右上角「新建账号」录入，或通过「导入 / 导出」批量导入。"
                          action={{
                            label: '新建账号',
                            icon: <AddIcon className="size-3.5" />,
                            onClick: () => onOpenAccountModal(null),
                          }}
                        />
                      )
                    }
                  />

                  {list.items.length > 0 && (
                    <PersistentHorizontalScrollbar
                      scrollRef={list.layout.scrollRef}
                      gridRef={list.layout.gridRef}
                      layoutKey={`${list.layout.template}:${list.items.length}`}
                    />
                  )}
                </div>
              </>
            )}
          </ListColumn>

          <AccountPoolPeek
            account={activeAccount}
            platform={activeAccountPlatform}
            linkedProfiles={
              activeAccount ? (linkedProfilesByAccount.get(activeAccount.id) ?? []) : []
            }
            resolutions={resolutions}
            busy={mutating}
            onClose={onClosePeek}
            onEdit={(acc) => onOpenAccountModal(acc)}
            onDelete={(acc) => onRequestDeleteAccounts([acc])}
            onManageProfiles={(acc) => onOpenBindingModal(acc)}
          />
        </div>
      </PageBody>
    </>
  )
}
