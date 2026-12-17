import { nativeCookiesImport } from './profile-cookies-api'
import { profileProxyBinding, profileProxyChoice } from './profile-proxy'
import { WindowSettingsSchema, type WindowSettings } from '@nexus/contracts/browser'
import type { ProfileForm } from '../entities/profile/model/types'
import { forgetForm, rememberForm } from '../entities/profile/lib/formCache'
import { fromStored, pickedPlatformVersion, toStored } from '../entities/profile'
import { matchesOs, osIdFor } from '../shared/constants'
import { HOST_OS } from '../shared/lib/utils'
import { useGpuCompat } from '../shared/model/gpuCompat'
import { useProfile } from '../entities/profile/lib/useProfile'
import { useTags, nextTagColor, clean, settleNativeTagWrites } from '../entities/tag'
import { nativeTagApi } from './tag-api'
import { useProxy } from '../entities/proxy/lib/useProxy'
import { proxyBulkParse, proxySave } from '../entities/proxy'
import { useFingerprint } from '../entities/fingerprint/lib/useFingerprint'
import {
  closeProfileForm,
  openPreparedProfileForm,
  patchDraft,
  patchForm,
  screenForFingerprint,
  useProfileForm,
  type openProfileForm,
} from '../features/profile-form/model/useProfileForm'
import {
  DEFAULT_BATCH_CREATE,
  allocateUniqueSeeds,
  parseBatchCount,
  pickUniqueEnrichedHardware,
  planBatchNames,
  selectBatchFingerprints,
} from '../features/profile-form/model/batch-create'
import {
  ensureKernelsForForm,
  ensureProxiesForForm,
  existingShardPresetIds,
  existingWorkspaceSeeds,
  runNativeProfileBatch,
} from './native-form-batch'
import { nativeApi, nativeError } from './api'
import { nativeFingerprintApi, shardConnectionId } from './fingerprint-api'
import { workspace } from './store'
import { cancelCloakProfileFormOpen, openCloakProfileForm } from './cloak-form-adapter'
import { cancelBitProfileFormOpen, openBitProfileForm } from './bit-form-adapter'
import {
  cancelOtherProfileFormOpen,
  openOtherProviderProfileForm,
} from './other-provider-form-adapter'
import {
  cancelAliasModeProfileFormOpen,
  openAliasModeProfileForm,
} from './aliasmode-form-adapter'
import {
  cancelCamoufoxProfileFormOpen,
  openCamoufoxProfileForm,
} from './camoufox-form-adapter'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import {
  settleNativeExtraLaunchArgs,
  settleNativeStartUrl,
  useNativeForm,
} from './native-form-state'
import type { BrowserWindow } from '@nexus/contracts/browser'
import { nativeProfileProtect, nativeProfileUnlock } from './profile-lock-api'
import { nativeProfileTemplateApi } from './profile-template-api'
import {
  templateExtraLaunchArgs,
  templatePreset,
  templateSettingsFromForm,
  templateSourceOsFromUserAgent,
} from './profile-template-preset'
import { launchArgsProblem } from './launch-args'
import { useNativeSettings } from './settings-store'
import {
  normalizeProfileColor,
  readProfileColor,
  readProfilePinned,
  readProfileTagIds,
} from './profile-metadata'

export { useNativeForm } from './native-form-state'

let openingRequest = 0

export function cancelNativeProfileFormOpen() {
  openingRequest++
}

function requireShardBrowserProfile(profile: BrowserWindow) {
  if (profile.providerId !== 'shardbrowser')
    throw new Error('指纹与模板表单仅适用于 ShardBrowser Profile')
}

