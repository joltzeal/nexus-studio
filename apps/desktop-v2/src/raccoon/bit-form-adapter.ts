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
  type BitProfileFields,
  type ProfileFormTab,
} from '../features/profile-form/model/useProfileForm'
import {
  parseBatchCount,
  planBatchNames,
  sanitizeBitFieldsForBatch,
} from '../features/profile-form/model/batch-create'
import { ensureProxiesForForm, runNativeProfileBatch } from './native-form-batch'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeError } from './api'
import { cancelNativeProfileFormOpen } from './profile-form-adapter'
import { cancelCloakProfileFormOpen } from './cloak-form-adapter'
import { cancelOtherProfileFormOpen } from './other-provider-form-adapter'
import { cancelAliasModeProfileFormOpen } from './aliasmode-form-adapter'
import { cancelCamoufoxProfileFormOpen } from './camoufox-form-adapter'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'
import { profileProxyBinding, profileProxyChoice } from './profile-proxy'
import {
  normalizeProfileColor,
  readProfileColor,
  readProfilePinned,
  readProfileTagIds,
} from './profile-metadata'

export const useBitForm = create<{
  connectionId: string | null
  operationId: string
  loading: boolean
  error: string | null
}>(() => ({ connectionId: null, operationId: '', loading: false, error: null }))

let opening = 0
export function cancelBitProfileFormOpen() {
  opening++
}

const blankBit = (): BitProfileFields => ({
  kernel: '130',
  geoip: true,
  timezone: '',
  locale: '',
  viewport: 'default',
  startUrl: '',
  coreProduct: 'chrome',
  version: '',
  userAgent: '',
  ostype: 'PC',
  os: '',
  osVersion: '',
  gpuVendor: '',
  gpuRenderer: '',
  hardwareConcurrency: '',
  deviceMemory: '',
  screenWidth: '',
  screenHeight: '',
  devicePixelRatio: '',
  resolutionType: '',
  windowSizeLimit: '',
  canvas: '0',
  webgl: '0',
  audioContext: '0',
  mediaDevice: '0',
  speechVoices: '0',
  webRtc: '',
  ignoreHttpsErrors: '',
  position: '',
  isIpCreatePosition: '',
  lat: '',
  lng: '',
  precisionData: '',
  isIpCreateDisplayLanguage: '',
  displayLanguages: '',
  fontType: '',
  doNotTrack: '',
  clientRectNoiseEnabled: '',
  portScanProtect: '',
  portWhiteList: '',
  deviceInfoEnabled: '',
  computerName: '',
  macAddr: '',
  hostIp: '',
  disableSslCipherSuitesFlag: '',
  disableSslCipherSuites: '',
  enablePlugins: '',
  plugins: '',
  launchArgs: '',
  randomFingerprint: false,
})

function text(value: unknown) {
  return typeof value === 'string' ? value : ''
}
function number(value: unknown) {
  return typeof value === 'number' ? String(value) : ''
}
function switchValue(value: unknown) {
  return value === '1' ? '1' : '0'
}
function tri(value: unknown): '' | '0' | '1' {
  return value === true ? '1' : value === false ? '0' : ''
}

/** Minutes east of UTC for an IANA zone; BitBrowser takes the offset in hours. */
function zoneOffset(timeZone: string): number | undefined {
  if (!timeZone) return undefined
  try {
    const name = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    })
      .formatToParts(new Date())
      .find((part) => part.type === 'timeZoneName')?.value
    const match = /^GMT(?:([+-])(\d{1,2}):(\d{2}))?$/.exec(name ?? '')
    if (!match) return undefined
    const minutes = Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0)
    return match[1] === '-' ? -minutes : minutes
  } catch {
    return undefined
  }
}

