import { invoke, isTauri, Resource } from '@tauri-apps/api/core'
import { relaunch } from '@tauri-apps/plugin-process'
import { create } from 'zustand'

export const APP_UPDATE_CHECK_DELAY_MS = 10_000
export const APP_UPDATE_POLL_INTERVAL_MS = 60_000

const PROGRESS_EVENT = 'raccoon://app-update-progress'

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error'

type Candidate = {
  rid: number
  version: string
}

type UpdateMetadataPayload = {
  rid: number
  currentVersion: string
  version: string
  date?: string
  body?: string
  rawJson: unknown
  cached?: boolean
  unchanged?: boolean
}

type UpdateProgressPayload = {
  rid: number
  event: 'started' | 'progress' | 'finished'
  contentLength?: number | null
  chunkLength?: number
}

type UpdateState = {
  phase: UpdatePhase
  checking: boolean
  version: string | null
  cached: boolean
  upToDate: boolean
  lastCheckedAt: number | null
  progress: number | null
  speedBytesPerSecond: number | null
  error: string | null
  check: () => Promise<void>
  install: () => Promise<void>
}

export function isAppUpdateSupported() {
  return isTauri() && import.meta.env.PROD
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function failure(cause: unknown) {
  const code = record(cause)?.code
  return typeof code === 'string' ? code : null
}

function parseMetadata(value: unknown): UpdateMetadataPayload | null {
  if (value === null) return null
  const row = record(value)
  if (
    !row ||
    typeof row.rid !== 'number' ||
    !Number.isSafeInteger(row.rid) ||
    row.rid < 0 ||
    typeof row.version !== 'string' ||
    row.version.length === 0
  ) {
    throw new Error('invalid_manifest')
  }
  return {
    rid: row.rid,
    currentVersion: typeof row.currentVersion === 'string' ? row.currentVersion : '',
    version: row.version,
    date: typeof row.date === 'string' ? row.date : undefined,
    body: typeof row.body === 'string' ? row.body : undefined,
    rawJson: row.rawJson,
    cached: row.cached === true,
    unchanged: row.unchanged === true,
  }
}

function message(cause: unknown) {
  switch (failure(cause)) {
    case 'proxy_settings':
      return '无法读取网络设置'
    case 'proxy_config':
      return '网络配置不可用'
    case 'update_source':
      return '更新源暂时不可用'
    case 'manifest':
      return '更新清单格式无效'
    case 'platform':
      return '当前系统架构暂无可用更新包'
    case 'signature':
      return '更新包签名校验失败'
    case 'install_failed':
      return '安装更新失败，请重试'
    case 'network':
    case 'timeout':
      return '无法连接更新源'
    case 'running_windows':
      return '请先停止运行中的 Profile，再重启更新'
    case 'profiles_failed':
      return '无法确认 Profile 状态'
    default: {
      const text = (
        cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
      ).toLowerCase()
      if (
        ['signature', 'minisign', 'different key', 'invalid encoding'].some((part) =>
          text.includes(part),
        )
      ) {
        return '更新包签名校验失败'
      }
      return '检查更新失败'
    }
  }
}

function closeResource(rid: number) {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return
  void new Resource(rid).close().catch(() => {})
}

let candidate: Candidate | null = null
let running = false
let started = false
let delayTimer: number | ReturnType<typeof setTimeout> | null = null
let pollTimer: number | ReturnType<typeof setInterval> | null = null

async function downloadPreparedUpdate(rid: number) {
  let downloaded = 0
  let total: number | null = null
  let lastSampleAt = Date.now()
  let lastSampleBytes = 0
  let unlisten: (() => void) | undefined

  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const { listen } = await import('@tauri-apps/api/event')
      unlisten = await listen<UpdateProgressPayload>(PROGRESS_EVENT, (evt) => {
        const payload = evt.payload
        if (!payload || payload.rid !== rid) return
        if (payload.event === 'started') {
          total =
            typeof payload.contentLength === 'number' && payload.contentLength > 0
              ? payload.contentLength
              : null
          downloaded = 0
        } else if (
          payload.event === 'progress' &&
          typeof payload.chunkLength === 'number' &&
          payload.chunkLength > 0
        ) {
          downloaded += payload.chunkLength
        }
        const now = Date.now()
        const elapsed = now - lastSampleAt
        let speedBytesPerSecond = useAppUpdate.getState().speedBytesPerSecond
        if (payload.event === 'progress' && elapsed >= 500) {
          speedBytesPerSecond = Math.round(
            ((downloaded - lastSampleBytes) * 1000) / elapsed,
          )
          lastSampleAt = now
          lastSampleBytes = downloaded
        }
        useAppUpdate.setState({
          progress: total ? Math.min(1, downloaded / total) : null,
          speedBytesPerSecond,
        })
      })
    } catch {
      // Progress streaming is optional; download verification still completes via IPC.
    }
  }

  try {
    await invoke<unknown>('app_update_download', { rid })
  } finally {
    unlisten?.()
  }
}

async function restoreCachedUpdate() {
  if (running || candidate || !isAppUpdateSupported()) return
  try {
    const raw = await invoke<unknown>('app_update_restore_cached')
    if (running || candidate || useAppUpdate.getState().phase === 'installing') {
      const stale = parseMetadata(raw)
      if (stale) closeResource(stale.rid)
      return
    }
    const metadata = parseMetadata(raw)
    if (!metadata) return
    candidate = { rid: metadata.rid, version: metadata.version }
    useAppUpdate.setState({
      phase: 'ready',
      checking: false,
      version: metadata.version,
      cached: true,
      upToDate: false,
      progress: 1,
      speedBytesPerSecond: null,
      error: null,
    })
  } catch {
    // Missing or unreadable cache is non-fatal; scheduled polling will check remote.
  }
}