export async function openNativeProfileForm(opts: Parameters<typeof openProfileForm>[0]) {
  const provider = workspace.state.connections.find(
    (row) => row.id === workspace.state.connectionId,
  )?.providerId
  if (provider === 'cloakbrowser') {
    await openCloakProfileForm(
      opts.mode === 'edit'
        ? { mode: 'edit', id: opts.id, tab: opts.tab }
        : { mode: 'create', batch: opts.batch, proxyId: opts.proxyId ?? null, tab: opts.tab },
    )
    return
  }
  if (provider === 'bitbrowser') {
    await openBitProfileForm(
      opts.mode === 'edit'
        ? { mode: 'edit', id: opts.id, tab: opts.tab }
        : { mode: 'create', batch: opts.batch, proxyId: opts.proxyId ?? null, tab: opts.tab },
    )
    return
  }
  if (provider === 'adspower') {
    await openOtherProviderProfileForm(
      provider,
      opts.mode === 'edit'
        ? { mode: 'edit', id: opts.id, tab: opts.tab }
        : { mode: 'create', batch: opts.batch, proxyId: opts.proxyId ?? null, tab: opts.tab },
    )
    return
  }
  if (provider === 'aliasmode') {
    await openAliasModeProfileForm(
      opts.mode === 'edit'
        ? { mode: 'edit', id: opts.id, tab: opts.tab }
        : { mode: 'create', batch: opts.batch, proxyId: opts.proxyId ?? null, tab: opts.tab },
    )
    return
  }
  if (provider === 'camoufox') {
    await openCamoufoxProfileForm(
      opts.mode === 'edit'
        ? { mode: 'edit', id: opts.id, tab: opts.tab }
        : { mode: 'create', batch: opts.batch, proxyId: opts.proxyId ?? null, tab: opts.tab },
    )
    return
  }
  if (provider !== 'shardbrowser') {
    cancelCloakProfileFormOpen()
    cancelBitProfileFormOpen()
    cancelOtherProfileFormOpen()
    cancelAliasModeProfileFormOpen()
    cancelCamoufoxProfileFormOpen()
    toast.fail({
      title: t('raccoon.formAdapter.openFailed'),
      detail: t('raccoon.formAdapter.shardOnlyWorkspaceDetail'),
    })
    return
  }
  const editing =
    opts.mode === 'edit'
      ? workspace.state.profiles.find((row) => row.id === opts.id)
      : null
  if (opts.mode === 'edit' && !editing) {
    toast.fail({
      title: t('raccoon.formAdapter.openFailed'),
      detail: t('profileForm.gone'),
    })
    return
  }
  if (editing && editing.providerId !== 'shardbrowser') {
    toast.fail({
      title: t('raccoon.formAdapter.openFailed'),
      detail: t('raccoon.formAdapter.notShardProfileDetail'),
    })
    return
  }
  cancelCloakProfileFormOpen()
  cancelBitProfileFormOpen()
  cancelOtherProfileFormOpen()
  cancelAliasModeProfileFormOpen()
  cancelCamoufoxProfileFormOpen()
  const request = ++openingRequest
  try {
    const connectionId = shardConnectionId()
    const blocked = opts.mode === 'create' ? workspace.createBlockReason() : null
    if (blocked) throw new Error(blocked)
    useNativeForm.setState({
      connectionId,
      operationId: crypto.randomUUID(),
      startUrl: '',
      initialStartUrl: '',
      extraLaunchArgs: '',
      initialExtraLaunchArgs: '',
      templates: [],
      selectedTemplateId: '',
      kernelPreparing: false,
      loading: true,
      error: null,
    })
    useProfileForm.setState({
      session: useProfileForm.getState().session + 1,
      open: true,
      mode: opts.mode,
      batch: opts.mode === 'create' && opts.batch === true,
      batchCount: String(DEFAULT_BATCH_CREATE),
      batchPrefix: '',
      batchProgress: null,
      id: opts.mode === 'edit' ? opts.id : null,
      draft: null,
      saved: null,
      status: 'idle',
      error: null,
    })
    const templatesPromise =
      opts.mode === 'create'
        ? nativeProfileTemplateApi.list(connectionId).catch(() => [])
        : Promise.resolve([])
    const cachedFingerprints =
      useFingerprint.getState().status === 'ready' &&
      useFingerprint.getState().items.length > 0
        ? useFingerprint.getState().items
        : null
    if (cachedFingerprints && opts.mode === 'create' && !useGpuCompat.getState().loaded) {
      void useGpuCompat.getState().load()
    }
    const fingerprintsPromise = cachedFingerprints
      ? Promise.resolve(cachedFingerprints)
      : nativeFingerprintApi.list()
    if (cachedFingerprints) {
      void nativeFingerprintApi
        .list()
        .then((fresh) => {
          if (workspace.state.connectionId !== connectionId) return
          useProfile.setState({ fingerprints: fresh })
          useFingerprint.setState({ items: fresh, status: 'ready', error: null })
        })
        .catch(() => {})
    }
    const [fingerprints, templates] = await Promise.all([
      fingerprintsPromise,
      templatesPromise,
      ensureKernelsForForm('shardbrowser'),
      ensureProxiesForForm(),
      useTags.getState().reload(),
    ])
    if (
      request !== openingRequest ||
      workspace.state.connectionId !== connectionId ||
      !useProfileForm.getState().open
    )
      return
    useProfile.setState({ fingerprints })
    useFingerprint.setState({ items: fingerprints, status: 'ready', error: null })
    const profile =
      opts.mode === 'edit'
        ? workspace.state.profiles.find((row) => row.id === opts.id)
        : null
    if (opts.mode === 'edit' && !profile) throw new Error('Profile 不存在')
    useNativeForm.setState({
      kernelVersion:
        profile?.kernelVersion ?? workspace.state.kernels?.installed[0]?.version ?? '',
      startUrl: profile?.settings.startUrl ?? '',
      initialStartUrl: profile?.settings.startUrl ?? '',
      extraLaunchArgs:
        profile?.settings.extraLaunchArgs ??
        (opts.mode === 'create'
          ? (templates.find((template) => template.isDefault)?.settings.extraLaunchArgs ??
            '')
          : ''),
      initialExtraLaunchArgs:
        profile?.settings.extraLaunchArgs ??
        (opts.mode === 'create'
          ? (templates.find((template) => template.isDefault)?.settings.extraLaunchArgs ??
            '')
          : ''),
      templates,
      selectedTemplateId:
        opts.mode === 'create'
          ? (templates.find((template) => template.isDefault)?.id ?? '')
          : '',
      loading: false,
    })
    const defaultTemplate =
      opts.mode === 'create'
        ? (templates.find((template) => template.isDefault) ?? null)
        : null
    const preset =
      opts.mode === 'create'
        ? {
            ...(defaultTemplate ? templatePreset(defaultTemplate) : {}),
            ...(opts.preset ?? {}),
          }
        : undefined
    // A caller that chose a proxy (including direct) owns that field; a
    // template only supplies its proxy when the caller left the choice open.
    if (preset && opts.mode === 'create' && opts.proxyId !== undefined)
      delete preset.proxy_id
    const setup =
      opts.mode === 'create' && defaultTemplate
        ? {
            folder: defaultTemplate.folderId
              ? workspace.state.folders.find(
                  (folder) => folder.id === defaultTemplate.folderId,
                )?.name
              : undefined,
            tagIds: defaultTemplate.tagIds,
            sourceOs: defaultTemplate.sourcePresetId ? null : defaultTemplate.sourceOs,
          }
        : undefined
    openPreparedProfileForm({
      ...opts,
      provider: 'shardbrowser',
      ...(preset ? { preset } : {}),
      ...(setup ? { setup } : {}),
    })
  } catch (cause) {
    if (request !== openingRequest) return
    const error = nativeError(cause).message
    useNativeForm.setState({ loading: false, error: null })
    useProfileForm.setState({ status: 'error', error })
  }
}

