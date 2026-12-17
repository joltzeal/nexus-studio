import { WindowSettingsSchema, type BrowserWindow } from '@nexus/contracts/browser'
import { create } from 'zustand'
import { defaultForm } from '../entities/profile/model/form'
import type { ProfileForm } from '../entities/profile/model/types'
import { useProfileUi } from '../entities/profile'
import { useExtensions } from '../entities/extension'
import { clean, nextTagColor, settleNativeTagWrites, useTags } from '../entities/tag'
import { proxyBulkParse, proxySave, useProxy } from '../entities/proxy'
import {
  closeProfileForm,
  folderExtensionIds,
  nextProfileName,
  openPreparedProfileForm,
  problemsOf,
  useProfileForm,
  type CloakProfileFields,
  type ProfileFormTab,
} from '../features/profile-form/model/useProfileForm'
import {
  allocateUniqueSeeds,
  parseBatchCount,
  planBatchNames,
  sanitizeCloakFieldsForBatch,
} from '../features/profile-form/model/batch-create'
import {
  ensureKernelsForForm,
  ensureProxiesForForm,
  existingWorkspaceSeeds,
  runNativeProfileBatch,
} from './native-form-batch'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeError } from './api'
import { loadNativeProfileDefaults } from './settings-api'
import { cancelNativeProfileFormOpen } from './profile-form-adapter'
import { cancelBitProfileFormOpen } from './bit-form-adapter'
import { cancelOtherProfileFormOpen } from './other-provider-form-adapter'
import { cancelAliasModeProfileFormOpen } from './aliasmode-form-adapter'
import { cancelCamoufoxProfileFormOpen } from './camoufox-form-adapter'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'
import { profileProxyBinding, profileProxyChoice } from './profile-proxy'
import {
  normalizeProfileColor,
  readProfileColor,
  readProfileExtensionIds,
  readProfilePinned,
  readProfileTagIds,
} from './profile-metadata'

export const useCloakForm = create<{
  connectionId: string | null
  operationId: string
  loading: boolean
  error: string | null
}>(() => ({ connectionId: null, operationId: '', loading: false, error: null }))

let opening = 0

export function cancelCloakProfileFormOpen() {
  opening++
}

const blankCloak = (defaults?: {
  timezone?: string
  language?: string
} | null): CloakProfileFields => ({
  platform: '其他',
  kernel: '__latest',
  geoip: true,
  timezone:
    defaults?.timezone && defaults.timezone !== 'auto' ? defaults.timezone : '',
  locale:
    defaults?.language && defaults.language !== 'auto' ? defaults.language : '',
  viewport: 'default',
  seed: '',
  platformIdentity: '',
  gpuVendor: '',
  hardwareConcurrency: '',
  deviceMemory: '',
  screenWidth: '',
  screenHeight: '',
  platformVersion: '',
  storageQuota: '',
  taskbarHeight: '',
  webrtcIp: '',
  noiseOff: false,
  allowThirdPartyCookies: false,
  sapiVoicesOff: false,
  maxTouchPoints: '',
  searchEngine: '',
  transparentProxy: false,
  transparentProxyDns: '',
  portableCookies: false,
  nativeFingerprint: false,
  humanize: false,
  humanPreset: 'default',
  licenseRoute: 'auto',
  colorScheme: '',
  extensionPaths: [],
  extraLaunchArgs: '',
  startUrl: '',
})

