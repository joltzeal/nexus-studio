import { create } from 'zustand'
import type { Monitor, Run } from './model.ts'

export const ERROR_ALERT_COOLDOWN_MS = 30 * 60_000
export const ERROR_ALERT_STORAGE_KEY = 'raccoon.vintedMonitor.errorAlerts.v1'

export interface MonitorFailureSummary {
  monitorId: string
  monitorName: string
  status: 'failed' | 'partial'
  error: string
  consecutiveFailures: number
  firstFailureAt: string | null
  lastFailureAt: string | null
}

export interface MonitorAlertRecord {
  lastNotifiedAt: number | null
  lastNotifiedError: string | null
  lastNotifiedFailureAt: string | null
  mutedError: string | null
  mutedAt: number | null
}

export interface MonitorErrorDigest {
  title: string
  detail: string
  monitorCount: number
  totalFailures: number
  monitorIds: string[]
}

function emptyAlertRecord(): MonitorAlertRecord {
  return {
    lastNotifiedAt: null,
    lastNotifiedError: null,
    lastNotifiedFailureAt: null,
    mutedError: null,
    mutedAt: null,
  }
}

function isFailedRun(run: Pick<Run, 'status' | 'error'>): boolean {
  return run.status === 'failed' || (run.status === 'partial' && Boolean(run.error))
}

/**
 * Summarizes active failures across enabled monitors.
 * Uses server-provided consecutive failure fields when available and falls back to
 * recent runs for older plugin versions.
 */
export function summarizeMonitorFailures(
  monitors: readonly Monitor[],
  recentRuns?: readonly Run[],
): MonitorFailureSummary[] {
  const runsByMonitor = new Map<string, Run[]>()
  if (recentRuns) {
    for (const run of recentRuns) {
      const list = runsByMonitor.get(run.monitorId)
      if (list) list.push(run)
      else runsByMonitor.set(run.monitorId, [run])
    }
    for (const list of runsByMonitor.values()) {
      list.sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    }
  }

  const summaries: MonitorFailureSummary[] = []
  for (const monitor of monitors) {
    if (!monitor.enabled) continue
    if (monitor.lastStatus !== 'failed' && monitor.lastStatus !== 'partial') continue

    const hasPluginHealth =
      monitor.consecutiveFailures !== undefined || monitor.lastError !== undefined
    if (hasPluginHealth) {
      if (monitor.lastStatus === 'partial' && !monitor.lastError) continue
      summaries.push({
        monitorId: monitor.id,
        monitorName: monitor.name,
        status: monitor.lastStatus,
        error: monitor.lastError?.trim() || '采集失败',
        consecutiveFailures: Math.max(1, monitor.consecutiveFailures ?? 1),
        firstFailureAt: monitor.firstFailureAt ?? monitor.lastRunAt,
        lastFailureAt: monitor.lastFailureAt ?? monitor.lastRunAt,
      })
      continue
    }

    const runs = runsByMonitor.get(monitor.id) ?? []
    let streak = 0
    let latestError: string | null = null
    let firstFailureAt: string | null = null
    let lastFailureAt: string | null = null
    for (const run of runs) {
      if (run.status === 'running') continue
      if (isFailedRun(run)) {
        streak += 1
        if (latestError === null) latestError = run.error?.trim() || '采集失败'
        const timestamp = run.finishedAt ?? run.startedAt
        if (lastFailureAt === null) lastFailureAt = timestamp
        firstFailureAt = timestamp
        continue
      }
      break
    }

    if (streak > 0) {
      summaries.push({
        monitorId: monitor.id,
        monitorName: monitor.name,
        status: monitor.lastStatus,
        error: latestError ?? '采集失败',
        consecutiveFailures: streak,
        firstFailureAt,
        lastFailureAt,
      })
    } else if (monitor.lastStatus === 'failed') {
      summaries.push({
        monitorId: monitor.id,
        monitorName: monitor.name,
        status: 'failed',
        error: '采集失败，请检查运行历史或代理配置',
        consecutiveFailures: 1,
        firstFailureAt: monitor.lastRunAt,
        lastFailureAt: monitor.lastRunAt,
      })
    }
  }

  return summaries.sort(
    (left, right) =>
      (right.lastFailureAt ?? '').localeCompare(left.lastFailureAt ?? '') ||
      left.monitorId.localeCompare(right.monitorId),
  )
}

/**
 * Evaluates active failures against per-monitor alert memory and coalesces newly
 * eligible errors into at most one digest notification (preventing backlog bursts).
 */