export function nativeFormProblem(): string | null {
  const context = useNativeForm.getState()
  const formState = useProfileForm.getState()
  const form = formState.draft?.form
  if (context.loading) return t('raccoon.formCommon.loadingShardFingerprints')
  if (context.connectionId !== workspace.state.connectionId)
    return t('raccoon.formCommon.workspaceSwitched')
  const connection = workspace.state.connections.find(
    (row) => row.id === context.connectionId,
  )
  if (connection?.providerId !== 'shardbrowser')
    return t('raccoon.formCommon.shardWorkspaceOnly')
  if (!formState.batch && form && Array.from(form.name).length > 40)
    return t('raccoon.formCommon.nameMaxChars')
  if (form && Array.from(form.notes).length > 120)
    return t('raccoon.formCommon.notesMaxChars')
  const startUrl = context.startUrl.trim()
  if (startUrl) {
    if (startUrl.length > 4096) return t('raccoon.formCommon.startUrlMaxChars')
    try {
      const url = new URL(startUrl)
      if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        !url.hostname ||
        url.username ||
        url.password
      ) {
        return t('raccoon.formCommon.startUrlHttpNoAuth')
      }
    } catch {
      return t('raccoon.formCommon.startUrlInvalid')
    }
  }
  const allowlist =
    useNativeSettings.getState().value?.shardbrowserLaunchArgAllowlist ?? ''
  const extraLaunchArgs = launchArgsProblem(context.extraLaunchArgs, allowlist)
  if (extraLaunchArgs) return extraLaunchArgs
  if (workspace.state.pendingCreateId === context.operationId)
    return t('raccoon.formCommon.pendingCreateReconcile')
  return context.error
}

