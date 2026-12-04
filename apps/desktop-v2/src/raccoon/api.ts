import { invoke } from '@tauri-apps/api/core'
import { LABEL_COLORS, type LabelColorId } from '../shared/constants/index.ts'
import { FOLDER_ICON_GLYPHS } from '../shared/icons/index.tsx'
import type { FolderIcon } from '../entities/profile/lib/folderMeta'
import {
  BrowserConnectionSchema,
  BrowserConnectionProbeSchema,
  BrowserOperationSchema,
  BrowserErrorSchema,
  RemoteProfileSchema,
  ResolveBrowserOperationInputSchema,
  type BrowserConnectionProbe,
  type BrowserOperation,
  type RemoteProfile,
} from '@nexus/contracts/browser'
export type { RemoteProfile }
import {
  RaccoonCreateWindowInputSchema,
  RaccoonUpdateWindowInputSchema,
  RaccoonWindowSchema,
  type RaccoonWindow,
} from './profile-metadata.ts'
import {
  isKernelVersion,
  parseCloakKernelRelease,
  parseCloakKernelStatus,
  parseCloakLicense,
} from './cloakbrowser-contract.ts'
export {
  isKernelVersion,
  parseCloakKernelRelease,
  parseCloakKernelStatus,
  parseCloakLicense,
  type CloakKernelFailure,
  type CloakKernelPhase,
  type CloakKernelRelease,
  type CloakKernelStatus,
  type CloakLicenseStatus,
} from './cloakbrowser-contract.ts'

export type NativeFolder = {
  id: string
  connectionId: string
  name: string
  note: string
  windowCount: number
  color?: LabelColorId | null
  icon?: FolderIcon
  providerGroupId?: string | null
}
export type WorkspacePollResult = {
  profiles: RaccoonWindow[]
  operations: BrowserOperation[]
  probe: BrowserConnectionProbe
  folders?: NativeFolder[]
}
export type BitBrowserDetectResult = {
  endpoint: string
  changed: boolean
  connection: ReturnType<typeof BrowserConnectionSchema.parse>
  probe: BrowserConnectionProbe
}
export type KernelStatus = {
  platform: string
  installed: { version: string; binaryPath: string }[]
  downloading: boolean
  download: {
    phase:
      | 'idle'
      | 'preparing'
      | 'downloading'
      | 'extracting'
      | 'verifying'
      | 'cancelling'
      | 'cancelled'
      | 'ready'
      | 'failed'
    label: string | null
    receivedBytes: number
    totalBytes: number | null
    percent: number | null
    error: string | null
    priority?: 'background' | 'foreground' | null
    queued?: boolean
  }
}
export type ShardKernelRelease = {
  version: string
  platform: string
  checkedAt: number
}
export type AliasFontDownload = {
  phase:
    | 'idle'
    | 'preparing'
    | 'downloading'
    | 'extracting'
    | 'verifying'
    | 'cancelling'
    | 'cancelled'
    | 'ready'
    | 'failed'
  receivedBytes: number
  totalBytes: number | null
  percent: number | null
  error: string | null
}
export type AliasFontPackItem = {
  os: 'windows' | 'macos' | 'linux'
  asset: string
  sizeBytes: number
  fileCount: number
  nativeHost: boolean
  installed: boolean
  downloading: boolean
  download: AliasFontDownload
}
export type AliasFontPackStatus = {
  hostOs: string
  packs: AliasFontPackItem[]
}
export type ShardFingerprintStatus = {
  phase:
    | 'idle'
    | 'checking'
    | 'preparing'
    | 'downloading'
    | 'extracting'
    | 'verifying'
    | 'ready'
    | 'failed'
  label: string | null
  receivedBytes: number
  totalBytes: number | null
  percent: number | null
  error: string | null
  etag: string | null
  checkedAt: number | null
  officialCount: number
  ready: boolean
}
export type FingerprintLibrarySummary = {
  officialCount: number
  kernelCount: number
  customCount: number
  totalCount: number
  phase: ShardFingerprintStatus['phase']
  error: string | null
  etag: string | null
  checkedAt: number | null
}
function folder(value: unknown): NativeFolder {
  if (!value || typeof value !== 'object') throw new Error('Folder 返回格式无效')
  const row = value as Record<string, unknown>
  if (
    typeof row.id !== 'string' ||
    typeof row.connectionId !== 'string' ||
    typeof row.name !== 'string' ||
    typeof row.note !== 'string' ||
    typeof row.windowCount !== 'number'
  )
    throw new Error('Folder 返回格式无效')
  if (
    (row.color !== undefined &&
      row.color !== null &&
      !LABEL_COLORS.some((color) => color.id === row.color)) ||
    (row.icon !== undefined &&
      (typeof row.icon !== 'string' ||
        !Object.prototype.hasOwnProperty.call(FOLDER_ICON_GLYPHS, row.icon))) ||
    (row.providerGroupId !== undefined &&
      row.providerGroupId !== null &&
      typeof row.providerGroupId !== 'string')
  )
    throw new Error('Folder 外观返回格式无效')
  return row as NativeFolder
}

