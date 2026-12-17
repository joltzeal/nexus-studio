import { WindowSettingsSchema, type WindowSettings } from '@nexus/contracts/browser'
import type { FingerprintEntry } from '../../entities/fingerprint/model/types'
import { pickedPlatformVersion } from '../../entities/profile/lib/phone'
import { fromStored, toStored } from '../../entities/profile/model/form'
import {
  pickUniqueEnrichedHardware,
  selectBatchFingerprints,
  type EnrichPicks,
} from '../../features/profile-form/model/batch-create'
import { HOST_OS } from '../../shared/lib/utils'
import type { ProfileBatchContext } from './api'
import { batchProxySnapshot, planBatchProxySnapshots } from './proxy'
import { validBatchKernel, type ProfileBatchTemplate } from './controller'
import {
  readProfileColor,
  readProfileExtensionIds,
  readProfileTagIds,
  type RaccoonWindow,
} from '../profile-metadata'
import { profileSupportsChromiumExtensions } from '../chromium-libraries'

export type BatchFingerprintChoice =
  | '__random'
  | '__random_windows'
  | '__random_macos'
  | '__random_linux'
  | '__random_all'
  | '__source'
  | (string & {})

export type ProfileBatchFields = {
  namePrefix: string
  templateId: string
  fingerprintId: BatchFingerprintChoice
  groupId: string
  proxyIds: string[]
  /** Optional legacy single-proxy fallback; `proxyIds` takes precedence when non-empty. */
  proxyId?: string
  kernelVersion: string
  aliasEngine: 'chromium' | 'firefox'
  note: string
  geoip: boolean
  timezone: string
  locale: string
  viewport: WindowSettings['viewport']
  startUrl: string
}

export function isRandomBatchFingerprint(choice: string): boolean {
  return (
    choice === '__random' ||
    choice === '__random_windows' ||
    choice === '__random_macos' ||
    choice === '__random_linux' ||
    choice === '__random_all'
  )
}

export function resolveRandomFingerprintOs(choice: string): string {
  switch (choice) {
    case '__random_windows':
      return 'Windows'
    case '__random_macos':
      return 'macOS'
    case '__random_linux':
      return 'Linux'
    case '__random_all':
      return ''
    default:
      return HOST_OS
  }
}

function existingShardPresetIdsFromProfiles(profiles: readonly RaccoonWindow[]): string[] {
  return profiles.flatMap((row) => {
    const shard = row.settings.shardbrowser
    if (!shard || typeof shard !== 'object' || Array.isArray(shard)) return []
    const meta = (shard as Record<string, unknown>)._meta
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return []
    const id = (meta as Record<string, unknown>).gpu_preset_id
    return typeof id === 'string' && id ? [id] : []
  })
}

function effectiveProxyChoices(fields: ProfileBatchFields): string[] {
  if (fields.proxyIds.length > 0) return fields.proxyIds.filter(Boolean)
  if (fields.proxyId) return [fields.proxyId]
  return []
}

function sanitizeProviderSettingsForRandom(
  providerId: ProfileBatchContext['connection']['providerId'],
  settings: WindowSettings,
): void {
  if (providerId === 'cloakbrowser' && settings.cloakbrowser) {
    const next = { ...settings.cloakbrowser }
    delete next.nativeFingerprint
    delete next.gpuVendor
    delete next.hardwareConcurrency
    delete next.deviceMemory
    delete next.platformVersion
    settings.cloakbrowser = Object.keys(next).length > 0 ? next : undefined
  } else if (providerId === 'aliasmode' && settings.aliasmode) {
    const next = { ...settings.aliasmode }
    delete next.nativeFingerprint
    delete next.gpuMode
    delete next.gpuAnchor
    delete next.gpuVendor
    delete next.gpuRenderer
    delete next.deviceMemory
    delete next.webglVendor
    delete next.webglRenderer
    settings.aliasmode = Object.keys(next).length > 0 ? next : null
  } else if (providerId === 'camoufox' && settings.camoufox) {
    const next = { ...settings.camoufox }
    delete next.webglVendor
    delete next.webglRenderer
    settings.camoufox = Object.keys(next).length > 0 ? next : null
  } else if (providerId === 'bitbrowser') {
    const next = { ...(settings.bitbrowser ?? {}), randomFingerprint: true }
    delete next.userAgent
    delete next.webglManufacturer
    delete next.webglRender
    delete next.computerName
    delete next.macAddr
    delete next.hostIP
    settings.bitbrowser = next
  }
}