async function ensureNativeKernel(version: string): Promise<string> {
  useNativeForm.setState({ kernelPreparing: true })
  const poll = setInterval(() => {
    void workspace.loadKernels().catch(() => {})
  }, 800)
  try {
    const installed = await nativeApi.call('shardbrowser_kernel_ensure', {
      version: version.trim() || null,
    })
    if (typeof installed !== 'string') throw new Error('内核准备回执无效')
    useNativeForm.setState({ kernelVersion: installed })
    await workspace.loadKernels().catch(() => {})
    return installed
  } finally {
    clearInterval(poll)
    useNativeForm.setState({ kernelPreparing: false })
  }
}

export async function loadNativeProfileForm(id: string) {
  const profile = workspace.state.profiles.find((row) => row.id === id)
  if (!profile) throw new Error('Profile 不存在')
  requireShardBrowserProfile(profile)
  if (profile.protected) throw new Error('请先输入此 Profile 的密码')
  useNativeForm.setState({
    startUrl: profile.settings.startUrl,
    initialStartUrl: profile.settings.startUrl,
    extraLaunchArgs: profile.settings.extraLaunchArgs,
    initialExtraLaunchArgs: profile.settings.extraLaunchArgs,
    templates: [],
    selectedTemplateId: '',
  })
  const config = await nativeApi.call('shardbrowser_profile_config', {
    connectionId: shardConnectionId(),
    id,
  })
  const form = fromStored(config)
  const loaded = {
    ...form,
    id,
    name: profile.name,
    notes: profile.settings.note,
    color: readProfileColor(profile) ?? form.color ?? '',
    proxy_id: profileProxyChoice(profile),
    camera_source: (profile.settings.shardbrowserCamera ??
      'inherit') as ProfileForm['camera_source'],
  }
  rememberForm(loaded)
  return loaded
}

export async function loadNativeProfileFormUnlocked(id: string, password: string) {
  const profile = await nativeProfileUnlock(id, password)
  if (!profile || typeof profile !== 'object') throw new Error('Profile 解锁结果无效')
  const unlocked = profile as BrowserWindow
  requireShardBrowserProfile(unlocked)
  const config = await nativeApi.call('shardbrowser_profile_config', {
    connectionId: shardConnectionId(),
    id,
  })
  const form = fromStored(config)
  const loaded = {
    ...form,
    id,
    name: unlocked.name,
    notes: unlocked.settings.note,
    color: readProfileColor(unlocked) ?? form.color ?? '',
    proxy_id: profileProxyChoice(unlocked),
    camera_source: (unlocked.settings.shardbrowserCamera ??
      'inherit') as ProfileForm['camera_source'],
  }
  forgetForm(id)
  useNativeForm.setState({
    startUrl: unlocked.settings.startUrl,
    initialStartUrl: unlocked.settings.startUrl,
    extraLaunchArgs: unlocked.settings.extraLaunchArgs,
    initialExtraLaunchArgs: unlocked.settings.extraLaunchArgs,
    templates: [],
    selectedTemplateId: '',
  })
  return loaded
}

