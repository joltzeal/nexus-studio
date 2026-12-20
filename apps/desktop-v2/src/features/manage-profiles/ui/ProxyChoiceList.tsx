import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  Badge,
  Button,
  cn,
  Input,
  layoutRect,
  swallowFollowUpClick,
  Tooltip,
  useListNavigation,
  useVirtualList,
  type BadgeColor,
  type ComboboxOption,
} from '@proxyshard/shardx-ui-kit'
import type {
  ProviderSubscription,
  ProxySiteDefinition,
} from '@nexus/plugin-contracts/proxy-pool'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { proxyPoolApi } from '../../../raccoon/plugins/proxy-pool/api'
import {
  PROXY_PRODUCT_LABELS,
  proxySiteApi,
} from '../../../raccoon/plugins/proxy-pool/providers'
import {
  resolveProviderDisplayName,
  useProxyPoolCache,
} from '../../../raccoon/plugins/proxy-pool/pool-cache'
import {
  addressOf,
  EMPTY_QUERY,
  exitScore,
  PROXY_PLUGIN_ID,
  scoreTone,
  type ProxyRow,
} from '../../../raccoon/plugins/proxy-pool/model'
import {
  poolDefaultChoice,
  poolProxyChoice,
  poolProxyEndpoint,
} from '../../../raccoon/profile-proxy'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useWorkspace } from '../../../raccoon/store'
import {
  AddIcon,
  BackIcon,
  ChevronRightIcon,
  FolderIcon,
  GlobeIcon,
  RouteIcon,
  SearchIcon,
  TickIcon,
} from '../../../shared/icons'
import { useT, type T } from '../../../shared/i18n'
import { ProxyFlag } from '../../../shared/ui/ProxyFlag'
import {
  ProxyUsageBadge,
  useProxyUsageMap,
  type ProxyUsageSummary,
} from './useProxyUsage'

const pageSize = 100
const CREATE_ROW_ID = '\u0000create'

const ON_HIGHLIGHT: Record<BadgeColor, string> = {
  success: 'group-data-highlighted:text-success-text-on-highlight',
  error: 'group-data-highlighted:text-error-text-on-highlight',
  warning: 'group-data-highlighted:text-warning-text-on-highlight',
  information: 'group-data-highlighted:text-information-text-on-highlight',
  primary: 'group-data-highlighted:text-primary-text-on-highlight',
  gray: 'group-data-highlighted:text-text-strong-950',
}

type PickerOption = ComboboxOption & {
  /** Compact 42px two-row layout for Proxy Pool endpoints. */
  twoLine?: boolean
}

type ListItem = PickerOption & {
  id: string
  create?: boolean
}

function matchesQuery(option: ComboboxOption, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = [option.label, option.hint ?? '', ...(option.keywords ?? [])]
    .join(' ')
    .toLowerCase()
  return words.every((word) => haystack.includes(word))
}

function usePoolSession() {
  return usePluginCatalog(({ plugins }) => {
    const plugin = plugins.find((item) => item.id === PROXY_PLUGIN_ID)
    if (
      !isNativeRaccoon() ||
      !plugin?.enabled ||
      plugin.state !== 'running' ||
      !plugin.capabilities.includes('proxy.provider') ||
      !plugin.granted.includes('proxy.provider') ||
      !['proxy.list', 'proxy.get', 'proxy.resolve'].every((method) =>
        plugin.methods.includes(method),
      )
    )
      return null
    return JSON.stringify([
      plugin.version,
      plugin.installation,
      plugin.runtimeGeneration,
      plugin.methods.includes('proxy.providers.list'),
      plugin.methods.includes('proxy.providerSubscriptions.list'),
    ])
  })
}

export function useWorkspaceProxyPool() {
  const { connections, connectionId, probe } = useWorkspace()
  return (
    connections.some(
      (connection) =>
        connection.id === connectionId && connection.capabilities.proxyPlugin,
    ) && probe?.capabilities.proxyPlugin === true
  )
}

export function useProxyPoolAvailable() {
  return usePoolSession() !== null
}

export function usePoolProxyLabel(value: string | null | undefined) {
  const t = useT()
  const isDefault = value === poolDefaultChoice
  const endpoint = poolProxyEndpoint(value)
  const session = usePoolSession()
  const cacheRevision = useProxyPoolCache((state) => state.revision)
  const key =
    session && endpoint !== null ? `${session}:${cacheRevision}:${endpoint}` : null
  const [result, setResult] = useState<
    | { key: string; ok: true; subscriptionName: string; name: string; enabled: boolean }
    | { key: string; ok: false }
    | null
  >(null)
  useEffect(() => {
    if (!key || endpoint === null) return
    let active = true
    void proxyPoolApi.get(endpoint).then(
      async (row) => {
        let subscriptionName = ''
        if (row.origin && typeof proxySiteApi.subscriptions === 'function') {
          try {
            const subscriptions = await proxySiteApi.subscriptions()
            subscriptionName =
              subscriptions.find((item) => item.id === row.origin?.subscriptionId)
                ?.name ?? ''
          } catch {
            subscriptionName = ''
          }
        }
        if (active)
          setResult({
            key,
            ok: true,
            subscriptionName,
            name: row.name || addressOf(row),
            enabled: row.enabled,
          })
      },
      () => {
        if (active) setResult({ key, ok: false })
      },
    )
    return () => {
      active = false
    }
  }, [key, endpoint])
  if (isDefault) {
    return session
      ? t('raccoon.proxyPool.defaultAssign')
      : t('raccoon.proxyPool.defaultAssignPluginUnavailable')
  }
  if (endpoint === null) return null
  if (!session)
    return t('raccoon.proxyPool.endpointPluginUnavailable', { id: endpoint })
  if (result?.key === key) {
    if (!result.ok)
      return t('raccoon.proxyPool.endpointUnavailableFull', { id: endpoint })
    const target = `${result.subscriptionName ? `${result.subscriptionName} / ` : ''}${result.name}`
    return result.enabled
      ? t('raccoon.proxyPool.entryLabel', { target })
      : t('raccoon.proxyPool.entryLabelDisabled', { target })
  }
  return t('raccoon.proxyPool.endpointShort', { id: endpoint })
}

