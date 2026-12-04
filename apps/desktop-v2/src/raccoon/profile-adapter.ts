import {
  moveNativeProfilesToTrash,
  restoreNativeProfilesFromTrash,
} from './trash-adapter'
import { projectNativeFolderMeta } from './folder-adapter'
import type { BrowserWindow } from '@nexus/contracts/browser'
import {
  loadNativeProfileForm,
  loadNativeProfileFormUnlocked,
  saveNativeFormFields,
} from './profile-form-adapter'
import {
  cloneNativeProfile,
  exportNativeProfiles,
  importNativeProfiles,
  pinNativeProfile,
  regenerateNativeProfiles,
} from './profile-actions'
import { nativeProfileSetColor } from './profile-cookies-api'
import { forgetForm } from '../entities/profile/lib/formCache'
import { useFingerprint } from '../entities/fingerprint/lib/useFingerprint'
import { setNativeTagConnection } from './tag-api'
import { useTags } from '../entities/tag'
import {
  preservedProfileMetadata,
  readProfileColor,
  readProfilePinned,
} from './profile-metadata'
import { useProfile } from '../entities/profile/lib/useProfile'
import { selectVisible, useProfileUi } from '../entities/profile/lib/useProfileUi'
import { useViews, reloadViewsForConnection } from '../entities/profile/lib/views'
import { clearFormCache } from '../entities/profile/lib/formCache'
import { reloadOverviewFolds } from '../entities/profile/lib/overviewFolds'
import { reloadHiddenSignals } from '../entities/signals/hidden'
import { reloadSidebarPrefs } from '../widgets/Sidebar/prefs'
import { launchCancel } from '../entities/profile/model/api'
import type { ProfileMeta } from '../entities/profile/model/types'
import type { ProxyEntry } from '../entities/proxy/model/types'
import { confirmModal } from '../shared/lib/confirm'
import { explainError } from '../shared/lib/errors'
import { useDirectStart } from '../shared/model/directStart'
import { usePalette } from '../shared/model/palette'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { emptyFilters, loadSort } from '../entities/profile/lib/listing'
import { loadProfileLayout } from '../entities/profile/lib/columns'
import { setNativePreferenceConnection } from './runtime'
import { closeNativeEditor } from './store'
import { useAttachProfiles } from './attach/store'
import { useProfileCopy } from './profile-copy/store'
import type { NativeWorkspace } from './controller'
import { useProxy } from '../entities/proxy/lib/useProxy'
import type { AssignPair } from '../entities/profile/lib/assignment'
import { showCloakSessionDiagnostics } from './cloakbrowser-diagnostics'
import { profileProxyBinding, profileProxyChoice } from './profile-proxy'
import { askPassword } from '../shared/model/passwordAsk'
import { decideProfileRights } from './team-sync/rbac'
import { useRaccoonSpace } from './team-sync/store'

function metaOf(profile: BrowserWindow, folders: Map<string, string>): ProfileMeta {
  const metadata = profile.settings.shardbrowser?._meta
  const color = readProfileColor(profile)
  const extensions =
    metadata &&
    typeof metadata === 'object' &&
    !Array.isArray(metadata) &&
    Array.isArray(metadata.extensions)
      ? metadata.extensions.filter((id): id is string => typeof id === 'string')
      : []
  const navigator = profile.settings.shardbrowser?.navigator
  const userAgent =
    navigator &&
    typeof navigator === 'object' &&
    !Array.isArray(navigator) &&
    typeof navigator.user_agent === 'string'
      ? navigator.user_agent
      : ''
  const spaceSnap = useRaccoonSpace.getState()
  const inTeam = spaceSnap.state?.activeSpace.kind === 'team'
  const personalConnected =
    !inTeam && Boolean(spaceSnap.state?.personalSync)
  const badge = spaceSnap.badges[profile.id]
  const syncField = personalConnected
    ? {
        on: badge ? badge.on : spaceSnap.state?.kinds.profiles === 'all',
        open_on: badge?.openOn,
        seen_at: badge?.seenAt,
        conflict: badge?.conflict,
        remote: badge?.remote,
      }
    : undefined
  const openOnField =
    inTeam && badge?.openOn
      ? {
          device_name: badge.openOn,
          member_name: '',
          this_device: false,
          since: badge.seenAt ?? 0,
          until: (badge.seenAt ?? 0) + 60,
        }
      : undefined
  const rightsField = inTeam
    ? decideProfileRights(spaceSnap.state?.myGrants ?? [], {
        id: profile.id,
        workspaceId: profile.connectionId,
        folderId: profile.groupId,
      })
    : undefined
  return {
    id: profile.id,
    providerId: profile.providerId,
    name: profile.name,
    notes: profile.settings.note,
    protected: profile.protected,
    proxy_id: profileProxyChoice(profile),
    folder: profile.groupId ? (folders.get(profile.groupId) ?? '') : '',
    created_at: new Date(profile.createdAt * 1000).toISOString(),
    last_launched_at: profile.lastOpenedAt
      ? new Date(profile.lastOpenedAt * 1000).toISOString()
      : null,
    pinned: readProfilePinned(profile),
    total_runtime_ms: profile.activity?.totalRuntimeMs ?? 0,
    launches: profile.activity?.launches,
    color,
    extensions,
    mobile: /Android/i.test(userAgent),
    nativeState: profile.state,
    origin: inTeam ? 'team' : personalConnected ? 'personal' : undefined,
    sync: syncField,
    open_on: openOnField,
    rights: rightsField,
  }
}