export async function saveNativeProfileForm(): Promise<boolean> {
  const formState = useProfileForm.getState()
  const context = useNativeForm.getState()
  const draft = formState.draft
  const problem = nativeFormProblem()
  if (!draft || problem) return false
  if (formState.provider !== 'shardbrowser') {
    useProfileForm.setState({
      status: 'error',
      error: 'Profile 表单仅适用于 ShardBrowser Workspace',
    })
    return false
  }
  const session = formState.session
  const current = () => useProfileForm.getState().session === session
  useProfileForm.setState({
    status: 'saving',
    error: null,
    errorDetail: null,
    tried: true,
  })
  try {
    let proxyId = draft.form.proxy_id
    if (draft.newProxyLine) {
      const [parsed] = await proxyBulkParse(draft.newProxyLine, 'socks5')
      if (!parsed) throw new Error('代理格式无效')
      const proxy = await proxySave(parsed)
      proxyId = proxy.id
      if (current())
        useProfileForm.setState({
          draft: {
            ...draft,
            newProxyLine: '',
            form: { ...draft.form, proxy_id: proxyId },
          },
        })
      await useProxy.getState().reload()
    }
    const profile = formState.id
      ? workspace.state.profiles.find((row) => row.id === formState.id)
      : null
    let folder = workspace.state.folders.find((row) => row.name === draft.folder)
    if (draft.folder && !folder) folder = await workspace.saveFolder(draft.folder)
    if (workspace.state.connectionId !== context.connectionId)
      throw new Error('Workspace 已切换，请重新打开表单')
    const entry =
      useProfile
        .getState()
        .fingerprints.find((row) => row.id === draft.form.gpu_preset_id) ?? null
    const previous = profile
      ? await nativeApi.call('shardbrowser_profile_config', {
          connectionId: context.connectionId,
          id: profile.id,
        })
      : undefined
    const binding = profileProxyBinding(proxyId, profile)
    const config: Record<string, unknown> = toStored(
      { ...draft.form, proxy_id: binding.proxyId ?? null },
      entry,
      previous,
    )
    await settleNativeTagWrites()
    const registry = await nativeTagApi.list(context.connectionId!)
    const knownIds = new Set(registry.tags.map((tag) => tag.id))
    if (draft.tagIds.some((id) => !knownIds.has(id)))
      throw new Error('所选标签已删除，请重新选择后保存')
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
      useProfileForm.setState((state) => ({
        draft: state.draft
          ? { ...state.draft, tagIds: uniqueTagIds, newTags: [] }
          : null,
      }))
    }
    const normalizedColor = normalizeProfileColor(draft.form.color)
    const pinned = profile ? readProfilePinned(profile) : false
    if (formState.mode === 'create' && formState.batch) {
      const count = parseBatchCount(formState.batchCount)
      if (count === null) {
        if (current()) useProfileForm.setState({ status: 'idle', tried: true, tab: 'basics' })
        return false
      }
      const fingerprints = useProfile.getState().fingerprints
      const currentFp = fingerprints.find((row) => row.id === draft.form.gpu_preset_id)
      const targetOs = currentFp ? osIdFor(currentFp.platform) : HOST_OS
      const chosenFingerprints = selectBatchFingerprints(fingerprints, count, {
        os: targetOs,
        compatById: useGpuCompat.getState().byId,
        existingPresetIds: existingShardPresetIds(),
      })
      if (chosenFingerprints.length < count) {
        throw new Error(t('useProfile.noFingerprints'))
      }
      const seeds = allocateUniqueSeeds(
        'shardbrowser',
        count,
        existingWorkspaceSeeds(),
      )
      const names = planBatchNames(
        count,
        formState.batchPrefix,
        workspace.state.profiles.map((row) => row.name),
      )
      const kernelVersion = await ensureNativeKernel(context.kernelVersion)
      if (workspace.state.connectionId !== context.connectionId) {
        throw new Error('Workspace 已切换，请重新打开表单')
      }
      const usedHw = new Set<string>()
      return runNativeProfileBatch({
        session,
        connectionId: context.connectionId!,
        count,
        names,
        onOperationId: (operationId) => useNativeForm.setState({ operationId }),
        createOne: async ({ index, name, operationId }) => {
          const fp = chosenFingerprints[index]!
          const templated = fromStored({
            ...structuredClone(fp.payload ?? {}),
            _meta: { gpu_preset_id: fp.id },
          })
          const picks = await pickUniqueEnrichedHardware(
            fp.id,
            usedHw,
            (presetId) => nativeFingerprintApi.enrich(presetId),
            {
              hardware_concurrency: templated.hardware_concurrency,
              device_memory: templated.device_memory,
              platform_version: templated.platform_version,
            },
          )
          const itemForm: ProfileForm = {
            ...draft.form,
            id: '',
            rev: 0,
            name,
            proxy_id: binding.proxyId ?? null,
            gpu_preset_id: fp.id,
            real_gpu: false,
            user_agent: templated.user_agent,
            hardware_concurrency:
              picks.hardware_concurrency ?? templated.hardware_concurrency,
            device_memory: picks.device_memory ?? templated.device_memory,
            platform_version: pickedPlatformVersion(picks.platform_version, fp.payload),
            ...(draft.form.screen_custom ? {} : screenForFingerprint(fp, formState.host)),
          }
          const itemConfig: Record<string, unknown> = toStored(itemForm, fp)
          const itemMeta = { ...(itemConfig._meta as Record<string, unknown>) }
          delete itemMeta.raccoon_tags
          if (!normalizedColor) delete itemMeta.color
          itemConfig._meta = { ...itemMeta, pinned: false, raccoon_tag_ids: uniqueTagIds }
          const itemSettings: WindowSettings = WindowSettingsSchema.parse({
            platform: '其他',
            note: draft.form.notes,
            geoip: true,
            timezone: '',
            locale: '',
            viewport: 'default',
            fingerprintSeed: seeds[index]!,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: context.startUrl.trim(),
            extraLaunchArgs: context.extraLaunchArgs.trim(),
            shardbrowserCamera:
              draft.form.camera_source === 'inherit' ? null : draft.form.camera_source,
            shardbrowser: itemConfig,
          })
          return workspace.create({
            operationId,
            connectionId: context.connectionId!,
            kernelVersion,
            name,
            color: normalizedColor,
            pinned: false,
            tagIds: uniqueTagIds,
            extensionIds: [...new Set(draft.form.extensions)],
            settings: itemSettings,
            groupId: folder?.id ?? null,
            ...binding,
          })
        },
        afterCreate: async (created) => {
          if (formState.password) {
            try {
              await nativeProfileProtect(created.id, formState.password)
              await workspace.refresh().catch(() => {})
            } catch (cause) {
              toast.fail({
                title: t('profileLock.createdOpen', { name: created.name }),
                detail: cause,
                subject: created.name,
              })
            }
          }
          forgetForm(created.id)
          if (draft.cookies) {
            try {
              await nativeCookiesImport(created.id, draft.cookies.items)
            } catch (cause) {
              toast.fail({
                title: t('useProfile.cookiesImportFailed', { name: created.name }),
                detail: cause,
                subject: created.name,
              })
            }
          }
        },
        onComplete: () => {
          settleNativeStartUrl()
          settleNativeExtraLaunchArgs()
        },
      })
    }
    const priorMetadata =
      previous &&
      typeof previous === 'object' &&
      '_meta' in previous &&
      previous._meta &&
      typeof previous._meta === 'object'
        ? previous._meta
        : {}
    const metadata = { ...priorMetadata, ...(config._meta as Record<string, unknown>) }
    delete metadata.raccoon_tags
    if (!normalizedColor) delete metadata.color
    config._meta = { ...metadata, pinned, raccoon_tag_ids: uniqueTagIds }
    if (workspace.state.connectionId !== context.connectionId)
      throw new Error('Workspace 已切换，请重新打开表单')
    const settings: WindowSettings = WindowSettingsSchema.parse({
      ...(profile?.settings ?? {
        platform: '其他',
        note: '',
        geoip: true,
        timezone: '',
        locale: '',
        viewport: 'default',
        fingerprintSeed: null,
        aliasEngine: null,
        operatingSystem: 'host',
        cpuCores: null,
        startUrl: '',
      }),
      note: draft.form.notes,
      startUrl: context.startUrl.trim(),
      extraLaunchArgs: context.extraLaunchArgs.trim(),
      shardbrowserCamera:
        draft.form.camera_source === 'inherit' ? null : draft.form.camera_source,
      shardbrowser: config,
    })
    const input = {
      name: draft.form.name.trim(),
      color: normalizedColor,
      pinned,
      tagIds: uniqueTagIds,
      extensionIds: [...new Set(draft.form.extensions)],
      settings,
      groupId: folder?.id ?? null,
      ...binding,
    }
    let savedId = formState.id
    let createdNew = false
    if (formState.mode === 'edit' && savedId)
      await workspace.update({ id: savedId, ...input })
    else {
      const kernelVersion = await ensureNativeKernel(context.kernelVersion)
      if (workspace.state.connectionId !== context.connectionId)
        throw new Error('Workspace 已切换，请重新打开表单')
      const created = await workspace.create({
        operationId: context.operationId,
        connectionId: context.connectionId!,
        kernelVersion,
        ...input,
      })
      savedId = created.id
      createdNew = true
      // Later cookie import failures keep an edit form for this saved identity.
      if (current())
        useProfileForm.setState({
          mode: 'edit',
          id: savedId,
          draft: { ...draft, form: { ...draft.form, id: savedId } },
        })
    }
    if (createdNew && formState.password) {
      await nativeProfileProtect(savedId, formState.password)
      await workspace.refresh()
    }
    settleNativeStartUrl()
    settleNativeExtraLaunchArgs()
    if (savedId) forgetForm(savedId)
    if (draft.cookies && savedId) {
      const latest = workspace.state.profiles.find((row) => row.id === savedId)
      const running =
        latest?.state === 'running' ||
        useProfile.getState().running[savedId] !== undefined
      if (running) {
        toast.err(t('useProfile.stopBeforeCookieImport'))
      } else {
        await nativeCookiesImport(savedId, draft.cookies.items)
        if (current())
          useProfileForm.setState((state) => ({
            draft: state.draft ? { ...state.draft, cookies: null } : null,
          }))
      }
    }
    await useTags.getState().reload()
    if (current()) closeProfileForm()
    toast.saved(
      t(formState.mode === 'edit' ? 'profileForm.saved' : 'profileForm.created', {
        name: draft.form.name.trim(),
      }),
    )
    return true
  } catch (cause) {
    if (current())
      useProfileForm.setState({ status: 'error', error: nativeError(cause).message })
    if (workspace.state.pendingCreateId !== context.operationId)
      useNativeForm.setState({ operationId: crypto.randomUUID() })
    return false
  }
}

