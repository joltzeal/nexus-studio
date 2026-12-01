import { WindowSettingsSchema, type BrowserWindow } from '@nexus/contracts/browser'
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
  type AdspowerProfileFields,
  type AliasProfileFields,
  type ProfileFormTab,
} from '../features/profile-form/model/useProfileForm'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeApi, nativeError } from './api'
import { cancelNativeProfileFormOpen } from './profile-form-adapter'
import { cancelCloakProfileFormOpen } from './cloak-form-adapter'
import { cancelBitProfileFormOpen } from './bit-form-adapter'
import { cancelCamoufoxProfileFormOpen } from './camoufox-form-adapter'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'
import {
  isPoolProxyChoice,
  profileProxyBinding,
  profileProxyChoice,
} from './profile-proxy'
import {
  normalizeProfileColor,
  readProfileColor,
  readProfilePinned,
  readProfileTagIds,
} from './profile-metadata'

export type OtherFormProvider = 'adspower' | 'aliasmode'

export const useOtherProviderForm = create<{
  connectionId: string | null
  provider: OtherFormProvider | null
  operationId: string
  loading: boolean
  error: string | null
  aliasKernels: { chromium: string[]; firefox: string[] }
}>(() => ({
  connectionId: null,
  provider: null,
  operationId: '',
  loading: false,
  error: null,
  aliasKernels: { chromium: [], firefox: [] },
}))

let opening = 0
export function cancelOtherProfileFormOpen() {
  opening++
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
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

function parseAliasInstalled(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.installed)) return []
  return value.installed.flatMap((row) =>
    isRecord(row) && typeof row.version === 'string' && row.version ? [row.version] : [],
  )
}

const blankAdspower = (): AdspowerProfileFields => ({
  startUrl: '',
})

function blankAlias(kernels: {
  chromium: string[]
  firefox: string[]
}): AliasProfileFields {
  const aliasEngine: 'chromium' | 'firefox' =
    kernels.chromium.length > 0 || kernels.firefox.length === 0 ? 'chromium' : 'firefox'
  return {
    aliasEngine,
    kernel: kernels[aliasEngine][0] ?? '',
    operatingSystem: 'host',
    viewport: 'default',
    cpuCores: '',
    seed: '',
    startUrl: '',
    geoip: true,
    timezone: '',
    locale: '',
  }
}

function aliasOf(profile: BrowserWindow): AliasProfileFields {
  return {
    aliasEngine: profile.settings.aliasEngine === 'firefox' ? 'firefox' : 'chromium',
    kernel: profile.kernelVersion ?? t('raccoon.formCommon.unassignedEngine'),
    operatingSystem: profile.settings.operatingSystem,
    viewport: profile.settings.viewport,
    cpuCores: profile.settings.cpuCores !== null ? String(profile.settings.cpuCores) : '',
    seed:
      profile.settings.fingerprintSeed !== null
        ? String(profile.settings.fingerprintSeed)
        : '',
    startUrl: profile.settings.startUrl,
    geoip: profile.settings.geoip,
    timezone: profile.settings.timezone,
    locale: profile.settings.locale,
  }
}