export function isCamoufoxVersion(value: unknown): value is string {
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

export function isAliasModeChromiumVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  const match = /^(\d{3,9})\.(\d{1,9})\.(\d{1,9})\.(\d{1,9})-aliasmode\.(\d{1,9})$/.exec(
    value,
  )
  return Boolean(match && Number(match[1]) >= 100)
}

export function isAliasModeFirefoxVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) return false
  if (!value.startsWith('aliasmode-runtime-')) return false
  const body = value.slice('aliasmode-runtime-'.length)
  const revIndex = body.lastIndexOf('-r')
  if (revIndex <= 0) return false
  const coreAndPre = body.slice(0, revIndex)
  const rev = body.slice(revIndex + 2)
  if (!/^\d{1,9}$/.test(rev)) return false
  return isCamoufoxVersion(coreAndPre)
}

function aliasmodeKernelRelease(
  value: unknown,
  engine: 'chromium' | 'firefox',
): ShardKernelRelease {
  if (!value || typeof value !== 'object') throw new Error('内核版本信息格式无效')
  const row = value as Record<string, unknown>
  const valid =
    engine === 'firefox'
      ? isAliasModeFirefoxVersion(row.version)
      : isAliasModeChromiumVersion(row.version)
  if (
    typeof row.version !== 'string' ||
    !valid ||
    typeof row.platform !== 'string' ||
    !row.platform ||
    typeof row.checkedAt !== 'number' ||
    !Number.isSafeInteger(row.checkedAt) ||
    row.checkedAt <= 0
  )
    throw new Error('内核版本信息格式无效')
  return {
    version: row.version,
    platform: row.platform,
    checkedAt: row.checkedAt,
  }
}

function aliasmodeFontPackStatus(value: unknown): AliasFontPackStatus {
  if (!value || typeof value !== 'object') throw new Error('字体包状态返回格式无效')
  const row = value as Record<string, unknown>
  if (typeof row.hostOs !== 'string' || !Array.isArray(row.packs))
    throw new Error('字体包状态返回格式无效')
  const packs: AliasFontPackItem[] = row.packs.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('字体包条目格式无效')
    const item = entry as Record<string, unknown>
    const dl = item.download
    if (
      !['windows', 'macos', 'linux'].includes(String(item.os)) ||
      typeof item.asset !== 'string' ||
      typeof item.sizeBytes !== 'number' ||
      typeof item.fileCount !== 'number' ||
      typeof item.nativeHost !== 'boolean' ||
      typeof item.installed !== 'boolean' ||
      typeof item.downloading !== 'boolean' ||
      !dl ||
      typeof dl !== 'object'
    )
      throw new Error('字体包条目格式无效')
    const job = dl as Record<string, unknown>
    if (
      typeof job.phase !== 'string' ||
      ![
        'idle',
        'preparing',
        'downloading',
        'extracting',
        'verifying',
        'cancelling',
        'cancelled',
        'ready',
        'failed',
      ].includes(job.phase) ||
      typeof job.receivedBytes !== 'number' ||
      (job.totalBytes !== null && typeof job.totalBytes !== 'number') ||
      (job.percent !== null && typeof job.percent !== 'number') ||
      (job.error !== null && typeof job.error !== 'string')
    )
      throw new Error('字体包下载状态格式无效')
    return {
      os: item.os as AliasFontPackItem['os'],
      asset: item.asset,
      sizeBytes: item.sizeBytes,
      fileCount: item.fileCount,
      nativeHost: item.nativeHost,
      installed: item.installed,
      downloading: item.downloading,
      download: {
        phase: job.phase as AliasFontDownload['phase'],
        receivedBytes: job.receivedBytes,
        totalBytes: job.totalBytes as number | null,
        percent: job.percent as number | null,
        error: job.error as string | null,
      },
    }
  })
  return { hostOs: row.hostOs, packs }
}

