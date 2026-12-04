import type { BrowserConnection } from '@nexus/contracts/browser'
import { isKernelVersion } from './cloakbrowser-contract.ts'
import type { CloakKernelStatus, KernelStatus, ShardKernelRelease } from './api.ts'

export type KernelProvider =
  | 'shardbrowser'
  | 'cloakbrowser'
  | 'camoufox'
  | 'aliasmode:chromium'
  | 'aliasmode:firefox'
export type KernelUpdatePhase =
  | 'idle'
  | 'checking'
  | 'update_available'
  | 'downloading'
  | 'up_to_date'
  | 'activation_required'
  | 'cancelled'
  | 'failed'

export type KernelUpdateSnapshot = Readonly<{
  phase: KernelUpdatePhase
  latestVersion: string | null
  installedVersion: string | null
  checkedAt: number | null
  error: string | null
}>

export type KernelUpdateApi = {
  call(command: string, args?: Record<string, unknown>): Promise<unknown>
}

export type KernelConnection = Pick<BrowserConnection, 'providerId' | 'enabled'>

type KernelUpdateCache = Partial<
  Record<KernelProvider, { latestVersion: string; checkedAt: number }>
>

type CacheStorage = Pick<Storage, 'getItem' | 'setItem'>

type KernelUpdateOptions = {
  now?: () => number
  storage?: CacheStorage | null
  checkIntervalMs?: number
  retryIntervalMs?: number
}

const CACHE_KEY = 'raccoon.kernelUpdates.v1'
const SIX_HOURS = 6 * 60 * 60 * 1000
const PROVIDERS: KernelProvider[] = [
  'shardbrowser',
  'cloakbrowser',
  'camoufox',
  'aliasmode:chromium',
  'aliasmode:firefox',
]

function connectionProviderOf(provider: KernelProvider): BrowserConnection['providerId'] {
  if (provider === 'aliasmode:chromium' || provider === 'aliasmode:firefox') {
    return 'aliasmode'
  }
  return provider
}

function aliasEngineOf(provider: KernelProvider): 'chromium' | 'firefox' | null {
  if (provider === 'aliasmode:chromium') return 'chromium'
  if (provider === 'aliasmode:firefox') return 'firefox'
  return null
}

export const KERNEL_UPDATE_CHECK_INTERVAL_MS = SIX_HOURS

const emptySnapshot = (): KernelUpdateSnapshot => ({
  phase: 'idle',
  latestVersion: null,
  installedVersion: null,
  checkedAt: null,
  error: null,
})

function numericPart(value: string): string {
  return value.replace(/^0+(?=\d)/, '')
}

/** Compare official dotted numeric kernel versions without losing precision. */
export function compareKernelVersions(left: string, right: string): number | null {
  if (!isKernelVersion(left) || !isKernelVersion(right)) return null
  const a = left.split('.').map(numericPart)
  const b = right.split('.').map(numericPart)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? '0'
    const y = b[index] ?? '0'
    if (x.length !== y.length) return x.length > y.length ? 1 : -1
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

export function highestKernelVersion(installed: readonly string[]): string | null {
  let highest: string | null = null
  for (const version of installed) {
    if (!isKernelVersion(version)) continue
    if (highest === null || (compareKernelVersions(version, highest) ?? 0) > 0)
      highest = version
  }
  return highest
}

export function isLatestKernelInstalled(
  installed: readonly string[],
  latestVersion: string | null,
): boolean {
  if (!latestVersion || !isKernelVersion(latestVersion)) return false
  return installed.some(
    (version) =>
      isKernelVersion(version) &&
      (compareKernelVersions(version, latestVersion) ?? -1) >= 0,
  )
}

export function isCamoufoxKernelVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  if (!/^[A-Za-z0-9.-]+$/.test(value)) return false
  const dashIndex = value.indexOf('-')
  const core = dashIndex === -1 ? value : value.slice(0, dashIndex)
  const pre = dashIndex === -1 ? null : value.slice(dashIndex + 1)
  if (pre !== null && (pre.length === 0 || pre.includes('-'))) return false
  const coreParts = core.split('.')
  if (coreParts.length < 2 || coreParts.length > 4) return false
  for (const part of coreParts) {
    if (!/^(?:0|[1-9]\d{0,8})$/.test(part)) return false
  }
  if (Number(coreParts[0]) < 100) return false
  if (pre !== null) {
    const preParts = pre.split('.')
    if (preParts.length === 0 || preParts.length > 4) return false
    for (const part of preParts) {
      if (!/^[A-Za-z0-9]+$/.test(part)) return false
      if (/^\d+$/.test(part) && !/^(?:0|[1-9]\d{0,8})$/.test(part)) return false
    }
  }
  return true
}