function cleanPlace(row: ProxyRow): string {
  if (row.geo?.status !== 'ok') return ''
  const rawCity = row.geo.city?.replace(/\s*\(.*\)$/, '').trim() ?? ''
  return rawCity || (row.geo.country?.trim() ?? '')
}

function poolGeoSummary(
  row: ProxyRow,
  group: string | undefined,
  subscriptionName: string | undefined,
  hideSubscriptionHint: boolean,
  t: T,
): string {
  const cc = row.geo?.countryCode?.trim() || ''
  const place = cleanPlace(row)
  const isp = row.geo?.isp?.trim() || row.reputation?.provider?.trim() || ''
  if (cc || place) {
    return [cc, place, isp].filter(Boolean).join(' / ')
  }
  const fallbackParts = [
    hideSubscriptionHint ? undefined : subscriptionName,
    group,
    isp,
  ].filter((part): part is string => Boolean(part && part.trim()))
  if (fallbackParts.length > 0) return fallbackParts.join(' / ')
  return t('raccoon.proxyPool.geoUnknown')
}

function poolOption(
  row: ProxyRow,
  group: string | undefined,
  blocked: boolean,
  subscriptionName: string | undefined,
  usage: ProxyUsageSummary | undefined,
  t: T,
  hideSubscriptionHint = false,
): PickerOption {
  const address = addressOf(row)
  const customName = row.name.trim()
  const hasCustomName = Boolean(customName && customName !== address)
  const label = hasCustomName ? customName : address
  const geoText = poolGeoSummary(row, group, subscriptionName, hideSubscriptionHint, t)
  const score = exitScore(row.reputation)
  const tone = scoreTone(score)
  const otherCount = usage?.otherNames.length ?? 0
  const totalBound = otherCount + (usage?.usedByCurrent ? 1 : 0)
  const boundTooltip =
    totalBound > 0
      ? [
          ...(usage?.usedByCurrent ? [t('raccoon.proxyPool.currentHint')] : []),
          ...(usage?.otherNames ?? []),
        ]
          .filter(Boolean)
          .join(' / ')
      : undefined

  const keywords = [
    address,
    customName,
    row.username,
    ...row.schemes,
    subscriptionName,
    group,
    row.geo?.city,
    row.geo?.country,
    row.geo?.countryCode,
    row.geo?.isp,
    row.reputation?.provider,
    row.reputation?.networkType,
    ...(usage?.otherNames ?? []),
  ].filter((value): value is string => !!value)

  return {
    value: poolProxyChoice(row.id),
    label,
    keywords,
    twoLine: true,
    content: (
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <ProxyFlag cc={row.geo?.countryCode ?? ''} height={14} />
        <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
          <span className="flex min-w-0 items-center justify-between gap-2 leading-tight">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="flex min-w-0 items-center text-mono font-medium">
                <span className="truncate">{row.host}</span>
                <span className="shrink-0">:{row.port}</span>
              </span>
              {hasCustomName && (
                <span className="max-w-[96px] shrink truncate text-micro text-text-soft-400 group-data-highlighted:text-text-sub-600">
                  {customName}
                </span>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {!row.enabled ? (
                <Badge
                  size="small"
                  color="gray"
                  className="shrink-0 group-data-highlighted:text-text-strong-950"
                >
                  {t('raccoon.proxyPool.disabled')}
                </Badge>
              ) : row.checkStatus === 'failed' ? (
                <Badge
                  size="small"
                  color="error"
                  className="shrink-0 group-data-highlighted:text-error-text-on-highlight"
                >
                  {t('raccoon.proxyPool.checkFailed')}
                </Badge>
              ) : score !== null ? (
                <Badge
                  size="small"
                  color={tone}
                  className={cn('shrink-0 tabular-nums', ON_HIGHLIGHT[tone])}
                >
                  {t('raccoon.proxyPool.scoreBadge', { score })}
                </Badge>
              ) : (
                <span className="shrink-0 text-micro text-text-soft-400 group-data-highlighted:text-text-sub-600 tabular-nums">
                  {t('raccoon.proxyPool.noScore')}
                </span>
              )}
            </span>
          </span>
          <span className="flex min-w-0 items-center justify-between gap-2 text-micro leading-tight">
            <span className="min-w-0 flex-1 truncate text-text-soft-400 group-data-highlighted:text-text-sub-600">
              {geoText}
            </span>
            {otherCount > 0 ? (
              <Tooltip content={boundTooltip} delay={300}>
                <span className="shrink-0 font-medium text-warning-text group-data-highlighted:text-warning-text-on-highlight tabular-nums">
                  {t('raccoon.proxyPool.boundCountShort', { n: totalBound })}
                </span>
              </Tooltip>
            ) : usage?.usedByCurrent ? (
              <span className="shrink-0 font-medium text-primary-text tabular-nums">
                {t('raccoon.proxyPool.currentBoundShort')}
              </span>
            ) : (
              <span className="shrink-0 text-text-soft-400 group-data-highlighted:text-text-sub-600 tabular-nums">
                {t('raccoon.proxyPool.idleShort')}
              </span>
            )}
          </span>
        </span>
      </span>
    ),
    disabled: !row.enabled || blocked,
  }
}

type Selection =
  | { multiple?: false; value: string | null; onChange: (value: string) => void }
  | {
      multiple: true
      value: string[]
      onChange: (value: string, checked: boolean) => void
      maxSelections?: number
      onFillChoices?: (candidates: string[]) => void
    }

type Props = Selection & {
  options: ComboboxOption[]
  allowPool: boolean
  label: string
  autoFocus?: boolean
  create?: (query: string) => void
  canCreate?: (query: string) => boolean
  createLabel?: (query: string) => string
  footer?: ReactNode
  unavailableChoices?: ReadonlySet<string>
  currentProfileId?: string | null
  excludeProfileIds?: ReadonlySet<string>
}

function SearchableOptionPanel(
  props: Selection & {
    ariaLabel: string
    placeholder: string
    query: string
    onQueryChange: (query: string) => void
    autoFocus?: boolean
    betweenHeader?: ReactNode
    options: PickerOption[]
    hideList?: boolean
    emptyText: string
    rowHeight?: number
    maxListHeight?: number
    onCreate?: (query: string) => void
    createLabel?: (query: string) => string
  },
) {
  const {
    ariaLabel,
    placeholder,
    query,
    onQueryChange,
    autoFocus = true,
    betweenHeader,
    options,
    hideList = false,
    emptyText,
    rowHeight = 30,
    maxListHeight = 264,
    onCreate,
    createLabel,
  } = props

  const listId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollTo = useRef<((i: number) => void) | null>(null)
  const trimmed = query.trim()

  const exact = useMemo(
    () =>
      trimmed
        ? options.find(
            (o) => o.label.trim().toLowerCase() === trimmed.toLowerCase(),
          )
        : undefined,
    [options, trimmed],
  )

  const rows = useMemo<ListItem[]>(() => {
    if (hideList) return []
    const matches = trimmed ? options.filter((o) => matchesQuery(o, trimmed)) : options
    const list: ListItem[] = matches.map((o) => ({ ...o, id: o.value }))
    if (onCreate && trimmed && !exact) {
      list.push({
        id: CREATE_ROW_ID,
        value: CREATE_ROW_ID,
        label: createLabel ? createLabel(trimmed) : trimmed,
        create: true,
      })
    }
    return list
  }, [options, hideList, trimmed, onCreate, exact, createLabel])

  const open = rows.length > 0
  const reserveIcon = useMemo(
    () => options.some((o) => !!o.icon && !o.content),
    [options],
  )
  const checkedSet = props.multiple ? new Set(props.value) : null

  const pick = (row: ListItem, how: { alt: boolean; pointer: boolean }) => {
    if (row.create) {
      onCreate?.(trimmed)
      return
    }
    if (how.alt && !how.pointer && onCreate && trimmed) {
      if (!exact) {
        onCreate(trimmed)
        return
      }
      if (exact.disabled) return
      if (!props.multiple) props.onChange(exact.value)
      else if (!checkedSet!.has(exact.value)) props.onChange(exact.value, true)
      return
    }
    if (props.multiple) props.onChange(row.value, !checkedSet!.has(row.value))
    else props.onChange(row.value)
  }

  const nav = useListNavigation<ListItem>({
    items: rows,
    getId: (r) => r.id,
    isDisabled: (r) => !!r.disabled,
    homeEnd: false,
    onPick: pick,
    defaultActiveId: !props.multiple && props.value && !trimmed ? props.value : null,
    scrollToIndex: (i) => scrollTo.current?.(i),
  })

  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    if (open && !wasOpen.current) nav.reset()
    wasOpen.current = open
  })

  const PAD = 4
  const windowed = rows.length > 100
  const { range, totalHeight, offsetOf, scrollToIndex } = useVirtualList({
    count: windowed ? rows.length : 0,
    rowHeight,
    overscan: 10,
    scrollRef,
    headerHeight: PAD,
  })

  const reveal = (index: number) => {
    const el = scrollRef.current
    const row = rows[index] && document.getElementById(nav.optionId(rows[index].id))
    if (!el || !row) return
    const r = layoutRect(row)
    const box = layoutRect(el)
    if (r.top < box.top + PAD) el.scrollTop -= box.top + PAD - r.top
    else if (r.bottom > box.bottom - PAD) el.scrollTop += r.bottom - (box.bottom - PAD)
  }
  scrollTo.current = windowed ? scrollToIndex : reveal

  useLayoutEffect(() => {
    if (nav.activeIndex >= 0) scrollTo.current?.(nav.activeIndex)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reveal initial active option on mount
  }, [])

  const isChecked = (row: ListItem) =>
    props.multiple ? checkedSet!.has(row.value) : props.value === row.value

  const renderRow = (row: ListItem, i: number, style?: CSSProperties) => {
    const checked = isChecked(row)
    const optionProps = nav.getOptionProps(row, i)
    return (
      <div
        key={row.id}
        {...optionProps}
        onClick={(e) => {
          if (e.detail > 0 && !row.disabled && (!props.multiple || row.create)) {
            swallowFollowUpClick(e)
          }
          optionProps.onClick(e)
        }}
        aria-selected={props.multiple ? checked : checked || i === nav.activeIndex}
        aria-setsize={windowed ? rows.length : undefined}
        aria-posinset={windowed ? i + 1 : undefined}
        style={style}
        className={cn(
          'group flex select-none items-center gap-[7px] rounded-control px-[8px] text-body',
          row.twoLine ? 'h-[42px]' : 'h-[30px]',
          'data-highlighted:bg-bg-hover active:bg-bg-active data-highlighted:forced-selected',
          row.disabled
            ? 'text-text-disabled-300'
            : row.create
              ? 'text-primary-text'
              : 'text-text-strong-950',
        )}
      >
        {props.multiple && (
          <span
            aria-hidden="true"
            className={cn(
              'flex size-[17px] shrink-0 items-center justify-center rounded-chip',
              row.create
                ? 'text-primary-text'
                : checked
                  ? 'bg-primary-base text-static-white forced-edge'
                  : 'bg-bg-white-0 ring-1 ring-inset ring-stroke-control forced-edge',
            )}
          >
            {row.create ? (
              <AddIcon className="size-3.5" />
            ) : checked ? (
              <TickIcon className="size-[12px]" />
            ) : null}
          </span>
        )}
        {!props.multiple && row.create && (
          <span className="flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5">
            <AddIcon />
          </span>
        )}
        {row.content ? (
          row.twoLine ? (
            <span className="flex min-w-0 flex-1 items-center">{row.content}</span>
          ) : (
            <span className="min-w-0 flex-1 truncate">{row.content}</span>
          )
        ) : (
          <>
            {row.icon ? (
              <span className="flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5">
                {row.icon}
              </span>
            ) : (
              reserveIcon &&
              !row.create && <span aria-hidden="true" className="size-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
          </>
        )}
        {row.hint && (
          <span className="min-w-0 max-w-[55%] shrink truncate text-mono text-text-soft-400 group-data-highlighted:text-text-sub-600">
            {row.hint}
          </span>
        )}
        {!props.multiple && checked && (
          <TickIcon className="size-3.5 shrink-0 text-primary-text" />
        )}
      </div>
    )
  }

  const windowRows = () => {
    const shown: number[] = []
    for (let i = range.start; i < range.end; i++) shown.push(i)
    const a = nav.activeIndex
    if (a >= 0 && (a < range.start || a >= range.end)) {
      if (a < range.start) shown.unshift(a)
      else shown.push(a)
    }
    return shown
  }

  return (
    <div className="flex min-w-0 flex-col">
      <div className="border-b border-stroke-soft-200 px-[2px]">
        <Input
          variant="bare"
          inputSize="small"
          technical
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={
            open && nav.activeId ? nav.optionId(nav.activeId) : undefined
          }
          placeholder={placeholder}
          leftIcon={<SearchIcon className="size-3.5" />}
          autoFocus={autoFocus}
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value)
            nav.setActiveId(null)
          }}
          onKeyDown={(e) => {
            const composing = e.nativeEvent.isComposing || e.keyCode === 229
            if (e.key === 'Escape' && query && !composing) {
              e.preventDefault()
              e.stopPropagation()
              onQueryChange('')
              nav.setActiveId(null)
              return
            }
            if (nav.onKeyDown(e)) return
            if (e.key === 'Enter' && !composing) e.preventDefault()
          }}
        />
      </div>
      {betweenHeader}
      {!hideList &&
        (open ? (
          <div
            ref={scrollRef}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            aria-multiselectable={props.multiple || undefined}
            style={{ maxHeight: maxListHeight }}
            onMouseDown={(e) => e.preventDefault()}
            className="overflow-y-auto overscroll-contain p-[4px]"
          >
            {windowed ? (
              <div className="relative" style={{ height: totalHeight - 2 * PAD }}>
                {windowRows().map((i) =>
                  renderRow(rows[i], i, {
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: offsetOf(i) - PAD,
                  }),
                )}
              </div>
            ) : (
              rows.map((r, i) => renderRow(r, i))
            )}
          </div>
        ) : (
          <div
            role="status"
            className="px-3 py-4 text-center text-secondary text-text-sub-600"
          >
            {emptyText}
          </div>
        ))}
    </div>
  )
}