function shardKernelRelease(value: unknown): ShardKernelRelease {
  if (!value || typeof value !== 'object') throw new Error('内核版本信息格式无效')
  const row = value as Record<string, unknown>
  if (
    !isKernelVersion(row.version) ||
    typeof row.platform !== 'string' ||
    !row.platform ||
    typeof row.checkedAt !== 'number' ||
    !Number.isSafeInteger(row.checkedAt) ||
    row.checkedAt <= 0
  )
    throw new Error('内核版本信息格式无效')
  return {
    version: row.version,
    platform: row.platform,
    checkedAt: row.checkedAt,
  }
}

function camoufoxKernelRelease(value: unknown): ShardKernelRelease {
  if (!value || typeof value !== 'object') throw new Error('内核版本信息格式无效')
  const row = value as Record<string, unknown>
  if (
    !isCamoufoxVersion(row.version) ||
    typeof row.platform !== 'string' ||
    !row.platform ||
    typeof row.checkedAt !== 'number' ||
    !Number.isSafeInteger(row.checkedAt) ||
    row.checkedAt <= 0
  )
    throw new Error('内核版本信息格式无效')
  return {
    version: row.version,
    platform: row.platform,
    checkedAt: row.checkedAt,
  }
}

function kernels(value: unknown): KernelStatus {
  if (!value || typeof value !== 'object') throw new Error('内核状态返回格式无效')
  const status = value as Record<string, unknown>
  if (
    typeof status.platform !== 'string' ||
    typeof status.downloading !== 'boolean' ||
    !Array.isArray(status.installed) ||
    status.installed.some(
      (item: unknown) =>
        !item ||
        typeof item !== 'object' ||
        typeof (item as Record<string, unknown>).version !== 'string' ||
        typeof (item as Record<string, unknown>).binaryPath !== 'string',
    )
  )
    throw new Error('内核状态返回格式无效')
  if (!status.download || typeof status.download !== 'object')
    throw new Error('内核下载进度返回格式无效')
  const job = status.download as Record<string, unknown>
  if (
    typeof job.phase !== 'string' ||
    ![
      'idle',
      'preparing',
      'downloading',
      'extracting',
      'verifying',
      'cancelling',
      'cancelled',
      'ready',
      'failed',
    ].includes(job.phase) ||
    (job.label !== null && typeof job.label !== 'string') ||
    typeof job.receivedBytes !== 'number' ||
    !Number.isSafeInteger(job.receivedBytes) ||
    job.receivedBytes < 0 ||
    (job.totalBytes !== null &&
      (typeof job.totalBytes !== 'number' ||
        !Number.isSafeInteger(job.totalBytes) ||
        job.totalBytes <= 0)) ||
    (job.percent !== null &&
      (typeof job.percent !== 'number' ||
        !Number.isFinite(job.percent) ||
        job.percent < 0 ||
        job.percent > 100)) ||
    (job.error !== null && typeof job.error !== 'string') ||
    (job.priority !== undefined &&
      job.priority !== null &&
      !['background', 'foreground'].includes(String(job.priority))) ||
    (job.queued !== undefined && typeof job.queued !== 'boolean') ||
    status.downloading !==
      ['preparing', 'downloading', 'extracting', 'verifying', 'cancelling'].includes(
        job.phase,
      ) ||
    (job.percent !== null && (job.phase !== 'downloading' || job.totalBytes === null))
  )
    throw new Error('内核下载进度返回格式无效')
  return status as KernelStatus
}

function fingerprintPhase(value: unknown): ShardFingerprintStatus['phase'] {
  if (
    typeof value !== 'string' ||
    ![
      'idle',
      'checking',
      'preparing',
      'downloading',
      'extracting',
      'verifying',
      'ready',
      'failed',
    ].includes(value)
  )
    throw new Error('指纹库状态返回格式无效')
  return value as ShardFingerprintStatus['phase']
}

function optionalCount(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`${name}返回格式无效`)
  return value
}

