import { WindowSettingsSchema } from '@nexus/contracts/browser'
import type { ProfileForm, ProfileMeta } from '../entities/profile/model/types'
import { fromStored } from '../entities/profile/model/form'
import { pickedPlatformVersion } from '../entities/profile/lib/phone'
import { useProfile } from '../entities/profile/lib/useProfile'
import { useProfileUi } from '../entities/profile/lib/useProfileUi'
import { t } from '../shared/i18n'
import { clip } from '../shared/lib/clipboard'
import { confirmModal } from '../shared/lib/confirm'
import { toast } from '../shared/model/toast'
import { nativeProfileSetPin } from './profile-cookies-api'
import { nativeApi } from './api'
import { nativeFingerprintApi, shardConnectionId } from './fingerprint-api'
import { useTags } from '../entities/tag'
import { loadNativeProfileForm, saveNativeFormFields } from './profile-form-adapter'
import {
  normalizeProfileColor,
  readProfileColor,
  readProfileExtensionIds,
  readProfileTagIds,
} from './profile-metadata'
import { profileSupportsChromiumExtensions } from './shardbrowser-library-api'
import { workspace } from './store'

function profile(id: string) {
  const row = workspace.state.profiles.find((item) => item.id === id)
  if (!row) throw new Error('Profile 不存在')
  return row
}

async function configFor(id: string): Promise<Record<string, unknown>> {
  const value = await nativeApi.call('shardbrowser_profile_config', {
    connectionId: shardConnectionId(),
    id,
  })
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Profile 配置格式无效')
  return value as Record<string, unknown>
}

function nextCloneName(sourceName: string): string {
  const names = new Set(workspace.state.profiles.map((row) => row.name))
  const chars = Array.from(sourceName)
  const first = t('raccoon.copyDialog.copyNamePlaceholder', {
    name: chars.slice(0, 30).join(''),
  })
  let candidate = Array.from(first).slice(0, 40).join('')
  let suffix = 1
  while (names.has(candidate)) {
    suffix += 1
    const base = t('raccoon.copyDialog.copyNamePlaceholder', {
      name: chars.slice(0, 25).join(''),
    })
    candidate = Array.from(`${base} ${suffix}`).slice(0, 40).join('')
  }
  return candidate
}

function announceCloned(createdId: string) {
  useProfile.setState((state) => ({
    arrived: { ...state.arrived, [createdId]: Date.now() },
  }))
  toast.ok(t('raccoon.profileActions.clonedToast'), {
    action: {
      label: t('toast.showInList'),
      run: () => {
        const ui = useProfileUi.getState()
        void ui.showInList(createdId).then((ok) => {
          if (ok) ui.openPeek(createdId)
        })
      },
    },
  })
}

export async function cloneNativeProfile(id: string) {
  const source = profile(id)
  if (
    source.state !== 'stopped' &&
    !(source.providerId === 'shardbrowser' && source.state === 'running')
  )
    throw new Error(t('raccoon.commandPolicy.stopProfileFirst'))
  const sourceColor = readProfileColor(source)
  const sourceTagIds = readProfileTagIds(source, useTags.getState().byProfile) ?? []
  if (source.providerId !== 'shardbrowser') {
    const name = nextCloneName(source.name)
    const sourceExtensions = profileSupportsChromiumExtensions(
      source.providerId,
      source.settings.aliasEngine,
    )
      ? readProfileExtensionIds(source)
      : undefined
    const created = await workspace.create({
      operationId: crypto.randomUUID(),
      connectionId: source.connectionId,
      name,
      color: sourceColor,
      pinned: false,
      tagIds: sourceTagIds,
      ...(sourceExtensions !== undefined ? { extensionIds: sourceExtensions } : {}),
      settings: { ...source.settings, fingerprintSeed: null, shardbrowser: null },
      kernelVersion: source.kernelVersion,
      groupId: source.groupId,
      proxyId: source.proxyId,
      proxyMode: source.proxyMode,
      proxy: source.proxy,
      proxyPlugin: source.proxyPlugin,
      proxyEndpoint: source.proxyEndpoint,
    })
    announceCloned(created.id)
    return
  }
  const config = await configFor(id)
  config._meta = {
    ...(config._meta as Record<string, unknown>),
    id: '',
    pinned: false,
    rev: 0,
  }
  const name = nextCloneName(source.name)
  config.name = name
  const form = fromStored(config)
  if (form.gpu_preset_id) {
    const picks = await nativeFingerprintApi.enrich(form.gpu_preset_id)
    const nav = config.navigator as Record<string, unknown>
    config.navigator = { ...nav, ...picks }
    if (
      config.client_hints &&
      typeof config.client_hints === 'object' &&
      picks.platform_version
    ) {
      config.client_hints = {
        ...config.client_hints,
        platform_version: picks.platform_version,
      }
    }
  }
  if (config.noise && typeof config.noise === 'object') {
    for (const block of Object.values(config.noise)) {
      if (block && typeof block === 'object' && !Array.isArray(block)) block.seed = 0
    }
  }
  const settings = WindowSettingsSchema.parse({
    ...source.settings,
    fingerprintSeed: null,
    shardbrowser: config,
  })
  const created = await workspace.create({
    operationId: crypto.randomUUID(),
    connectionId: source.connectionId,
    name,
    color: sourceColor,
    pinned: false,
    tagIds: sourceTagIds,
    settings,
    kernelVersion: source.kernelVersion,
    groupId: source.groupId,
    proxyId: source.proxyId,
    proxyMode: source.proxyMode,
    proxy: source.proxy,
    proxyPlugin: source.proxyPlugin,
    proxyEndpoint: source.proxyEndpoint,
  })
  announceCloned(created.id)
}