export function compareCamoufoxVersions(left: string, right: string): number | null {
  if (!isCamoufoxKernelVersion(left) || !isCamoufoxKernelVersion(right)) return null
  const splitVer = (raw: string) => {
    const idx = raw.indexOf('-')
    const coreRaw = idx === -1 ? raw : raw.slice(0, idx)
    const preRaw = idx === -1 ? null : raw.slice(idx + 1)
    const core = coreRaw.split('.').map((n) => Number(n))
    while (core.length < 4) core.push(0)
    const pre = preRaw ? preRaw.split('.') : null
    return { core, pre }
  }
  const a = splitVer(left)
  const b = splitVer(right)
  for (let i = 0; i < 4; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1
  }
  if (a.pre === null && b.pre === null) return 0
  if (a.pre === null) return 1
  if (b.pre === null) return -1
  const len = Math.max(a.pre.length, b.pre.length)
  for (let i = 0; i < len; i += 1) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) return Number(x) > Number(y) ? 1 : -1
    if (xNum !== yNum) return xNum ? -1 : 1
    return x > y ? 1 : -1
  }
  return 0
}

export function isAliasModeChromiumKernelVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  const match = /^(\d{3,9})\.(\d{1,9})\.(\d{1,9})\.(\d{1,9})-aliasmode\.(\d{1,9})$/.exec(
    value,
  )
  return Boolean(match && Number(match[1]) >= 100)
}

export function isAliasModeFirefoxKernelVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) return false
  if (!value.startsWith('aliasmode-runtime-')) return false
  const body = value.slice('aliasmode-runtime-'.length)
  const revIndex = body.lastIndexOf('-r')
  if (revIndex <= 0) return false
  const coreAndPre = body.slice(0, revIndex)
  const rev = body.slice(revIndex + 2)
  if (!/^\d{1,9}$/.test(rev)) return false
  return isCamoufoxKernelVersion(coreAndPre)
}

export function compareAliasModeChromiumVersions(
  left: string,
  right: string,
): number | null {
  if (
    !isAliasModeChromiumKernelVersion(left) ||
    !isAliasModeChromiumKernelVersion(right)
  )
    return null
  const parse = (raw: string) => {
    const [coreRaw, revRaw] = raw.split('-aliasmode.')
    return [...coreRaw!.split('.').map(Number), Number(revRaw)]
  }
  const a = parse(left)
  const b = parse(right)
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i]! > b[i]! ? 1 : -1
  }
  return 0
}

export function compareAliasModeFirefoxVersions(
  left: string,
  right: string,
): number | null {
  if (
    !isAliasModeFirefoxKernelVersion(left) ||
    !isAliasModeFirefoxKernelVersion(right)
  )
    return null
  const split = (raw: string) => {
    const body = raw.slice('aliasmode-runtime-'.length)
    const revIndex = body.lastIndexOf('-r')
    return {
      base: body.slice(0, revIndex),
      rev: Number(body.slice(revIndex + 2)),
    }
  }
  const a = split(left)
  const b = split(right)
  const baseCmp = compareCamoufoxVersions(a.base, b.base)
  if (baseCmp === null) return null
  if (baseCmp !== 0) return baseCmp
  return a.rev === b.rev ? 0 : a.rev > b.rev ? 1 : -1
}

function validVersionForProvider(provider: KernelProvider, value: unknown): value is string {
  if (provider === 'camoufox') return isCamoufoxKernelVersion(value)
  if (provider === 'aliasmode:chromium') return isAliasModeChromiumKernelVersion(value)
  if (provider === 'aliasmode:firefox') return isAliasModeFirefoxKernelVersion(value)
  return isKernelVersion(value)
}