export function ProxyChoiceList(props: Props) {
  const t = useT()
  const session = usePoolSession()
  const usageMap = useProxyUsageMap({
    currentProfileId: props.currentProfileId,
    excludeProfileIds: props.excludeProfileIds,
    enabled: Boolean(props.multiple && props.onFillChoices),
  })
  const [inside, setInside] = useState(false)
  const [query, setQuery] = useState('')
  const entry = useRef<HTMLButtonElement>(null)
  const backToMain = () => {
    setInside(false)
    requestAnimationFrame(() => entry.current?.focus())
  }
  const concreteSelectedCount = props.multiple
    ? props.value.filter((item) => Boolean(item) && item !== '__template').length
    : 0
  const maxSelections = props.multiple ? props.maxSelections : undefined
  const onFillChoices = props.multiple ? props.onFillChoices : undefined
  const limitReached =
    maxSelections !== undefined &&
    maxSelections > 1 &&
    concreteSelectedCount >= maxSelections
  const selectedSet = useMemo(
    () => (props.multiple ? new Set(props.value) : null),
    [props.multiple, props.value],
  )
  const mainOptions = useMemo(() => {
    if (!limitReached || !selectedSet) return props.options
    return props.options.map((opt) =>
      opt.value !== '__template' && !selectedSet.has(opt.value)
        ? { ...opt, disabled: true }
        : opt,
    )
  }, [limitReached, props.options, selectedSet])
  const trimmedMainQuery = query.trim()
  const idleMainCandidates = useMemo(() => {
    if (!props.multiple || maxSelections === undefined || !onFillChoices || !selectedSet)
      return []
    if (concreteSelectedCount >= maxSelections) return []
    return props.options
      .filter((opt) => {
        if (opt.disabled || !opt.value || opt.value === '__template') return false
        if (selectedSet.has(opt.value)) return false
        if (trimmedMainQuery && !matchesQuery(opt, trimmedMainQuery)) return false
        const usage = usageMap.get(opt.value)
        return (usage?.otherNames.length ?? 0) === 0 && !usage?.usedByCurrent
      })
      .map((opt) => opt.value)
  }, [
    concreteSelectedCount,
    maxSelections,
    onFillChoices,
    props.multiple,
    props.options,
    selectedSet,
    trimmedMainQuery,
    usageMap,
  ])
  const remainingSlots =
    maxSelections !== undefined ? Math.max(0, maxSelections - concreteSelectedCount) : 0
  const fillMainCount = Math.min(remainingSlots, idleMainCandidates.length)
  const headerBar =
    (props.allowPool && session) || fillMainCount > 0 ? (
      <div className="flex flex-col gap-1 border-b border-stroke-soft-200 p-1">
        {props.allowPool && session && (
          <Button
            ref={entry}
            className="w-full"
            size="xsmall"
            mode="ghost"
            variant="neutral"
            contentAlign="start"
            leftIcon={<RouteIcon className="size-3.5 text-text-sub-600" />}
            onClick={() => setInside(true)}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="font-medium text-text-strong-950">
                {t('raccoon.proxyPool.name')}
              </span>
              <ChevronRightIcon className="size-3.5 text-text-soft-400" />
            </span>
          </Button>
        )}
        {fillMainCount > 0 && onFillChoices && (
          <div className="flex items-center justify-end px-1 pb-0.5">
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => onFillChoices(idleMainCandidates)}
            >
              {t('raccoon.batchDialog.fillIdleProxies', { n: fillMainCount })}
            </Button>
          </div>
        )}
      </div>
    ) : null

  return (
    <div className="min-w-0">
      <div hidden={inside}>
        <SearchableOptionPanel
          {...selectionOf(props)}
          ariaLabel={props.label}
          query={query}
          onQueryChange={setQuery}
          placeholder={t('proxySelect.searchPlaceholder')}
          emptyText={t('proxySelect.noMatches')}
          betweenHeader={headerBar}
          options={mainOptions}
          onCreate={
            props.canCreate && !props.canCreate(query.trim()) ? undefined : props.create
          }
          createLabel={props.createLabel}
          autoFocus={props.autoFocus}
        />
        {props.footer}
      </div>
      {inside && (
        <PoolChoices
          key={session ?? 'unavailable'}
          {...props}
          session={session}
          backToMain={backToMain}
        />
      )}
    </div>
  )
}