export async function pinNativeProfile(given: ProfileMeta) {
  await nativeProfileSetPin(given.id, !given.pinned)
  await workspace.refresh()
}

export async function exportNativeProfiles(ids: string[]) {
  const configs = await Promise.all(
    ids.map(async (id) => {
      const row = profile(id)
      const config = await configFor(id)
      return {
        ...config,
        name: row.name,
        notes: row.settings.note,
        _meta: {
          ...(config._meta as Record<string, unknown>),
          proxy_id: row.proxyId ?? null,
        },
      }
    }),
  )
  await clip.write(JSON.stringify(configs, null, 2))
  toast.ok(
    configs.length === 1
      ? t('raccoon.profileActions.copiedConfigsOne')
      : t('raccoon.profileActions.copiedConfigsMany', { n: configs.length }),
  )
}

export async function importNativeProfiles() {
  const text = await clip.read()
  if (text.length > 5 * 1024 * 1024) throw new Error('Profile JSON 超过 5 MB')
  const parsed: unknown = JSON.parse(text)
  const configs = Array.isArray(parsed) ? parsed : [parsed]
  if (configs.length === 0 || configs.length > 100)
    throw new Error('每次导入 1 至 100 个 Profile')
  const connectionId = shardConnectionId()
  await workspace.loadKernels()
  let kernelVersion = workspace.state.kernels?.installed[0]?.version
  if (!kernelVersion) {
    toast.ok(t('raccoon.profileActions.preparingEngineForImport'))
    const prepared = await nativeApi.call('shardbrowser_kernel_ensure', {
      version: null,
    })
    if (typeof prepared !== 'string') throw new Error('内核准备回执无效')
    kernelVersion = prepared
  }
  for (const value of configs) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !('navigator' in value)
    )
      throw new Error('Profile JSON 格式无效')
    const form = fromStored(value)
    const name = form.name.trim()
    if (!name || Array.from(name).length > 40)
      throw new Error('Profile 名称应为 1 至 40 个字符')
    const imported = structuredClone(value) as Record<string, unknown>
    const metadata =
      imported._meta &&
      typeof imported._meta === 'object' &&
      !Array.isArray(imported._meta)
        ? imported._meta
        : {}
    imported._meta = { ...metadata, id: '', rev: 0, pinned: false, raccoon_tag_ids: [] }
    const settings = WindowSettingsSchema.parse({
      platform: '其他',
      note: form.notes,
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: null,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      shardbrowser: imported,
    })
    if (workspace.state.connectionId !== connectionId) throw new Error('Workspace 已切换')
    const proxyId = form.proxy_id
    await workspace.create({
      operationId: crypto.randomUUID(),
      connectionId,
      name,
      color: normalizeProfileColor(form.color),
      pinned: false,
      tagIds: [],
      settings,
      kernelVersion,
      groupId: null,
      proxyId,
      proxyMode: proxyId ? 'manual' : 'direct',
      proxy: null,
      proxyPlugin: null,
      proxyEndpoint: null,
    })
  }
  toast.saved(
    configs.length === 1
      ? t('raccoon.profileActions.importedOne')
      : t('raccoon.profileActions.importedMany', { n: configs.length }),
  )
}

export async function regenerateNativeProfiles(ids: string[]) {
  if (
    !(await confirmModal({
      title: t('useProfile.regenerateConfirm'),
      message: t('raccoon.profileActions.regenerateMessage'),
      confirmLabel: t('commands.regenerate'),
    }))
  )
    return 0
  const entries = await nativeFingerprintApi.list()
  useProfile.setState({ fingerprints: entries })
  if (entries.length === 0) return 0
  let changed = 0
  for (const id of ids) {
    try {
      const target = profile(id)
      if (
        target.state !== 'stopped' &&
        !(target.providerId === 'shardbrowser' && target.state === 'running')
      )
        throw new Error(t('raccoon.commandPolicy.stopProfileFirst'))
      const form = await loadNativeProfileForm(id)
      const current = entries.find((row) => row.id === form.gpu_preset_id)
      const sameOs = entries.filter(
        (row) => row.platform === current?.platform && row.id !== current?.id,
      )
      const pool = sameOs.length ? sameOs : entries
      const selected = pool[Math.floor(Math.random() * pool.length)]
      if (!selected) continue
      const picks = await nativeFingerprintApi.enrich(selected.id)
      const templateForm = fromStored(selected.payload)
      const replacement: ProfileForm = {
        ...templateForm,
        id,
        name: form.name,
        notes: form.notes,
        proxy_id: form.proxy_id,
        color: form.color,
        gpu_preset_id: selected.id,
        hardware_concurrency:
          picks.hardware_concurrency ?? templateForm.hardware_concurrency,
        device_memory: picks.device_memory ?? templateForm.device_memory,
        platform_version: pickedPlatformVersion(
          picks.platform_version,
          selected.payload as {
            navigator?: Record<string, unknown>
            client_hints?: Record<string, unknown>
          },
        ),
      }
      await saveNativeFormFields(replacement)
      changed++
    } catch (error) {
      toast.fail({ title: t('raccoon.profileActions.regenerateFailed'), detail: error })
    }
  }
  if (changed) {
    toast.saved(
      changed === 1
        ? t('raccoon.profileActions.regeneratedOne')
        : t('raccoon.profileActions.regeneratedMany', { n: changed }),
    )
  }
  return changed
}