function batchExtensionIds(
  context: ProfileBatchContext,
  fields: ProfileBatchFields,
  source: RaccoonWindow | null | undefined,
  aliasEngine: string | null | undefined,
): string[] | undefined {
  if (!profileSupportsChromiumExtensions(context.connection.providerId, aliasEngine)) {
    return undefined
  }
  const fromSource = source ? readProfileExtensionIds(source) : []
  const autoExtIds = (context.extensions ?? [])
    .filter(
      (ext) =>
        ext.auto_add === true ||
        (!!fields.groupId && !!ext.folder_ids?.includes(fields.groupId)),
    )
    .map((ext) => ext.id)
  return [...new Set([...fromSource, ...autoExtIds])]
}

function buildShardConfigForPreset(opts: {
  fingerprint: FingerprintEntry | undefined
  fallbackPayload: Record<string, unknown> | null | undefined
  source: RaccoonWindow | null | undefined
  context: ProfileBatchContext
  fields: ProfileBatchFields
  color: string | null
  tagIds: string[]
  enriched?: EnrichPicks
}): NonNullable<WindowSettings['shardbrowser']> {
  const {
    fingerprint,
    fallbackPayload,
    source,
    context,
    fields,
    color,
    tagIds,
    enriched,
  } = opts
  const payload = fingerprint?.payload ?? fallbackPayload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('请选择可用的浏览器指纹模板')
  }
  const basePayload = fingerprint
    ? { ...structuredClone(payload), _meta: { gpu_preset_id: fingerprint.id } }
    : structuredClone(payload)
  const form = fromStored(basePayload)
  form.id = ''
  form.rev = 0
  form.name = ''
  form.notes = fields.note
  form.color = color ?? form.color ?? ''
  form.proxy_id = null
  form.gpu_preset_id = fingerprint?.id ?? form.gpu_preset_id
  form.real_gpu = false
  form.timezone = fields.timezone || 'auto'
  form.language = fields.locale || 'auto'
  if (enriched) {
    if (enriched.hardware_concurrency !== undefined) {
      form.hardware_concurrency = enriched.hardware_concurrency
    }
    if (enriched.device_memory !== undefined) {
      form.device_memory = enriched.device_memory
    }
    if (fingerprint) {
      form.platform_version = pickedPlatformVersion(
        enriched.platform_version,
        fingerprint.payload,
      )
    }
  }
  if (!source) {
    form.webrtc = context.defaults.webrtc
    form.do_not_track = context.defaults.doNotTrack
    form.maximized = context.defaults.maximized
  } else {
    const sourceForm = source.settings.shardbrowser
      ? fromStored(source.settings.shardbrowser)
      : null
    if (sourceForm) {
      form.webrtc = sourceForm.webrtc
      form.do_not_track = sourceForm.do_not_track
      form.maximized = sourceForm.maximized
      form.extensions = [...sourceForm.extensions]
    }
  }
  const autoExtIds = (context.extensions ?? [])
    .filter(
      (ext) =>
        ext.auto_add === true ||
        (!!fields.groupId && !!ext.folder_ids?.includes(fields.groupId)),
    )
    .map((ext) => ext.id)
  if (autoExtIds.length > 0) {
    form.extensions = [...new Set([...form.extensions, ...autoExtIds])]
  }
  const stored = toStored(
    form,
    fingerprint ?? {
      id: form.gpu_preset_id,
      label: '',
      platform: '',
      chrome: '',
      gpu: '',
      tag_color: '',
      builtin: false,
      payload,
    },
  ) as NonNullable<WindowSettings['shardbrowser']>
  const meta =
    stored._meta && typeof stored._meta === 'object' && !Array.isArray(stored._meta)
      ? (stored._meta as Record<string, unknown>)
      : {}
  stored._meta = { ...meta, pinned: false, raccoon_tag_ids: tagIds }
  return stored
}