export async function saveNativeFormFields(form: ProfileForm): Promise<void> {
  const profile = workspace.state.profiles.find((row) => row.id === form.id)
  if (!profile) throw new Error('Profile 不存在')
  requireShardBrowserProfile(profile)
  const previous = await nativeApi.call('shardbrowser_profile_config', {
    connectionId: shardConnectionId(),
    id: profile.id,
  })
  const entry =
    useProfile.getState().fingerprints.find((row) => row.id === form.gpu_preset_id) ??
    null
  const binding = profileProxyBinding(form.proxy_id, profile)
  const config = toStored(
    { ...form, proxy_id: binding.proxyId ?? null },
    entry,
    previous,
  ) as Record<string, unknown>
  const normalizedColor = normalizeProfileColor(form.color)
  const pinned = readProfilePinned(profile)
  const existingTagIds = readProfileTagIds(profile, useTags.getState().byProfile)
  const previousMeta =
    previous && typeof previous === 'object' && '_meta' in previous ? previous._meta : {}
  const mergedMeta: Record<string, unknown> = {
    ...(previousMeta && typeof previousMeta === 'object' ? previousMeta : {}),
    ...(config._meta as Record<string, unknown>),
    pinned,
  }
  if (!normalizedColor) delete mergedMeta.color
  config._meta = mergedMeta
  const settings = WindowSettingsSchema.parse({
    ...profile.settings,
    note: form.notes,
    shardbrowserCamera: form.camera_source === 'inherit' ? null : form.camera_source,
    shardbrowser: config,
  })
  await workspace.update({
    id: profile.id,
    name: form.name.trim(),
    color: normalizedColor,
    pinned,
    ...(existingTagIds !== undefined ? { tagIds: existingTagIds } : {}),
    groupId: profile.groupId,
    settings,
    ...binding,
  })
  if (!profile.protected) rememberForm(form)
}