function cloakOf(profile: BrowserWindow): CloakProfileFields {
  const config = profile.settings.cloakbrowser ?? {}
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const number = (value: unknown) => (typeof value === 'number' ? String(value) : '')
  return {
    platform: profile.settings.platform,
    // Editing never rebinds it; a missing label must not block other fields.
    kernel: profile.kernelVersion ?? t('raccoon.formCommon.unassignedEngine'),
    geoip: profile.settings.geoip,
    timezone: profile.settings.timezone,
    locale: profile.settings.locale,
    viewport: profile.settings.viewport,
    seed: profile.settings.fingerprintSeed?.toString() ?? '',
    platformIdentity: text(config.platform) as CloakProfileFields['platformIdentity'],
    gpuVendor: text(config.gpuVendor) as CloakProfileFields['gpuVendor'],
    hardwareConcurrency: number(config.hardwareConcurrency),
    deviceMemory: number(config.deviceMemory),
    screenWidth: number(config.screenWidth),
    screenHeight: number(config.screenHeight),
    platformVersion: text(config.platformVersion),
    storageQuota: number(config.storageQuota),
    taskbarHeight: number(config.taskbarHeight),
    webrtcIp: text(config.webrtcIp),
    noiseOff: config.noise === false,
    allowThirdPartyCookies: config.allowThirdPartyCookies === true,
    sapiVoicesOff: config.sapiVoices === false,
    maxTouchPoints: number(config.maxTouchPoints),
    searchEngine: text(config.searchEngine),
    transparentProxy: config.transparentProxy === true,
    transparentProxyDns: text(config.transparentProxyDns),
    portableCookies: config.portableCookies === true,
    nativeFingerprint: config.nativeFingerprint === true,
    humanize: config.humanize === true,
    humanPreset: config.humanPreset === 'careful' ? 'careful' : 'default',
    licenseRoute:
      config.licenseRoute === 'direct' || config.licenseRoute === 'proxy'
        ? config.licenseRoute
        : 'auto',
    colorScheme:
      config.colorScheme === 'light' ||
      config.colorScheme === 'dark' ||
      config.colorScheme === 'no-preference'
        ? config.colorScheme
        : '',
    extensionPaths: Array.isArray(config.extensionPaths)
      ? config.extensionPaths.filter((p): p is string => typeof p === 'string')
      : [],
    extraLaunchArgs: profile.settings.extraLaunchArgs ?? '',
    startUrl: profile.settings.startUrl,
  }
}

function fingerprintConfigOf(fields: CloakProfileFields) {
  const out: Record<string, string | number | boolean | string[]> = {}
  const text = (key: string, value: string) => {
    const trimmed = value.trim()
    if (trimmed) out[key] = trimmed
  }
  const number = (key: string, value: string) => {
    if (value.trim()) out[key] = Number(value)
  }
  if (fields.humanize) {
    out.humanize = true
    if (fields.humanPreset === 'careful') out.humanPreset = 'careful'
  }
  if (fields.licenseRoute !== 'auto') out.licenseRoute = fields.licenseRoute
  if (fields.colorScheme) out.colorScheme = fields.colorScheme
  const extensionPaths = fields.extensionPaths.map((p) => p.trim()).filter(Boolean)
  if (extensionPaths.length > 0) out.extensionPaths = extensionPaths

  if (fields.nativeFingerprint) {
    out.nativeFingerprint = true
    return Object.keys(out).length > 0 ? out : null
  }

  text('platform', fields.platformIdentity)
  text('gpuVendor', fields.gpuVendor)
  number('hardwareConcurrency', fields.hardwareConcurrency)
  number('deviceMemory', fields.deviceMemory)
  number('screenWidth', fields.screenWidth)
  number('screenHeight', fields.screenHeight)
  text('platformVersion', fields.platformVersion)
  number('storageQuota', fields.storageQuota)
  number('taskbarHeight', fields.taskbarHeight)
  text('webrtcIp', fields.webrtcIp)
  if (fields.noiseOff) out.noise = false
  if (fields.allowThirdPartyCookies) out.allowThirdPartyCookies = true
  if (fields.sapiVoicesOff) out.sapiVoices = false
  number('maxTouchPoints', fields.maxTouchPoints)
  text('searchEngine', fields.searchEngine)
  if (fields.transparentProxy) out.transparentProxy = true
  text('transparentProxyDns', fields.transparentProxyDns)
  if (fields.portableCookies) out.portableCookies = true
  return Object.keys(out).length > 0 ? out : null
}

function formOf(profile: BrowserWindow | null, proxyId: string | null): ProfileForm {
  const form = defaultForm()
  return {
    ...form,
    id: profile?.id ?? '',
    name: profile?.name ?? nextProfileName(),
    notes: profile?.settings.note ?? '',
    proxy_id: profile ? profileProxyChoice(profile) : proxyId,
  }
}