export function initialBatchFields(context: ProfileBatchContext): ProfileBatchFields {
  return {
    namePrefix: '',
    templateId: '',
    fingerprintId: '__random',
    groupId: '',
    proxyIds: [],
    aliasEngine: 'chromium',
    kernelVersion: ['cloakbrowser', 'aliasmode'].includes(context.connection.providerId)
      ? '__latest'
      : context.connection.providerId === 'shardbrowser' ||
          context.connection.providerId === 'camoufox'
        ? (context.kernels[0] ?? '')
        : '',
    note: '',
    geoip: context.connection.capabilities.geoip && context.probe.capabilities.geoip,
    timezone: context.defaults.timezone === 'auto' ? '' : context.defaults.timezone,
    locale: context.defaults.language === 'auto' ? '' : context.defaults.language,
    viewport: 'default',
    startUrl: '',
  }
}

function parseSharedBatchBase(
  context: ProfileBatchContext,
  fields: ProfileBatchFields,
  defaults: Partial<WindowSettings> = {},
) {
  const connection = context.connection
  const source = fields.templateId
    ? context.profiles.find((profile) => profile.id === fields.templateId)
    : null
  if (fields.templateId && !source) throw new Error('所选配置模板已不存在，请重新读取')
  if (source && source.connectionId !== connection.id)
    throw new Error('配置模板不属于当前 Workspace')

  const settings = WindowSettingsSchema.parse({
    ...{
      platform: '其他',
      note: '',
      geoip: false,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: null,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
    },
    ...structuredClone(source?.settings ?? {}),
    ...structuredClone(defaults),
    note: fields.note,
    geoip:
      connection.capabilities.geoip && context.probe.capabilities.geoip && fields.geoip,
    timezone: fields.timezone.trim(),
    locale: fields.locale.trim(),
    viewport: fields.viewport,
    startUrl: fields.startUrl.trim(),
    fingerprintSeed: null,
    aliasEngine: connection.providerId === 'aliasmode' ? fields.aliasEngine : null,
  })
  if (settings.timezone) {
    if (settings.timezone.length > 128) throw new Error('时区最多 128 个字符')
    try {
      new Intl.DateTimeFormat('en', { timeZone: settings.timezone })
    } catch {
      throw new Error('请输入有效的 IANA 时区，例如 Europe/London')
    }
  }
  if (settings.locale) {
    if (settings.locale.length > 64) throw new Error('语言最多 64 个字符')
    const tags = settings.locale
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    if (
      tags.length === 0 ||
      tags.length > 8 ||
      tags.some((tag) => !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag))
    ) {
      throw new Error('请输入有效语言标签，多语言用逗号分隔，例如 en-US, el-GR')
    }
  }
  if (settings.startUrl) {
    const url = new URL(settings.startUrl)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new Error('起始地址需要是无账号密码的 HTTP(S) 地址')
  }
  if (fields.groupId && !context.folders.some((folder) => folder.id === fields.groupId))
    throw new Error('所选 Folder 已不存在')

  const color = source ? readProfileColor(source) : null
  const tagIds = source ? (readProfileTagIds(source) ?? []) : []

  if (connection.providerId === 'shardbrowser') {
    if (!context.kernels.includes(fields.kernelVersion))
      throw new Error('请选择已安装的完整内核版本')
    settings.camoufox = null
    settings.aliasmode = null
  } else if (connection.providerId === 'cloakbrowser') {
    settings.shardbrowser = null
    settings.bitbrowser = null
    settings.camoufox = null
    settings.aliasmode = null
    if (
      fields.kernelVersion !== '__latest' &&
      !/^\d+(?:\.\d+){3,4}$/.test(fields.kernelVersion)
    )
      throw new Error('请选择完整的 CloakBrowser 内核版本')
  } else if (connection.providerId === 'camoufox') {
    settings.shardbrowser = null
    settings.cloakbrowser = null
    settings.bitbrowser = null
    settings.aliasmode = null
    if (!context.kernels.includes(fields.kernelVersion))
      throw new Error('请选择已安装的完整内核版本')
  } else {
    settings.shardbrowser = null
    settings.cloakbrowser = null
    settings.camoufox = null
    if (connection.providerId === 'adspower') {
      settings.bitbrowser = null
      settings.aliasmode = null
    }
    if (connection.providerId === 'bitbrowser') {
      settings.aliasmode = null
    }
    if (connection.providerId === 'aliasmode') {
      settings.bitbrowser = null
      if (source && source.settings.aliasEngine !== fields.aliasEngine) {
        settings.aliasmode = null
      }
      if (fields.aliasEngine === 'firefox') {
        settings.extraLaunchArgs = ''
      }
      if (
        fields.kernelVersion !== '__latest' &&
        !validBatchKernel('aliasmode', fields.aliasEngine, fields.kernelVersion)
      )
        throw new Error('请选择与 AliasMode 引擎对应的完整内核版本')
    }
  }

  if (connection.providerId !== 'shardbrowser' && fields.fingerprintId !== '__source') {
    sanitizeProviderSettingsForRandom(connection.providerId, settings)
  }

  const kernelVersion =
    connection.providerId === 'adspower' ||
    !context.probe.capabilities.kernelSelection ||
    fields.kernelVersion === '__latest'
      ? null
      : fields.kernelVersion.trim() || null

  const proxyCapabilities = {
    manualProxy:
      connection.capabilities.manualProxy && context.probe.capabilities.manualProxy,
    proxyPlugin:
      connection.capabilities.proxyPlugin && context.probe.capabilities.proxyPlugin,
  }

  return {
    connection,
    source,
    baseSettings: settings,
    color,
    tagIds,
    kernelVersion,
    proxyCapabilities,
  }
}

