import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Button, Switch, Tooltip, cn } from '@proxyshard/shardx-ui-kit'
import {
  PluginUiSidebarPanelSchema,
  type PluginUiSidebarItem,
  type PluginUiSidebarPanel,
} from '@nexus/plugin-sdk/ui'
import { ChevronRightIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { callPlugin } from './call'
import type { PluginView } from './types'

export type PluginSidebarPanelAdapter = {
  load: (plugin: PluginView) => Promise<PluginUiSidebarPanel>
  invokeAction: (
    plugin: PluginView,
    method: string,
    payload: Record<string, unknown>,
  ) => Promise<void>
  pollIntervalMs?: number
  maxItems?: number
}

const adapters = new Map<string, PluginSidebarPanelAdapter>()
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<string, PluginSidebarPanelAdapter> = adapters

function emit() {
  snapshot = new Map(adapters)
  for (const listener of listeners) listener()
}

/// Registers a fallback sidebar panel adapter for a plugin before its package
/// upgrades to declare `ui.sidebarPanel`. When a plugin declares `ui.sidebarPanel`
/// in its manifest, the declared protocol always takes precedence.
export function registerPluginSidebarPanel(
  pluginId: string,
  adapter: PluginSidebarPanelAdapter,
) {
  adapters.set(pluginId, adapter)
  emit()
  return () => {
    if (adapters.get(pluginId) !== adapter) return
    adapters.delete(pluginId)
    emit()
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const currentAdapters = () => snapshot

export function useRegisteredSidebarPanel(
  pluginId: string,
): PluginSidebarPanelAdapter | undefined {
  const map = useSyncExternalStore(subscribe, currentAdapters)
  return map.get(pluginId)
}

export function canExpandSidebarPanel(
  plugin: PluginView,
  fallback?: PluginSidebarPanelAdapter,
): boolean {
  if (!plugin.enabled || plugin.state === 'unlicensed') return false
  const decl = plugin.ui?.sidebarPanel
  if (decl) return plugin.granted.includes(decl.capability)
  return Boolean(fallback)
}

function toneTextClass(tone: 'neutral' | 'success' | 'warning' | 'information') {
  if (tone === 'success') return 'text-success-base'
  if (tone === 'warning') return 'text-warning-base'
  if (tone === 'information') return 'text-primary-text'
  return 'text-text-sub-600'
}

export function dispatchPluginDeepLink(pluginId: string, deepLink: string) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent('raccoon:plugin-deeplink', { detail: { pluginId, deepLink } }),
  )
}

export function PluginSidebarPanel({
  plugin,
  fallback,
  onOpenPlugin,
  onBadge,
}: {
  plugin: PluginView
  fallback?: PluginSidebarPanelAdapter
  onOpenPlugin: (deepLink?: string) => void
  onBadge?: (badge: PluginUiSidebarPanel['badge'] | null) => void
}) {
  const t = useT()
  const decl = plugin.ui?.sidebarPanel
  const usingManifest = Boolean(decl && plugin.granted.includes(decl.capability))
  const maxItems = usingManifest ? (decl?.maxItems ?? 6) : (fallback?.maxItems ?? 6)
  const pollIntervalMs = usingManifest
    ? decl?.pollIntervalMs
    : fallback?.pollIntervalMs

  const [panel, setPanel] = useState<PluginUiSidebarPanel | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({})
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)

  const loadSummary = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    try {
      let data: PluginUiSidebarPanel
      if (usingManifest && decl) {
        data = await callPlugin(
          plugin.id,
          decl.capability,
          decl.summaryMethod,
          {},
          (raw) => PluginUiSidebarPanelSchema.parse(raw),
          15_000,
        )
      } else if (fallback) {
        data = PluginUiSidebarPanelSchema.parse(await fallback.load(plugin))
      } else {
        return
      }
      if (!mountedRef.current) return
      setPanel(data)
      setError(null)
      onBadge?.(data.badge ?? null)
    } catch (cause) {
      if (!mountedRef.current) return
      setError(cause instanceof Error ? cause.message : t('sidebar.pluginPanelFailed'))
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setLoading(false)
    }
  }, [decl, fallback, onBadge, plugin, t, usingManifest])

  useEffect(() => {
    mountedRef.current = true
    void loadSummary()
    return () => {
      mountedRef.current = false
    }
  }, [loadSummary])

  // On-demand polling strictly while expanded and tab is visible.
  useEffect(() => {
    if (!pollIntervalMs || pollIntervalMs < 5000) return
    const tick = () => {
      if (!document.hidden) void loadSummary()
    }
    const timer = window.setInterval(tick, pollIntervalMs)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [loadSummary, pollIntervalMs])

  const runAction = async (
    item: Extract<PluginUiSidebarItem, { kind: 'toggle' | 'action' }>,
    nextChecked?: boolean,
  ) => {
    if (busyIds[item.id]) return
    if (usingManifest && decl && !decl.actionMethods.includes(item.method)) {
      toast.fail({ title: t('sidebar.pluginPanelActionFailed') })
      return
    }
    const previous = panel
    if (item.kind === 'toggle' && nextChecked !== undefined && panel) {
      setPanel({
        ...panel,
        items: panel.items.map((entry) =>
          entry.id === item.id && entry.kind === 'toggle'
            ? { ...entry, checked: nextChecked }
            : entry,
        ),
      })
    }
    setBusyIds((curr) => ({ ...curr, [item.id]: true }))
    const payload =
      item.kind === 'toggle' && nextChecked !== undefined
        ? { ...item.payload, checked: nextChecked, enabled: nextChecked }
        : item.payload
    try {
      if (usingManifest && decl) {
        await callPlugin(
          plugin.id,
          decl.capability,
          item.method,
          payload,
          (value) => value,
          15_000,
        )
      } else if (fallback) {
        await fallback.invokeAction(plugin, item.method, payload)
      }
      await loadSummary()
    } catch (cause) {
      if (mountedRef.current && previous) setPanel(previous)
      toast.fail({
        title: t('sidebar.pluginPanelActionFailed'),
        detail: cause,
      })
    } finally {
      if (mountedRef.current) {
        setBusyIds((curr) => {
          const next = { ...curr }
          delete next[item.id]
          return next
        })
      }
    }
  }

  const items = panel ? panel.items.slice(0, maxItems) : []

  return (
    <div
      data-plugin-sidebar-panel={plugin.id}
      className="ml-[15px] mt-1 mb-0.5 flex flex-col gap-0.5 border-l border-stroke-soft-200 pl-[14px] pr-[8px] transition-opacity duration-(--motion-base) ease-out starting:opacity-0"
    >
      {loading && !panel && (
        <span className="py-1 text-micro text-text-soft-400">
          {t('sidebar.pluginPanelLoading')}
        </span>
      )}

      {items.map((item) => {
        if (item.kind === 'toggle') {
          const row = (
            <div
              key={item.id}
              data-sidebar-item={item.id}
              className="flex h-[24px] items-center justify-between gap-2 rounded-control px-1 transition-hover hover:bg-bg-hover"
            >
              <span className="min-w-0 flex-1 truncate text-micro text-text-sub-600">
                {item.label}
              </span>
              <span className="flex shrink-0 items-center">
                <Switch
                  aria-label={item.label}
                  checked={item.checked}
                  disabled={item.disabled || Boolean(busyIds[item.id])}
                  wrapperClassName="origin-right scale-[0.82]"
                  onChange={(checked) => void runAction(item, checked)}
                />
              </span>
            </div>
          )
          return item.hint ? (
            <Tooltip key={item.id} content={item.hint} side="right">
              {row}
            </Tooltip>
          ) : (
            row
          )
        }
        if (item.kind === 'action') {
          return (
            <div
              key={item.id}
              data-sidebar-item={item.id}
              className="flex h-[24px] items-center justify-between gap-2 rounded-control px-1 transition-hover hover:bg-bg-hover"
            >
              <span className="min-w-0 flex-1 truncate text-micro text-text-sub-600">
                {item.label}
              </span>
              {/* eslint-disable-next-line no-restricted-syntax -- subtle inline text action inside compact expanded tree */}
              <button
                type="button"
                disabled={item.disabled || Boolean(busyIds[item.id])}
                onClick={() => void runAction(item)}
                className="shrink-0 rounded-control px-1 text-micro font-medium text-primary-text focus-ring hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                {item.actionLabel}
              </button>
            </div>
          )
        }
        if (item.kind === 'link') {
          return (
            /* eslint-disable-next-line no-restricted-syntax -- compact deep-link row inside expanded sidebar tree */
            <button
              key={item.id}
              type="button"
              data-sidebar-item={item.id}
              onClick={() => {
                onOpenPlugin(item.deepLink)
                dispatchPluginDeepLink(plugin.id, item.deepLink)
              }}
              className="flex h-[24px] w-full items-center justify-between gap-1.5 rounded-control px-1 text-left text-micro text-text-sub-600 focus-ring transition-hover hover:bg-bg-hover hover:text-text-strong-950"
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="flex shrink-0 items-center gap-1">
                {item.count && (
                  <span
                    className={cn(
                      'text-micro tabular-nums',
                      toneTextClass(item.tone),
                    )}
                  >
                    {item.count}
                  </span>
                )}
                <ChevronRightIcon className="size-3.5 text-icon-soft-400" />
              </span>
            </button>
          )
        }
        const metricContent = (
          <>
            <span className="min-w-0 flex-1 truncate text-micro text-text-soft-400">
              {item.label}
            </span>
            <span
              className={cn(
                'shrink-0 text-micro tabular-nums',
                item.tone === 'neutral'
                  ? 'text-text-sub-600'
                  : toneTextClass(item.tone),
              )}
            >
              {item.value}
            </span>
          </>
        )
        if (item.deepLink) {
          return (
            /* eslint-disable-next-line no-restricted-syntax -- clickable metric row with deepLink */
            <button
              key={item.id}
              type="button"
              data-sidebar-item={item.id}
              onClick={() => {
                onOpenPlugin(item.deepLink)
                dispatchPluginDeepLink(plugin.id, item.deepLink!)
              }}
              className="flex h-[24px] w-full items-center justify-between gap-2 rounded-control px-1 text-left focus-ring transition-hover hover:bg-bg-hover"
            >
              {metricContent}
            </button>
          )
        }
        return (
          <div
            key={item.id}
            data-sidebar-item={item.id}
            className="flex h-[24px] items-center justify-between gap-2 px-1"
          >
            {metricContent}
          </div>
        )
      })}

      {!loading && panel && items.length === 0 && !error && (
        <span className="px-1 py-1 text-micro text-text-soft-400">
          {t('sidebar.pluginPanelEmpty')}
        </span>
      )}

      {error && (
        <div
          role="status"
          className="flex items-center justify-between gap-1.5 px-1 py-1 text-micro text-warning-base"
        >
          <span className="min-w-0 flex-1 truncate">{error}</span>
          <Button
            size="3xsmall"
            mode="ghost"
            variant="neutral"
            onClick={() => void loadSummary()}
          >
            {t('sidebar.pluginPanelRetry')}
          </Button>
        </div>
      )}

      {panel?.footerLabel && (
        /* eslint-disable-next-line no-restricted-syntax -- subtle footer link opening full plugin page */
        <button
          type="button"
          onClick={() => onOpenPlugin()}
          className="mt-0.5 flex h-[22px] items-center justify-between rounded-control px-1 text-micro text-text-soft-400 focus-ring transition-hover hover:bg-bg-hover hover:text-text-strong-950"
        >
          <span className="truncate">{panel.footerLabel}</span>
          <ChevronRightIcon className="size-3.5" />
        </button>
      )}
    </div>
  )
}

export function SidebarPanelBadge({
  badge,
}: {
  badge: PluginUiSidebarPanel['badge'] | null | undefined
}) {
  if (!badge) return null
  return (
    <span
      className={cn(
        'text-micro tabular-nums',
        badge.tone === 'neutral'
          ? 'text-text-soft-400'
          : toneTextClass(badge.tone),
      )}
    >
      {badge.text}
    </span>
  )
}