export async function applyNativeProfileTemplate(templateId: string): Promise<void> {
  const context = useNativeForm.getState()
  const template = context.templates.find((row) => row.id === templateId)
  if (!template) throw new Error('Profile 模板不存在或已删除')
  const form = useProfileForm.getState()
  if (!form.draft) throw new Error('Profile 表单尚未加载')
  const currentForm = form.draft.form
  const fingerprints = useProfile.getState().fingerprints
  let chosen = template.sourcePresetId
    ? (fingerprints.find((fp) => fp.id === template.sourcePresetId) ?? null)
    : null
  if (!chosen && template.sourcePresetId === null && template.sourceOs) {
    const targetOs = template.sourceOs
    const pool = fingerprints.filter((fp) => {
      const mobile =
        fp.payload?.client_hints?.mobile === true ||
        /^android/i.test(fp.payload?.client_hints?.platform ?? '') ||
        /android/i.test(fp.payload?.navigator?.user_agent ?? '')
      if (targetOs === 'Android') return mobile || matchesOs(fp.platform, 'Android')
      if (targetOs === 'Linux') return !mobile && matchesOs(fp.platform, 'Linux')
      return matchesOs(fp.platform, targetOs)
    })
    if (pool.length > 0) {
      chosen = pool[Math.floor(Math.random() * pool.length)] ?? null
    }
  }
  let basePatch: Partial<ProfileForm> = {}
  if (chosen) {
    let picks: {
      hardware_concurrency?: number
      device_memory?: number
      platform_version?: string
    } = {}
    try {
      picks = await nativeFingerprintApi.enrich(chosen.id)
    } catch {
      /* keep fingerprint defaults */
    }
    const templated = fromStored({
      ...structuredClone(chosen.payload ?? {}),
      _meta: { gpu_preset_id: chosen.id },
    })
    basePatch = {
      ...templated,
      id: currentForm.id,
      rev: currentForm.rev,
      name: currentForm.name,
      notes: currentForm.notes,
      cookies_file: currentForm.cookies_file,
      proxy_id: currentForm.proxy_id,
      gpu_preset_id: chosen.id,
      hardware_concurrency: picks.hardware_concurrency ?? templated.hardware_concurrency,
      device_memory: picks.device_memory ?? templated.device_memory,
      platform_version: pickedPlatformVersion(picks.platform_version, chosen.payload),
    }
  }
  const folder = template.folderId
    ? (workspace.state.folders.find((row) => row.id === template.folderId)?.name ?? '')
    : ''
  const knownTags = new Set(useTags.getState().tags.map((tag) => tag.id))
  patchForm({
    ...basePatch,
    ...templatePreset(template),
    ...(chosen ? { gpu_preset_id: chosen.id } : {}),
  })
  patchDraft({
    folder,
    tagIds: template.tagIds.filter((id) => knownTags.has(id)),
  })
  const extraLaunchArgs = templateExtraLaunchArgs(template)
  useNativeForm.setState({
    selectedTemplateId: template.id,
    ...(extraLaunchArgs === undefined ? {} : { extraLaunchArgs }),
  })
}