function bitOf(profile: BrowserWindow): BitProfileFields {
  const config = profile.settings.bitbrowser ?? {}
  return {
    kernel: profile.kernelVersion ?? '130',
    geoip: profile.settings.geoip,
    timezone: profile.settings.timezone,
    locale: profile.settings.locale,
    viewport: profile.settings.viewport,
    startUrl: profile.settings.startUrl,
    coreProduct: config.coreProduct === 'firefox' ? 'firefox' : 'chrome',
    version: text(config.version),
    userAgent: text(config.userAgent),
    ostype: config.ostype || 'PC',
    os: text(config.os),
    osVersion: text(config.osVersion),
    gpuVendor: text(config.webglManufacturer),
    gpuRenderer: text(config.webglRender),
    hardwareConcurrency: number(config.hardwareConcurrency),
    deviceMemory: number(config.deviceMemory),
    screenWidth: number(config.resolutionWidth),
    screenHeight: number(config.resolutionHeight),
    devicePixelRatio: (config.devicePixelRatio ??
      '') as BitProfileFields['devicePixelRatio'],
    resolutionType:
      config.resolutionType === '0' ? '0' : config.resolutionType === '1' ? '1' : '',
    windowSizeLimit: tri(config.windowSizeLimit),
    canvas: switchValue(config.canvas),
    webgl: switchValue(config.webGL),
    audioContext: switchValue(config.audioContext),
    mediaDevice: switchValue(config.mediaDevice),
    speechVoices: switchValue(config.speechVoices),
    webRtc: (config.webRTC ?? '') as BitProfileFields['webRtc'],
    ignoreHttpsErrors: tri(config.ignoreHttpsErrors),
    position: (config.position ?? '') as BitProfileFields['position'],
    isIpCreatePosition: tri(config.isIpCreatePosition),
    lat: text(config.lat),
    lng: text(config.lng),
    precisionData: text(config.precisionData),
    isIpCreateDisplayLanguage: tri(config.isIpCreateDisplayLanguage),
    displayLanguages: text(config.displayLanguages),
    fontType: (config.fontType ?? '') as BitProfileFields['fontType'],
    doNotTrack: (config.doNotTrack ?? '') as BitProfileFields['doNotTrack'],
    clientRectNoiseEnabled: tri(config.clientRectNoiseEnabled),
    portScanProtect: (config.portScanProtect ??
      '') as BitProfileFields['portScanProtect'],
    portWhiteList: text(config.portWhiteList),
    deviceInfoEnabled: tri(config.deviceInfoEnabled),
    computerName: text(config.computerName),
    macAddr: text(config.macAddr),
    hostIp: text(config.hostIP),
    disableSslCipherSuitesFlag: tri(config.disableSslCipherSuitesFlag),
    disableSslCipherSuites: text(config.disableSslCipherSuites),
    enablePlugins: tri(config.enablePlugins),
    plugins: text(config.plugins),
    launchArgs: text(config.launchArgs),
    randomFingerprint: config.randomFingerprint === true,
  }
}