async function checkAndDownload(manual: boolean) {
  if (running || !isAppUpdateSupported()) return
  if (useAppUpdate.getState().phase === 'installing') return
  running = true
  const previous = candidate
  useAppUpdate.setState({
    phase: previous ? 'ready' : manual ? 'checking' : useAppUpdate.getState().phase,
    checking: true,
    ...(manual ? { error: null } : {}),
  })

  try {
    const raw = await invoke<unknown>('app_update_check', {
      knownVersion: previous?.version ?? null,
    })
    const metadata = parseMetadata(raw)
    const checkedAt = Date.now()

    if (metadata === null) {
      if (previous) {
        closeResource(previous.rid)
        candidate = null
      }
      useAppUpdate.setState({
        phase: 'idle',
        checking: false,
        version: null,
        cached: false,
        upToDate: true,
        lastCheckedAt: checkedAt,
        progress: null,
        speedBytesPerSecond: null,
        error: null,
      })
      return
    }

    if (metadata.unchanged && previous) {
      useAppUpdate.setState({
        phase: 'ready',
        checking: false,
        version: previous.version,
        cached: true,
        upToDate: false,
        lastCheckedAt: checkedAt,
        progress: 1,
        ...(manual ? { error: null } : {}),
      })
      return
    }

    if (previous) {
      closeResource(previous.rid)
      candidate = null
    }

    if (metadata.cached) {
      candidate = { rid: metadata.rid, version: metadata.version }
      useAppUpdate.setState({
        phase: 'ready',
        checking: false,
        version: metadata.version,
        cached: true,
        upToDate: false,
        lastCheckedAt: checkedAt,
        progress: 1,
        speedBytesPerSecond: null,
        error: null,
      })
      return
    }

    useAppUpdate.setState({
      phase: 'downloading',
      checking: false,
      version: metadata.version,
      cached: false,
      upToDate: false,
      lastCheckedAt: checkedAt,
      progress: 0,
      speedBytesPerSecond: null,
      error: null,
    })

    try {
      await downloadPreparedUpdate(metadata.rid)
    } catch (cause) {
      closeResource(metadata.rid)
      const code = failure(cause)
      useAppUpdate.setState({
        phase: 'error',
        checking: false,
        cached: false,
        progress: null,
        speedBytesPerSecond: null,
        error:
          code === 'signature'
            ? '更新包签名校验失败'
            : code === 'timeout' || code === 'network'
              ? '更新包下载超时或中断，请重试'
              : '更新包下载失败',
      })
      return
    }

    candidate = { rid: metadata.rid, version: metadata.version }
    useAppUpdate.setState({
      phase: 'ready',
      checking: false,
      version: metadata.version,
      cached: true,
      upToDate: false,
      progress: 1,
      error: null,
    })
  } catch (cause) {
    if (previous) {
      useAppUpdate.setState({
        phase: 'ready',
        checking: false,
        ...(manual ? { error: message(cause) } : {}),
      })
      return
    }
    useAppUpdate.setState({
      phase: 'error',
      checking: false,
      error: message(cause),
    })
  } finally {
    running = false
  }
}

export const useAppUpdate = create<UpdateState>((set, get) => ({
  phase: 'idle',
  checking: false,
  version: null,
  cached: false,
  upToDate: false,
  lastCheckedAt: null,
  progress: null,
  speedBytesPerSecond: null,
  error: null,
  check: async () => {
    await checkAndDownload(true)
  },
  install: async () => {
    const current = candidate
    if (!current || get().phase !== 'ready') return
    set({ phase: 'installing', error: null })
    try {
      await invoke<unknown>('app_update_install', { rid: current.rid })
    } catch (cause) {
      const code = failure(cause)
      const errText = message(cause)
      if (code === 'signature') {
        closeResource(current.rid)
        candidate = null
        set({
          phase: 'error',
          version: null,
          cached: false,
          progress: null,
          speedBytesPerSecond: null,
          error: errText,
        })
      } else {
        candidate = current
        set({ phase: 'ready', error: errText })
      }
      throw new Error(errText)
    }
    await relaunch().catch(() => {
      set({ phase: 'installing', error: '更新已安装，请手动重新打开应用' })
      throw new Error('更新已安装，请手动重新打开应用')
    })
  },
}))

/** Restores any verified cached update immediately, checks after 10s, then polls every minute. */
export function startAppUpdateChecks() {
  if (started || !isAppUpdateSupported()) return
  started = true
  void restoreCachedUpdate()
  delayTimer = window.setTimeout(() => void checkAndDownload(false), APP_UPDATE_CHECK_DELAY_MS)
  pollTimer = window.setInterval(
    () => void checkAndDownload(false),
    APP_UPDATE_POLL_INTERVAL_MS,
  )
}

export function resetAppUpdateForTests() {
  if (delayTimer !== null) clearTimeout(delayTimer)
  if (pollTimer !== null) clearInterval(pollTimer)
  delayTimer = null
  pollTimer = null
  candidate = null
  running = false
  started = false
  useAppUpdate.setState({
    phase: 'idle',
    checking: false,
    version: null,
    cached: false,
    upToDate: false,
    lastCheckedAt: null,
    progress: null,
    speedBytesPerSecond: null,
    error: null,
  })
}

export function formatDownloadRate(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) {
    return '速度未知'
  }
  return bytesPerSecond >= 1024 * 1024
    ? `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
    : `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`
}
