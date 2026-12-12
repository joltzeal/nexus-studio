import { usePluginCatalog } from '../catalog'
import { isNativeRaccoon } from '../../runtime'
import { useNav } from '../../../shared/model/navigation'
import { useToastStore } from '../../../shared/model/toast'
import { vintedMonitorApi } from './api'
import { useVintedMonitorAlerts, type MonitorErrorDigest } from './error-alerts'
import type { Run } from './model'
import { supportsVintedMonitor, VINTED_PLUGIN_ID } from './page-contract'

const WATCH_INTERVAL_MS = 60_000
const INITIAL_DELAY_MS = 5_000
const ACTIVE_SYNC_FRESH_MS = 20_000
const DIGEST_TOAST_MS = 8_000
const DIGEST_DEDUPE_KEY = 'vinted-monitor-errors'

function openVintedMonitors(): void {
  void useNav
    .getState()
    .setSection('plugins')
    .then((moved) => {
      if (!moved) return
      usePluginCatalog.setState({ activeId: VINTED_PLUGIN_ID })
      useVintedMonitorAlerts.getState().requestOpenMonitors()
    })
}

export function emitMonitorDigestToast(digest: MonitorErrorDigest): void {
  useToastStore.getState().push(
    {
      kind: 'warn',
      title: digest.title,
      detail: digest.detail,
      dedupeKey: DIGEST_DEDUPE_KEY,
      action: { label: '查看监控', run: openVintedMonitors },
    },
    DIGEST_TOAST_MS,
  )
}

export function startVintedMonitorErrorWatcher(): () => void {
  if (!isNativeRaccoon()) return () => undefined
  let active = true
  let inFlight = false

  const check = async () => {
    if (!active || inFlight) return
    const plugin = usePluginCatalog
      .getState()
      .plugins.find((entry) => entry.id === VINTED_PLUGIN_ID)
    if (!supportsVintedMonitor(plugin)) return
    if (Date.now() - useVintedMonitorAlerts.getState().lastSyncedAt < ACTIVE_SYNC_FRESH_MS)
      return

    inFlight = true
    try {
      const monitorPage = await vintedMonitorApi.monitors()
      if (!active) return
      const needsRunFallback = monitorPage.items.some(
        (monitor) =>
          monitor.enabled &&
          (monitor.lastStatus === 'failed' || monitor.lastStatus === 'partial') &&
          monitor.consecutiveFailures === undefined &&
          monitor.lastError === undefined,
      )
      let recentRuns: Run[] | undefined
      if (needsRunFallback) {
        recentRuns = (await vintedMonitorApi.runs(undefined, { page: 0, pageSize: 50 }))
          .items
        if (!active) return
      }
      useVintedMonitorAlerts
        .getState()
        .ingest(monitorPage.items, recentRuns, emitMonitorDigestToast)
    } catch {
      // Background polling stays silent on transient plugin/IPC restarts; the monitor page reports read errors.
    } finally {
      inFlight = false
    }
  }

  const initialTimer = setTimeout(() => void check(), INITIAL_DELAY_MS)
  const interval = setInterval(() => void check(), WATCH_INTERVAL_MS)
  const onVisible = () => {
    if (!document.hidden) void check()
  }
  document.addEventListener('visibilitychange', onVisible)

  return () => {
    active = false
    clearTimeout(initialTimer)
    clearInterval(interval)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
