import {
  ALIASMODE_GPU_ANCHORS,
  WindowSettingsSchema,
  type AliasModeFingerprint,
  type AliasModeGpuAnchor,
  type BrowserWindow,
} from '@nexus/contracts/browser'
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
  type AliasProfileFields,
  type ProfileFormTab,
} from '../features/profile-form/model/useProfileForm'
import {
  allocateUniqueSeeds,
  parseBatchCount,
  planBatchNames,
  sanitizeAliasFieldsForBatch,
} from '../features/profile-form/model/batch-create'
import {
  ensureKernelsForForm,
  ensureProxiesForForm,
  existingWorkspaceSeeds,
  runNativeProfileBatch,
} from './native-form-batch'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeApi, nativeError, type AliasFontPackStatus } from './api'
import { loadNativeProfileDefaults } from './settings-api'
import { cancelNativeProfileFormOpen } from './profile-form-adapter'
import { cancelCloakProfileFormOpen } from './cloak-form-adapter'
import { cancelBitProfileFormOpen } from './bit-form-adapter'
import { cancelOtherProfileFormOpen } from './other-provider-form-adapter'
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

export const useAliasModeForm = create<{
  connectionId: string | null
  operationId: string
  loading: boolean
  kernelPreparing: boolean
  error: string | null
  fontPackStatus: AliasFontPackStatus | null
}>(() => ({
  connectionId: null,
  operationId: '',
  loading: false,
  kernelPreparing: false,
  error: null,
  fontPackStatus: null,
}))

let opening = 0

export function cancelAliasModeProfileFormOpen() {
  opening++
}

export function blankAliasFields(
  defaults?: {
    timezone?: string
    language?: string
    webrtc?: string
    doNotTrack?: boolean
  } | null,
  installedChromium?: string,
): AliasProfileFields {
  return {
    aliasEngine: 'chromium',
    kernel: installedChromium || '__latest',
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
    screenWidth: '',
    screenHeight: '',
    latitude: '',
    longitude: '',
    accuracy: '',
    windowLabel: '',
    nativeFingerprint: false,
    gpuMode: 'auto',
    gpuAnchor: '',
    gpuVendor: '',
    gpuRenderer: '',
    deviceMemory: '',
    noise: true,
    webrtcIp: '',
    webrtcUdp: '',
    closedLoopbackPorts: '',
    extensionPaths: [],
    extraLaunchArgs: '',
    webglVendor: '',
    webglRenderer: '',
    devicePixelRatio: '',
    webrtc: defaults?.webrtc === 'disabled' ? 'block' : 'auto',
    doNotTrack: defaults?.doNotTrack === true,
    blockMedia: false,
  }
}

export function aliasFieldsOf(profile: BrowserWindow): AliasProfileFields {
  const cfg = profile.settings.aliasmode ?? {}
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const number = (value: unknown) => (typeof value === 'number' ? String(value) : '')
  const anchor = ALIASMODE_GPU_ANCHORS.includes(cfg.gpuAnchor as AliasModeGpuAnchor)
    ? (cfg.gpuAnchor as AliasModeGpuAnchor)
    : ''
  return {
    aliasEngine: profile.settings.aliasEngine === 'firefox' ? 'firefox' : 'chromium',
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
    screenWidth: number(cfg.screenWidth),
    screenHeight: number(cfg.screenHeight),
    latitude: text(cfg.latitude),
    longitude: text(cfg.longitude),
    accuracy: number(cfg.accuracy),
    windowLabel: text(cfg.windowLabel),
    nativeFingerprint: cfg.nativeFingerprint === true,
    gpuMode:
      cfg.gpuMode === 'host' || cfg.gpuMode === 'anchor' ? cfg.gpuMode : 'auto',
    gpuAnchor: anchor,
    gpuVendor: text(cfg.gpuVendor),
    gpuRenderer: text(cfg.gpuRenderer),
    deviceMemory: number(cfg.deviceMemory),
    noise: cfg.noise !== false,
    webrtcIp: text(cfg.webrtcIp),
    webrtcUdp:
      cfg.webrtcUdp === 'direct' || cfg.webrtcUdp === 'block' ? cfg.webrtcUdp : '',
    closedLoopbackPorts: text(cfg.closedLoopbackPorts),
    extensionPaths: Array.isArray(cfg.extensionPaths) ? [...cfg.extensionPaths] : [],
    extraLaunchArgs:
      profile.settings.aliasEngine === 'firefox'
        ? ''
        : (profile.settings.extraLaunchArgs ?? ''),
    webglVendor: text(cfg.webglVendor),
    webglRenderer: text(cfg.webglRenderer),
    devicePixelRatio:
      cfg.devicePixelRatio === '1' ||
      cfg.devicePixelRatio === '1.5' ||
      cfg.devicePixelRatio === '2'
        ? cfg.devicePixelRatio
        : '',
    webrtc: cfg.webrtc === 'block' ? 'block' : 'auto',
    doNotTrack: cfg.doNotTrack === true,
    blockMedia: cfg.blockMedia === true,
  }
}