export async function openCloakProfileForm(
  opts:
    | { mode: 'edit'; id: string; tab?: ProfileFormTab }
    | { mode: 'create'; batch?: boolean; proxyId?: string | null; tab?: ProfileFormTab },
) {
  cancelNativeProfileFormOpen()
  cancelBitProfileFormOpen()
  cancelOtherProfileFormOpen()
  cancelAliasModeProfileFormOpen()
  cancelCamoufoxProfileFormOpen()
  const request = ++opening
  const connectionId = workspace.state.connectionId
  const connection = workspace.state.connections.find((row) => row.id === connectionId)
  const openShell = () => {
    if (opts.mode === 'edit')
      openPreparedProfileForm({
        mode: 'edit',
        id: opts.id,
        tab: opts.tab,
        provider: 'cloakbrowser',
      })
    else
      openPreparedProfileForm({
        mode: 'create',
        batch: opts.batch,
        proxyId: opts.proxyId,
        tab: opts.tab,
        provider: 'cloakbrowser',
      })
  }
  if (!connection || connection.providerId !== 'cloakbrowser') {
    openShell()
    const selectError = t('raccoon.formCommon.selectWorkspaceProvider', {
      provider: 'CloakBrowser',
    })
    useCloakForm.setState({
      connectionId,
      operationId: '',
      loading: false,
      error: selectError,
    })
    useProfileForm.setState({
      status: 'error',
      error: selectError,
    })
    return
  }
  const profile =
    (opts.mode === 'edit'
      ? workspace.state.profiles.find((row) => row.id === opts.id)
      : null) ?? null
  if (opts.mode === 'edit' && !profile) {
    openShell()
    const missing = t('raccoon.commandPolicy.profileMissing')
    useCloakForm.setState({
      connectionId,
      operationId: '',
      loading: false,
      error: missing,
    })
    useProfileForm.setState({ status: 'error', error: missing })
    return
  }
  openShell()
  const operationId = crypto.randomUUID()
  useCloakForm.setState({ connectionId, operationId, loading: true, error: null })
  useProfileForm.setState({ cloakLoading: true })
  try {
    const [, , , , defaults] = await Promise.all([
      opts.mode === 'create' ? ensureKernelsForForm('cloakbrowser') : undefined,
      ensureProxiesForForm(),
      useTags.getState().reload(),
      useExtensions
        .getState()
        .init()
        .catch(() => {}),
      opts.mode === 'create'
        ? loadNativeProfileDefaults().catch(() => null)
        : Promise.resolve(null),
    ])
    if (
      request !== opening ||
      workspace.state.connectionId !== connectionId ||
      !useProfileForm.getState().open
    )
      return
    const currentProfile =
      opts.mode === 'edit'
        ? (workspace.state.profiles.find((row) => row.id === opts.id) ?? null)
        : null
    if (opts.mode === 'edit' && !currentProfile)
      throw new Error(t('raccoon.commandPolicy.profileMissing'))
    const listFolder = useProfileUi.getState().folder
    const knownTags = new Set(useTags.getState().tags.map((tag) => tag.id))
    const profileTags = currentProfile
      ? (readProfileTagIds(currentProfile, useTags.getState().byProfile) ?? [])
      : []
    const initialFolder = currentProfile?.groupId
      ? (workspace.state.folders.find((row) => row.id === currentProfile.groupId)
          ?.name ?? '')
      : opts.mode === 'create' && listFolder !== 'all'
        ? listFolder
        : ''
    const initialExtensions = currentProfile
      ? readProfileExtensionIds(currentProfile)
      : folderExtensionIds(initialFolder, true)
    const draft = {
      form: {
        ...formOf(currentProfile, opts.mode === 'create' ? (opts.proxyId ?? null) : null),
        color: readProfileColor(currentProfile) ?? '',
        extensions: initialExtensions,
      },
      folder: initialFolder,
      tagIds: profileTags.filter((id) => knownTags.has(id)),
      newTags: [],
      newProxyLine: '',
      cookies: null,
      cloak: currentProfile ? cloakOf(currentProfile) : blankCloak(defaults),
      bit: null,
    }
    useProfileForm.setState({
      draft,
      saved: structuredClone(draft),
      status: 'idle',
      error: null,
      cloakLoading: false,
    })
    useCloakForm.setState({ loading: false, error: null })
  } catch (cause) {
    if (request !== opening) return
    const error = nativeError(cause).message
    useProfileForm.setState({ status: 'error', error, cloakLoading: false })
    useCloakForm.setState({ loading: false, error })
  }
}