export async function openOtherProviderProfileForm(
  provider: OtherFormProvider,
  opts:
    | { mode: 'edit'; id: string; tab?: ProfileFormTab }
    | { mode: 'create'; proxyId?: string | null; tab?: ProfileFormTab },
) {
  cancelNativeProfileFormOpen()
  cancelCloakProfileFormOpen()
  cancelBitProfileFormOpen()
  cancelCamoufoxProfileFormOpen()
  if (provider === 'adspower' && opts.mode === 'edit') {
    toast.fail({
      title: t('raccoon.otherForm.cannotEditTitle'),
      detail: t('raccoon.otherForm.adspowerEditInApp'),
    })
    return
  }
  const request = ++opening
  const connectionId = workspace.state.connectionId
  const connection = workspace.state.connections.find((row) => row.id === connectionId)
  const openShell = () => {
    if (opts.mode === 'edit') {
      openPreparedProfileForm({
        mode: 'edit',
        id: opts.id,
        tab: opts.tab,
        provider,
      })
    } else {
      openPreparedProfileForm({
        mode: 'create',
        proxyId: opts.proxyId,
        tab: opts.tab,
        provider,
      })
    }
  }
  if (!connection || connection.providerId !== provider) {
    openShell()
    const error = t('raccoon.formCommon.selectWorkspaceProvider', {
      provider: provider === 'adspower' ? 'AdsPower' : 'AliasMode',
    })
    useOtherProviderForm.setState({
      connectionId,
      provider,
      operationId: '',
      loading: false,
      error,
    })
    useProfileForm.setState({ status: 'error', error })
    return
  }
  const profile =
    opts.mode === 'edit'
      ? workspace.state.profiles.find((row) => row.id === opts.id)
      : null
  if (opts.mode === 'edit' && !profile) {
    openShell()
    const missing = t('raccoon.commandPolicy.profileMissing')
    useOtherProviderForm.setState({
      connectionId,
      provider,
      operationId: '',
      loading: false,
      error: missing,
    })
    useProfileForm.setState({ status: 'error', error: missing })
    return
  }
  openShell()
  const operationId = crypto.randomUUID()
  useOtherProviderForm.setState({
    connectionId,
    provider,
    operationId,
    loading: true,
    error: null,
    aliasKernels: { chromium: [], firefox: [] },
  })
  useProfileForm.setState({ cloakLoading: true })
  try {
    const kernelsPromise =
      provider === 'aliasmode' && opts.mode === 'create'
        ? Promise.all([
            nativeApi.call('aliasmode_kernel_status', { engine: 'chromium' }),
            nativeApi.call('aliasmode_kernel_status', { engine: 'firefox' }),
          ])
        : Promise.resolve(null)
    const [rawKernels] = await Promise.all([
      kernelsPromise,
      useProxy.getState().reload(),
      useTags.getState().reload(),
    ])
    if (
      request !== opening ||
      workspace.state.connectionId !== connectionId ||
      !useProfileForm.getState().open
    ) {
      return
    }
    const aliasKernels = rawKernels
      ? {
          chromium: parseAliasInstalled(rawKernels[0]),
          firefox: parseAliasInstalled(rawKernels[1]),
        }
      : { chromium: [], firefox: [] }
    const current =
      opts.mode === 'edit'
        ? (workspace.state.profiles.find((row) => row.id === opts.id) ?? null)
        : null
    if (opts.mode === 'edit' && !current)
      throw new Error(t('raccoon.commandPolicy.profileMissing'))
    const listFolder = useProfileUi.getState().folder
    const knownTags = new Set(useTags.getState().tags.map((tag) => tag.id))
    const profileTags = current
      ? (readProfileTagIds(current, useTags.getState().byProfile) ?? [])
      : []
    const draft = {
      form: {
        ...formOf(current, opts.mode === 'create' ? (opts.proxyId ?? null) : null),
        color: readProfileColor(current) ?? '',
      },
      folder: current?.groupId
        ? (workspace.state.folders.find((row) => row.id === current.groupId)?.name ?? '')
        : opts.mode === 'create' && listFolder !== 'all'
          ? listFolder
          : '',
      tagIds: profileTags.filter((id) => knownTags.has(id)),
      newTags: [],
      newProxyLine: '',
      cookies: null,
      cloak: null,
      bit: null,
      adspower: provider === 'adspower' ? blankAdspower() : null,
      alias:
        provider === 'aliasmode'
          ? current
            ? aliasOf(current)
            : blankAlias(aliasKernels)
          : null,
    }
    useOtherProviderForm.setState({ loading: false, error: null, aliasKernels })
    useProfileForm.setState({
      draft,
      saved: structuredClone(draft),
      status: 'idle',
      error: null,
      cloakLoading: false,
    })
  } catch (cause) {
    if (request !== opening) return
    const error = nativeError(cause).message
    useProfileForm.setState({ status: 'error', error, cloakLoading: false })
    useOtherProviderForm.setState({ loading: false, error })
  }
}

