import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  DataList,
  EmptyState,
  Tooltip,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  ACCOUNT_ENTITY_TYPE,
  ACCOUNT_POOL_CAPABILITY,
  resolveAccountPrimaryTitle,
  resolveAccountStatusBadge,
} from '@nexus/plugin-contracts/account-pool'
import {
  createEntityRefRecord,
  entityPointerKey,
  type EntityRefRecord,
} from '@nexus/plugin-contracts/entity-ref'
import {
  VIRTUAL_CARD_ENTITY_TYPE,
  formatVirtualCardTextBlock,
  isVirtualCardExpired,
  type VirtualCardBinFacet,
  type VirtualCardBusinessTag,
  type VirtualCardBusinessTagFacet,
  type VirtualCardCountryFacet,
  type VirtualCardProfileBinding,
  type VirtualCardRecord,
} from '@nexus/plugin-contracts/virtual-cards'
import { useProfileUi } from '../../../entities/profile'
import {
  AddIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  EditIcon,
  NavBrowsersIcon,
  NavExtensionsIcon,
  RefreshIcon,
  ReplaceLinkIcon,
  SearchIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip } from '../../../shared/lib/clipboard'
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
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import {
  MAX_BATCH_PROFILES,
  ProfileBatchDialog,
  type ProfileBatchTarget,
} from '../../../raccoon/profile-batch'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useWorkspace, workspace } from '../../../raccoon/store'
import {
  DEFAULT_GENERIC_ACCOUNT_POOL_ID,
  createAccountPoolClient,
  supportsGenericAccountPool,
} from '../../../raccoon/plugins/account-pool/api'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import {
  entityProvidersGateKey,
  resolveEntityReferences,
  type LiveEntityResolution,
} from '../../../raccoon/plugins/entity-ref/client'
import { pluginUiIdentity } from '../../../raccoon/plugins/ui-session'
import {
  VIRTUAL_CARDS_PLUGIN_ID,
  createVirtualCardsClient,
  supportsVirtualCardsPlugin,
} from '../../../raccoon/plugins/virtual-cards/api'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'
import {
  EntityCell,
  EntityPickerModal,
  useEntityFocusNavigation,
} from '../entity-ref'
import {
  BusinessStatusCell,
  BusinessStatusPicker,
  BusinessTagChip,
} from './BusinessStatusPicker'
import { PersistentHorizontalScrollbar } from './PersistentHorizontalScrollbar'
import { VirtualCardColumnsMenu } from './VirtualCardColumnsMenu'
import { VirtualCardFormModal } from './VirtualCardFormModal'
import { VirtualCardImportExportModal } from './VirtualCardImportExportModal'
import {
  VirtualCardProfileBindModal,
  type LinkedCardProfileItem,
} from './VirtualCardProfileBindModal'

const LAYOUT_STORAGE_KEY = 'raccoon.virtual-cards.layout.v1'
const UNTAGGED_FILTER_VALUE = '__untagged__'

const ACCOUNT_POOL_FILTER = {
  capabilities: [ACCOUNT_POOL_CAPABILITY],
  entityTypes: [],
}

export type VirtualCardColumnId =
  | 'businessStatus'
  | 'cardBin'
  | 'cardNumber'
  | 'expiry'
  | 'cvv'
  | 'linkedProfiles'
  | 'linkedAccounts'
  | 'cardholder'
  | 'fullName'
  | 'firstName'
  | 'lastName'
  | 'phone'
  | 'email'
  | 'country'
  | 'state'
  | 'city'
  | 'address1'
  | 'postalCode'
  | 'note'
  | 'createdAt'

interface VirtualCardRowItem {
  card: VirtualCardRecord
  createdAtMs: number
  tagMap: ReadonlyMap<string, VirtualCardBusinessTag>
  linkedProfiles: readonly LinkedCardProfileItem[]
  mergedAccountRefs: readonly EntityRefRecord[]
  directAccountPointerKeys: ReadonlySet<string>
  resolutions: Readonly<Record<string, LiveEntityResolution>>
  busy: boolean
  onOpenStatusPicker: (card: VirtualCardRecord, anchorEl: HTMLElement) => void
  onOpenProfileModal: (card: VirtualCardRecord) => void
  onOpenAccountPicker: (card: VirtualCardRecord) => void
  onUnlinkAccount: (card: VirtualCardRecord, ref: EntityRefRecord) => void
}

const CARD_CREATED_AT_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function formatCardCreatedAt(value: string): string {
  if (!value) return ''
  const ts = Date.parse(value)
  if (!Number.isFinite(ts)) return ''
  return CARD_CREATED_AT_FORMATTER.format(new Date(ts))
}

function copyPlainField(value: string, label: string) {
  void clip.write(value).then(
    () => toast.ok(`${label}已复制`),
    (cause) => toast.fail({ title: `${label}复制失败`, detail: cause }),
  )
}

/**
 * Click-to-copy cell aligned flush to the column edge (matching `全部配置` typography),
 * with no trailing copy icon and a subtle hover pill highlight.
 */
function CopyableFieldCell({
  value,
  label,
  mono = false,
  tabular = false,
  dateTime,
  primary = false,
  suffixBadge,
}: {
  value: string
  label: string
  mono?: boolean
  tabular?: boolean
  dateTime?: string
  primary?: boolean
  suffixBadge?: { text: string; color: 'error' | 'success' | 'warning' }
}) {
  if (!value) {
    return <span className="text-secondary text-text-soft-400">—</span>
  }
  const triggerCopy = (event: React.MouseEvent | React.KeyboardEvent) => {
    event.stopPropagation()
    copyPlainField(value, label)
  }
  const valueClassName = `min-w-0 truncate ${mono ? 'mono ' : ''}${
    tabular ? 'tabular-nums ' : ''
  }${primary ? 'text-ui text-text-strong-950' : 'text-secondary text-text-sub-600'}`

  return (
    <div className="flex max-w-full min-w-0 items-center">
      <Tooltip warm={false} content={`点击复制 ${label}: ${value}`}>
        <div
          role="button"
          tabIndex={0}
          data-selectable
          aria-label={`复制${label} ${value}`}
          onClick={triggerCopy}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              triggerCopy(e)
            }
          }}
          className="-mx-1 inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-chip-sm px-1 py-0.5 transition-hover focus-ring hover:bg-bg-hover"
        >
          {dateTime ? (
            <time dateTime={dateTime} className={valueClassName}>
              {value}
            </time>
          ) : (
            <span className={valueClassName}>{value}</span>
          )}
          {suffixBadge && (
            <Badge size="small" color={suffixBadge.color}>
              {suffixBadge.text}
            </Badge>
          )}
        </div>
      </Tooltip>
    </div>
  )
}