function shardFingerprintStatus(value: unknown): ShardFingerprintStatus {
  if (!value || typeof value !== 'object') throw new Error('指纹库状态返回格式无效')
  const row = value as Record<string, unknown>
  if (
    (row.label !== null && typeof row.label !== 'string') ||
    typeof row.receivedBytes !== 'number' ||
    !Number.isSafeInteger(row.receivedBytes) ||
    row.receivedBytes < 0 ||
    (row.totalBytes !== null &&
      (typeof row.totalBytes !== 'number' ||
        !Number.isSafeInteger(row.totalBytes) ||
        row.totalBytes <= 0)) ||
    (row.percent !== null &&
      (typeof row.percent !== 'number' ||
        !Number.isFinite(row.percent) ||
        row.percent < 0 ||
        row.percent > 100)) ||
    (row.error !== null && typeof row.error !== 'string') ||
    (row.etag !== null && typeof row.etag !== 'string') ||
    (row.checkedAt !== null &&
      (typeof row.checkedAt !== 'number' ||
        !Number.isSafeInteger(row.checkedAt) ||
        row.checkedAt <= 0)) ||
    typeof row.ready !== 'boolean'
  )
    throw new Error('指纹库状态返回格式无效')
  return {
    phase: fingerprintPhase(row.phase),
    label: row.label as string | null,
    receivedBytes: row.receivedBytes as number,
    totalBytes: row.totalBytes as number | null,
    percent: row.percent as number | null,
    error: row.error as string | null,
    etag: row.etag as string | null,
    checkedAt: row.checkedAt as number | null,
    officialCount: optionalCount(row.officialCount, '指纹库数量'),
    ready: row.ready as boolean,
  }
}

function fingerprintLibrary(value: unknown): FingerprintLibrarySummary {
  if (!value || typeof value !== 'object') throw new Error('指纹库摘要返回格式无效')
  const row = value as Record<string, unknown>
  if (
    (row.error !== null && typeof row.error !== 'string') ||
    (row.etag !== null && typeof row.etag !== 'string') ||
    (row.checkedAt !== null &&
      (typeof row.checkedAt !== 'number' ||
        !Number.isSafeInteger(row.checkedAt) ||
        row.checkedAt <= 0))
  )
    throw new Error('指纹库摘要返回格式无效')
  return {
    officialCount: optionalCount(row.officialCount, '官方指纹库'),
    kernelCount: optionalCount(row.kernelCount, '内核指纹库'),
    customCount: optionalCount(row.customCount, '自定义指纹库'),
    totalCount: optionalCount(row.totalCount, '指纹库总数'),
    phase: fingerprintPhase(row.phase),
    error: row.error as string | null,
    etag: row.etag as string | null,
    checkedAt: row.checkedAt as number | null,
  }
}

function workspacePoll(value: unknown): WorkspacePollResult {
  if (!value || typeof value !== 'object')
    throw new Error('Workspace 轮询返回格式无效')
  const row = value as Record<string, unknown>
  if (row.folders !== undefined && !Array.isArray(row.folders))
    throw new Error('Workspace 文件夹轮询返回格式无效')
  return {
    profiles: RaccoonWindowSchema.array().parse(row.profiles),
    operations: BrowserOperationSchema.array().parse(row.operations),
    probe: BrowserConnectionProbeSchema.parse(row.probe),
    ...(Array.isArray(row.folders) ? { folders: row.folders.map(folder) } : {}),
  }
}

function bitBrowserDetect(value: unknown): BitBrowserDetectResult {
  if (!value || typeof value !== 'object')
    throw new Error('比特浏览器端口探测返回格式无效')
  const row = value as Record<string, unknown>
  if (typeof row.endpoint !== 'string' || typeof row.changed !== 'boolean')
    throw new Error('比特浏览器端口探测返回格式无效')
  return {
    endpoint: row.endpoint,
    changed: row.changed,
    connection: BrowserConnectionSchema.parse(row.connection),
    probe: BrowserConnectionProbeSchema.parse(row.probe),
  }
}

export function nativeError(cause: unknown): Error {
  let value = cause
  if (typeof cause === 'string') {
    try {
      value = JSON.parse(cause)
    } catch {
      value = cause
    }
  }
  const parsed = BrowserErrorSchema.safeParse(value)
  return parsed.success
    ? Object.assign(new Error(parsed.data.message), { code: parsed.data.code })
    : cause instanceof Error
      ? cause
      : new Error(typeof cause === 'string' ? cause : '原生操作失败')
}