function compareVersionsForProvider(
  provider: KernelProvider,
  left: string,
  right: string,
): number | null {
  if (provider === 'camoufox') return compareCamoufoxVersions(left, right)
  if (provider === 'aliasmode:chromium')
    return compareAliasModeChromiumVersions(left, right)
  if (provider === 'aliasmode:firefox')
    return compareAliasModeFirefoxVersions(left, right)
  return compareKernelVersions(left, right)
}

function highestVersionForProvider(
  provider: KernelProvider,
  installed: readonly string[],
): string | null {
  let highest: string | null = null
  for (const version of installed) {
    if (!validVersionForProvider(provider, version)) continue
    if (
      highest === null ||
      (compareVersionsForProvider(provider, version, highest) ?? 0) > 0
    )
      highest = version
  }
  return highest
}

function resolveUpdateForProvider(
  provider: KernelProvider,
  installed: readonly string[],
  latestVersion: string | null,
): 'up_to_date' | 'update_available' | 'unknown' {
  if (!latestVersion || !validVersionForProvider(provider, latestVersion)) return 'unknown'
  const isCurrent = installed.some(
    (version) =>
      validVersionForProvider(provider, version) &&
      (compareVersionsForProvider(provider, version, latestVersion) ?? -1) >= 0,
  )
  return isCurrent ? 'up_to_date' : 'update_available'
}

export function resolveKernelUpdate(
  installed: readonly string[],
  latestVersion: string | null,
): 'up_to_date' | 'update_available' | 'unknown' {
  if (!latestVersion || !isKernelVersion(latestVersion)) return 'unknown'
  return isLatestKernelInstalled(installed, latestVersion)
    ? 'up_to_date'
    : 'update_available'
}

function activeDownload(status: KernelStatus | CloakKernelStatus): boolean {
  return [
    'preparing',
    'downloading',
    'extracting',
    'verifying',
    'retrying',
    'cancelling',
  ].includes(status.download.phase)
}

function downloadFailure(status: KernelStatus | CloakKernelStatus): string | null {
  const failure = status.download.error
  if (!failure) return null
  return typeof failure === 'string' ? failure : failure.message
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : '内核自动更新失败'
}

