import {
  WindowSettingsSchema,
  type BrowserWindow,
  type CamoufoxFingerprint,
} from '@nexus/contracts/browser'
import { create } from 'zustand'
import { defaultForm } from '../entities/profile/model/form'
import type { ProfileForm } from '../entities/profile/model/types'
import { useProfileUi } from '../entities/profile'
import { clean, nextTagColor, settleNativeTagWrites, useTags } from '../entities/tag'
import { proxyBulkParse, proxySave, useProxy } from '../entities/proxy'
import {
  closeProfileForm,
  nextProfileName,
  openPreparedProfileForm,
  problemsOf,
  useProfileForm,
  type CamoufoxProfileFields,
  type ProfileFormTab,
} from '../features/profile-form/model/useProfileForm'
import {
  allocateUniqueSeeds,
  parseBatchCount,
  planBatchNames,
  sanitizeCamoufoxFieldsForBatch,
} from '../features/profile-form/model/batch-create'
import {
  ensureKernelsForForm,
  ensureProxiesForForm,
  existingWorkspaceSeeds,
  runNativeProfileBatch,
} from './native-form-batch'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeApi, nativeError } from './api'
import { loadNativeProfileDefaults } from './settings-api'
import { cancelNativeProfileFormOpen } from './profile-form-adapter'
import { cancelCloakProfileFormOpen } from './cloak-form-adapter'
import { cancelBitProfileFormOpen } from './bit-form-adapter'
import { cancelOtherProfileFormOpen } from './other-provider-form-adapter'
import { cancelAliasModeProfileFormOpen } from './aliasmode-form-adapter'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'
import { profileProxyBinding, profileProxyChoice } from './profile-proxy'
import {
  normalizeProfileColor,
  readProfileColor,
  readProfilePinned,
  readProfileTagIds,
} from './profile-metadata'

export const useCamoufoxForm = create<{
  connectionId: string | null
  operationId: string
  loading: boolean
  kernelPreparing: boolean
  error: string | null
}>(() => ({
  connectionId: null,
  operationId: '',
  loading: false,
  kernelPreparing: false,
  error: null,
}))

let opening = 0

export function cancelCamoufoxProfileFormOpen() {
  opening++
}

const blankCamoufox = (
  defaults?: {
    timezone?: string
    language?: string
    webrtc?: string
    doNotTrack?: boolean
  } | null,
  installedKernel?: string,
): CamoufoxProfileFields => ({
  kernel: installedKernel || '__latest',
  operatingSystem: 'host',
  viewport: 'default',
  cpuCores: '',
  seed: '',
  startUrl: '',
  geoip: true,
  timezone:
    defaults?.timezone && defaults.timezone !== 'auto' ? defaults.timezone : '',
  locale:
    defaults?.language && defaults.language !== 'auto' ? defaults.language : '',
  webglVendor: '',
  webglRenderer: '',
  screenWidth: '',
  screenHeight: '',
  devicePixelRatio: '',
  webrtc: defaults?.webrtc === 'disabled' ? 'block' : 'auto',
  canvasNoise: 'auto',
  fontSpacingSeed: true,
  doNotTrack: defaults?.doNotTrack === true,
  globalPrivacyControl: false,
  latitude: '',
  longitude: '',
  accuracy: '',
  ublockOrigin: true,
})

function camoufoxOf(profile: BrowserWindow): CamoufoxProfileFields {
  const cfg = profile.settings.camoufox ?? {}
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const number = (value: unknown) => (typeof value === 'number' ? String(value) : '')
  return {
    kernel: profile.kernelVersion ?? t('raccoon.formCommon.unassignedEngine'),
    operatingSystem: profile.settings.operatingSystem,
    viewport: profile.settings.viewport,
    cpuCores:
      profile.settings.cpuCores !== null ? String(profile.settings.cpuCores) : '',
    seed: profile.settings.fingerprintSeed?.toString() ?? '',
    startUrl: profile.settings.startUrl,
    geoip: profile.settings.geoip,
    timezone: profile.settings.timezone,
    locale: profile.settings.locale,
    webglVendor: text(cfg.webglVendor),
    webglRenderer: text(cfg.webglRenderer),
    screenWidth: number(cfg.screenWidth),
    screenHeight: number(cfg.screenHeight),
    devicePixelRatio:
      cfg.devicePixelRatio === '1' ||
      cfg.devicePixelRatio === '1.5' ||
      cfg.devicePixelRatio === '2'
        ? cfg.devicePixelRatio
        : '',
    webrtc: cfg.webrtc === 'block' ? 'block' : 'auto',
    canvasNoise:
      cfg.canvasNoise === 'on' || cfg.canvasNoise === 'off'
        ? cfg.canvasNoise
        : 'auto',
    fontSpacingSeed: cfg.fontSpacingSeed !== false,
    doNotTrack: cfg.doNotTrack === true,
    globalPrivacyControl: cfg.globalPrivacyControl === true,
    latitude: text(cfg.latitude),
    longitude: text(cfg.longitude),
    accuracy: number(cfg.accuracy),
    ublockOrigin: cfg.ublockOrigin !== false,
  }
}