function bitConfigOf(fields: BitProfileFields) {
  const out: Record<string, unknown> = {}
  const put = (key: string, value: string) => {
    const trimmed = value.trim()
    if (trimmed) out[key] = trimmed
  }
  const int = (key: string, value: string) => {
    if (value.trim()) out[key] = Number(value)
  }
  const bool = (key: string, value: '' | '0' | '1') => {
    if (value) out[key] = value === '1'
  }
  out.coreProduct = fields.coreProduct || 'chrome'
  put('version', fields.version)
  put('userAgent', fields.userAgent)
  out.ostype = fields.ostype || 'PC'
  put('os', fields.os)
  put('osVersion', fields.osVersion)
  put('webglManufacturer', fields.gpuVendor)
  put('webglRender', fields.gpuRenderer)
  int('hardwareConcurrency', fields.hardwareConcurrency)
  int('deviceMemory', fields.deviceMemory)
  int('resolutionWidth', fields.screenWidth)
  int('resolutionHeight', fields.screenHeight)
  put('devicePixelRatio', fields.devicePixelRatio)
  put('resolutionType', fields.resolutionType)
  bool('windowSizeLimit', fields.windowSizeLimit)
  out.canvas = fields.canvas
  out.webGL = fields.webgl
  out.audioContext = fields.audioContext
  out.mediaDevice = fields.mediaDevice
  out.speechVoices = fields.speechVoices
  put('webRTC', fields.webRtc)
  bool('ignoreHttpsErrors', fields.ignoreHttpsErrors)
  put('position', fields.position)
  bool('isIpCreatePosition', fields.isIpCreatePosition)
  put('lat', fields.lat)
  put('lng', fields.lng)
  put('precisionData', fields.precisionData)
  bool('isIpCreateDisplayLanguage', fields.isIpCreateDisplayLanguage)
  put('displayLanguages', fields.displayLanguages)
  put('fontType', fields.fontType)
  put('doNotTrack', fields.doNotTrack)
  bool('clientRectNoiseEnabled', fields.clientRectNoiseEnabled)
  put('portScanProtect', fields.portScanProtect)
  put('portWhiteList', fields.portWhiteList)
  bool('deviceInfoEnabled', fields.deviceInfoEnabled)
  put('computerName', fields.computerName)
  put('macAddr', fields.macAddr)
  put('hostIP', fields.hostIp)
  bool('disableSslCipherSuitesFlag', fields.disableSslCipherSuitesFlag)
  put('disableSslCipherSuites', fields.disableSslCipherSuites)
  bool('enablePlugins', fields.enablePlugins)
  put('plugins', fields.plugins)
  put('launchArgs', fields.launchArgs)
  const offset = zoneOffset(fields.timezone)
  if (offset !== undefined) out.timezoneOffset = offset
  out.randomFingerprint = fields.randomFingerprint
  return out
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

export async function openBitProfileForm(
  opts:
    | { mode: 'edit'; id: string; tab?: ProfileFormTab }
    | { mode: 'create'; batch?: boolean; proxyId?: string | null; tab?: ProfileFormTab },
) {
  cancelNativeProfileFormOpen()
  cancelCloakProfileFormOpen()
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
        provider: 'bitbrowser',
      })
    else
      openPreparedProfileForm({
        mode: 'create',
        batch: opts.batch,
        proxyId: opts.proxyId,
        tab: opts.tab,
        provider: 'bitbrowser',
      })
  }
  if (!connection || connection.providerId !== 'bitbrowser') {
    openShell()
    const error = t('raccoon.formCommon.selectWorkspaceProvider', {
      provider: t('raccoon.settings.bitBrowserTitle'),
    })
    useBitForm.setState({ connectionId, operationId: '', loading: false, error })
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
    useBitForm.setState({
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
  useBitForm.setState({ connectionId, operationId, loading: true, error: null })
  useProfileForm.setState({ cloakLoading: true })
  try {
    await Promise.all([ensureProxiesForForm(), useTags.getState().reload()])
    if (
      request !== opening ||
      workspace.state.connectionId !== connectionId ||
      !useProfileForm.getState().open
    )
      return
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
      bit: current ? bitOf(current) : blankBit(),
    }
    useProfileForm.setState({
      draft,
      saved: structuredClone(draft),
      status: 'idle',
      error: null,
      cloakLoading: false,
    })
    useBitForm.setState({ loading: false, error: null })
  } catch (cause) {
    if (request !== opening) return
    const error = nativeError(cause).message
    useProfileForm.setState({ status: 'error', error, cloakLoading: false })
    useBitForm.setState({ loading: false, error })
  }
}

export function bitFormProblem(): string | null {
  const context = useBitForm.getState()
  const state = useProfileForm.getState()
  if (context.loading || state.cloakLoading)
    return t('raccoon.formCommon.loadingBitBrowser')
  if (context.connectionId !== workspace.state.connectionId)
    return t('raccoon.formCommon.workspaceSwitched')
  if (context.error) return context.error
  if (!state.draft) return t('raccoon.formCommon.preparingForm')
  const problems = problemsOf(state.draft, { batch: state.batch })
  if (problems.name) return problems.name
  if (problems.notes) return problems.notes
  const first = problems.bit && Object.values(problems.bit)[0]
  if (first) return first
  if (workspace.state.pendingCreateId === context.operationId)
    return t('raccoon.formCommon.pendingCreateReconcile')
  if (state.mode === 'create') return workspace.createBlockReason()
  return null
}

export async function saveBitProfileForm(): Promise<boolean> {
  const state = useProfileForm.getState()
  const context = useBitForm.getState()
  const draft = state.draft
  const problem = bitFormProblem()
  if (!draft?.bit || problem) return false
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
    if (state.mode === 'create' && state.batch) {
      const count = parseBatchCount(state.batchCount)
      if (count === null) {
        if (current()) useProfileForm.setState({ status: 'idle', tried: true, tab: 'basics' })
        return false
      }
      const batchBit = sanitizeBitFieldsForBatch(draft.bit)
      const names = planBatchNames(
        count,
        state.batchPrefix,
        workspace.state.profiles.map((row) => row.name),
      )
      const proxyBinding = profileProxyBinding(proxyId, null)
      const settings = WindowSettingsSchema.parse({
        platform: '其他',
        note: draft.form.notes,
        geoip: batchBit.geoip,
        timezone: batchBit.timezone,
        locale: batchBit.locale,
        viewport: batchBit.viewport,
        fingerprintSeed: null,
        aliasEngine: null,
        operatingSystem: 'host',
        cpuCores: null,
        startUrl: batchBit.startUrl,
        shardbrowser: null,
        bitbrowser: bitConfigOf(batchBit),
      })
      return runNativeProfileBatch({
        session,
        connectionId: context.connectionId!,
        count,
        names,
        onOperationId: (operationId) => useBitForm.setState({ operationId }),
        createOne: async ({ name, operationId }) =>
          workspace.create({
            operationId,
            connectionId: context.connectionId!,
            kernelVersion: batchBit.kernel || null,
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
    const settings = WindowSettingsSchema.parse({
      platform: '其他',
      note: draft.form.notes,
      geoip: draft.bit.geoip,
      timezone: draft.bit.timezone,
      locale: draft.bit.locale,
      viewport: draft.bit.viewport,
      fingerprintSeed: null,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: draft.bit.startUrl,
      shardbrowser: null,
      bitbrowser: bitConfigOf(draft.bit),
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
    let savedId = profile?.id
    if (state.mode === 'edit' && profile) {
      await workspace.update({ id: profile.id, ...input })
    } else {
      const created = await workspace.create({
        operationId: context.operationId,
        connectionId: context.connectionId!,
        kernelVersion: draft.bit.kernel || null,
        ...input,
      })
      savedId = created.id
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
    if (workspace.state.pendingCreateId !== context.operationId)
      useBitForm.setState({ operationId: crypto.randomUUID() })
    return false
  }
}