export function evaluateMonitorErrorAlerts(
  failures: readonly MonitorFailureSummary[],
  state: Readonly<Record<string, MonitorAlertRecord>>,
  nowMs: number,
  cooldownMs = ERROR_ALERT_COOLDOWN_MS,
): {
  digest: MonitorErrorDigest | null
  nextState: Record<string, MonitorAlertRecord>
} {
  const nextState: Record<string, MonitorAlertRecord> = {}
  const eligible: MonitorFailureSummary[] = []

  for (const failure of failures) {
    const prev = state[failure.monitorId]
    if (prev) nextState[failure.monitorId] = { ...prev }

    if (prev?.mutedError !== null && prev?.mutedError !== undefined) {
      if (prev.mutedError === failure.error) continue
    }

    const neverNotified = !prev || prev.lastNotifiedAt === null
    const errorChanged = prev?.lastNotifiedError !== failure.error
    const newFailureAfterCooldown =
      prev !== undefined &&
      prev.lastNotifiedAt !== null &&
      failure.lastFailureAt !== prev.lastNotifiedFailureAt &&
      nowMs - prev.lastNotifiedAt >= cooldownMs

    if (neverNotified || errorChanged || newFailureAfterCooldown) {
      eligible.push(failure)
    }
  }

  if (eligible.length === 0) {
    return { digest: null, nextState }
  }

  for (const failure of eligible) {
    nextState[failure.monitorId] = {
      lastNotifiedAt: nowMs,
      lastNotifiedError: failure.error,
      lastNotifiedFailureAt: failure.lastFailureAt,
      mutedError: null,
      mutedAt: null,
    }
  }

  const totalFailures = eligible.reduce(
    (sum, item) => sum + Math.max(1, item.consecutiveFailures),
    0,
  )
  const first = eligible[0]!
  const digest: MonitorErrorDigest =
    eligible.length === 1
      ? {
          title:
            first.consecutiveFailures > 1
              ? `Vinted 监控「${first.monitorName}」连续失败 ${first.consecutiveFailures} 次`
              : `Vinted 监控「${first.monitorName}」采集失败`,
          detail: first.error,
          monitorCount: 1,
          totalFailures,
          monitorIds: [first.monitorId],
        }
      : {
          title: `${eligible.length} 个 Vinted 监控持续异常（累计失败 ${totalFailures} 次）`,
          detail: `最近异常：${first.monitorName} / ${first.error}`,
          monitorCount: eligible.length,
          totalFailures,
          monitorIds: eligible.map((item) => item.monitorId),
        }

  return { digest, nextState }
}

/** Mutes all currently active failures until their error message changes or they recover. */
export function muteMonitorFailures(
  failures: readonly MonitorFailureSummary[],
  state: Readonly<Record<string, MonitorAlertRecord>>,
  nowMs: number,
): Record<string, MonitorAlertRecord> {
  const nextState: Record<string, MonitorAlertRecord> = { ...state }
  for (const failure of failures) {
    nextState[failure.monitorId] = {
      ...(nextState[failure.monitorId] ?? emptyAlertRecord()),
      mutedError: failure.error,
      mutedAt: nowMs,
    }
  }
  return nextState
}

/** Filters active failures to exclude errors explicitly muted by the user. */
export function unmutedFailures(
  failures: readonly MonitorFailureSummary[],
  state: Readonly<Record<string, MonitorAlertRecord>>,
): MonitorFailureSummary[] {
  return failures.filter((failure) => state[failure.monitorId]?.mutedError !== failure.error)
}

function readStoredRecords(): Record<string, MonitorAlertRecord> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(ERROR_ALERT_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, MonitorAlertRecord> = {}
    for (const [id, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const row = entry as Record<string, unknown>
      out[id] = {
        lastNotifiedAt: typeof row.lastNotifiedAt === 'number' ? row.lastNotifiedAt : null,
        lastNotifiedError:
          typeof row.lastNotifiedError === 'string' ? row.lastNotifiedError : null,
        lastNotifiedFailureAt:
          typeof row.lastNotifiedFailureAt === 'string'
            ? row.lastNotifiedFailureAt
            : null,
        mutedError: typeof row.mutedError === 'string' ? row.mutedError : null,
        mutedAt: typeof row.mutedAt === 'number' ? row.mutedAt : null,
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeStoredRecords(records: Readonly<Record<string, MonitorAlertRecord>>): void {
  if (typeof localStorage === 'undefined') return
  try {
    if (Object.keys(records).length === 0) {
      localStorage.removeItem(ERROR_ALERT_STORAGE_KEY)
    } else {
      localStorage.setItem(ERROR_ALERT_STORAGE_KEY, JSON.stringify(records))
    }
  } catch {
    // Best-effort UI preference persistence.
  }
}

type AlertStoreState = {
  failures: MonitorFailureSummary[]
  records: Record<string, MonitorAlertRecord>
  lastSyncedAt: number
  openMonitorsSeq: number
  pendingOpenMonitors: boolean
  ingest: (
    monitors: readonly Monitor[],
    recentRuns?: readonly Run[],
    notify?: (digest: MonitorErrorDigest) => void,
    nowMs?: number,
  ) => MonitorErrorDigest | null
  muteCurrent: (nowMs?: number) => void
  requestOpenMonitors: () => void
  consumeOpenMonitors: () => void
  reset: () => void
}

export const useVintedMonitorAlerts = create<AlertStoreState>((set, get) => ({
  failures: [],
  records: readStoredRecords(),
  lastSyncedAt: 0,
  openMonitorsSeq: 0,
  pendingOpenMonitors: false,
  ingest: (monitors, recentRuns, notify, nowMs = Date.now()) => {
    const failures = summarizeMonitorFailures(monitors, recentRuns)
    const { digest, nextState } = evaluateMonitorErrorAlerts(
      failures,
      get().records,
      nowMs,
    )
    writeStoredRecords(nextState)
    set({ failures, records: nextState, lastSyncedAt: nowMs })
    if (digest && notify) notify(digest)
    return digest
  },
  muteCurrent: (nowMs = Date.now()) => {
    const nextState = muteMonitorFailures(get().failures, get().records, nowMs)
    writeStoredRecords(nextState)
    set({ records: nextState })
  },
  requestOpenMonitors: () =>
    set((current) => ({
      openMonitorsSeq: current.openMonitorsSeq + 1,
      pendingOpenMonitors: true,
    })),
  consumeOpenMonitors: () => set({ pendingOpenMonitors: false }),
  reset: () => {
    writeStoredRecords({})
    set({
      failures: [],
      records: {},
      lastSyncedAt: 0,
      openMonitorsSeq: 0,
      pendingOpenMonitors: false,
    })
  },
}))