export function buildBatchTemplate(
  context: ProfileBatchContext,
  fields: ProfileBatchFields,
  defaults: Partial<WindowSettings> = {},
): ProfileBatchTemplate {
  const {
    connection,
    source,
    baseSettings,
    color,
    tagIds,
    kernelVersion,
    proxyCapabilities,
  } = parseSharedBatchBase(context, fields, defaults)

  const settings = structuredClone(baseSettings)
  if (connection.providerId === 'shardbrowser') {
    const fingerprint = isRandomBatchFingerprint(fields.fingerprintId)
      ? selectBatchFingerprints(context.fingerprints, 1, {
          os: resolveRandomFingerprintOs(fields.fingerprintId),
          compatById: context.gpuCompatById,
          existingPresetIds: existingShardPresetIdsFromProfiles(context.profiles),
        })[0]
      : fields.fingerprintId === '__source' || !fields.fingerprintId
        ? undefined
        : context.fingerprints.find((entry) => entry.id === fields.fingerprintId)
    settings.shardbrowser = buildShardConfigForPreset({
      fingerprint,
      fallbackPayload: source?.settings.shardbrowser ?? null,
      source,
      context,
      fields,
      color,
      tagIds,
    })
  }

  const firstChoice = effectiveProxyChoices(fields)[0] ?? ''
  const extensionIds = batchExtensionIds(context, fields, source, settings.aliasEngine)
  return {
    color,
    pinned: false,
    tagIds,
    ...(extensionIds !== undefined ? { extensionIds } : {}),
    settings: WindowSettingsSchema.parse(settings),
    groupId: fields.groupId || null,
    ...batchProxySnapshot(firstChoice, source, context.proxies, proxyCapabilities),
    kernelVersion,
  }
}