function camoufoxConfigOf(
  fields: CamoufoxProfileFields,
): CamoufoxFingerprint | null {
  const out: CamoufoxFingerprint = {}
  if (fields.webglVendor.trim() && fields.webglRenderer.trim()) {
    out.webglVendor = fields.webglVendor.trim()
    out.webglRenderer = fields.webglRenderer.trim()
  }
  if (fields.screenWidth.trim() && fields.screenHeight.trim()) {
    out.screenWidth = Number(fields.screenWidth)
    out.screenHeight = Number(fields.screenHeight)
  }
  if (fields.devicePixelRatio) out.devicePixelRatio = fields.devicePixelRatio
  if (fields.webrtc !== 'auto') out.webrtc = fields.webrtc
  if (fields.canvasNoise !== 'auto') out.canvasNoise = fields.canvasNoise
  if (!fields.fontSpacingSeed) out.fontSpacingSeed = false
  if (fields.doNotTrack) out.doNotTrack = true
  if (fields.globalPrivacyControl) out.globalPrivacyControl = true
  if (fields.latitude.trim() && fields.longitude.trim()) {
    out.latitude = fields.latitude.trim()
    out.longitude = fields.longitude.trim()
    if (fields.accuracy.trim()) out.accuracy = Number(fields.accuracy)
  }
  if (!fields.ublockOrigin) out.ublockOrigin = false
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

export async function openCamoufoxProfileForm(
  opts:
    | { mode: 'edit'; id: string; tab?: ProfileFormTab }
    | { mode: 'create'; batch?: boolean; proxyId?: string | null; tab?: ProfileFormTab },
) {
  cancelNativeProfileFormOpen()
  cancelCloakProfileFormOpen()
  cancelBitProfileFormOpen()
  cancelOtherProfileFormOpen()
  cancelAliasModeProfileFormOpen()
  const request = ++opening
  const connectionId = workspace.state.connectionId
  const connection = workspace.state.connections.find((row) => row.id === connectionId)
  const openShell = () => {
    if (opts.mode === 'edit')
      openPreparedProfileForm({
        mode: 'edit',
        id: opts.id,
        tab: opts.tab,
        provider: 'camoufox',
      })
    else
      openPreparedProfileForm({
        mode: 'create',
        batch: opts.batch,
        proxyId: opts.proxyId,
        tab: opts.tab,
        provider: 'camoufox',
      })
  }
  if (!connection || connection.providerId !== 'camoufox') {
    openShell()
    const selectError = t('raccoon.formCommon.selectWorkspaceProvider', {
      provider: 'Camoufox',
    })
    useCamoufoxForm.setState({
      connectionId,
      operationId: '',
      loading: false,
      kernelPreparing: false,
      error: selectError,
    })
    useProfileForm.setState({ status: 'error', error: selectError })
    return
  }
  const profile =
    (opts.mode === 'edit'
      ? workspace.state.profiles.find((row) => row.id === opts.id)
      : null) ?? null
  if (opts.mode === 'edit' && !profile) {
    openShell()
    const missing = t('raccoon.commandPolicy.profileMissing')
    useCamoufoxForm.setState({
      connectionId,
      operationId: '',
      loading: false,
      kernelPreparing: false,
      error: missing,
    })
    useProfileForm.setState({ status: 'error', error: missing })
    return
  }
  openShell()
  const operationId = crypto.randomUUID()
  useCamoufoxForm.setState({
    connectionId,
    operationId,
    loading: true,
    kernelPreparing: false,
    error: null,
  })
  try {
    const [, , , defaults] = await Promise.all([
      opts.mode === 'create' ? ensureKernelsForForm('camoufox') : undefined,
      ensureProxiesForForm(),
      useTags.getState().reload(),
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
    const newestInstalled = workspace.state.camoufoxKernels?.installed[0]?.version
    const draft = {
      form: {
        ...formOf(
          currentProfile,
          opts.mode === 'create' ? (opts.proxyId ?? null) : null,
        ),
        color: readProfileColor(currentProfile) ?? '',
      },
      folder: currentProfile?.groupId
        ? (workspace.state.folders.find((row) => row.id === currentProfile.groupId)
            ?.name ?? '')
        : opts.mode === 'create' && listFolder !== 'all'
          ? listFolder
          : '',
      tagIds: profileTags.filter((id) => knownTags.has(id)),
      newTags: [],
      newProxyLine: '',
      cookies: null,
      cloak: null,
      bit: null,
      camoufox: currentProfile
        ? camoufoxOf(currentProfile)
        : blankCamoufox(defaults, newestInstalled),
    }
    useProfileForm.setState({
      draft,
      saved: structuredClone(draft),
      status: 'idle',
      error: null,
    })
    useCamoufoxForm.setState({ loading: false, error: null })
  } catch (cause) {
    if (request !== opening) return
    const error = nativeError(cause).message
    useProfileForm.setState({ status: 'error', error })
    useCamoufoxForm.setState({ loading: false, error })
  }
}

export function camoufoxFormProblem(): string | null {
  const context = useCamoufoxForm.getState()
  const state = useProfileForm.getState()
  if (context.kernelPreparing) return t('raccoon.camoufoxForm.preparingEngine')
  if (context.loading)
    return state.mode === 'create'
      ? t('raccoon.camoufoxForm.loadingCreate')
      : t('raccoon.formCommon.loadingProxies')
  if (context.connectionId !== workspace.state.connectionId)
    return t('raccoon.formCommon.workspaceSwitched')
  if (context.error) return context.error
  if (!state.draft) return t('raccoon.formCommon.preparingForm')
  const problems = problemsOf(state.draft, { batch: state.batch })
  if (problems.name) return problems.name
  if (problems.notes) return problems.notes
  const first = problems.camoufox && Object.values(problems.camoufox)[0]
  if (first) return first
  if (workspace.state.pendingCreateId === context.operationId)
    return t('raccoon.formCommon.pendingCreateReconcile')
  if (state.mode === 'create') {
    const blocked = workspace.createBlockReason()
    if (blocked) return blocked
  }
  return null
}

export async function saveCamoufoxProfileForm(): Promise<boolean> {
  const state = useProfileForm.getState()
  const context = useCamoufoxForm.getState()
  const draft = state.draft
  const problem = camoufoxFormProblem()
  if (!draft?.camoufox || problem) return false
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

    let resolvedKernelVersion: string | null = null
    if (state.mode === 'create') {
      if (draft.camoufox.kernel === '__latest') {
        const existingInstalled =
          workspace.state.camoufoxKernels?.installed[0]?.version
        if (existingInstalled) {
          resolvedKernelVersion = existingInstalled
        } else {
          useCamoufoxForm.setState({ kernelPreparing: true })
          try {
            const ensured = await nativeApi.call('camoufox_kernel_ensure', {
              version: null,
            })
            if (typeof ensured !== 'string')
              throw new Error(t('raccoon.camoufoxForm.ensureFailed'))
            resolvedKernelVersion = ensured
            await workspace.loadKernels('camoufox')
          } finally {
            useCamoufoxForm.setState({ kernelPreparing: false })
          }
        }
      } else {
        resolvedKernelVersion = draft.camoufox.kernel
      }
      if (workspace.state.connectionId !== context.connectionId)
        throw new Error(t('raccoon.formCommon.workspaceSwitched'))
    }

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
    if (state.mode === 'create' && state.batch) {
      const count = parseBatchCount(state.batchCount)
      if (count === null) {
        if (current()) useProfileForm.setState({ status: 'idle', tried: true, tab: 'basics' })
        return false
      }
      const batchCamoufox = sanitizeCamoufoxFieldsForBatch(draft.camoufox)
      const seeds = allocateUniqueSeeds('camoufox', count, existingWorkspaceSeeds())
      const names = planBatchNames(
        count,
        state.batchPrefix,
        workspace.state.profiles.map((row) => row.name),
      )
      const camoufoxPayload = camoufoxConfigOf(batchCamoufox)
      const cpuCores =
        batchCamoufox.cpuCores.trim() === '' ? null : Number(batchCamoufox.cpuCores)
      const proxyBinding = profileProxyBinding(proxyId, null)
      return runNativeProfileBatch({
        session,
        connectionId: context.connectionId!,
        count,
        names,
        onOperationId: (operationId) => useCamoufoxForm.setState({ operationId }),
        createOne: async ({ index, name, operationId }) => {
          const itemSettings = WindowSettingsSchema.parse({
            platform: '其他',
            note: draft.form.notes,
            geoip: batchCamoufox.geoip,
            timezone: batchCamoufox.timezone.trim(),
            locale: batchCamoufox.locale.trim(),
            viewport: batchCamoufox.viewport,
            fingerprintSeed: seeds[index]!,
            aliasEngine: null,
            operatingSystem: batchCamoufox.operatingSystem,
            cpuCores,
            startUrl: batchCamoufox.startUrl.trim(),
            shardbrowser: null,
            camoufox: camoufoxPayload,
          })
          return workspace.create({
            operationId,
            connectionId: context.connectionId!,
            kernelVersion: resolvedKernelVersion,
            name,
            color: normalizedColor,
            pinned: false,
            tagIds: uniqueTagIds,
            settings: itemSettings,
            groupId: folder?.id ?? null,
            ...proxyBinding,
          })
        },
      })
    }
    const seed = draft.camoufox.seed.trim() === '' ? null : Number(draft.camoufox.seed)
    const cpuCores =
      draft.camoufox.cpuCores.trim() === '' ? null : Number(draft.camoufox.cpuCores)
    const camoufoxPayload =
      state.mode === 'edit'
        ? (() => {
            const nextCfg = camoufoxConfigOf(draft.camoufox) ?? {}
            const prevGpuVendor = profile?.settings.camoufox?.webglVendor
            const prevGpuRenderer = profile?.settings.camoufox?.webglRenderer
            if (prevGpuVendor && prevGpuRenderer) {
              nextCfg.webglVendor = prevGpuVendor
              nextCfg.webglRenderer = prevGpuRenderer
            } else {
              delete nextCfg.webglVendor
              delete nextCfg.webglRenderer
            }
            return Object.keys(nextCfg).length > 0 ? nextCfg : null
          })()
        : camoufoxConfigOf(draft.camoufox)

    const settings = WindowSettingsSchema.parse({
      platform: '其他',
      note: draft.form.notes,
      geoip: draft.camoufox.geoip,
      timezone: draft.camoufox.timezone.trim(),
      locale: draft.camoufox.locale.trim(),
      viewport: draft.camoufox.viewport,
      fingerprintSeed:
        state.mode === 'edit' ? (profile?.settings.fingerprintSeed ?? null) : seed,
      aliasEngine: null,
      operatingSystem:
        state.mode === 'edit'
          ? (profile?.settings.operatingSystem ?? 'host')
          : draft.camoufox.operatingSystem,
      cpuCores:
        state.mode === 'edit' ? (profile?.settings.cpuCores ?? null) : cpuCores,
      startUrl: draft.camoufox.startUrl.trim(),
      shardbrowser: null,
      camoufox: camoufoxPayload,
    })

    const input = {
      name: draft.form.name.trim(),
      color: normalizedColor,
      pinned,
      tagIds: uniqueTagIds,
      settings,
      groupId: folder?.id ?? null,
      ...profileProxyBinding(proxyId, profile),
    }

    if (state.mode === 'create') {
      const created = await workspace.create({
        ...input,
        operationId: context.operationId,
        connectionId: context.connectionId!,
        kernelVersion: resolvedKernelVersion,
      })
      await useTags.getState().reload()
      toast.saved(t('profileForm.created', { name: created.name }))
      if (current()) closeProfileForm()
      useProfileUi.getState().openPeek(created.id)
      return true
    }

    await workspace.update({ ...input, id: profile!.id })
    await useTags.getState().reload()
    toast.saved(t('profileForm.saved', { name: input.name }))
    if (current()) closeProfileForm()
    return true
  } catch (cause) {
    const error = nativeError(cause).message
    if (current()) useProfileForm.setState({ status: 'error', error })
    toast.fail({
      title:
        state.mode === 'create'
          ? t('useProfile.createFailed')
          : t('useProfile.saveFailed', { name: draft.form.name.trim() }),
      detail: cause,
      subject: draft.form.name.trim(),
    })
    return false
  }
}