export function cloakFormProblem(): string | null {
  const context = useCloakForm.getState()
  const state = useProfileForm.getState()
  if (context.loading || state.cloakLoading)
    return state.mode === 'create'
      ? t('raccoon.formCommon.loadingCloakCreate')
      : t('raccoon.formCommon.loadingProxies')
  if (context.connectionId !== workspace.state.connectionId)
    return t('raccoon.formCommon.workspaceSwitched')
  if (context.error) return context.error
  if (!state.draft) return t('raccoon.formCommon.preparingForm')
  const problems = problemsOf(state.draft, { batch: state.batch })
  if (problems.name) return problems.name
  if (problems.notes) return problems.notes
  const first = problems.cloak && Object.values(problems.cloak)[0]
  if (first) return first
  if (workspace.state.pendingCreateId === context.operationId)
    return t('raccoon.formCommon.pendingCreateReconcile')
  if (state.mode === 'create') {
    const blocked = workspace.createBlockReason()
    if (blocked) return blocked
  }
  return null
}

export async function saveCloakProfileForm(): Promise<boolean> {
  const state = useProfileForm.getState()
  const context = useCloakForm.getState()
  const draft = state.draft
  const problem = cloakFormProblem()
  if (!draft?.cloak || problem) return false
  const session = state.session
  const current = () => useProfileForm.getState().session === session
  const profile = state.id
    ? workspace.state.profiles.find((row) => row.id === state.id)
    : null
  if (state.mode === 'edit' && !profile) {
    useProfileForm.setState({
      status: 'error',
      error: t('raccoon.commandPolicy.profileMissing'),
    })
    return false
  }
  if (state.mode === 'create') {
    const blocked = workspace.createBlockReason()
    if (blocked) {
      useProfileForm.setState({ status: 'error', error: blocked })
      return false
    }
  } else if (profile?.state !== 'stopped') {
    useProfileForm.setState({
      status: 'error',
      error: t('raccoon.formCommon.stopProfileFirst'),
    })
    return false
  }
  useProfileForm.setState({
    status: 'saving',
    error: null,
    errorDetail: null,
    tried: true,
  })
  try {
    let proxyId = draft.form.proxy_id
    if (draft.newProxyLine.trim()) {
      const [parsed] = await proxyBulkParse(draft.newProxyLine.trim(), 'socks5')
      if (!parsed) throw new Error(t('raccoon.formCommon.invalidProxyFormat'))
      proxyId = (await proxySave(parsed)).id
      await useProxy.getState().reload()
      if (current())
        useProfileForm.setState({
          draft: {
            ...draft,
            newProxyLine: '',
            form: { ...draft.form, proxy_id: proxyId },
          },
        })
    }
    let folder = workspace.state.folders.find((row) => row.name === draft.folder)
    if (draft.folder && !folder) folder = await workspace.saveFolder(draft.folder)
    if (workspace.state.connectionId !== context.connectionId)
      throw new Error(t('raccoon.formCommon.workspaceSwitched'))
    await settleNativeTagWrites()
    const registry = await nativeTagApi.list(context.connectionId!)
    const knownIds = new Set(registry.tags.map((tag) => tag.id))
    if (draft.tagIds.some((id) => !knownIds.has(id)))
      throw new Error(t('raccoon.formCommon.selectedTagDeleted'))
    const tagIds = [...draft.tagIds]
    for (const value of draft.newTags) {
      const name = clean(value)
      const existing = registry.tags.find(
        (tag) => tag.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      )
      const tag =
        existing ??
        (await nativeTagApi.save(
          { id: crypto.randomUUID(), name, color: nextTagColor(registry.tags) },
          undefined,
          context.connectionId!,
        ))
      if (!existing) registry.tags.push(tag)
      tagIds.push(tag.id)
    }
    const uniqueTagIds = [...new Set(tagIds)]
    if (draft.newTags.length > 0 && current()) {
      useProfileForm.setState((cur) => ({
        draft: cur.draft ? { ...cur.draft, tagIds: uniqueTagIds, newTags: [] } : null,
      }))
    }
    const normalizedColor = normalizeProfileColor(draft.form.color)
    const pinned = profile ? readProfilePinned(profile) : false
    const extensionIds = [...new Set(draft.form.extensions)]
    if (state.mode === 'create' && state.batch) {
      const count = parseBatchCount(state.batchCount)
      if (count === null) {
        if (current()) useProfileForm.setState({ status: 'idle', tried: true, tab: 'basics' })
        return false
      }
      const batchCloak = sanitizeCloakFieldsForBatch(draft.cloak)
      const seeds = allocateUniqueSeeds('cloakbrowser', count, existingWorkspaceSeeds())
      const names = planBatchNames(
        count,
        state.batchPrefix,
        workspace.state.profiles.map((row) => row.name),
      )
      const cloakConfig = fingerprintConfigOf(batchCloak)
      const proxyBinding = profileProxyBinding(proxyId, null)
      let pinnedKernel: string | null =
        batchCloak.kernel === '__latest' ? null : batchCloak.kernel
      return runNativeProfileBatch({
        session,
        connectionId: context.connectionId!,
        count,
        names,
        onOperationId: (operationId) => useCloakForm.setState({ operationId }),
        createOne: async ({ index, name, operationId }) => {
          const itemSettings = WindowSettingsSchema.parse({
            platform: batchCloak.platform,
            note: draft.form.notes,
            geoip: batchCloak.geoip,
            timezone: batchCloak.timezone.trim(),
            locale: batchCloak.locale.trim(),
            viewport: batchCloak.viewport,
            fingerprintSeed: seeds[index]!,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: batchCloak.startUrl.trim(),
            extraLaunchArgs: batchCloak.extraLaunchArgs.trim(),
            shardbrowser: null,
            cloakbrowser: cloakConfig,
          })
          return workspace.create({
            operationId,
            connectionId: context.connectionId!,
            kernelVersion: pinnedKernel,
            name,
            color: normalizedColor,
            pinned: false,
            tagIds: uniqueTagIds,
            extensionIds,
            settings: itemSettings,
            groupId: folder?.id ?? null,
            ...proxyBinding,
          })
        },
        afterCreate: async (created) => {
          if (pinnedKernel === null && created.kernelVersion) {
            pinnedKernel = created.kernelVersion
          }
        },
      })
    }
    const seed = draft.cloak.seed.trim() === '' ? null : Number(draft.cloak.seed)
    const settings = WindowSettingsSchema.parse({
      platform: draft.cloak.platform,
      note: draft.form.notes,
      geoip: draft.cloak.nativeFingerprint ? false : draft.cloak.geoip,
      timezone: draft.cloak.timezone.trim(),
      locale: draft.cloak.locale.trim(),
      viewport: draft.cloak.nativeFingerprint ? 'default' : draft.cloak.viewport,
      fingerprintSeed:
        state.mode === 'edit' ? (profile?.settings.fingerprintSeed ?? null) : seed,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: draft.cloak.startUrl.trim(),
      extraLaunchArgs: draft.cloak.extraLaunchArgs.trim(),
      shardbrowser: null,
      cloakbrowser: fingerprintConfigOf(draft.cloak),
    })
    const input = {
      name: draft.form.name.trim(),
      color: normalizedColor,
      pinned,
      tagIds: uniqueTagIds,
      extensionIds,
      settings,
      groupId: folder?.id ?? null,
      ...profileProxyBinding(proxyId, profile),
    }
    let savedId = profile?.id
    if (state.mode === 'edit' && profile) {
      await workspace.update({ id: profile.id, ...input })
    } else {
      const created = await workspace.create({
        operationId: context.operationId,
        connectionId: context.connectionId!,
        kernelVersion: draft.cloak.kernel === '__latest' ? null : draft.cloak.kernel,
        ...input,
      })
      savedId = created.id
      // A later Cookie failure keeps an edit form for the saved identity.
      if (current())
        useProfileForm.setState({
          mode: 'edit',
          id: savedId,
          draft: { ...draft, form: { ...draft.form, id: savedId } },
        })
    }
    await useTags.getState().reload()
    toast.saved(
      t(state.mode === 'edit' ? 'profileForm.saved' : 'profileForm.created', {
        name: draft.form.name.trim(),
      }),
    )
    if (current()) closeProfileForm()
    return true
  } catch (cause) {
    if (current())
      useProfileForm.setState({ status: 'error', error: nativeError(cause).message })
    if (workspace.state.pendingCreateId !== context.operationId) {
      useCloakForm.setState({ operationId: crypto.randomUUID() })
    }
    return false
  }
}