function selectionOf(props: Selection): Selection {
  return props.multiple
    ? { multiple: true, value: props.value, onChange: props.onChange }
    : { value: props.value, onChange: props.onChange }
}

type PoolStep =
  | { kind: 'root' }
  | { kind: 'provider'; providerId: string; providerName: string }
  | {
      kind: 'subscription'
      providerId: string
      providerName: string
      subscriptionId: string
      subscriptionName: string
    }

type ProviderCascadeGroup = {
  providerId: string
  providerName: string
  count: number
  containsSelected: boolean
  subscriptions: {
    id: string
    name: string
    subtitle: string
    enabled: boolean
    expired: boolean
    count: number
    containsSelected: boolean
  }[]
}

function PoolChoices(props: Props & { session: string | null; backToMain: () => void }) {
  const t = useT()
  const { session } = props
  const cacheRevision = useProxyPoolCache((state) => state.revision)
  const usageMap = useProxyUsageMap({
    currentProfileId: props.currentProfileId,
    excludeProfileIds: props.excludeProfileIds,
  })
  const hasGroups = usePluginCatalog(({ plugins }) =>
    plugins.some(
      (plugin) =>
        plugin.id === PROXY_PLUGIN_ID && plugin.methods.includes('proxy.groups.list'),
    ),
  )
  const hasProviders = usePluginCatalog(({ plugins }) =>
    plugins.some(
      (plugin) =>
        plugin.id === PROXY_PLUGIN_ID &&
        plugin.methods.includes('proxy.providers.list'),
    ),
  )
  const hasSubscriptions = usePluginCatalog(({ plugins }) =>
    plugins.some(
      (plugin) =>
        plugin.id === PROXY_PLUGIN_ID &&
        plugin.methods.includes('proxy.providerSubscriptions.list'),
    ),
  )

  const [step, setStep] = useState<PoolStep>({ kind: 'root' })
  const [query, setQuery] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [inventory, setInventory] = useState<{ row: ProxyRow; group?: string }[]>([])
  const [providers, setProviders] = useState<ProxySiteDefinition[]>([])
  const [subscriptions, setSubscriptions] = useState<ProviderSubscription[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    if (!session || !props.allowPool) return
    let active = true
    setStatus('loading')
    setInventory([])
    const load = async () => {
      const groupRequest =
        hasGroups && typeof proxyPoolApi.groups === 'function'
          ? proxyPoolApi.groups().catch(() => [])
          : Promise.resolve([])
      const providerRequest =
        hasProviders && typeof proxySiteApi.providers === 'function'
          ? proxySiteApi.providers().catch(() => [])
          : Promise.resolve([])
      const subscriptionRequest =
        hasSubscriptions && typeof proxySiteApi.subscriptions === 'function'
          ? proxySiteApi.subscriptions().catch(() => [])
          : Promise.resolve([])
      const rows = new Map<string, ProxyRow>()
      let groups = new Map<string, string>()
      let end = Number.POSITIVE_INFINITY
      for (let offset = 0; active; offset += pageSize) {
        const page = await proxyPoolApi.list({ ...EMPTY_QUERY, limit: pageSize, offset })
        if (offset === 0) {
          groups = new Map(
            (await groupRequest).map((group) => [String(group.id), group.name]),
          )
          if (!active) return
          setProviders(await providerRequest)
          if (!active) return
          setSubscriptions(await subscriptionRequest)
          if (!active) return
        }
        end = Math.min(end, page.total)
        for (const row of page.items) rows.set(row.id, row)
        setInventory(
          [...rows.values()].map((row) => ({
            row,
            group: row.groupId ? groups.get(row.groupId) : undefined,
          })),
        )
        if (offset + pageSize >= end || page.items.length === 0) break
      }
      if (active) setStatus('ready')
    }
    void load().catch(() => {
      if (active) setStatus('error')
    })
    return () => {
      active = false
    }
  }, [
    session,
    attempt,
    cacheRevision,
    hasGroups,
    hasProviders,
    hasSubscriptions,
    props.allowPool,
  ])

  const available = !!session && props.allowPool
  const selected = props.multiple ? null : props.value
  const blocked = props.unavailableChoices
  const checked = props.multiple ? props.value : undefined
  const maxSelections = props.multiple ? props.maxSelections : undefined
  const onFillChoices = props.multiple ? props.onFillChoices : undefined
  const concreteSelectedCount = props.multiple
    ? props.value.filter((item) => Boolean(item) && item !== '__template').length
    : 0
  const limitReached =
    maxSelections !== undefined &&
    maxSelections > 1 &&
    concreteSelectedCount >= maxSelections

  const activeChoiceSet = useMemo(() => {
    const set = new Set<string>()
    if (props.multiple) {
      for (const item of props.value) set.add(item)
    } else if (props.value) {
      set.add(props.value)
    }
    return set
  }, [props.multiple, props.value])

  const providersById = useMemo(
    () => new Map(providers.map((item) => [item.id, item])),
    [providers],
  )
  const subscriptionsById = useMemo(
    () => new Map(subscriptions.map((item) => [item.id, item])),
    [subscriptions],
  )

  const cascadeProviders = useMemo<ProviderCascadeGroup[]>(() => {
    const bySubscription = new Map<string, ProxyRow[]>()
    for (const { row } of inventory) {
      if (!row.origin) continue
      const list = bySubscription.get(row.origin.subscriptionId)
      if (list) list.push(row)
      else bySubscription.set(row.origin.subscriptionId, [row])
    }

    const groupedSubs = new Map<string, ProviderCascadeGroup['subscriptions']>()
    const seenSubIds = new Set<string>()

    for (const sub of subscriptions) {
      seenSubIds.add(sub.id)
      const members = bySubscription.get(sub.id) ?? []
      if (members.length === 0 && !sub.enabled) continue
      const productLabel = PROXY_PRODUCT_LABELS?.[sub.productType]
      const subtitleParts: string[] = productLabel ? [productLabel] : []
      if (sub.scheme) subtitleParts.push(sub.scheme.toUpperCase())
      const containsSelected = members.some((member) =>
        activeChoiceSet.has(poolProxyChoice(member.id)),
      )
      const entry = {
        id: sub.id,
        name: sub.name,
        subtitle: subtitleParts.join(' / '),
        enabled: sub.enabled,
        expired: sub.expired,
        count: members.length,
        containsSelected,
      }
      const list = groupedSubs.get(sub.providerId)
      if (list) list.push(entry)
      else groupedSubs.set(sub.providerId, [entry])
    }

    for (const [subId, members] of bySubscription) {
      if (seenSubIds.has(subId) || members.length === 0) continue
      const providerId = 'decodo'
      const containsSelected = members.some((member) =>
        activeChoiceSet.has(poolProxyChoice(member.id)),
      )
      const entry = {
        id: subId,
        name: subId.slice(0, 8),
        subtitle: '',
        enabled: true,
        expired: false,
        count: members.length,
        containsSelected,
      }
      const list = groupedSubs.get(providerId)
      if (list) list.push(entry)
      else groupedSubs.set(providerId, [entry])
    }

    return [...groupedSubs.entries()]
      .map(([providerId, subs]) => ({
        providerId,
        providerName: resolveProviderDisplayName(providerId, providersById),
        count: subs.reduce((sum, item) => sum + item.count, 0),
        containsSelected: subs.some((item) => item.containsSelected),
        subscriptions: subs,
      }))
      .filter((group) => group.subscriptions.length > 0)
  }, [activeChoiceSet, inventory, providersById, subscriptions])

  useEffect(() => {
    if (status !== 'ready') return
    if (step.kind === 'provider') {
      if (!cascadeProviders.some((item) => item.providerId === step.providerId)) {
        setStep({ kind: 'root' })
      }
    } else if (step.kind === 'subscription') {
      const providerGroup = cascadeProviders.find(
        (item) => item.providerId === step.providerId,
      )
      if (!providerGroup) {
        setStep({ kind: 'root' })
      } else if (
        !providerGroup.subscriptions.some((sub) => sub.id === step.subscriptionId)
      ) {
        setStep({
          kind: 'provider',
          providerId: providerGroup.providerId,
          providerName: providerGroup.providerName,
        })
      }
    }
  }, [cascadeProviders, status, step])

  const stepBack = () => {
    setQuery('')
    if (step.kind === 'subscription') {
      setStep({
        kind: 'provider',
        providerId: step.providerId,
        providerName: step.providerName,
      })
    } else if (step.kind === 'provider') {
      setStep({ kind: 'root' })
    } else {
      props.backToMain()
    }
  }

  const trimmedQuery = query.trim()

  const scopedOptions = useMemo(() => {
    const chosen = new Set(checked)
    const rows: PickerOption[] = []

    if (
      step.kind === 'root' &&
      ((!props.multiple && (status === 'ready' || selected === poolDefaultChoice)) ||
        chosen.has(poolDefaultChoice))
    ) {
      const defaultUsage = usageMap.get(poolDefaultChoice)
      rows.push({
        value: poolDefaultChoice,
        label: t('raccoon.proxyPool.defaultAssignShort'),
        keywords: [
          t('raccoon.proxyPool.defaultAssign'),
          t('raccoon.proxyPool.defaultAssignShort'),
          'default',
          ...(defaultUsage?.otherNames ?? []),
        ],
        content: (
          <span className="flex min-w-0 items-center gap-2">
            <RouteIcon className="size-3.5 shrink-0 text-text-sub-600" />
            <span className="min-w-0 flex-1 truncate">
              {t('raccoon.proxyPool.defaultAssignShort')}
            </span>
            <ProxyUsageBadge usage={defaultUsage} t={t} />
          </span>
        ),
        disabled:
          blocked?.has(poolDefaultChoice) === true &&
          selected !== poolDefaultChoice &&
          !chosen.has(poolDefaultChoice),
      })
    }

    const filteredInventory = inventory.filter(({ row }) => {
      if (step.kind === 'subscription') {
        return row.origin?.subscriptionId === step.subscriptionId
      }
      if (step.kind === 'provider') {
        if (!row.origin) return false
        const sub = subscriptionsById.get(row.origin.subscriptionId)
        return (sub?.providerId ?? 'decodo') === step.providerId
      }
      if (!trimmedQuery && cascadeProviders.length > 0 && row.origin) {
        return false
      }
      return true
    })

    for (const { row, group } of filteredInventory) {
      const choiceKey = poolProxyChoice(row.id)
      const subName = row.origin
        ? subscriptionsById.get(row.origin.subscriptionId)?.name
        : undefined
      const option = poolOption(
        row,
        group,
        blocked?.has(choiceKey) === true,
        subName,
        usageMap.get(choiceKey),
        t,
        step.kind === 'subscription',
      )
      rows.push(
        chosen.has(option.value)
          ? { ...option, disabled: false }
          : limitReached
            ? { ...option, disabled: true }
            : option,
      )
    }

    if (step.kind === 'root' && status === 'ready' && chosen.size) {
      const known = new Set(
        inventory.map(({ row }) => poolProxyChoice(row.id)).concat(poolDefaultChoice),
      )
      for (const choice of chosen) {
        const endpoint = poolProxyEndpoint(choice)
        if (endpoint !== null && !known.has(choice)) {
          rows.unshift({
            value: choice,
            label: t('raccoon.proxyPool.endpointUnavailableShort', { id: endpoint }),
          })
        }
      }
    }

    return rows
  }, [
    blocked,
    cascadeProviders.length,
    checked,
    inventory,
    limitReached,
    props.multiple,
    selected,
    status,
    step,
    subscriptionsById,
    t,
    trimmedQuery,
    usageMap,
  ])

  const activeProviderGroup =
    step.kind === 'provider'
      ? cascadeProviders.find((item) => item.providerId === step.providerId)
      : undefined

  const headerTitle =
    step.kind === 'root'
      ? t('raccoon.proxyPool.name')
      : step.kind === 'provider'
        ? `${t('raccoon.proxyPool.name')} / ${step.providerName}`
        : `${step.providerName} / ${step.subscriptionName}`

  const headerBackAria =
    step.kind === 'root'
      ? t('raccoon.proxyPool.backToProxiesAria')
      : step.kind === 'provider'
        ? t('raccoon.proxyPool.backToPoolAria')
        : t('raccoon.proxyPool.backToProviderAria', { name: step.providerName })

  const headerCount =
    step.kind === 'root'
      ? inventory.length
      : step.kind === 'provider'
        ? (activeProviderGroup?.count ?? 0)
        : scopedOptions.length

  const cascadeBelowSearch =
    step.kind === 'root' && !trimmedQuery && cascadeProviders.length > 0 ? (
      <div className="flex flex-col gap-0.5 border-b border-stroke-soft-200 p-1">
        {cascadeProviders.map((provider) => (
          <Button
            key={provider.providerId}
            className="w-full"
            size="xsmall"
            mode="ghost"
            variant="neutral"
            contentAlign="start"
            leftIcon={<GlobeIcon className="size-3.5 text-text-sub-600" />}
            onClick={() => {
              setQuery('')
              setStep({
                kind: 'provider',
                providerId: provider.providerId,
                providerName: provider.providerName,
              })
            }}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="truncate font-medium text-text-strong-950">
                {provider.providerName}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {provider.containsSelected && (
                  <Badge size="small" color="primary">
                    {t('raccoon.proxyPool.currentHint')}
                  </Badge>
                )}
                <span className="text-secondary text-text-soft-400 tabular-nums">
                  {provider.count}
                </span>
                <ChevronRightIcon className="size-3.5 text-text-soft-400" />
              </span>
            </span>
          </Button>
        ))}
      </div>
    ) : step.kind === 'provider' && !trimmedQuery ? (
      activeProviderGroup && activeProviderGroup.subscriptions.length > 0 ? (
        <div className="flex max-h-[264px] flex-col gap-0.5 overflow-auto p-1">
          {activeProviderGroup.subscriptions.map((sub) => (
            <Button
              key={sub.id}
              className="w-full"
              size="xsmall"
              mode="ghost"
              variant="neutral"
              contentAlign="start"
              leftIcon={<FolderIcon className="size-3.5 text-text-sub-600" />}
              onClick={() => {
                setQuery('')
                setStep({
                  kind: 'subscription',
                  providerId: step.providerId,
                  providerName: step.providerName,
                  subscriptionId: sub.id,
                  subscriptionName: sub.name,
                })
              }}
            >
              <span className="flex w-full min-w-0 items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium text-text-strong-950">
                    {sub.name}
                  </span>
                  {sub.subtitle && (
                    <span className="shrink-0 text-secondary text-text-soft-400">
                      {sub.subtitle}
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {sub.expired ? (
                    <Badge size="small" color="warning">
                      {t('raccoon.proxyPool.expired')}
                    </Badge>
                  ) : !sub.enabled ? (
                    <Badge size="small" color="gray">
                      {t('raccoon.proxyPool.disabled')}
                    </Badge>
                  ) : null}
                  {sub.containsSelected && (
                    <Badge size="small" color="primary">
                      {t('raccoon.proxyPool.currentHint')}
                    </Badge>
                  )}
                  <span className="text-secondary text-text-soft-400 tabular-nums">
                    {sub.count}
                  </span>
                  <ChevronRightIcon className="size-3.5 text-text-soft-400" />
                </span>
              </span>
            </Button>
          ))}
        </div>
      ) : (
        <div className="px-3 py-4 text-center text-secondary text-text-sub-600">
          {t('raccoon.proxyPool.noSubscriptions')}
        </div>
      )
    ) : null

  const idlePoolCandidates = useMemo(() => {
    if (!props.multiple || maxSelections === undefined || !onFillChoices) return []
    if (concreteSelectedCount >= maxSelections) return []
    if (step.kind === 'provider' && !trimmedQuery) return []
    const chosen = new Set(checked)
    return scopedOptions
      .filter((opt) => {
        if (opt.disabled || !opt.value || opt.value === poolDefaultChoice) return false
        if (chosen.has(opt.value)) return false
        if (trimmedQuery && !matchesQuery(opt, trimmedQuery)) return false
        const usage = usageMap.get(opt.value)
        return (usage?.otherNames.length ?? 0) === 0 && !usage?.usedByCurrent
      })
      .map((opt) => opt.value)
  }, [
    checked,
    concreteSelectedCount,
    maxSelections,
    onFillChoices,
    props.multiple,
    scopedOptions,
    step.kind,
    trimmedQuery,
    usageMap,
  ])
  const fillPoolCount =
    maxSelections !== undefined
      ? Math.min(Math.max(0, maxSelections - concreteSelectedCount), idlePoolCandidates.length)
      : 0

  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        if (trimmedQuery) return
        event.preventDefault()
        event.stopPropagation()
        stepBack()
      }}
    >
      <div className="flex h-[36px] items-center justify-between gap-2 border-b border-stroke-soft-200 px-2">
        <Button
          size="3xsmall"
          mode="ghost"
          variant="neutral"
          aria-label={headerBackAria}
          leftIcon={<BackIcon className="size-3.5" />}
          onClick={stepBack}
        >
          <span className="block max-w-[200px] truncate font-medium text-text-strong-950">
            {headerTitle}
          </span>
        </Button>
        <div className="flex shrink-0 items-center gap-1.5">
          {fillPoolCount > 0 && onFillChoices && (
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => onFillChoices(idlePoolCandidates)}
            >
              {t('raccoon.batchDialog.fillIdleProxies', { n: fillPoolCount })}
            </Button>
          )}
          {status === 'ready' && (
            <span className="px-1 text-secondary text-text-soft-400 tabular-nums">
              {headerCount}
            </span>
          )}
        </div>
      </div>

      {available ? (
        <>
          <SearchableOptionPanel
            {...selectionOf(props)}
            ariaLabel={t('raccoon.proxyPool.searchPoolAria')}
            placeholder={t('raccoon.proxyPool.searchPlaceholder')}
            query={query}
            onQueryChange={setQuery}
            betweenHeader={cascadeBelowSearch}
            hideList={step.kind === 'provider' && !trimmedQuery}
            options={scopedOptions}
            rowHeight={42}
            maxListHeight={280}
            emptyText={
              status === 'loading'
                ? t('raccoon.proxyPool.loading')
                : status === 'error'
                  ? t('raccoon.proxyPool.loadFailed')
                  : t('proxySelect.noMatches')
            }
          />

          {(status === 'error' || (status === 'loading' && inventory.length > 0)) && (
            <div
              className="flex items-center justify-between gap-2 border-t border-stroke-soft-200 px-2 py-1 text-secondary text-text-sub-600"
              role="status"
            >
              {status === 'error'
                ? t('raccoon.proxyPool.partialLoadError')
                : t('raccoon.proxyPool.loadingMore')}
              {status === 'error' && (
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  onClick={() => setAttempt((current) => current + 1)}
                >
                  {t('sync.retry')}
                </Button>
              )}
            </div>
          )}
        </>
      ) : (
        <div
          className="px-3 py-4 text-center text-secondary text-text-sub-600"
          role="status"
        >
          {t('raccoon.proxyPool.currentlyUnavailable')}
        </div>
      )}
    </div>
  )
}