function proxyOf(profile: BrowserWindow): ProxyEntry[] {
  if (profile.proxyMode === 'direct' || profile.proxyId) return []
  let address: URL
  try {
    address = new URL(profile.proxy ?? 'http://unresolved.invalid:1')
  } catch {
    address = new URL('http://unresolved.invalid:1')
  }
  const choice = profileProxyChoice(profile)
  if (!choice) return []
  return [
    {
      id: choice,
      name:
        profile.proxyMode === 'plugin'
          ? profile.proxyEndpoint
            ? t('raccoon.profileAdapter.pluginProxyEndpoint', {
                endpoint: profile.proxyEndpoint,
              })
            : t('raccoon.profileAdapter.pluginProxyDefault')
          : address.host,
      kind:
        address.protocol === 'socks5:'
          ? 'socks5'
          : address.protocol === 'https:'
            ? 'https'
            : 'http',
      host: address.hostname,
      port: Number(address.port || 80),
      username: '',
      password: '',
      country: '',
      notes: '',
    },
  ]
}

function isLaunchCancelled(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 'launch_cancelled'
  )
}

async function confirmNativeDirect(profiles: BrowserWindow[]): Promise<boolean> {
  const direct = profiles.filter(
    (profile) =>
      (profile.providerId === 'shardbrowser' ||
        profile.providerId === 'cloakbrowser' ||
        profile.providerId === 'aliasmode' ||
        profile.providerId === 'camoufox') &&
      profile.proxyMode === 'direct',
  )
  if (direct.length === 0 || !useDirectStart.getState().ask) return true
  const one = direct.length === 1
  const yes = await confirmModal({
    title: one
      ? t('raccoon.profileAdapter.directStartOneTitle', { name: direct[0].name })
      : t('raccoon.profileAdapter.directStartManyTitle', { n: direct.length }),
    message: one
      ? t('raccoon.profileAdapter.directStartOneMessage')
      : t('raccoon.profileAdapter.directStartManyMessage'),
    buttons: [
      { label: t('common.cancel'), value: false },
      {
        label: one
          ? t('raccoon.profileAdapter.startDirectOne')
          : t('raccoon.profileAdapter.startDirectAll'),
        value: true,
        primary: true,
      },
    ],
  })
  return yes === true
}

let nativeHeadlessLauncher: ((ids: string[]) => Promise<string[]>) | null = null

export async function launchNativeHeadless(ids: string[]): Promise<string[]> {
  if (!nativeHeadlessLauncher) return ids
  return nativeHeadlessLauncher(ids)
}