function readCache(storage: CacheStorage | null): KernelUpdateCache {
  if (!storage) return {}
  try {
    const raw = storage.getItem(CACHE_KEY)
    if (!raw) return {}
    const value = JSON.parse(raw) as Record<string, unknown>
    const cache: KernelUpdateCache = {}
    for (const provider of PROVIDERS) {
      const row = value[provider]
      if (!row || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      if (
        validVersionForProvider(provider, item.latestVersion) &&
        typeof item.checkedAt === 'number' &&
        Number.isFinite(item.checkedAt) &&
        item.checkedAt > 0
      )
        cache[provider] = {
          latestVersion: item.latestVersion,
          checkedAt: item.checkedAt,
        }
    }
    return cache
  } catch {
    return {}
  }
}

export class KernelAutoUpdater {
  private readonly api: KernelUpdateApi
  private readonly now: () => number
  private readonly storage: CacheStorage | null
  private readonly checkIntervalMs: number
  private readonly retryIntervalMs: number
  private readonly listeners = new Set<() => void>()
  private readonly inflight = new Map<
    KernelProvider,
    { task: Promise<void>; force: boolean }
  >()
  private readonly queuedForce = new Map<KernelProvider, Promise<void>>()
  private readonly downloads = new Map<KernelProvider, Promise<unknown>>()
  private readonly attempts = new Map<KernelProvider, number>()
  private readonly repaired = new Set<string>()
  private readonly generations: Record<KernelProvider, number> = {
    shardbrowser: 0,
    cloakbrowser: 0,
    camoufox: 0,
    'aliasmode:chromium': 0,
    'aliasmode:firefox': 0,
  }
  private cache: KernelUpdateCache
  private snapshots: Record<KernelProvider, KernelUpdateSnapshot>

  constructor(api: KernelUpdateApi, options: KernelUpdateOptions = {}) {
    this.api = api
    this.now = options.now ?? Date.now
    this.storage =
      options.storage === undefined
        ? typeof localStorage === 'undefined'
          ? null
          : localStorage
        : options.storage
    this.checkIntervalMs = options.checkIntervalMs ?? SIX_HOURS
    this.retryIntervalMs = options.retryIntervalMs ?? SIX_HOURS
    this.cache = readCache(this.storage)
    this.snapshots = {
      shardbrowser: {
        ...emptySnapshot(),
        latestVersion: this.cache.shardbrowser?.latestVersion ?? null,
        checkedAt: this.cache.shardbrowser?.checkedAt ?? null,
      },
      cloakbrowser: {
        ...emptySnapshot(),
        latestVersion: this.cache.cloakbrowser?.latestVersion ?? null,
        checkedAt: this.cache.cloakbrowser?.checkedAt ?? null,
      },
      camoufox: {
        ...emptySnapshot(),
        latestVersion: this.cache.camoufox?.latestVersion ?? null,
        checkedAt: this.cache.camoufox?.checkedAt ?? null,
      },
      'aliasmode:chromium': {
        ...emptySnapshot(),
        latestVersion: this.cache['aliasmode:chromium']?.latestVersion ?? null,
        checkedAt: this.cache['aliasmode:chromium']?.checkedAt ?? null,
      },
      'aliasmode:firefox': {
        ...emptySnapshot(),
        latestVersion: this.cache['aliasmode:firefox']?.latestVersion ?? null,
        checkedAt: this.cache['aliasmode:firefox']?.checkedAt ?? null,
      },
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  snapshot = (provider: KernelProvider): KernelUpdateSnapshot => this.snapshots[provider]

  busy(): boolean {
    return PROVIDERS.some((provider) =>
      ['checking', 'update_available', 'downloading'].includes(
        this.snapshots[provider].phase,
      ),
    )
  }

  async sync(
    connections: readonly KernelConnection[],
    options: { force?: boolean } = {},
  ): Promise<void> {
    const enabled = new Set(
      connections
        .filter((connection) => connection.enabled)
        .map((connection) => connection.providerId),
    )
    const providers = PROVIDERS.filter((provider) =>
      enabled.has(connectionProviderOf(provider)),
    )
    for (const provider of PROVIDERS) {
      if (enabled.has(connectionProviderOf(provider))) continue
      this.generations[provider] += 1
      this.attempts.delete(provider)
      this.queuedForce.delete(provider)
      this.patch(provider, emptySnapshot())
    }
    await Promise.allSettled(
      providers.map((provider) => this.run(provider, options.force === true)),
    )
  }

  checkNow(provider: KernelProvider): Promise<void> {
    return this.run(provider, true)
  }

  private run(provider: KernelProvider, force: boolean): Promise<void> {
    const current = this.inflight.get(provider)
    if (current) {
      if (!force || current.force) return current.task
      const queued = this.queuedForce.get(provider)
      if (queued) return queued
      const generation = this.generations[provider]
      const chained = current.task.then(() => {
        this.queuedForce.delete(provider)
        if (this.generations[provider] !== generation) return
        return this.execute(provider, true)
      })
      this.queuedForce.set(provider, chained)
      return chained
    }
    return this.execute(provider, force)
  }

  private execute(provider: KernelProvider, force: boolean): Promise<void> {
    const generation = this.generations[provider]
    const task = this.syncProvider(provider, force, generation).finally(() => {
      if (this.inflight.get(provider)?.task === task) {
        this.inflight.delete(provider)
      }
    })
    this.inflight.set(provider, { task, force })
    return task
  }

  private patch(provider: KernelProvider, patch: Partial<KernelUpdateSnapshot>): void {
    const before = this.snapshots[provider]
    const next = { ...before, ...patch }
    if (
      next.phase === before.phase &&
      next.latestVersion === before.latestVersion &&
      next.installedVersion === before.installedVersion &&
      next.checkedAt === before.checkedAt &&
      next.error === before.error
    )
      return
    this.snapshots = { ...this.snapshots, [provider]: next }
    for (const listener of this.listeners) listener()
  }

  private async status(
    provider: KernelProvider,
  ): Promise<KernelStatus | CloakKernelStatus> {
    if (provider === 'shardbrowser') {
      return (await this.api.call('shardbrowser_kernel_status')) as KernelStatus
    }
    if (provider === 'camoufox') {
      return (await this.api.call('camoufox_kernel_status')) as KernelStatus
    }
    const aliasEngine = aliasEngineOf(provider)
    if (aliasEngine) {
      return (await this.api.call('aliasmode_kernel_status', {
        engine: aliasEngine,
      })) as KernelStatus
    }
    return (await this.api.call('kernel_status', {
      refresh: false,
    })) as CloakKernelStatus
  }

  private async latest(
    provider: KernelProvider,
    force: boolean,
    generation: number,
  ): Promise<{ latestVersion: string; checkedAt: number } | null> {
    const cached = this.cache[provider]
    if (!force && cached && this.now() - cached.checkedAt < this.checkIntervalMs)
      return cached
    if (this.generations[provider] !== generation) return null
    this.patch(provider, {
      phase: 'checking',
      latestVersion: cached?.latestVersion ?? null,
      checkedAt: cached?.checkedAt ?? null,
      error: null,
    })
    try {
      const aliasEngine = aliasEngineOf(provider)
      const release =
        provider === 'shardbrowser'
          ? ((await this.api.call(
              'shardbrowser_kernel_check_latest',
            )) as ShardKernelRelease)
          : provider === 'camoufox'
            ? ((await this.api.call(
                'camoufox_kernel_check_latest',
              )) as ShardKernelRelease)
            : aliasEngine
              ? ((await this.api.call('aliasmode_kernel_check_latest', {
                  engine: aliasEngine,
                })) as ShardKernelRelease)
              : ((await this.api.call('kernel_check_latest')) as {
                  version: string
                })
      if (!validVersionForProvider(provider, release.version))
        throw new Error('最新内核版本信息无效')
      if (this.generations[provider] !== generation) return null
      const value = {
        latestVersion: release.version,
        checkedAt: this.now(),
      }
      this.cache = { ...this.cache, [provider]: value }
      this.persist()
      this.patch(provider, {
        latestVersion: value.latestVersion,
        checkedAt: value.checkedAt,
      })
      return value
    } catch (error) {
      if (this.generations[provider] === generation) {
        this.patch(provider, {
          phase: 'failed',
          error: errorMessage(error),
        })
      }
      return null
    }
  }

  private startDownload(
    provider: KernelProvider,
    latestVersion: string,
    generation: number,
  ): void {
    if (this.downloads.has(provider) || this.generations[provider] !== generation) return
    const now = this.now()
    const checkedAt =
      this.snapshots[provider].checkedAt ?? this.cache[provider]?.checkedAt ?? now
    this.attempts.set(provider, now)
    this.patch(provider, {
      phase: 'downloading',
      latestVersion,
      checkedAt,
      error: null,
    })
    const aliasEngine = aliasEngineOf(provider)
    const request =
      provider === 'shardbrowser'
        ? this.api.call('shardbrowser_kernel_download', { priority: 'background' })
        : provider === 'camoufox'
          ? this.api.call('camoufox_kernel_download', { priority: 'background' })
          : aliasEngine
            ? this.api.call('aliasmode_kernel_download', {
                engine: aliasEngine,
                priority: 'background',
              })
            : this.api.call('kernel_download')
    this.downloads.set(provider, request)
    void request.then(
      () => {
        this.downloads.delete(provider)
        if (this.generations[provider] === generation) void this.run(provider, false)
      },
      (error) => {
        this.downloads.delete(provider)
        if (this.generations[provider] === generation) {
          this.patch(provider, {
            phase: 'failed',
            error: errorMessage(error),
          })
        }
      },
    )
  }

  private async syncProvider(
    provider: KernelProvider,
    force: boolean,
    generation: number,
  ): Promise<void> {
    try {
      const status = await this.status(provider)
      if (this.generations[provider] !== generation) return
      const installed = status.installed.map((kernel) => kernel.version)
      const installedVersion = highestVersionForProvider(provider, installed)
      const cached = this.cache[provider]
      const latestVersion =
        cached?.latestVersion ?? this.snapshots[provider].latestVersion

      if (activeDownload(status)) {
        this.patch(provider, {
          phase: 'downloading',
          latestVersion,
          installedVersion,
          checkedAt: cached?.checkedAt ?? this.snapshots[provider].checkedAt,
          error: null,
        })
        return
      }

      if (
        provider === 'cloakbrowser' &&
        !(status as CloakKernelStatus).activationConfigured
      ) {
        this.patch(provider, {
          phase: 'activation_required',
          installedVersion,
          latestVersion,
          checkedAt: cached?.checkedAt ?? this.snapshots[provider].checkedAt,
          error: null,
        })
        return
      }

      const release = await this.latest(provider, force, generation)
      if (!release || this.generations[provider] !== generation) return
      const update = resolveUpdateForProvider(provider, installed, release.latestVersion)
      if (update === 'up_to_date') {
        if (
          provider === 'shardbrowser' &&
          installedVersion &&
          !this.repaired.has(installedVersion)
        ) {
          this.repaired.add(installedVersion)
          void this.api
            .call('shardbrowser_kernel_repair', { version: installedVersion })
            .catch(() => this.repaired.delete(installedVersion))
        }
        this.patch(provider, {
          phase: 'up_to_date',
          latestVersion: release.latestVersion,
          installedVersion,
          checkedAt: release.checkedAt,
          error: null,
        })
        return
      }
      if (update === 'unknown') {
        this.patch(provider, {
          phase: 'failed',
          latestVersion: release.latestVersion,
          installedVersion,
          checkedAt: release.checkedAt,
          error: '最新内核版本信息无效',
        })
        return
      }

      if (this.downloads.has(provider)) {
        this.patch(provider, {
          phase: 'downloading',
          latestVersion: release.latestVersion,
          installedVersion,
          checkedAt: release.checkedAt,
          error: null,
        })
        return
      }

      const attempt = this.attempts.get(provider)
      const recentAttempt =
        !force && attempt !== undefined && this.now() - attempt < this.retryIntervalMs
      if (status.download.phase === 'failed') {
        this.patch(provider, {
          phase: 'failed',
          latestVersion: release.latestVersion,
          installedVersion,
          checkedAt: release.checkedAt,
          error: downloadFailure(status) ?? '内核下载失败',
        })
        if (recentAttempt) return
      } else if (status.download.phase === 'cancelled' && recentAttempt) {
        this.patch(provider, {
          phase: 'cancelled',
          latestVersion: release.latestVersion,
          installedVersion,
          checkedAt: release.checkedAt,
          error: null,
        })
        return
      } else if (recentAttempt) {
        this.patch(provider, {
          phase: 'idle',
          latestVersion: release.latestVersion,
          installedVersion,
          checkedAt: release.checkedAt,
          error: null,
        })
        return
      }

      // AliasMode ships two independent engines (Chromium & Firefox): only auto-download
      // updates in the background for engines that already have at least one local install.
      if (aliasEngineOf(provider) && installed.length === 0 && !force) {
        this.patch(provider, {
          phase: 'idle',
          latestVersion: release.latestVersion,
          installedVersion: null,
          checkedAt: release.checkedAt,
          error: null,
        })
        return
      }

      this.patch(provider, {
        phase: 'update_available',
        latestVersion: release.latestVersion,
        installedVersion,
        checkedAt: release.checkedAt,
        error: null,
      })
      if (aliasEngineOf(provider) && installed.length === 0) {
        // Explicit "Check Latest" on an uninstalled AliasMode engine reports availability
        // without forcing an unexpected ~180MB background download.
        return
      }
      this.startDownload(provider, release.latestVersion, generation)
    } catch (error) {
      if (this.generations[provider] === generation) {
        this.patch(provider, {
          phase: 'failed',
          error: errorMessage(error),
        })
      }
    }
  }

  private persist(): void {
    if (!this.storage) return
    try {
      this.storage.setItem(CACHE_KEY, JSON.stringify(this.cache))
    } catch {
      // UI preferences are best effort; kernel state remains in memory.
    }
  }
}