function LinkedProfilesCell({
  items,
  disabled,
  onManage,
}: {
  items: readonly LinkedCardProfileItem[]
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

const OPTIONAL_COL = { shown: true, hideable: true, movable: true } as const

const VIRTUAL_CARD_COLUMNS: readonly ListColumnDef<
  VirtualCardColumnId,
  VirtualCardRowItem
>[] = [
  {
    id: 'businessStatus',
    title: () => '业务状态',
    need: 112,
    min: 84,
    max: 240,
    shown: true,
    hideable: false,
    movable: false,
    compare: (a, b) =>
      a.card.businessTagIds.join(',').localeCompare(b.card.businessTagIds.join(',')),
    cell: (row) => (
      <BusinessStatusCell
        card={row.card}
        tagMap={row.tagMap}
        disabled={row.busy}
        onOpenPicker={(el) => row.onOpenStatusPicker(row.card, el)}
      />
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'cardBin',
    title: () => '卡 BIN',
    need: 84,
    min: 72,
    max: 132,
    text: (row) => row.card.cardBin,
    role: 'mono',
    compare: (a, b) => a.card.cardBin.localeCompare(b.card.cardBin),
    cell: (row) => <CopyableFieldCell value={row.card.cardBin} label="卡 BIN" mono />,
  },
  {
    ...OPTIONAL_COL,
    id: 'cardNumber',
    title: () => '卡号',
    need: 168,
    min: 132,
    max: 240,
    text: (row) => row.card.cardNumber,
    role: 'mono',
    compare: (a, b) => a.card.cardNumber.localeCompare(b.card.cardNumber),
    cell: (row) => (
      <CopyableFieldCell value={row.card.cardNumber} label="卡号" mono primary />
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'expiry',
    title: () => '有效期',
    need: 96,
    min: 76,
    max: 152,
    text: (row) => row.card.expiry,
    role: 'mono',
    compare: (a, b) => {
      const [am = '00', ay = '00'] = a.card.expiry.split('/')
      const [bm = '00', by = '00'] = b.card.expiry.split('/')
      return `${ay}${am}`.localeCompare(`${by}${bm}`)
    },
    cell: (row) => {
      const expired = isVirtualCardExpired(row.card.expiry)
      return (
        <CopyableFieldCell
          value={row.card.expiry}
          label="有效期"
          mono
          suffixBadge={expired ? { text: '过期', color: 'error' } : undefined}
        />
      )
    },
  },
  {
    ...OPTIONAL_COL,
    id: 'cvv',
    title: () => '安全码',
    need: 76,
    min: 64,
    max: 120,
    text: (row) => row.card.cvv,
    role: 'mono',
    compare: (a, b) => a.card.cvv.localeCompare(b.card.cvv),
    cell: (row) => <CopyableFieldCell value={row.card.cvv} label="安全码" mono />,
  },
  {
    ...OPTIONAL_COL,
    id: 'linkedProfiles',
    title: () => '窗口配置',
    need: 136,
    min: 96,
    max: 260,
    compare: (a, b) => a.linkedProfiles.length - b.linkedProfiles.length,
    cell: (row) => (
      <LinkedProfilesCell
        items={row.linkedProfiles}
        disabled={row.busy}
        onManage={() => row.onOpenProfileModal(row.card)}
      />
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'linkedAccounts',
    title: () => '账号池',
    need: 172,
    min: 112,
    max: 300,
    compare: (a, b) => a.mergedAccountRefs.length - b.mergedAccountRefs.length,
    cell: (row) => (
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="flex max-w-full min-w-0 items-center"
      >
        <EntityCell
          value={row.mergedAccountRefs}
          resolutions={row.resolutions}
          emptyLabel="未关联"
          disabled={row.busy}
          hideCopyIcon
          onPick={() => row.onOpenAccountPicker(row.card)}
          onUnlinkOne={(target) => {
            if (row.directAccountPointerKeys.has(entityPointerKey(target.pointer))) {
              row.onUnlinkAccount(row.card, target)
            } else {
              toast.info('该关联创建自「账号池」字段，可点击标签跳转至账号池修改')
            }
          }}
        />
      </div>
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'cardholder',
    title: () => '持卡人',
    need: 136,
    min: 96,
    max: 240,
    text: (row) => row.card.cardholder,
    compare: (a, b) => a.card.cardholder.localeCompare(b.card.cardholder),
    cell: (row) => (
      <CopyableFieldCell value={row.card.cardholder} label="持卡人" primary />
    ),
  },
  {
    ...OPTIONAL_COL,
    id: 'fullName',
    title: () => '姓名',
    need: 132,
    min: 92,
    max: 240,
    text: (row) => row.card.fullName,
    compare: (a, b) => a.card.fullName.localeCompare(b.card.fullName),
    cell: (row) => <CopyableFieldCell value={row.card.fullName} label="姓名" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'firstName',
    title: () => 'firstname',
    need: 104,
    min: 80,
    max: 180,
    text: (row) => row.card.firstName,
    compare: (a, b) => a.card.firstName.localeCompare(b.card.firstName),
    cell: (row) => <CopyableFieldCell value={row.card.firstName} label="firstname" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'lastName',
    title: () => 'lastname',
    need: 104,
    min: 80,
    max: 180,
    text: (row) => row.card.lastName,
    compare: (a, b) => a.card.lastName.localeCompare(b.card.lastName),
    cell: (row) => <CopyableFieldCell value={row.card.lastName} label="lastname" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'phone',
    title: () => '手机',
    need: 124,
    min: 92,
    max: 200,
    text: (row) => row.card.phone,
    role: 'mono',
    compare: (a, b) => a.card.phone.localeCompare(b.card.phone),
    cell: (row) => <CopyableFieldCell value={row.card.phone} label="手机" mono />,
  },
  {
    ...OPTIONAL_COL,
    id: 'email',
    title: () => '邮箱',
    need: 188,
    min: 120,
    max: 320,
    text: (row) => row.card.email,
    compare: (a, b) => a.card.email.localeCompare(b.card.email),
    cell: (row) => <CopyableFieldCell value={row.card.email} label="邮箱" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'country',
    title: () => '国家',
    need: 76,
    min: 64,
    max: 128,
    text: (row) => row.card.country,
    role: 'mono',
    compare: (a, b) => a.card.country.localeCompare(b.card.country),
    cell: (row) => <CopyableFieldCell value={row.card.country} label="国家" mono />,
  },
  {
    ...OPTIONAL_COL,
    id: 'state',
    title: () => '州/省',
    need: 136,
    min: 92,
    max: 220,
    text: (row) => row.card.state,
    compare: (a, b) => a.card.state.localeCompare(b.card.state),
    cell: (row) => <CopyableFieldCell value={row.card.state} label="州/省" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'city',
    title: () => '城市',
    need: 112,
    min: 80,
    max: 200,
    text: (row) => row.card.city,
    compare: (a, b) => a.card.city.localeCompare(b.card.city),
    cell: (row) => <CopyableFieldCell value={row.card.city} label="城市" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'address1',
    title: () => '地址1',
    need: 180,
    min: 116,
    max: 340,
    text: (row) => row.card.address1,
    compare: (a, b) => a.card.address1.localeCompare(b.card.address1),
    cell: (row) => <CopyableFieldCell value={row.card.address1} label="地址1" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'postalCode',
    title: () => '邮编',
    need: 100,
    min: 76,
    max: 168,
    text: (row) => row.card.postalCode,
    role: 'mono',
    compare: (a, b) => a.card.postalCode.localeCompare(b.card.postalCode),
    cell: (row) => <CopyableFieldCell value={row.card.postalCode} label="邮编" mono />,
  },
  {
    ...OPTIONAL_COL,
    id: 'note',
    title: () => '备注',
    need: 140,
    min: 92,
    max: 300,
    fill: true,
    text: (row) => row.card.note,
    compare: (a, b) => a.card.note.localeCompare(b.card.note),
    cell: (row) => <CopyableFieldCell value={row.card.note} label="备注" />,
  },
  {
    ...OPTIONAL_COL,
    id: 'createdAt',
    title: () => '创建时间',
    need: 144,
    min: 112,
    max: 200,
    grow: 20,
    text: (row) => formatCardCreatedAt(row.card.createdAt),
    role: 'tabular',
    compare: (a, b) => a.createdAtMs - b.createdAtMs,
    cell: (row) => (
      <CopyableFieldCell
        value={formatCardCreatedAt(row.card.createdAt)}
        label="创建时间"
        dateTime={row.card.createdAt}
        tabular
      />
    ),
  },
]

function extractEntityRefsFromFieldValue(raw: unknown): EntityRefRecord[] {
  if (!raw || typeof raw !== 'object') return []
  if (Array.isArray(raw)) {
    return raw.filter(
      (item): item is EntityRefRecord =>
        Boolean(item && typeof item === 'object' && 'pointer' in item),
    )
  }
  if ('pointer' in raw) return [raw as EntityRefRecord]
  return []
}

export function VirtualCardsPage({
  pluginId = VIRTUAL_CARDS_PLUGIN_ID,
  connectionId = null,
  onManage,
}: {
  pluginId?: string
  connectionId?: string | null
  onManage: () => void
}) {
  const t = useT()
  const native = isNativeRaccoon()
  const workspaceState = useWorkspace()
  const plugins = usePluginCatalog((state) => state.plugins)
  const plugin = useMemo(
    () => plugins.find((item) => item.id === pluginId),
    [plugins, pluginId],
  )
  const accountPoolPlugin = useMemo(
    () => plugins.find((item) => item.id === DEFAULT_GENERIC_ACCOUNT_POOL_ID),
    [plugins],
  )
  const providersGate = useMemo(() => entityProvidersGateKey(plugins), [plugins])

  const identity = plugin ? (pluginUiIdentity(plugin) ?? undefined) : undefined
  const client = useMemo(
    () => createVirtualCardsClient(pluginId, identity),
    [pluginId, identity],
  )
  const ready = native && supportsVirtualCardsPlugin(plugin)

  const [cards, setCards] = useState<VirtualCardRecord[]>([])
  const [businessTags, setBusinessTags] = useState<VirtualCardBusinessTag[]>([])
  const [profileBindings, setProfileBindings] = useState<VirtualCardProfileBinding[]>([])
  const [binFacets, setBinFacets] = useState<VirtualCardBinFacet[]>([])
  const [countryFacets, setCountryFacets] = useState<VirtualCardCountryFacet[]>([])
  const [tagFacets, setTagFacets] = useState<VirtualCardBusinessTagFacet[]>([])
  const [storageDurable, setStorageDurable] = useState(true)

  const [reverseAccountRefsByCard, setReverseAccountRefsByCard] = useState<
    Record<string, EntityRefRecord[]>
  >({})
  const [resolutions, setResolutions] = useState<Record<string, LiveEntityResolution>>({})

  const [keyword, setKeyword] = useState('')
  const [filterOpen, setFilterOpen] = useState(false)
  const [binFilter, setBinFilter] = useState<string | null>(null)
  const [countryFilter, setCountryFilter] = useState<string | null>(null)
  const [statusTagFilter, setStatusTagFilter] = useState<string | null>(null)
  const [expiryFilter, setExpiryFilter] = useState<'valid' | 'expired' | null>(null)
  const [profileFilter, setProfileFilter] = useState<'bound' | 'unbound' | null>(null)
  const [accountFilter, setAccountFilter] = useState<'linked' | 'unlinked' | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [formModal, setFormModal] = useState<{
    open: boolean
    card: VirtualCardRecord | null
  }>({ open: false, card: null })
  const [ioModal, setIoModal] = useState<{
    open: boolean
    tab: 'paste' | 'file' | 'export'
  }>({ open: false, tab: 'paste' })
  const [removingCards, setRemovingCards] = useState<VirtualCardRecord[]>([])

  const [statusPicker, setStatusPicker] = useState<{
    cardIds: string[]
    anchorPoint?: { x: number; y: number }
  } | null>(null)
  const bulkStatusBtnRef = useRef<HTMLButtonElement>(null)
  const [bulkStatusOpen, setBulkStatusOpen] = useState(false)

  const [bindingCard, setBindingCard] = useState<VirtualCardRecord | null>(null)
  const [batchProfilesTargets, setBatchProfilesTargets] = useState<
    ProfileBatchTarget[] | null
  >(null)
  const [pickingAccountCard, setPickingAccountCard] =
    useState<VirtualCardRecord | null>(null)

  const baseBottomInset = useListEndRoom(selectedIds.size > 0)
  const bottomInset = Math.max(baseBottomInset, 12)

  const refreshReverseAccountLinks = useCallback(async () => {
    if (!native || !supportsGenericAccountPool(accountPoolPlugin) || !accountPoolPlugin) {
      setReverseAccountRefsByCard({})
      return
    }
    try {
      const accClient = createAccountPoolClient(
        accountPoolPlugin.id,
        pluginUiIdentity(accountPoolPlugin) ?? undefined,
      )
      const snap = await accClient.listAllAccounts()
      const platformById = new Map(snap.platforms.map((p) => [p.id, p]))
      const byCard: Record<string, EntityRefRecord[]> = {}

      for (const acc of snap.accounts) {
        const plat = platformById.get(acc.platformId)
        if (!plat) continue
        const hitsCardIds = new Set<string>()
        for (const f of plat.fields) {
          if (f.type !== 'entity_ref') continue
          for (const ref of extractEntityRefsFromFieldValue(acc.values[f.id])) {
            if (
              ref.pointer.pluginId === pluginId &&
              ref.pointer.entityType === VIRTUAL_CARD_ENTITY_TYPE
            ) {
              hitsCardIds.add(ref.pointer.entityId)
            }
          }
        }
        if (hitsCardIds.size === 0) continue

        const status = resolveAccountStatusBadge(plat, acc.statusCode)
        const title = resolveAccountPrimaryTitle(plat, acc)
        const syntheticRef = createEntityRefRecord(
          {
            pointer: {
              pluginId: accountPoolPlugin.id,
              capability: ACCOUNT_POOL_CAPABILITY,
              entityType: ACCOUNT_ENTITY_TYPE,
              entityId: acc.id,
            },
            title,
            subtitle: plat.name,
            group: {
              id: plat.id,
              label: plat.name,
              tone: plat.accentTone,
            },
            status: {
              code: acc.statusCode,
              label: status.label,
              tone: status.tone,
            },
            badges: [],
            attributes: [],
            shallowRelations: [],
            updatedAt: acc.updatedAt,
            revision: acc.revision,
          },
          acc.updatedAt,
        )

        for (const cid of hitsCardIds) {
          const list = byCard[cid] ?? []
          list.push(syntheticRef)
          byCard[cid] = list
        }
      }
      setReverseAccountRefsByCard(byCard)
    } catch {
      setReverseAccountRefsByCard({})
    }
  }, [native, accountPoolPlugin, pluginId])

  const refresh = useCallback(async () => {
    if (!ready) return
    setLoading(true)
    setError(null)
    try {
      const [res] = await Promise.all([
        client.listAllCards(),
        refreshReverseAccountLinks(),
      ])
      setCards(res.items)
      setBusinessTags(res.businessTags)
      setProfileBindings(res.profileBindings)
      setBinFacets(res.facets.bins)
      setCountryFacets(res.facets.countries)
      setTagFacets(res.facets.businessTags)
      setStorageDurable(res.storageDurable)
      setLoadedOnce(true)
      setError(null)
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev
        const valid = new Set(res.items.map((c) => c.id))
        const next = new Set<string>()
        for (const id of prev) {
          if (valid.has(id)) next.add(id)
        }
        return next
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '虚拟卡列表读取失败')
      toast.fail({ title: '虚拟卡列表读取失败', detail: cause })
    } finally {
      setLoading(false)
    }
  }, [ready, client, refreshReverseAccountLinks])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const allRefs: EntityRefRecord[] = []
    for (const c of cards) {
      for (const r of c.accountRefs) allRefs.push(r)
    }
    for (const list of Object.values(reverseAccountRefsByCard)) {
      for (const r of list) allRefs.push(r)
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
  }, [cards, reverseAccountRefsByCard, providersGate, plugins])

  const clearDimensionFilters = useCallback(() => {
    setBinFilter(null)
    setCountryFilter(null)
    setStatusTagFilter(null)
    setExpiryFilter(null)
    setProfileFilter(null)
    setAccountFilter(null)
  }, [])

  useEntityFocusNavigation(
    pluginId,
    useCallback(
      (pointer) => {
        setKeyword('')
        clearDimensionFilters()
        setActiveId(pointer.entityId)
        focusPluginRow(pointer.entityId)
      },
      [clearDimensionFilters],
    ),
  )

  const tagMap = useMemo(
    () => new Map(businessTags.map((tag) => [tag.id, tag])),
    [businessTags],
  )

  const linkedProfilesByCard = useMemo(() => {
    const profileMap = new Map(workspaceState.profiles.map((p) => [p.id, p]))
    const connMap = new Map(workspaceState.connections.map((c) => [c.id, c.name]))
    const result = new Map<string, LinkedCardProfileItem[]>()

    for (const b of profileBindings) {
      const p = profileMap.get(b.profileId)
      const list = result.get(b.cardId) ?? []
      list.push({
        profileId: b.profileId,
        profileName: p?.name ?? `Profile ${b.profileId.slice(0, 8)}`,
        connectionId: p?.connectionId ?? null,
        workspaceName: p ? (connMap.get(p.connectionId) ?? null) : null,
        boundAt: b.boundAt,
      })
      result.set(b.cardId, list)
    }
    return result
  }, [profileBindings, workspaceState.profiles, workspaceState.connections])

  const mergedAccountsByCard = useMemo(() => {
    const map = new Map<
      string,
      { merged: EntityRefRecord[]; directKeys: Set<string> }
    >()
    for (const card of cards) {
      const seen = new Map<string, EntityRefRecord>()
      const directKeys = new Set<string>()
      for (const ref of card.accountRefs) {
        const k = entityPointerKey(ref.pointer)
        seen.set(k, ref)
        directKeys.add(k)
      }
      for (const revRef of reverseAccountRefsByCard[card.id] ?? []) {
        const k = entityPointerKey(revRef.pointer)
        if (!seen.has(k)) seen.set(k, revRef)
      }
      map.set(card.id, { merged: [...seen.values()], directKeys })
    }
    return map
  }, [cards, reverseAccountRefsByCard])

  const openRowStatusPicker = useCallback(
    (card: VirtualCardRecord, anchorEl: HTMLElement) => {
      const rect = anchorEl.getBoundingClientRect()
      setStatusPicker({
        cardIds: [card.id],
        anchorPoint: { x: rect.left, y: rect.bottom + 4 },
      })
    },
    [],
  )

  const handleToggleBusinessTag = useCallback(
    async (cardIds: string[], tagId: string) => {
      if (cardIds.length === 0) return
      setMutating(true)
      try {
        const res = await client.toggleBusinessTags({ cardIds, tagId })
        const updatedMap = new Map(res.updatedCards.map((c) => [c.id, c]))
        setCards((prev) => prev.map((c) => updatedMap.get(c.id) ?? c))
        setBusinessTags(res.businessTags)
      } catch (cause) {
        toast.fail({ title: '更新业务状态失败', detail: cause })
      } finally {
        setMutating(false)
      }
    },
    [client],
  )

  const handleCreateBusinessTag = useCallback(
    async (input: string, cardIds: string[]) => {
      setMutating(true)
      try {
        const res = await client.createBusinessTag({ input, cardIds })
        const updatedMap = new Map(res.updatedCards.map((c) => [c.id, c]))
        setCards((prev) => prev.map((c) => updatedMap.get(c.id) ?? c))
        setBusinessTags(res.businessTags)
        toast.ok(`已创建业务状态 ${res.tag.emoji} ${res.tag.label}`)
      } catch (cause) {
        toast.fail({ title: '创建业务状态失败', detail: cause })
      } finally {
        setMutating(false)
      }
    },
    [client],
  )

  const handleSetAccountRefs = useCallback(
    async (card: VirtualCardRecord, nextRefs: EntityRefRecord[]) => {
      setMutating(true)
      try {
        const res = await client.setCardAccounts({
          cardId: card.id,
          accountRefs: nextRefs,
        })
        setCards((prev) => prev.map((c) => (c.id === res.card.id ? res.card : c)))
        toast.ok('已更新账号池关联')
      } catch (cause) {
        toast.fail({ title: '更新账号池关联失败', detail: cause })
      } finally {
        setMutating(false)
      }
    },
    [client],
  )

  const handleUnlinkAccountOne = useCallback(
    (card: VirtualCardRecord, target: EntityRefRecord) => {
      const targetKey = entityPointerKey(target.pointer)
      const next = card.accountRefs.filter(
        (ref) => entityPointerKey(ref.pointer) !== targetKey,
      )
      void handleSetAccountRefs(card, next)
    },
    [handleSetAccountRefs],
  )

  // Build `全部配置`-style FilterMenu fields & FilterChips
  const { filterFields, filterChips, activeFilterCount } = useMemo(() => {
    const tagCountMap = new Map(tagFacets.map((f) => [f.tagId, f.count]))
    const untaggedCount = cards.filter((c) => c.businessTagIds.length === 0).length
    const now = new Date()
    let expiredCount = 0
    let profileBoundCount = 0
    let accountLinkedCount = 0
    for (const c of cards) {
      if (isVirtualCardExpired(c.expiry, now)) expiredCount++
      if ((linkedProfilesByCard.get(c.id)?.length ?? 0) > 0) profileBoundCount++
      if ((mergedAccountsByCard.get(c.id)?.merged.length ?? 0) > 0) accountLinkedCount++
    }
    const validCount = cards.length - expiredCount

    const fields: FilterField[] = [
      {
        id: 'businessStatus',
        label: '业务状态',
        current: statusTagFilter,
        set: setStatusTagFilter,
        values: [
          ...businessTags.map((tag) => ({
            value: tag.id,
            label: `${tag.emoji} ${tag.label}`,
            content: <BusinessTagChip tag={tag} />,
            count: tagCountMap.get(tag.id) ?? 0,
          })),
          {
            value: UNTAGGED_FILTER_VALUE,
            label: '未标记状态',
            count: untaggedCount,
          },
        ],
      },
      {
        id: 'cardBin',
        label: '卡 BIN',
        current: binFilter,
        set: setBinFilter,
        values: binFacets.map((item) => ({
          value: item.bin,
          label: item.bin,
          count: item.count,
        })),
      },
      {
        id: 'country',
        label: '国家',
        current: countryFilter,
        set: setCountryFilter,
        values: countryFacets.map((item) => ({
          value: item.country,
          label: item.country,
          count: item.count,
        })),
      },
      {
        id: 'expiry',
        label: '有效期',
        current: expiryFilter,
        set: (v) => setExpiryFilter(v as 'valid' | 'expired' | null),
        values: [
          { value: 'valid', label: '有效期内', count: validCount },
          { value: 'expired', label: '已过期', count: expiredCount },
        ],
      },
      {
        id: 'profile',
        label: '窗口配置',
        current: profileFilter,
        set: (v) => setProfileFilter(v as 'bound' | 'unbound' | null),
        values: [
          { value: 'bound', label: '已关联窗口配置', count: profileBoundCount },
          {
            value: 'unbound',
            label: '未关联窗口配置',
            count: cards.length - profileBoundCount,
          },
        ],
      },
      {
        id: 'account',
        label: '账号池',
        current: accountFilter,
        set: (v) => setAccountFilter(v as 'linked' | 'unlinked' | null),
        values: [
          { value: 'linked', label: '已关联账号池', count: accountLinkedCount },
          {
            value: 'unlinked',
            label: '未关联账号池',
            count: cards.length - accountLinkedCount,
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
    cards,
    businessTags,
    tagFacets,
    binFacets,
    countryFacets,
    linkedProfilesByCard,
    mergedAccountsByCard,
    statusTagFilter,
    binFilter,
    countryFilter,
    expiryFilter,
    profileFilter,
    accountFilter,
  ])

  const filteredCards = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    const now = new Date()

    return cards.filter((card) => {
      if (binFilter && !card.cardNumber.startsWith(binFilter)) return false
      if (countryFilter && card.country.toLowerCase() !== countryFilter.toLowerCase()) {
        return false
      }
      if (statusTagFilter === UNTAGGED_FILTER_VALUE) {
        if (card.businessTagIds.length > 0) return false
      } else if (statusTagFilter && !card.businessTagIds.includes(statusTagFilter)) {
        return false
      }
      const boundCount = linkedProfilesByCard.get(card.id)?.length ?? 0
      const accCount = mergedAccountsByCard.get(card.id)?.merged.length ?? 0
      if (profileFilter === 'bound' && boundCount === 0) return false
      if (profileFilter === 'unbound' && boundCount > 0) return false
      if (accountFilter === 'linked' && accCount === 0) return false
      if (accountFilter === 'unlinked' && accCount > 0) return false

      if (expiryFilter !== null) {
        const expired = isVirtualCardExpired(card.expiry, now)
        if (expiryFilter === 'valid' && expired) return false
        if (expiryFilter === 'expired' && !expired) return false
      }
      if (q) {
        const tagTexts = card.businessTagIds
          .map((id) => {
            const tag = tagMap.get(id)
            return tag ? `${tag.emoji} ${tag.label}` : ''
          })
          .filter(Boolean)
        const profileNames = (linkedProfilesByCard.get(card.id) ?? []).map(
          (p) => p.profileName,
        )
        const accountTitles = (mergedAccountsByCard.get(card.id)?.merged ?? []).map(
          (r) => r.snapshot.title,
        )
        const hay = [
          card.cardBin,
          card.cardNumber,
          card.expiry,
          card.cvv,
          card.cardholder,
          card.fullName,
          card.firstName,
          card.lastName,
          card.phone,
          card.email,
          card.country,
          card.state,
          card.city,
          card.address1,
          card.postalCode,
          card.note,
          ...tagTexts,
          ...profileNames,
          ...accountTitles,
        ]
        if (!hay.some((v) => v.toLowerCase().includes(q))) return false
      }
      return true
    })
  }, [
    cards,
    keyword,
    binFilter,
    countryFilter,
    statusTagFilter,
    profileFilter,
    accountFilter,
    expiryFilter,
    tagMap,
    linkedProfilesByCard,
    mergedAccountsByCard,
  ])

  const makeRowItem = useCallback(
    (card: VirtualCardRecord): VirtualCardRowItem => {
      const accInfo = mergedAccountsByCard.get(card.id)
      return {
        card,
        createdAtMs: Date.parse(card.createdAt) || 0,
        tagMap,
        linkedProfiles: linkedProfilesByCard.get(card.id) ?? [],
        mergedAccountRefs: accInfo?.merged ?? [],
        directAccountPointerKeys: accInfo?.directKeys ?? new Set<string>(),
        resolutions,
        busy: mutating,
        onOpenStatusPicker: openRowStatusPicker,
        onOpenProfileModal: (c) => setBindingCard(c),
        onOpenAccountPicker: (c) => setPickingAccountCard(c),
        onUnlinkAccount: handleUnlinkAccountOne,
      }
    },
    [
      tagMap,
      linkedProfilesByCard,
      mergedAccountsByCard,
      resolutions,
      mutating,
      openRowStatusPicker,
      handleUnlinkAccountOne,
    ],
  )

  const allSizingItems = useMemo(
    () => cards.map(makeRowItem),
    [cards, makeRowItem],
  )
  const rowItems = useMemo(
    () => filteredCards.map(makeRowItem),
    [filteredCards, makeRowItem],
  )

  const list = useListLayout({
    storageKey: LAYOUT_STORAGE_KEY,
    defs: VIRTUAL_CARD_COLUMNS,
    items: rowItems,
    sizingRows: allSizingItems,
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

  const selectedCards = useMemo(
    () => cards.filter((c) => selectedIds.has(c.id)),
    [cards, selectedIds],
  )

  const statusPickerCards = useMemo(() => {
    if (!statusPicker) return []
    const set = new Set(statusPicker.cardIds)
    return cards.filter((c) => set.has(c.id))
  }, [cards, statusPicker])

  const narrowed = keyword.trim() !== '' || activeFilterCount > 0
  const emptyInventory = loadedOnce && !loading && cards.length === 0 && !narrowed

  const rowMenu = useCallback(
    (row: VirtualCardRowItem): MenuItem[] => [
      {
        label: '复制整卡多行文本',
        icon: <CopyIcon className="size-3.5" />,
        onSelect: () =>
          copyPlainField(formatVirtualCardTextBlock(row.card), '整张虚拟卡信息'),
      },
      {
        label: '管理窗口配置关联',
        icon: <NavBrowsersIcon className="size-3.5" />,
        onSelect: () => setBindingCard(row.card),
      },
      {
        label: '关联账号池账号',
        icon: <ReplaceLinkIcon className="size-3.5" />,
        onSelect: () => setPickingAccountCard(row.card),
      },
      {
        label: '编辑虚拟卡',
        icon: <EditIcon className="size-3.5" />,
        onSelect: () => setFormModal({ open: true, card: row.card }),
      },
      { type: 'separator' },
      {
        label: '删除虚拟卡',
        danger: true,
        icon: <DeleteIcon className="size-3.5" />,
        onSelect: () => setRemovingCards([row.card]),
      },
    ],
    [],
  )

  if (!native) {
    return (
      <PluginUnavailableView
        title={plugin?.name ?? '虚拟卡'}
        heading="网页预览未连接原生插件进程"
        hint="虚拟卡插件仅在 Raccoon 桌面工作台中读写本机私有存储，不在网页预览中伪造数据。"
        onManage={onManage}
      />
    )
  }

  if (!ready) {
    return (
      <PluginUnavailableView
        title={plugin?.name ?? '虚拟卡'}
        heading="虚拟卡插件当前未就绪"
        hint="请确认插件已启用并授权 virtual.card 能力。"
        onManage={onManage}
      />
    )
  }

  return (
    <>
      <PageHeader
        title={plugin?.name ?? '虚拟卡'}
        count={
          loadedOnce && !loading && !emptyInventory
            ? narrowed
              ? { shown: filteredCards.length, total: cards.length }
              : cards.length
            : undefined
        }
        filter={
          emptyInventory
            ? undefined
            : {
                value: keyword,
                onChange: setKeyword,
                placeholder: '搜索卡号、BIN、姓名、邮箱或关联项…',
              }
        }
        actions={
          <div className="flex items-center flex-none gap-2">
            {!emptyInventory && (
              <>
                <FilterMenu
                  open={filterOpen}
                  onOpenChange={setFilterOpen}
                  fields={filterFields}
                  activeCount={activeFilterCount}
                  label="筛选虚拟卡"
                  disabled={loading || mutating}
                />
                <VirtualCardColumnsMenu
                  defs={VIRTUAL_CARD_COLUMNS}
                  api={list.api}
                  sort={list.sort}
                  onSortChange={list.setSort}
                  disabled={loading || mutating}
                />
              </>
            )}
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={mutating}
              leftIcon={<DownloadIcon className="size-3.5" />}
              onClick={() => setIoModal({ open: true, tab: 'paste' })}
            >
              导入 / 导出
            </Button>
            <HeaderMenu
              label="虚拟卡更多操作"
              items={[
                {
                  label: '刷新列表',
                  icon: <RefreshIcon className="size-3.5" />,
                  disabled: loading || mutating,
                  onSelect: () => void refresh(),
                },
                {
                  label: '粘贴多行文本导入…',
                  disabled: mutating,
                  onSelect: () => setIoModal({ open: true, tab: 'paste' }),
                },
                {
                  label: 'CSV / XLSX 文件导入…',
                  disabled: mutating,
                  onSelect: () => setIoModal({ open: true, tab: 'file' }),
                },
                {
                  label: '明文导出虚拟卡…',
                  disabled: mutating || cards.length === 0,
                  onSelect: () => setIoModal({ open: true, tab: 'export' }),
                },
              ]}
            />
            <Button
              size="xsmall"
              mode="filled"
              variant="primary"
              disabled={mutating}
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={() => setFormModal({ open: true, card: null })}
            >
              新建虚拟卡
            </Button>
          </div>
        }
      />

      <PageBody scroll={false} className="relative">
        <div className="relative flex min-h-0 flex-1 gap-panel">
          <ListColumn>
            <FilterChips chips={filterChips} onClear={clearDimensionFilters} />

            {!storageDurable && (
              <Alert status="warning" variant="lighter" className="mb-2">
                当前虚拟卡运行在内存存储模式，关闭应用后数据不会保留。
              </Alert>
            )}

            <PluginBulkBar
              count={selectedIds.size}
              onClear={() => setSelectedIds(new Set())}
              onClosedWithFocus={() => focusPluginRow()}
            >
              {(narrow) => (
                <>
                  <span ref={bulkStatusBtnRef} className="inline-flex">
                    <PluginBulkAction
                      label="业务状态"
                      narrow={narrow}
                      keepLabel
                      disabled={mutating}
                      onClick={() => setBulkStatusOpen(true)}
                    />
                  </span>
                  <PluginBulkAction
                    label="复制多行文本"
                    icon={<CopyIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={mutating}
                    onClick={() => {
                      const text = selectedCards
                        .map((c) => formatVirtualCardTextBlock(c))
                        .join('\n\n---\n\n')
                      copyPlainField(
                        text,
                        `已选 ${selectedCards.length} 张虚拟卡信息`,
                      )
                    }}
                  />
                  <PluginBulkAction
                    label="批量建窗口"
                    icon={<NavBrowsersIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={
                      mutating || selectedCards.length > MAX_BATCH_PROFILES
                    }
                    onClick={() => {
                      setBatchProfilesTargets(
                        selectedCards.map((c) => ({
                          id: c.id,
                          name: `${c.cardBin} / ${c.cardholder || c.cardNumber.slice(-4)}`,
                        })),
                      )
                    }}
                  />
                  <PluginBulkAction
                    label="导出选中"
                    icon={<DownloadIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={mutating}
                    onClick={() => setIoModal({ open: true, tab: 'export' })}
                  />
                  <PluginBulkAction
                    label="删除"
                    icon={<DeleteIcon className="size-3.5" />}
                    narrow={narrow}
                    danger
                    keepLabel
                    disabled={mutating}
                    onClick={() => setRemovingCards(selectedCards)}
                  />
                </>
              )}
            </PluginBulkBar>

            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              <DataList
                aria-label="虚拟卡列表"
                status={
                  !loadedOnce && loading
                    ? 'loading'
                    : !loadedOnce && error
                      ? 'error'
                      : 'ready'
                }
                loading={<LoadingRows inGrid />}
                error={
                  <EmptyState
                    icon={<NavExtensionsIcon />}
                    title="虚拟卡列表读取失败"
                    hint={error ?? undefined}
                    action={{
                      label: '重试',
                      onClick: () => void refresh(),
                    }}
                  />
                }
                items={list.items}
                columns={list.columns}
                layout={dataListLayout}
                rowHeight={LIST_ROW_HEIGHT}
                getId={(row) => row.card.id}
                getName={(row) => row.card.cardNumber}
                selected={selectedIds}
                onSelectedChange={(next) => {
                  if (!mutating) setSelectedIds(next)
                }}
                activeId={activeId}
                onActiveChange={setActiveId}
                onDelete={(ids) => {
                  if (mutating) return
                  const targets = cards.filter((c) => ids.includes(c.id))
                  if (targets.length > 0) setRemovingCards(targets)
                }}
                menuItems={rowMenu}
                bottomInset={bottomInset}
                labels={{
                  selectAll: t('profileTable.selectAll'),
                  select: (name) => `选择 ${name}`,
                  more: t('profileRowActions.moreActions'),
                  actions: t('profileTable.colActions'),
                  selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                  selectionCleared: '已取消选择',
                }}
                empty={
                  keyword.trim() ? (
                    <EmptyState
                      icon={<SearchIcon />}
                      title={`未找到“${keyword.trim()}”`}
                      action={{ label: '清除搜索', onClick: () => setKeyword('') }}
                    />
                  ) : activeFilterCount > 0 ? (
                    <EmptyState
                      icon={<NavExtensionsIcon />}
                      title="没有符合筛选条件的虚拟卡"
                      action={{ label: '清除筛选', onClick: clearDimensionFilters }}
                    />
                  ) : (
                    <EmptyState
                      icon={<NavExtensionsIcon />}
                      title="暂无虚拟卡记录"
                      hint="支持直接粘贴多行键值格式的虚拟卡信息批量保存，全部字段按明文保存且点击即复制。"
                      action={{
                        label: '粘贴多行文本导入',
                        icon: <DownloadIcon className="size-3.5" />,
                        onClick: () => setIoModal({ open: true, tab: 'paste' }),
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
          </ListColumn>
        </div>
      </PageBody>

      <BusinessStatusPicker
        open={Boolean(statusPicker)}
        cards={statusPickerCards}
        tags={businessTags}
        anchorPoint={statusPicker?.anchorPoint}
        busy={mutating}
        onToggle={(cardIds, tagId) => void handleToggleBusinessTag(cardIds, tagId)}
        onCreate={(input, cardIds) => void handleCreateBusinessTag(input, cardIds)}
        onClose={() => setStatusPicker(null)}
      />

      <BusinessStatusPicker
        open={bulkStatusOpen}
        cards={selectedCards}
        tags={businessTags}
        anchorRef={bulkStatusBtnRef}
        busy={mutating}
        onToggle={(cardIds, tagId) => void handleToggleBusinessTag(cardIds, tagId)}
        onCreate={(input, cardIds) => void handleCreateBusinessTag(input, cardIds)}
        onClose={() => setBulkStatusOpen(false)}
      />

      <VirtualCardFormModal
        open={formModal.open}
        card={formModal.card}
        businessTags={businessTags}
        resolutions={resolutions}
        onClose={() => setFormModal({ open: false, card: null })}
        onSave={async (input) => {
          setMutating(true)
          try {
            await client.saveCard(input)
            toast.saved(input.id ? '虚拟卡修改已保存' : '虚拟卡已保存')
            await refresh()
          } finally {
            setMutating(false)
          }
        }}
      />

      <VirtualCardImportExportModal
        open={ioModal.open}
        initialTab={ioModal.tab}
        selectedIds={[...selectedIds]}
        client={client}
        onImported={() => void refresh()}
        onClose={() => setIoModal((prev) => ({ ...prev, open: false }))}
      />

      {bindingCard && (
        <VirtualCardProfileBindModal
          open
          cardId={bindingCard.id}
          cardTitle={bindingCard.cardNumber}
          connectionId={connectionId}
          bindings={profileBindings}
          linkedProfiles={linkedProfilesByCard.get(bindingCard.id) ?? []}
          client={client}
          onSaved={() => void refresh()}
          onClose={() => setBindingCard(null)}
        />
      )}

      {pickingAccountCard && (
        <EntityPickerModal
          open
          title={`关联账号池账号 / ${pickingAccountCard.cardNumber}`}
          cardinality="many"
          filter={ACCOUNT_POOL_FILTER}
          initialSelection={pickingAccountCard.accountRefs}
          onConfirm={(selected) => {
            const targetCard = pickingAccountCard
            setPickingAccountCard(null)
            void handleSetAccountRefs(targetCard, selected)
          }}
          onClose={() => setPickingAccountCard(null)}
        />
      )}

      {batchProfilesTargets && (
        <ProfileBatchDialog
          open
          targets={batchProfilesTargets}
          defaultConnectionId={connectionId}
          onOpenChange={(open) => {
            if (!open) setBatchProfilesTargets(null)
          }}
          onBind={async (targetCardId, profileId) => {
            const res = await client.bindProfile({
              cardId: targetCardId,
              profileId,
              allowDuplicateProfiles: true,
            })
            if (res.outcome !== 'bound') {
              throw new Error('虚拟卡窗口配置绑定未成功')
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
        open={removingCards.length > 0}
        status="error"
        title={
          removingCards.length === 1
            ? '删除虚拟卡'
            : `删除 ${removingCards.length} 张虚拟卡`
        }
        description="删除后无法恢复，并将同步解除这些虚拟卡与窗口配置的关联关系（关联的账号池账号本身不会被删除）。"
        confirmLabel="删除虚拟卡"
        isLoading={mutating}
        onOpenChange={(open) => {
          if (!open && !mutating) setRemovingCards([])
        }}
        onConfirm={() => {
          const ids = removingCards.map((c) => c.id)
          setMutating(true)
          void client
            .removeCards(ids)
            .then(
              () => {
                setRemovingCards([])
                toast.saved('虚拟卡已删除')
                return refresh()
              },
              (cause) => toast.fail({ title: '删除失败', detail: cause }),
            )
            .finally(() => setMutating(false))
        }}
      />
    </>
  )
}