export function aliasConfigOf(
  fields: AliasProfileFields,
): AliasModeFingerprint | null {
  const out: AliasModeFingerprint = {}
  if (fields.screenWidth.trim() && fields.screenHeight.trim()) {
    out.screenWidth = Number(fields.screenWidth)
    out.screenHeight = Number(fields.screenHeight)
  }
  if (fields.latitude.trim() && fields.longitude.trim()) {
    out.latitude = fields.latitude.trim()
    out.longitude = fields.longitude.trim()
    if (fields.accuracy.trim()) out.accuracy = Number(fields.accuracy)
  }
  if (fields.windowLabel.trim()) out.windowLabel = fields.windowLabel.trim()

  if (fields.aliasEngine === 'chromium') {
    if (fields.nativeFingerprint) {
      out.nativeFingerprint = true
    } else {
      if (fields.gpuMode !== 'auto') out.gpuMode = fields.gpuMode
      if (fields.gpuMode === 'anchor' && fields.gpuAnchor) {
        out.gpuAnchor = fields.gpuAnchor
      }
      if (fields.gpuVendor.trim()) out.gpuVendor = fields.gpuVendor.trim()
      if (fields.gpuRenderer.trim()) out.gpuRenderer = fields.gpuRenderer.trim()
      if (fields.deviceMemory.trim()) out.deviceMemory = Number(fields.deviceMemory)
    }
    if (!fields.noise) out.noise = false
    if (fields.webrtcIp.trim()) out.webrtcIp = fields.webrtcIp.trim()
    if (fields.webrtcUdp) out.webrtcUdp = fields.webrtcUdp
    if (fields.closedLoopbackPorts.trim()) {
      out.closedLoopbackPorts = fields.closedLoopbackPorts.trim()
    }
    if (fields.extensionPaths.length > 0) {
      out.extensionPaths = [...fields.extensionPaths]
    }
  } else {
    if (fields.webglVendor.trim() && fields.webglRenderer.trim()) {
      out.webglVendor = fields.webglVendor.trim()
      out.webglRenderer = fields.webglRenderer.trim()
    }
    if (fields.devicePixelRatio) out.devicePixelRatio = fields.devicePixelRatio
    if (fields.webrtc !== 'auto') out.webrtc = fields.webrtc
    if (fields.doNotTrack) out.doNotTrack = true
    if (fields.blockMedia) out.blockMedia = true
  }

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

export async function openAliasModeProfileForm(
  opts:
    | { mode: 'edit'; id: string; tab?: ProfileFormTab }
    | { mode: 'create'; batch?: boolean; proxyId?: string | null; tab?: ProfileFormTab },
) {
  cancelNativeProfileFormOpen()
  cancelCloakProfileFormOpen()
  cancelBitProfileFormOpen()
  cancelOtherProfileFormOpen()
  cancelCamoufoxProfileFormOpen()
  const request = ++opening
  const connectionId = workspace.state.connectionId
  const connection = workspace.state.connections.find((row) => row.id === connectionId)
  const openShell = (tabOverride?: ProfileFormTab) => {
    const resolvedTab = tabOverride ?? opts.tab
    if (opts.mode === 'edit') {
      openPreparedProfileForm({
        mode: 'edit',
        id: opts.id,
        tab: resolvedTab,
        provider: 'aliasmode',
      })
    } else {
      openPreparedProfileForm({
        mode: 'create',
        batch: opts.batch,
        proxyId: opts.proxyId,
        tab: resolvedTab,
        provider: 'aliasmode',
      })
    }
  }
  if (!connection || connection.providerId !== 'aliasmode') {
    openShell()
    const selectError = t('raccoon.formCommon.selectWorkspaceProvider', {
      provider: 'AliasMode',
    })
    useAliasModeForm.setState({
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
    useAliasModeForm.setState({
      connectionId,
      operationId: '',
      loading: false,
      kernelPreparing: false,
      error: missing,
    })
    useProfileForm.setState({ status: 'error', error: missing })
    return
  }
  openShell(
    profile?.settings.aliasEngine === 'firefox' && opts.tab === 'extensions'
      ? 'basics'
      : opts.tab,
  )
  const operationId = crypto.randomUUID()
  useAliasModeForm.setState({
    connectionId,
    operationId,
    loading: true,
    kernelPreparing: false,
    error: null,
  })
  try {
    const [, , , , defaults, fontPackStatus] = await Promise.all([
      opts.mode === 'create' ? ensureKernelsForForm('aliasmode') : undefined,
      ensureProxiesForForm(),
      useTags.getState().reload(),
      useExtensions
        .getState()
        .init()
        .catch(() => {}),
      opts.mode === 'create'
        ? loadNativeProfileDefaults().catch(() => null)
        : Promise.resolve(null),
      nativeApi
        .call('aliasmode_font_pack_status')
        .then((val) => val as AliasFontPackStatus)
        .catch(() => null),
    ])
    if (
      request !== opening ||
      workspace.state.connectionId !== connectionId ||
      !useProfileForm.getState().open
    ) {
      return
    }
    const currentProfile =
      opts.mode === 'edit'
        ? (workspace.state.profiles.find((row) => row.id === opts.id) ?? null)
        : null
    if (opts.mode === 'edit' && !currentProfile) {
      throw new Error(t('raccoon.commandPolicy.profileMissing'))
    }
    const listFolder = useProfileUi.getState().folder
    const knownTags = new Set(useTags.getState().tags.map((tag) => tag.id))
    const profileTags = currentProfile
      ? (readProfileTagIds(currentProfile, useTags.getState().byProfile) ?? [])
      : []
    const newestChromium =
      workspace.state.aliasChromiumKernels?.installed[0]?.version
    const initialFolder = currentProfile?.groupId
      ? (workspace.state.folders.find((row) => row.id === currentProfile.groupId)
          ?.name ?? '')
      : opts.mode === 'create' && listFolder !== 'all'
        ? listFolder
        : ''
    const aliasFields = currentProfile
      ? aliasFieldsOf(currentProfile)
      : blankAliasFields(defaults, newestChromium)
    const initialExtensions =
      aliasFields.aliasEngine === 'firefox'
        ? []
        : currentProfile
          ? readProfileExtensionIds(currentProfile)
          : folderExtensionIds(initialFolder, true)
    const draft = {
      form: {
        ...formOf(
          currentProfile,
          opts.mode === 'create' ? (opts.proxyId ?? null) : null,
        ),
        color: readProfileColor(currentProfile) ?? '',
        extensions: initialExtensions,
      },
      folder: initialFolder,
      tagIds: profileTags.filter((id) => knownTags.has(id)),
      newTags: [],
      newProxyLine: '',
      cookies: null,
      cloak: null,
      bit: null,
      alias: aliasFields,
    }
    useProfileForm.setState({
      draft,
      saved: structuredClone(draft),
      status: 'idle',
      error: null,
    })
    useAliasModeForm.setState({
      loading: false,
      error: null,
      fontPackStatus,
    })
  } catch (cause) {
    if (request !== opening) return
    const error = nativeError(cause).message
    useProfileForm.setState({ status: 'error', error })
    useAliasModeForm.setState({ loading: false, error })
  }
}

export function aliasModeFormProblem(): string | null {
  const context = useAliasModeForm.getState()
  const state = useProfileForm.getState()
  if (context.kernelPreparing) return t('raccoon.aliasForm.preparingEngine')
  if (context.loading) {
    return state.mode === 'create'
      ? t('raccoon.formCommon.loadingAliasMode')
      : t('raccoon.formCommon.loadingProxies')
  }
  if (context.connectionId !== workspace.state.connectionId) {
    return t('raccoon.formCommon.workspaceSwitched')
  }
  if (context.error) return context.error
  if (!state.draft) return t('raccoon.formCommon.preparingForm')
  const problems = problemsOf(state.draft, { batch: state.batch })
  if (problems.name) return problems.name
  if (problems.notes) return problems.notes
  const first = problems.alias && Object.values(problems.alias)[0]
  if (first) return first
  if (workspace.state.pendingCreateId === context.operationId) {
    return t('raccoon.formCommon.pendingCreateReconcile')
  }
  if (state.mode === 'create') {
    const blocked = workspace.createBlockReason()
    if (blocked) return blocked
  }
  return null
}

export async function saveAliasModeProfileForm(): Promise<boolean> {
  const state = useProfileForm.getState()
  const context = useAliasModeForm.getState()
  const draft = state.draft
  const problem = aliasModeFormProblem()
  if (!draft?.alias || problem) return false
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
      if (current()) {
        useProfileForm.setState({
          draft: {
            ...draft,
            newProxyLine: '',
            form: { ...draft.form, proxy_id: proxyId },
          },
        })
      }
    }
    let folder = workspace.state.folders.find((row) => row.name === draft.folder)
    if (draft.folder && !folder) folder = await workspace.saveFolder(draft.folder)
    if (workspace.state.connectionId !== context.connectionId) {
      throw new Error(t('raccoon.formCommon.workspaceSwitched'))
    }

    const engine =
      state.mode === 'edit'
        ? profile?.settings.aliasEngine === 'firefox'
          ? 'firefox'
          : 'chromium'
        : draft.alias.aliasEngine

    let resolvedKernelVersion: string | null = null
    if (state.mode === 'create') {
      if (draft.alias.kernel === '__latest') {
        const existingInstalled =
          engine === 'firefox'
            ? workspace.state.aliasFirefoxKernels?.installed[0]?.version
            : workspace.state.aliasChromiumKernels?.installed[0]?.version
        if (existingInstalled) {
          resolvedKernelVersion = existingInstalled
        } else {
          useAliasModeForm.setState({ kernelPreparing: true })
          try {
            const ensured = await nativeApi.call('aliasmode_kernel_ensure', {
              engine,
              version: null,
            })
            if (typeof ensured !== 'string') {
              throw new Error(t('raccoon.aliasForm.ensureFailed'))
            }
            resolvedKernelVersion = ensured
            await workspace.loadKernels('aliasmode')
          } finally {
            useAliasModeForm.setState({ kernelPreparing: false })
          }
        }
      } else {
        resolvedKernelVersion = draft.alias.kernel
      }
      if (workspace.state.connectionId !== context.connectionId) {
        throw new Error(t('raccoon.formCommon.workspaceSwitched'))
      }
    }

    await settleNativeTagWrites()
    const registry = await nativeTagApi.list(context.connectionId!)
    const knownIds = new Set(registry.tags.map((tag) => tag.id))
    if (draft.tagIds.some((id) => !knownIds.has(id))) {
      throw new Error(t('raccoon.formCommon.selectedTagDeleted'))
    }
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
    const extensionIds =
      engine === 'chromium' ? [...new Set(draft.form.extensions)] : undefined
    if (state.mode === 'create' && state.batch) {
      const count = parseBatchCount(state.batchCount)
      if (count === null) {
        if (current()) useProfileForm.setState({ status: 'idle', tried: true, tab: 'basics' })
        return false
      }
      const batchAlias = sanitizeAliasFieldsForBatch({ ...draft.alias, aliasEngine: engine })
      const seeds = allocateUniqueSeeds('aliasmode', count, existingWorkspaceSeeds())
      const names = planBatchNames(
        count,
        state.batchPrefix,
        workspace.state.profiles.map((row) => row.name),
      )
      const aliasPayload = aliasConfigOf(batchAlias)
      const cpuCores =
        batchAlias.cpuCores.trim() === '' ? null : Number(batchAlias.cpuCores)
      const proxyBinding = profileProxyBinding(proxyId, null)
      return runNativeProfileBatch({
        session,
        connectionId: context.connectionId!,
        count,
        names,
        onOperationId: (operationId) => useAliasModeForm.setState({ operationId }),
        createOne: async ({ index, name, operationId }) => {
          const itemSettings = WindowSettingsSchema.parse({
            platform: '其他',
            note: draft.form.notes,
            geoip: batchAlias.geoip,
            timezone: batchAlias.timezone.trim(),
            locale: batchAlias.locale.trim(),
            viewport: batchAlias.viewport,
            fingerprintSeed: seeds[index]!,
            aliasEngine: engine,
            operatingSystem: batchAlias.operatingSystem,
            cpuCores,
            startUrl: batchAlias.startUrl.trim(),
            extraLaunchArgs:
              engine === 'chromium' ? batchAlias.extraLaunchArgs.trim() : '',
            shardbrowser: null,
            aliasmode: aliasPayload,
          })
          return workspace.create({
            operationId,
            connectionId: context.connectionId!,
            kernelVersion: resolvedKernelVersion,
            name,
            color: normalizedColor,
            pinned: false,
            tagIds: uniqueTagIds,
            ...(extensionIds !== undefined ? { extensionIds } : {}),
            settings: itemSettings,
            groupId: folder?.id ?? null,
            ...proxyBinding,
          })
        },
      })
    }
    const seed = draft.alias.seed.trim() === '' ? null : Number(draft.alias.seed)
    const cpuCores =
      draft.alias.cpuCores.trim() === '' ? null : Number(draft.alias.cpuCores)

    const aliasPayload: AliasModeFingerprint | null =
      state.mode === 'edit'
        ? (() => {
            const nextCfg = aliasConfigOf({ ...draft.alias, aliasEngine: engine }) ?? {}
            const prev = profile?.settings.aliasmode
            if (engine === 'chromium') {
              if (prev?.nativeFingerprint) nextCfg.nativeFingerprint = true
              else delete nextCfg.nativeFingerprint
              if (prev?.gpuMode) nextCfg.gpuMode = prev.gpuMode
              else delete nextCfg.gpuMode
              if (prev?.gpuAnchor) nextCfg.gpuAnchor = prev.gpuAnchor
              else delete nextCfg.gpuAnchor
            } else {
              if (prev?.webglVendor && prev?.webglRenderer) {
                nextCfg.webglVendor = prev.webglVendor
                nextCfg.webglRenderer = prev.webglRenderer
              } else {
                delete nextCfg.webglVendor
                delete nextCfg.webglRenderer
              }
            }
            return Object.keys(nextCfg).length > 0 ? nextCfg : null
          })()
        : aliasConfigOf({ ...draft.alias, aliasEngine: engine })

    const settings = WindowSettingsSchema.parse({
      platform: profile?.settings.platform ?? '其他',
      note: draft.form.notes,
      geoip: draft.alias.geoip,
      timezone: draft.alias.timezone.trim(),
      locale: draft.alias.locale.trim(),
      viewport: draft.alias.viewport,
      fingerprintSeed:
        state.mode === 'edit' ? (profile?.settings.fingerprintSeed ?? null) : seed,
      aliasEngine: engine,
      operatingSystem:
        state.mode === 'edit'
          ? (profile?.settings.operatingSystem ?? 'host')
          : draft.alias.operatingSystem,
      cpuCores:
        state.mode === 'edit' ? (profile?.settings.cpuCores ?? null) : cpuCores,
      startUrl: draft.alias.startUrl.trim(),
      extraLaunchArgs:
        engine === 'chromium' ? draft.alias.extraLaunchArgs.trim() : '',
      shardbrowser: null,
      aliasmode: aliasPayload,
    })

    const input = {
      name: draft.form.name.trim(),
      color: normalizedColor,
      pinned,
      tagIds: uniqueTagIds,
      ...(extensionIds !== undefined ? { extensionIds } : {}),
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
    if (workspace.state.pendingCreateId !== context.operationId) {
      useAliasModeForm.setState({ operationId: crypto.randomUUID() })
    }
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