export const nativeApi = {
  async call(command: string, args?: Record<string, unknown>): Promise<unknown> {
    let request = args
    if (command === 'browser_window_create')
      request = { input: RaccoonCreateWindowInputSchema.parse(args?.input) }
    if (command === 'browser_window_update')
      request = { input: RaccoonUpdateWindowInputSchema.parse(args?.input) }
    if (command === 'browser_operation_resolve')
      request = { input: ResolveBrowserOperationInputSchema.parse(args?.input) }
    try {
      const value = await invoke<unknown>(command, request)
      switch (command) {
        case 'browser_connection_list':
          return BrowserConnectionSchema.array().parse(value)
        case 'browser_managed_cloakbrowser_set':
          return BrowserConnectionSchema.parse(value)
        case 'browser_managed_shardbrowser_set':
          return BrowserConnectionSchema.parse(value)
        case 'browser_managed_aliasmode_set':
          return BrowserConnectionSchema.parse(value)
        case 'browser_managed_camoufox_set':
          return BrowserConnectionSchema.parse(value)
        case 'browser_connection_save':
          return BrowserConnectionSchema.parse(value)
        case 'browser_connection_probe':
          return BrowserConnectionProbeSchema.parse(value)
        case 'browser_workspace_poll':
          return workspacePoll(value)
        case 'browser_bitbrowser_launch':
          return BrowserConnectionProbeSchema.parse(value)
        case 'browser_bitbrowser_detect_endpoint':
          return bitBrowserDetect(value)
        case 'browser_window_list':
          return RaccoonWindowSchema.array().parse(value)
        case 'browser_profile_discover':
          return RemoteProfileSchema.array().parse(value)
        case 'browser_window_attach':
        case 'browser_window_sync_all':
          return RaccoonWindowSchema.array().parse(value)
        case 'browser_bitbrowser_arrange':
          return optionalCount(value, '排列窗口数量')
        case 'browser_bitbrowser_clear_cache':
          return optionalCount(value, '清理缓存数量')
        case 'browser_window_create':
          return RaccoonWindowSchema.parse(value)
        case 'browser_profile_protect':
        case 'browser_profile_unlock':
        case 'browser_profile_seal':
        case 'browser_profile_unprotect':
          return RaccoonWindowSchema.parse(value)
        case 'browser_operation_list':
          return BrowserOperationSchema.array().parse(value)
        case 'browser_operation_get':
          return value === null ? null : BrowserOperationSchema.parse(value)
        case 'browser_operation_reconcile':
          return value === null ? null : RaccoonWindowSchema.parse(value)
        case 'browser_operation_resolve':
          return value === null ? null : RaccoonWindowSchema.parse(value)
        case 'browser_folder_list': {
          if (!Array.isArray(value)) throw new Error('Folder 列表返回格式无效')
          return value.map(folder)
        }
        case 'browser_folder_create':
          return folder(value)
        case 'kernel_status':
          return parseCloakKernelStatus(value)
        case 'kernel_check_latest':
          return parseCloakKernelRelease(value)
        case 'kernel_download':
          if (typeof value !== 'string' || !isKernelVersion(value))
            throw new Error('内核下载回执无效')
          return value
        case 'license_status':
        case 'license_set':
          return parseCloakLicense(value)
        case 'shardbrowser_kernel_status':
          return kernels(value)
        case 'shardbrowser_kernel_check_latest':
          return shardKernelRelease(value)
        case 'shardbrowser_kernel_ensure':
          if (typeof value !== 'string' || !isKernelVersion(value))
            throw new Error('内核准备回执无效')
          return value
        case 'camoufox_kernel_status':
          return kernels(value)
        case 'camoufox_kernel_check_latest':
          return camoufoxKernelRelease(value)
        case 'camoufox_kernel_ensure':
          if (typeof value !== 'string' || !isCamoufoxVersion(value))
            throw new Error('内核准备回执无效')
          return value
        case 'aliasmode_kernel_status':
          return kernels(value)
        case 'aliasmode_kernel_check_latest':
          return aliasmodeKernelRelease(
            value,
            args?.engine === 'firefox' ? 'firefox' : 'chromium',
          )
        case 'aliasmode_kernel_ensure': {
          const valid =
            args?.engine === 'firefox'
              ? isAliasModeFirefoxVersion(value)
              : isAliasModeChromiumVersion(value)
          if (typeof value !== 'string' || !valid) throw new Error('内核准备回执无效')
          return value
        }
        case 'aliasmode_font_pack_status':
          return aliasmodeFontPackStatus(value)
        case 'aliasmode_font_pack_ensure':
          if (typeof value !== 'string' || !value.trim())
            throw new Error('字体包准备回执无效')
          return value
        case 'shardbrowser_fingerprint_status':
          return shardFingerprintStatus(value)
        case 'shardbrowser_fingerprint_library':
          return fingerprintLibrary(value)
        default:
          return value
      }
    } catch (cause) {
      throw nativeError(cause)
    }
  },
}