export async function saveNativeProfileTemplateFromForm(
  name: string,
  isDefault: boolean,
) {
  const context = useNativeForm.getState()
  const draft = useProfileForm.getState().draft
  if (!draft) throw new Error('Profile 表单尚未加载')
  const allowlist =
    useNativeSettings.getState().value?.shardbrowserLaunchArgAllowlist ?? ''
  const argsProblem = launchArgsProblem(context.extraLaunchArgs, allowlist)
  if (argsProblem) throw new Error(argsProblem)
  if (draft.newTags.length > 0)
    throw new Error('请先创建 Profile 或删除未保存的新标签，再另存为模板')
  const trimmed = name.trim()
  if (!trimmed) throw new Error('请填写模板名称')
  if (Array.from(trimmed).length > 64) throw new Error('模板名称最多 64 个字符')
  if (!context.connectionId) throw new Error('请先选择 Workspace')
  const folderId = draft.folder
    ? (workspace.state.folders.find((row) => row.name === draft.folder)?.id ?? null)
    : null
  const saved = await nativeProfileTemplateApi.save(context.connectionId, {
    id: null,
    name: trimmed,
    isDefault,
    folderId,
    tagIds: [...draft.tagIds],
    sourcePresetId: draft.form.gpu_preset_id || null,
    sourceOs: templateSourceOsFromUserAgent(draft.form.user_agent),
    settings: templateSettingsFromForm(draft.form, context.extraLaunchArgs),
  })
  const templates = await nativeProfileTemplateApi
    .list(context.connectionId)
    .catch(() => [...context.templates.filter((row) => row.id !== saved.id), saved])
  useNativeForm.setState({ templates, selectedTemplateId: saved.id })
  toast.saved(t('raccoon.presets.savedToast', { name: saved.name }))
  return saved
}