export function connectProfileTable(workspace: NativeWorkspace) {
  const preferences = new Map<
    string,
    {
      views: ReturnType<typeof useViews.getState>['views']
      columns: ReturnType<typeof useProfileUi.getState>['columns']
      widths: ReturnType<typeof useProfileUi.getState>['widths']
      sort: ReturnType<typeof useProfileUi.getState>['sort']
    }
  >()
  const launchingIds = new Map<string, Promise<unknown>>()
  const cancelledTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let connectionId: string | null = null
  let previousProfiles: BrowserWindow[] | null = null
  let previousFolders: NativeWorkspace['state']['folders'] | null = null
  let previousProxies: ProxyEntry[] | null = null
  let previousLoading: boolean | null = null
  let previousError: string | null = null
  let previousSpaceState: ReturnType<typeof useRaccoonSpace.getState>['state'] = null
  let previousSpaceBadges: ReturnType<typeof useRaccoonSpace.getState>['badges'] | null =
    null

  function syncStartBusy() {
    useProfile.setState({
      startBusy: new Set([
        ...launchingIds.keys(),
        ...workspace.state.profiles
          .filter((row) => row.state === 'starting')
          .map((row) => row.id),
      ]),
    })
  }

  function beginLaunch<T>(id: string, task: () => Promise<T>): Promise<T> {
    const promise = task()
    launchingIds.set(id, promise)
    syncStartBusy()
    return promise.finally(() => {
      if (launchingIds.get(id) === promise) {
        launchingIds.delete(id)
        syncStartBusy()
      }
    })
  }

  function project() {
    const state = workspace.state
    const connectionChanged = state.connectionId !== connectionId
    if (connectionChanged) {
      if (connectionId) {
        const ui = useProfileUi.getState()
        preferences.set(connectionId, {
          views: useViews.getState().views,
          columns: ui.columns,
          widths: ui.widths,
          sort: ui.sort,
        })
      }
      connectionId = state.connectionId
      setNativePreferenceConnection(connectionId)
      reloadSidebarPrefs()
      closeNativeEditor()
      useAttachProfiles.getState().close()
      useProfileCopy.getState().close()
      usePalette.setState({ open: false })
      clearFormCache()
      reloadOverviewFolds()
      reloadHiddenSignals()
      launchingIds.clear()
      for (const timer of cancelledTimers.values()) clearTimeout(timer)
      cancelledTimers.clear()
      const saved = connectionId ? preferences.get(connectionId) : undefined
      if (saved) useViews.setState({ views: saved.views })
      else reloadViewsForConnection()
      useProfileUi.setState({
        folder: 'all',
        search: '',
        filters: emptyFilters(),
        selected: new Set(),
        anchorId: null,
        activeId: null,
        peekId: null,
        dropTarget: null,
        editing: null,
        folderDialog: null,
        folderPicker: null,
        tagPicker: null,
        assign: null,
        viewDialog: null,
        viewId: null,
        viewEdit: null,
        base: null,
        only: null,
        ...(saved
          ? { columns: saved.columns, widths: saved.widths, sort: saved.sort }
          : { ...loadProfileLayout(), sort: loadSort() }),
      })
      setNativeTagConnection(connectionId)
      useFingerprint.setState({
        items: [],
        status: 'idle',
        error: null,
        peekId: null,
        importerOpen: false,
      })
    }
    const spaceNow = useRaccoonSpace.getState()
    const projectionChanged =
      connectionChanged ||
      state.profiles !== previousProfiles ||
      state.folders !== previousFolders ||
      useProxy.getState().proxies !== previousProxies ||
      state.loading !== previousLoading ||
      state.error !== previousError ||
      spaceNow.state !== previousSpaceState ||
      spaceNow.badges !== previousSpaceBadges
    if (!projectionChanged) return
    const prevFolderList = previousFolders
    previousProfiles = state.profiles
    previousFolders = state.folders
    previousProxies = useProxy.getState().proxies
    previousLoading = state.loading
    previousError = state.error
    previousSpaceState = spaceNow.state
    previousSpaceBadges = spaceNow.badges
    if (!connectionChanged && prevFolderList) {
      const currentFolderName = useProfileUi.getState().folder
      if (
        currentFolderName !== 'all' &&
        !state.folders.some((row) => row.name === currentFolderName)
      ) {
        const prevFolder = prevFolderList.find((row) => row.name === currentFolderName)
        const renamed = prevFolder
          ? state.folders.find((row) => row.id === prevFolder.id)
          : undefined
        useProfileUi.getState().setFolder(renamed ? renamed.name : 'all')
      }
    }
    projectNativeFolderMeta(state.folders)
    const folders = new Map(state.folders.map((row) => [row.id, row.name]))
    const running: Record<string, number> = {}
    const pending: Record<string, { kind: 'start' | 'stop'; at: number }> = {}
    for (const row of state.profiles) {
      if (row.state === 'running')
        running[row.id] = (row.lastOpenedAt ?? row.createdAt) * 1000
      if (row.state === 'starting' || row.state === 'stopping')
        pending[row.id] = {
          kind: row.state === 'starting' ? 'start' : 'stop',
          at: Date.now(),
        }
    }
    useProfile.setState({
      profiles: state.profiles.map((row) => metaOf(row, folders)),
      proxies: [
        ...new Map(
          [...useProxy.getState().proxies, ...state.profiles.flatMap(proxyOf)].map(
            (proxy) => [proxy.id, proxy],
          ),
        ).values(),
      ],
      fingerprints: useFingerprint.getState().items,
      running,
      pending,
      startBusy: new Set([
        ...launchingIds.keys(),
        ...state.profiles.filter((row) => row.state === 'starting').map((row) => row.id),
      ]),
      folderRegistry: state.folders.map((row) => row.name),
      status: state.loading
        ? 'loading'
        : state.error && state.profiles.length === 0
          ? 'error'
          : 'ready',
      error: state.error,
      ...(connectionChanged
        ? {
            startFailed: {},
            failReasons: {},
            cancelling: new Set<string>(),
            cancelled: new Set<string>(),
            arrived: {},
            syncGroup: null,
          }
        : {}),
    })
  }
  const row = (id: string) => {
    const profile = workspace.state.profiles.find((item) => item.id === id)
    if (!profile) throw new Error(t('raccoon.commandPolicy.profileMissing'))
    return profile
  }
  function reportActionError(profile: BrowserWindow | undefined, error: unknown) {
    const limited =
      profile?.providerId === 'cloakbrowser' &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'rate_limited'
    toast.fail({
      title: t('raccoon.profileAdapter.actionFailed'),
      detail: error,
      action: limited
        ? {
            label: t('raccoon.cloakDiag.checkSeats'),
            run: () => {
              void showCloakSessionDiagnostics()
            },
          }
        : undefined,
    })
  }
  const groupId = (name: string) => {
    if (!name) return null
    const folder = workspace.state.folders.find((item) => item.name === name)
    if (!folder) throw new Error(t('raccoon.profileAdapter.folderMissing'))
    return folder.id
  }
  const edit = async (
    id: string,
    fields: Partial<Pick<BrowserWindow, 'name' | 'settings'>>,
  ) => {
    try {
      const profile = row(id)
      const nextName = fields.name ?? profile.name
      const baseSettings = fields.settings ?? profile.settings
      const nextSettings =
        fields.name !== undefined &&
        baseSettings.shardbrowser &&
        typeof baseSettings.shardbrowser === 'object' &&
        !Array.isArray(baseSettings.shardbrowser)
          ? {
              ...baseSettings,
              shardbrowser: {
                ...baseSettings.shardbrowser,
                name: nextName,
              },
            }
          : baseSettings
      await workspace.update({
        id,
        name: nextName,
        settings: nextSettings,
        proxyId: profile.proxyId ?? null,
        proxy: profile.proxy,
        proxyMode: profile.proxyMode,
        proxyPlugin: profile.proxyPlugin,
        proxyEndpoint: profile.proxyEndpoint,
        groupId: profile.groupId,
        ...preservedProfileMetadata(profile, useTags.getState().byProfile),
      })
      return true
    } catch (error) {
      toast.fail({ title: t('raccoon.profileAdapter.saveFailed'), detail: error })
      return false
    }
  }
  async function run(ids: string[], action: 'start' | 'stop', headless = false) {
    const failed: string[] = []
    if (action === 'start') {
      const starting = ids
        .map((id) => workspace.state.profiles.find((profile) => profile.id === id))
        .filter(
          (profile): profile is BrowserWindow => !!profile && profile.state !== 'running',
        )
      if (!(await confirmNativeDirect(starting))) return []
    }
    const total = ids.length
    const prog =
      action === 'start' && total > 1
        ? toast.progress({
            title: t('useProfile.startingMany', { done: 0, total }),
            total,
          })
        : null
    const quiet = total > 1
    const errors: { id: string; name: string; error: unknown }[] = []
    let skipped = 0
    let done = 0
    for (const id of ids) {
      try {
        const current = row(id)
        if (current.protected) {
          const answer = await askPassword({
            kind: 'ask',
            title:
              action === 'start'
                ? t('raccoon.profileAdapter.enterPasswordTitle', { name: current.name })
                : t('raccoon.profileAdapter.enterPasswordToSealTitle', {
                    name: current.name,
                  }),
            message: t('raccoon.profileAdapter.passwordRequiredMessage'),
            confirmLabel: action === 'start' ? t('commands.start') : t('commands.stop'),
            attempt: async ({ password }) => {
              if (action === 'start')
                await beginLaunch(id, () =>
                  workspace.start(id, password, true, headless),
                )
              else await workspace.stop(id, password)
            },
            onBusyCancel:
              action === 'start'
                ? () => {
                    void useProfile.getState().cancelStart(id, { now: true })
                  }
                : undefined,
          })
          if (!answer) {
            skipped += 1
            failed.push(id)
            done += 1
            prog?.update(done, t('useProfile.startingMany', { done, total }))
            continue
          }
        } else {
          if (action === 'start')
            await beginLaunch(id, () => workspace.start(id, undefined, true, headless))
          else await workspace.stop(id)
        }
      } catch (error) {
        if (action === 'start' && isLaunchCancelled(error)) {
          skipped += 1
          done += 1
          prog?.update(done, t('useProfile.startingMany', { done, total }))
          continue
        }
        const current = workspace.state.profiles.find((profile) => profile.id === id)
        failed.push(id)
        errors.push({ id, name: current?.name ?? id.slice(0, 8), error })
        if (action === 'start')
          useProfile.setState((state) => ({
            startFailed: { ...state.startFailed, [id]: Date.now() },
            failReasons: { ...state.failReasons, [id]: String(error) },
          }))
        if (!quiet) reportActionError(current, error)
      }
      done += 1
      prog?.update(done, t('useProfile.startingMany', { done, total }))
    }
    if (prog) {
      const started = Math.max(0, total - errors.length - skipped)
      prog.done({
        title: errors.length
          ? t('useProfile.startedManyFailed', {
              n: started,
              total,
              failed: errors.length,
            })
          : t('useProfile.startedMany', { n: started, total }),
        detail:
          errors
            .map((f) => `${f.name}: ${explainError(f.error) ?? String(f.error)}`)
            .join('\n') || undefined,
        failed: errors.length,
        action: errors.length
          ? {
              label: t('useProfile.selectFailed'),
              run: () => {
                const listed = selectVisible().indexById
                const shown = errors.map((f) => f.id).filter((id) => listed.has(id))
                if (shown.length === 0) return false
                useProfileUi.setState((s) => ({
                  selected: new Set(shown),
                  anchorId: shown[0],
                  tagPicker: s.tagPicker?.from === 'bar' ? null : s.tagPicker,
                }))
                return true
              },
            }
          : undefined,
      })
    } else if (action === 'stop' && quiet && errors.length > 0) {
      toast.fail({
        title: t('useProfile.stopManyFailed', { n: errors.length, total }),
        detail: errors
          .map((f) => `${f.name}: ${explainError(f.error) ?? String(f.error)}`)
          .join('\n'),
      })
    }
    return failed
  }
  async function bindProxy(
    id: string,
    proxyId: string | null,
    opts?: { quiet?: boolean },
  ) {
    try {
      const profile = row(id)
      await workspace.update({
        id,
        name: profile.name,
        settings: profile.settings,
        groupId: profile.groupId,
        ...preservedProfileMetadata(profile, useTags.getState().byProfile),
        ...profileProxyBinding(proxyId, profile),
      })
      return true
    } catch (error) {
      if (!opts?.quiet)
        toast.fail({
          title: t('raccoon.profileAdapter.assignProxyFailed'),
          detail: error,
        })
      return false
    }
  }
  async function assignPairs(pairs: AssignPair[]) {
    if (pairs.length === 0) return true
    const quiet = pairs.length > 1
    let done = 0
    const failedIds: string[] = []
    for (const pair of pairs) {
      if (await bindProxy(pair.profileId, pair.proxyId, { quiet })) done += 1
      else failedIds.push(pair.profileId)
    }
    if (quiet && failedIds.length > 0) {
      toast.fail({
        title: t('useProfile.assignSomeFailed', {
          failed: failedIds.length,
          total: pairs.length,
        }),
      })
    }
    if (done > 0) {
      toast.ok(
        done === 1
          ? t('useProfile.proxyAssignedOne')
          : t('useProfile.proxiesAssigned', { n: done }),
      )
    }
    return failedIds.length === 0
  }
  useProfile.setState({
    init: () => workspace.refresh(),
    reload: () => workspace.refresh(),
    startProcessPolling: () => () => {},
    loadForm: loadNativeProfileForm,
    unlockForm: loadNativeProfileFormUnlocked,
    saveProfile: async (form, opts) => {
      try {
        await saveNativeFormFields(form)
        return 'ok'
      } catch (error) {
        opts?.onFailed?.(error)
        toast.fail({ title: t('raccoon.profileAdapter.saveFailed'), detail: error })
        return 'failed'
      }
    },
    cloneProfile: async (id) => {
      try {
        await cloneNativeProfile(id)
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.cloneFailed'), detail: error })
      }
    },
    togglePin: async (profile) => {
      try {
        await pinNativeProfile(profile)
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.pinFailed'), detail: error })
      }
    },
    exportMany: async (ids) => {
      try {
        await exportNativeProfiles(ids)
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.exportFailed'), detail: error })
      }
    },
    importFromClipboard: async () => {
      try {
        await importNativeProfiles()
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.importFailed'), detail: error })
      }
    },
    regenerateFingerprints: regenerateNativeProfiles,
    prefetchForms: () => {},
    cancelStart: async (id) => {
      const current = useProfile.getState()
      if (!current.startBusy.has(id) || current.cancelling.has(id)) return
      useProfile.setState((state) => ({
        cancelling: new Set([...state.cancelling, id]),
      }))
      try {
        await launchCancel(id)
        await launchingIds.get(id)?.catch(() => {})
        await workspace.refresh().catch(() => {})
        const after = workspace.state.profiles.find((item) => item.id === id)
        if (!after || after.state === 'running') return
        useProfile.setState((state) => ({
          cancelled: new Set([...state.cancelled, id]),
        }))
        const existing = cancelledTimers.get(id)
        if (existing) clearTimeout(existing)
        cancelledTimers.set(
          id,
          setTimeout(() => {
            cancelledTimers.delete(id)
            useProfile.setState((state) => ({
              cancelled: new Set([...state.cancelled].filter((item) => item !== id)),
            }))
          }, 4000),
        )
      } catch (error) {
        await workspace.refresh().catch(() => {})
        toast.fail({
          title: t('raccoon.profileAdapter.cancelStartFailed'),
          detail: error,
        })
      } finally {
        useProfile.setState((state) => ({
          cancelling: new Set([...state.cancelling].filter((item) => item !== id)),
        }))
      }
    },
    startStop: async (profile, opts) => {
      const current = row(profile.id)
      const starting = current.state !== 'running'
      try {
        if (starting && !opts?.directChecked && !(await confirmNativeDirect([current])))
          return null
        if (current.protected) {
          const answer = await askPassword({
            kind: 'ask',
            title: starting
              ? t('raccoon.profileAdapter.enterPasswordTitle', { name: current.name })
              : t('raccoon.profileAdapter.enterPasswordToSealTitle', {
                  name: current.name,
                }),
            message: t('raccoon.profileAdapter.passwordRequiredMessage'),
            confirmLabel: starting ? t('commands.start') : t('commands.stop'),
            attempt: async ({ password }) => {
              if (starting)
                await beginLaunch(profile.id, () =>
                  workspace.start(profile.id, password, true),
                )
              else await workspace.stop(profile.id, password)
            },
            onBusyCancel: starting
              ? () => {
                  void useProfile.getState().cancelStart(profile.id, { now: true })
                }
              : undefined,
          })
          if (!answer) return null
        } else {
          if (starting)
            await beginLaunch(profile.id, () =>
              workspace.start(profile.id, undefined, true),
            )
          else await workspace.stop(profile.id)
        }
        const { startFailed, failReasons } = useProfile.getState()
        useProfile.setState({
          startFailed: Object.fromEntries(
            Object.entries(startFailed).filter(([id]) => id !== profile.id),
          ),
          failReasons: Object.fromEntries(
            Object.entries(failReasons).filter(([id]) => id !== profile.id),
          ),
        })
        return null
      } catch (error) {
        if (starting && isLaunchCancelled(error)) return null
        if (starting)
          useProfile.setState((state) => ({
            startFailed: { ...state.startFailed, [profile.id]: Date.now() },
            failReasons: { ...state.failReasons, [profile.id]: String(error) },
          }))
        reportActionError(current, error)
        return String(error)
      }
    },
    launchMany: (ids) => run(ids, 'start'),
    stopMany: (ids) => run(ids, 'stop'),
    bindProxy,
    assignPairs,
    assignProxies: (ids, proxies) =>
      assignPairs(
        ids.map((profileId, index) => ({
          profileId,
          proxyId: proxies[index % Math.max(1, proxies.length)] ?? null,
        })),
      ),
    renameProfile: (id, name) => edit(id, { name }),
    setNotes: async (id, note) => {
      const profile = workspace.state.profiles.find((item) => item.id === id)
      if (!profile) return false
      const ok = await edit(id, { settings: { ...profile.settings, note } })
      if (ok) forgetForm(id)
      return ok
    },
    setColor: async (id, color) => {
      try {
        await nativeProfileSetColor(id, color || null)
        forgetForm(id)
        await workspace.refresh()
        return true
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.saveFailed'), detail: error })
        return false
      }
    },
    moveMany: async (ids, name, opts) => {
      if (ids.length === 0) return true
      const currentProfiles = useProfile.getState().profiles
      const byId = new Map(currentProfiles.map((item) => [item.id, item]))
      const was = new Map<string, string>()
      const names = new Map<string, string>()
      for (const id of ids) {
        const meta = byId.get(id)
        if (meta) {
          was.set(id, meta.folder)
          names.set(id, meta.name)
        }
      }
      const todo = ids.filter((id) => was.has(id) && was.get(id) !== name)
      if (todo.length === 0) return true
      const wereSelected = todo.filter((id) => useProfileUi.getState().selected.has(id))
      try {
        await workspace.move(todo, groupId(name))
        if (!opts?.quiet) {
          const one = todo.length === 1
          const firstName = names.get(todo[0]) ?? ''
          const text = name
            ? one
              ? t('useProfile.movedOne', { name: firstName, f: name })
              : t('useProfile.movedMany', { n: todo.length, f: name })
            : one
              ? t('useProfile.movedOutOne', {
                  name: firstName,
                  f: was.get(todo[0]) ?? '',
                })
              : t('useProfile.movedOutMany', { n: todo.length })
          toast.undo(text, () => {
            void useProfile
              .getState()
              .restoreFolders(new Map(todo.map((id) => [id, was.get(id) ?? ''])))
              .then(() => {
                const listed = selectVisible().indexById
                const back = wereSelected.filter((id) => listed.has(id))
                if (back.length > 0) {
                  useProfileUi.setState((s) => ({
                    selected: new Set([...s.selected, ...back]),
                  }))
                }
              })
          })
        }
        return true
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.moveFolderFailed'), detail: error })
        return false
      }
    },
    restoreFolders: async (folders) => {
      const byFolder = new Map<string, string[]>()
      for (const [id, folder] of folders) {
        byFolder.set(folder, [...(byFolder.get(folder) ?? []), id])
      }
      await Promise.all(
        [...byFolder].map(([folder, ids]) =>
          useProfile.getState().moveMany(ids, folder, { quiet: true }),
        ),
      )
    },
    setProfileFolder: async (id, name) => {
      const current = useProfile.getState().profiles.find((item) => item.id === id)
      if (current && current.folder === name) {
        const who = current.name || id.slice(0, 8)
        toast.info(
          name
            ? t('useProfile.alreadyInFolder', { who, f: name })
            : t('useProfile.notInAnyFolder', { who }),
        )
        return
      }
      await useProfile.getState().moveMany([id], name)
    },
    deleteMany: moveNativeProfilesToTrash,
    deleteFolder: async (name) => {
      const activeConnectionId = workspace.state.connectionId
      const existing = workspace.state.folders.find((item) => item.name === name)
      const inFolder = existing
        ? workspace.state.profiles
            .filter((item) => item.groupId === existing.id)
            .map((item) => item.id)
        : []
      const count = inFolder.length
      const choice = await confirmModal({
        title: t('useProfile.deleteFolderTitle', { f: name }),
        message:
          count === 0
            ? t('useProfile.deleteEmptyFolder')
            : count === 1
              ? t('useProfile.deleteFolderWithOneProfile')
              : t('useProfile.deleteFolderWithProfiles', { count }),
        buttons:
          count > 0
            ? [
                { label: t('useProfile.deleteFolderCancel'), value: 'cancel' },
                { label: t('useProfile.deleteFolderKeepProfiles'), value: 'keep' },
                {
                  label: t('useProfile.deleteFolderDeleteProfiles'),
                  value: 'trash',
                  danger: true,
                },
              ]
            : [
                { label: t('useProfile.deleteEmptyFolderCancel'), value: 'cancel' },
                {
                  label: t('useProfile.deleteEmptyFolderConfirm'),
                  value: 'keep',
                  danger: true,
                },
              ],
      })
      const clearFolderView = () => {
        useViews.getState().renameFolder(name, 'all')
        const ui = useProfileUi.getState()
        if (ui.folder === name) ui.setFolder('all')
        if (ui.base?.folder === name)
          useProfileUi.setState({ base: { ...ui.base, folder: 'all' } })
      }
      if (choice === 'keep') {
        try {
          const id = groupId(name)
          if (id) await workspace.deleteFolder(id)
          clearFolderView()
          toast.ok(
            count === 0
              ? t('useProfile.folderDeleted', { f: name })
              : count === 1
                ? t('useProfile.folderRemovedOneProfileKept', { f: name })
                : t('useProfile.folderRemovedProfilesKept', { f: name, n: count }),
          )
        } catch (error) {
          toast.fail({
            title: t('useProfile.deleteFolderFailed', { f: name }),
            detail: error,
          })
        }
        return
      }
      if (choice !== 'trash') return
      const look = existing
        ? { color: existing.color ?? null, icon: existing.icon ?? 'folder' }
        : undefined
      const names = new Map(
        workspace.state.profiles.map((item) => [item.id, item.name] as const),
      )
      const moved = await moveNativeProfilesToTrash(inFolder, { quietUndo: true })
      if (moved.length < inFolder.length) {
        if (moved.length > 0) {
          toast.undo(
            moved.length === 1
              ? t('useProfile.movedToTrashOne', { name: names.get(moved[0]) ?? '' })
              : t('useProfile.movedToTrash', { n: moved.length }),
            () => {
              void restoreNativeProfilesFromTrash(moved)
            },
          )
        }
        return
      }
      try {
        const id = groupId(name)
        if (id) await workspace.deleteFolder(id)
        clearFolderView()
      } catch (error) {
        toast.fail({
          title: t('useProfile.folderKeptAfterTrashFailure', { f: name }),
          detail: error,
        })
        toast.undo(
          moved.length === 1
            ? t('useProfile.movedToTrashOne', { name: names.get(moved[0]) ?? '' })
            : t('useProfile.movedToTrash', { n: moved.length }),
          () => {
            void restoreNativeProfilesFromTrash(moved)
          },
        )
        return
      }
      toast.undo(
        moved.length === 1
          ? t('useProfile.folderDeletedWithOneProfile', { f: name })
          : t('useProfile.folderDeletedWithProfiles', { f: name, n: moved.length }),
        () => {
          if (workspace.state.connectionId !== activeConnectionId) return
          void (async () => {
            try {
              const recreated = await workspace.saveFolder(name, undefined, look)
              await restoreNativeProfilesFromTrash(moved, { quiet: true })
              if (
                workspace.state.connectionId === activeConnectionId &&
                moved.length > 0
              ) {
                await workspace.move(moved, recreated.id)
              }
              toast.ok(t('useTrash.restoredMany', { n: moved.length }))
            } catch (error) {
              toast.fail({
                title: t('useProfile.deleteFolderFailed', { f: name }),
                detail: error,
              })
            }
          })()
        },
      )
    },
    renameFolder: async (from, name) => {
      try {
        await workspace.saveFolder(name, groupId(from) ?? undefined)
        useViews.getState().renameFolder(from, name)
        useProfileUi.getState().followFolderRename(from, name)
        return true
      } catch (error) {
        toast.fail({ title: t('raccoon.profileAdapter.saveFolderFailed'), detail: error })
        return false
      }
    },
  })
  const headlessRunner = (ids: string[]) => run(ids, 'start', true)
  nativeHeadlessLauncher = headlessRunner
  project()
  const unsubscribe = workspace.subscribe(project)
  const unsubscribeProxies = useProxy.subscribe((state, previous) => {
    if (state.proxies !== previous.proxies) project()
  })
  const unsubscribeFingerprints = useFingerprint.subscribe((state, previous) => {
    if (state.items !== previous.items) useProfile.setState({ fingerprints: state.items })
  })
  const unsubscribeSpace = useRaccoonSpace.subscribe((state, previous) => {
    if (state.state !== previous.state || state.badges !== previous.badges) project()
  })
  return () => {
    if (nativeHeadlessLauncher === headlessRunner) nativeHeadlessLauncher = null
    for (const timer of cancelledTimers.values()) clearTimeout(timer)
    cancelledTimers.clear()
    unsubscribe()
    unsubscribeProxies()
    unsubscribeFingerprints()
    unsubscribeSpace()
  }
}