export async function buildBatchItemTemplates(
  context: ProfileBatchContext,
  fields: ProfileBatchFields,
  count: number,
  defaults: Partial<WindowSettings> = {},
  opts: {
    enrichShardFingerprint?: (presetId: string) => Promise<EnrichPicks>
    randomUint32?: () => number
  } = {},
): Promise<{ template: ProfileBatchTemplate; itemTemplates: ProfileBatchTemplate[] }> {
  const {
    connection,
    source,
    baseSettings,
    color,
    tagIds,
    kernelVersion,
    proxyCapabilities,
  } = parseSharedBatchBase(context, fields, defaults)

  const proxySnapshots = planBatchProxySnapshots(
    effectiveProxyChoices(fields),
    count,
    source,
    context.proxies,
    proxyCapabilities,
  )

  let shardPresets: (FingerprintEntry | undefined)[] = []
  if (connection.providerId === 'shardbrowser') {
    if (isRandomBatchFingerprint(fields.fingerprintId)) {
      const picked = selectBatchFingerprints(context.fingerprints, count, {
        os: resolveRandomFingerprintOs(fields.fingerprintId),
        compatById: context.gpuCompatById,
        existingPresetIds: existingShardPresetIdsFromProfiles(context.profiles),
        randomUint32: opts.randomUint32,
      })
      if (picked.length < count) {
        throw new Error('浏览器指纹库为空，请先导入可用指纹')
      }
      shardPresets = picked
    } else if (fields.fingerprintId === '__source' || !fields.fingerprintId) {
      shardPresets = Array.from({ length: count }, () => undefined)
    } else {
      const fixed = context.fingerprints.find(
        (entry) => entry.id === fields.fingerprintId,
      )
      if (!fixed) throw new Error('请选择可用的浏览器指纹模板')
      shardPresets = Array.from({ length: count }, () => fixed)
    }
  }

  const usedHardware = new Set<string>()
  const itemTemplates: ProfileBatchTemplate[] = []

  for (let index = 0; index < count; index++) {
    const itemSettings = structuredClone(baseSettings)
    if (connection.providerId === 'shardbrowser') {
      const preset = shardPresets[index]
      let enriched: EnrichPicks | undefined
      if (preset && opts.enrichShardFingerprint) {
        const templated = fromStored({
          ...structuredClone(preset.payload),
          _meta: { gpu_preset_id: preset.id },
        })
        enriched = await pickUniqueEnrichedHardware(
          preset.id,
          usedHardware,
          opts.enrichShardFingerprint,
          {
            hardware_concurrency: templated.hardware_concurrency,
            device_memory: templated.device_memory,
            platform_version: templated.platform_version,
          },
        )
      }
      itemSettings.shardbrowser = buildShardConfigForPreset({
        fingerprint: preset,
        fallbackPayload: source?.settings.shardbrowser ?? null,
        source,
        context,
        fields,
        color,
        tagIds,
        enriched,
      })
    }

    const extensionIds = batchExtensionIds(
      context,
      fields,
      source,
      itemSettings.aliasEngine,
    )
    itemTemplates.push({
      color,
      pinned: false,
      tagIds: [...tagIds],
      ...(extensionIds !== undefined ? { extensionIds: [...extensionIds] } : {}),
      settings: WindowSettingsSchema.parse(itemSettings),
      groupId: fields.groupId || null,
      ...proxySnapshots[index]!,
      kernelVersion,
    })
  }

  return {
    template: structuredClone(itemTemplates[0]!),
    itemTemplates,
  }
}
