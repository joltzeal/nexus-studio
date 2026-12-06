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
  type ProfileFormTab,
} from '../features/profile-form/model/useProfileForm'
import { parseBatchCount, planBatchNames } from '../features/profile-form/model/batch-create'
import { ensureProxiesForForm, runNativeProfileBatch } from './native-form-batch'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeError } from './api'
import { cancelNativeProfileFormOpen } from './profile-form-adapter'
import { cancelCloakProfileFormOpen } from './cloak-form-adapter'
import { cancelBitProfileFormOpen } from './bit-form-adapter'
import { cancelCamoufoxProfileFormOpen } from './camoufox-form-adapter'
import { cancelAliasModeProfileFormOpen } from './aliasmode-form-adapter'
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

export type OtherFormProvider = 'adspower'

export const useOtherProviderForm = create<{
  connectionId: string | null
  provider: OtherFormProvider | null
  operationId: string
  loading: boolean
  error: string | null
}>(() => ({
  connectionId: null,
  provider: null,
  operationId: '',
  loading: false,
  error: null,
}))

let opening = 0
export function cancelOtherProfileFormOpen() {
  opening++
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

const blankAdspower = (): AdspowerProfileFields => ({
  startUrl: '',
})

export async function openOtherProviderProfileForm(
  provider: OtherFormProvider,
  opts:
    | { mode: 'edit'; id: string; tab?: ProfileFormTab }
    | { mode: 'create'; batch?: boolean; proxyId?: string | null; tab?: ProfileFormTab },
) {
  cancelNativeProfileFormOpen()
  cancelCloakProfileFormOpen()
  cancelBitProfileFormOpen()
  cancelCamoufoxProfileFormOpen()
  cancelAliasModeProfileFormOpen()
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
        batch: opts.batch,
        proxyId: opts.proxyId,
        tab: opts.tab,
        provider,
      })
    }
  }
  if (!connection || connection.providerId !== provider) {
    openShell()
    const error = t('raccoon.formCommon.selectWorkspaceProvider', {
      provider: 'AdsPower',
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
  openShell()
  const operationId = crypto.randomUUID()
  useOtherProviderForm.setState({
    connectionId,
    provider,
    operationId,
    loading: true,
    error: null,
  })
  useProfileForm.setState({ cloakLoading: true })
  try {
    await Promise.all([ensureProxiesForForm(), useTags.getState().reload()])
    if (
      request !== opening ||
      workspace.state.connectionId !== connectionId ||
      !useProfileForm.getState().open
    ) {
      return
    }
    const listFolder = useProfileUi.getState().folder
    const draft = {
      form: {
        ...formOf(null, opts.mode === 'create' ? (opts.proxyId ?? null) : null),
        color: '',
      },
      folder: opts.mode === 'create' && listFolder !== 'all' ? listFolder : '',
      tagIds: [],
      newTags: [],
      newProxyLine: '',
      cookies: null,
      cloak: null,
      bit: null,
      adspower: blankAdspower(),
      alias: null,
    }
    useOtherProviderForm.setState({ loading: false, error: null })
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
    return t('raccoon.formCommon.loadingAdsPower')
  }
  if (context.connectionId !== workspace.state.connectionId) {
    return t('raccoon.formCommon.workspaceSwitched')
  }
  if (context.error) return context.error
  if (!state.draft) return t('raccoon.formCommon.preparingForm')
  const problems = problemsOf(state.draft, { batch: state.batch })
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
  if (state.provider !== 'adspower') return false
  const session = state.session
  const current = () => useProfileForm.getState().session === session
  const profile = state.id
    ? workspace.state.profiles.find((row) => row.id === state.id)
    : null
  if (state.mode === 'edit') {
    useProfileForm.setState({
      status: 'error',
      error: t('raccoon.otherForm.adspowerEditInApp'),
    })
    return false
  }
  const blocked = workspace.createBlockReason()
  if (blocked) {
    useProfileForm.setState({ status: 'error', error: blocked })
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
    if (isPoolProxyChoice(proxyId)) {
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
    if (draft.newTags.length > 0 && current()) {
      useProfileForm.setState((cur) => ({
        draft: cur.draft ? { ...cur.draft, tagIds: uniqueTagIds, newTags: [] } : null,
      }))
    }
    const normalizedColor = normalizeProfileColor(draft.form.color)
    const pinned = profile ? readProfilePinned(profile) : false
    const settings = WindowSettingsSchema.parse({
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
    const proxyBinding = profileProxyBinding(proxyId, profile)
    if (state.batch) {
      const count = parseBatchCount(state.batchCount)
      if (count === null) {
        if (current()) useProfileForm.setState({ status: 'idle', tried: true, tab: 'basics' })
        return false
      }
      const names = planBatchNames(
        count,
        state.batchPrefix,
        workspace.state.profiles.map((row) => row.name),
      )
      return runNativeProfileBatch({
        session,
        connectionId: context.connectionId!,
        count,
        names,
        onOperationId: (operationId) => useOtherProviderForm.setState({ operationId }),
        createOne: async ({ name, operationId }) =>
          workspace.create({
            operationId,
            connectionId: context.connectionId!,
            kernelVersion: null,
            name,
            color: normalizedColor,
            pinned: false,
            tagIds: uniqueTagIds,
            settings,
            groupId: folder?.id ?? null,
            ...proxyBinding,
          }),
      })
    }
    const input = {
      name: draft.form.name.trim(),
      color: normalizedColor,
      pinned,
      tagIds: uniqueTagIds,
      settings,
      groupId: folder?.id ?? null,
      ...proxyBinding,
    }
    const created = await workspace.create({
      operationId: context.operationId,
      connectionId: context.connectionId!,
      kernelVersion: null,
      ...input,
    })
    if (current()) {
      useProfileForm.setState({
        mode: 'edit',
        id: created.id,
        draft: { ...draft, form: { ...draft.form, id: created.id } },
      })
    }
    await useTags.getState().reload()
    toast.saved(t('profileForm.created', { name: draft.form.name.trim() }))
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

export { readProfileColor, readProfileTagIds }