export function otherFormProblem(): string | null {
  const context = useOtherProviderForm.getState()
  const state = useProfileForm.getState()
  if (context.loading || state.cloakLoading) {
    return context.provider === 'aliasmode'
      ? t('raccoon.formCommon.loadingAliasMode')
      : t('raccoon.formCommon.loadingAdsPower')
  }
  if (context.connectionId !== workspace.state.connectionId) {
    return t('raccoon.formCommon.workspaceSwitched')
  }
  if (context.error) return context.error
  if (!state.draft) return t('raccoon.formCommon.preparingForm')
  const problems = problemsOf(state.draft)
  if (problems.name) return problems.name
  if (problems.notes) return problems.notes
  if (state.provider === 'adspower') {
    if (state.mode === 'edit') return t('raccoon.otherForm.adspowerEditInApp')
    const first = problems.adspower && Object.values(problems.adspower)[0]
    if (first) return first
    if (isPoolProxyChoice(state.draft.form.proxy_id)) {
      return t('raccoon.formCommon.adspowerNoProxyPool')
    }
  }
  if (state.provider === 'aliasmode') {
    const first = problems.alias && Object.values(problems.alias)[0]
    if (first) return first
  }
  if (workspace.state.pendingCreateId === context.operationId) {
    return t('raccoon.formCommon.pendingCreateReconcile')
  }
  if (state.mode === 'create') return workspace.createBlockReason()
  return null
}

export async function saveOtherProfileForm(): Promise<boolean> {
  const state = useProfileForm.getState()
  const context = useOtherProviderForm.getState()
  const draft = state.draft
  const problem = otherFormProblem()
  if (!draft || problem) return false
  if (state.provider !== 'adspower' && state.provider !== 'aliasmode') return false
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
    if (state.provider === 'adspower' && isPoolProxyChoice(proxyId)) {
      throw new Error(t('raccoon.formCommon.adspowerNoProxyPool'))
    }
    let folder = workspace.state.folders.find((row) => row.name === draft.folder)
    if (draft.folder && !folder) folder = await workspace.saveFolder(draft.folder)
    if (workspace.state.connectionId !== context.connectionId) {
      throw new Error(t('raccoon.formCommon.workspaceSwitched'))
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
    const normalizedColor = normalizeProfileColor(draft.form.color)
    const pinned = profile ? readProfilePinned(profile) : false
    const settings =
      state.provider === 'adspower'
        ? WindowSettingsSchema.parse({
            platform: '其他',
            note: draft.form.notes,
            geoip: true,
            timezone: '',
            locale: '',
            viewport: 'default',
            fingerprintSeed: null,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: draft.adspower?.startUrl.trim() ?? '',
            extraLaunchArgs: '',
            shardbrowser: null,
          })
        : WindowSettingsSchema.parse({
            platform: profile?.settings.platform ?? '其他',
            note: draft.form.notes,
            geoip: draft.alias!.geoip,
            timezone: draft.alias!.timezone,
            locale: draft.alias!.locale,
            viewport: draft.alias!.viewport,
            fingerprintSeed:
              state.mode === 'edit'
                ? (profile?.settings.fingerprintSeed ?? null)
                : draft.alias!.seed.trim() === ''
                  ? null
                  : Number(draft.alias!.seed.trim()),
            aliasEngine:
              state.mode === 'edit'
                ? (profile?.settings.aliasEngine ?? 'chromium')
                : draft.alias!.aliasEngine,
            operatingSystem:
              state.mode === 'edit'
                ? (profile?.settings.operatingSystem ?? 'host')
                : draft.alias!.operatingSystem,
            cpuCores:
              state.mode === 'edit'
                ? (profile?.settings.cpuCores ?? null)
                : draft.alias!.cpuCores.trim() === ''
                  ? null
                  : Number(draft.alias!.cpuCores.trim()),
            startUrl: draft.alias!.startUrl.trim(),
            extraLaunchArgs: '',
            shardbrowser: null,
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
    if (state.mode === 'edit' && profile) {
      await workspace.update({ id: profile.id, ...input })
    } else {
      const created = await workspace.create({
        operationId: context.operationId,
        connectionId: context.connectionId!,
        kernelVersion:
          state.provider === 'aliasmode' ? draft.alias!.kernel.trim() || null : null,
        ...input,
      })
      if (current()) {
        useProfileForm.setState({
          mode: 'edit',
          id: created.id,
          draft: { ...draft, form: { ...draft.form, id: created.id } },
        })
      }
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
    if (current()) {
      useProfileForm.setState({ status: 'error', error: nativeError(cause).message })
    }
    if (workspace.state.pendingCreateId !== context.operationId) {
      useOtherProviderForm.setState({ operationId: crypto.randomUUID() })
    }
    return false
  }
}
