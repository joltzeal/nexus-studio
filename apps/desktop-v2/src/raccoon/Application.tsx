import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Button, EmptyState, cn } from '@proxyshard/shardx-ui-kit'
import { ProfilesPage } from '../pages/profiles'
import {
  PreviewSidebar,
  type Section,
  type Profile,
  type ViewId,
} from '../raccoon-preview/sidebar'
import { leaveList, useProfileUi } from '../entities/profile/lib/useProfileUi'
import { useViews } from '../entities/profile/lib/views'
import { useTags } from '../entities/tag/lib/useTags'
import { ToastHost } from '../widgets/ToastHost/ToastHost'
import { ConfirmHost } from '../widgets/ConfirmHost/ConfirmHost'
import { PasswordHost } from '../widgets/PasswordHost/PasswordHost'
import { UnsavedGuard } from '../widgets/UnsavedGuard/UnsavedGuard'
import { PageHeader, PageBody } from '../widgets/PageHeader'
import { useT, type T } from '../shared/i18n'
import { useNav } from '../shared/model/navigation'
import { confirmLeave } from '../shared/model/unsaved'
import { toast } from '../shared/model/toast'
import { confirmModal } from '../shared/lib/confirm'
import { NativeFolderDialog } from './FolderDialog'
import './payment-verify/command'
import './profile-copy/command'
import './profile-clear-data/command'
import './plugins/sidebar-adapters'
import { BitBrowserGuide } from './BitBrowserGuide'
import { nativeFingerprintApi } from './fingerprint-api'
import {
  connectionSupportsChromiumBookmarks,
  connectionSupportsChromiumExtensions,
} from './shardbrowser-library-api'
import { useFingerprint } from '../entities/fingerprint/lib/useFingerprint'
import { useGpuCompat } from '../shared/model/gpuCompat'
import { useWorkspace, workspace } from './store'
import { kernelUpdates } from './kernel-updates'
import { KERNEL_UPDATE_CHECK_INTERVAL_MS } from './kernel-update'
import { nativeApi } from './api'
import { captureAutomationScope } from '../entities/automation/lib/scope'
import { useAppKeys } from '../features/commands'
import { usePluginCatalog, watchPluginCatalog } from './plugins/catalog'
import { watchExtensionUpdates } from '../entities/extension'
import { shellPadClass, titleBarOnMouseDown } from '../shared/lib/dragWindow'
import { ShellWindowControls } from '../widgets/WindowControls'
import { useThemeBridge } from '../shared/model/theme'
import { PluginUiRuntime } from './plugins/PluginUiRuntime'
import {
  cancelDetailNavigation,
  failDetailNavigation,
  pendingDetailNavigation,
  watchDetailNavigation,
} from './plugins/detail-navigation'
import { startAgentDeepLinks } from './plugins/agent-deep-links'
import { findDetailProfile } from './plugins/detail-profile'
import { selectNativeWorkspace } from './workspace-nav'
import { useLabUnlock } from './app-meta'
import {
  isLaboratoryLicensed,
  loadLaboratoryLicense,
  useLaboratoryLicense,
} from './laboratory-license'
import {
  NativeJoinTeamModal,
  NativePublishToTeamModal,
  NativeSelfHostGuideModal,
} from './team-sync/NativeTeamModals'
import { activeJoinedTeam, useRaccoonSpace, watchRaccoonSpace } from './team-sync/store'

const NativeTeamPage = lazy(() =>
  import('./team-sync/NativeTeamPage').then((m) => ({
    default: m.NativeTeamPage,
  })),
)

const FingerprintsPage = lazy(() =>
  import('../pages/fingerprints').then((m) => ({ default: m.FingerprintsPage })),
)
const BookmarksPage = lazy(() =>
  import('../pages/bookmarks').then((m) => ({ default: m.BookmarksPage })),
)
const ExtensionsPage = lazy(() =>
  import('../pages/extensions').then((m) => ({ default: m.ExtensionsPage })),
)
const TrashPage = lazy(() =>
  import('../pages/trash').then((m) => ({ default: m.TrashPage })),
)
const ProxiesPage = lazy(() =>
  import('../pages/proxies').then((m) => ({ default: m.ProxiesPage })),
)
const AutomationPage = lazy(() =>
  import('../pages/automation').then((m) => ({ default: m.AutomationPage })),
)
const AssistantPage = lazy(() =>
  import('../pages/assistant').then((m) => ({ default: m.AssistantPage })),
)
const PluginsPage = lazy(() =>
  import('../pages/plugins').then((m) => ({ default: m.PluginsPage })),
)
const PluginPage = lazy(() =>
  import('../pages/plugins/PluginPage').then((m) => ({ default: m.PluginPage })),
)
const RetainedAgentPage = lazy(() =>
  import('../pages/plugins/PluginPage').then((m) => ({ default: m.RetainedAgentPage })),
)
const NativeSettingsPage = lazy(() =>
  import('./Settings').then((m) => ({ default: m.NativeSettingsPage })),
)
const NativeProfileDialog = lazy(() =>
  import('./ProfileDialog').then((m) => ({ default: m.NativeProfileDialog })),
)
const NativePaymentVerifyDialog = lazy(() =>
  import('./payment-verify/PaymentVerifyDialog').then((m) => ({
    default: m.NativePaymentVerifyDialog,
  })),
)
const NativeProfileCopyDialog = lazy(() =>
  import('./profile-copy/ProfileCopyDialog').then((m) => ({
    default: m.NativeProfileCopyDialog,
  })),
)
const NativeClearLocalDataDialog = lazy(() =>
  import('./profile-clear-data/ClearLocalDataDialog').then((m) => ({
    default: m.NativeClearLocalDataDialog,
  })),
)
const NativeAttachProfileDialog = lazy(() =>
  import('./attach/AttachProfileDialog').then((m) => ({
    default: m.NativeAttachProfileDialog,
  })),
)
const NativeSaveTemplateDialog = lazy(() =>
  import('./SaveTemplateDialog').then((m) => ({
    default: m.NativeSaveTemplateDialog,
  })),
)
const CommandPalette = lazy(() =>
  import('../features/command-palette').then((m) => ({ default: m.CommandPalette })),
)
const AssistantHost = lazy(() =>
  import('../features/assistant/AssistantHost').then((m) => ({
    default: m.AssistantHost,
  })),
)
const ShortcutSheet = lazy(() =>
  import('../features/shortcuts').then((m) => ({ default: m.ShortcutSheet })),
)
const AssignProxiesHost = lazy(() =>
  import('../features/manage-profiles/ui/AssignProxiesHost').then((m) => ({
    default: m.AssignProxiesHost,
  })),
)
const ViewDialog = lazy(() =>
  import('../features/manage-views').then((m) => ({ default: m.ViewDialog })),
)

const VIEWS: Record<ViewId, string> = {
  running: 'builtin:running',
  direct: 'builtin:no-proxy',
  recent: 'builtin:recent',
}
function sectionLabel(t: T, section: Section): string {
  switch (section) {
    case 'proxies':
      return t('sidebar.navProxies')
    case 'fingerprints':
      return t('sidebar.navFingerprints')
    case 'extensions':
      return t('sidebar.navExtensions')
    case 'bookmarks':
      return t('sidebar.navBookmarks')
    case 'automation':
      return t('sidebar.navProjects')
    case 'assistant':
      return t('assistant.page.title')
    case 'plugins':
      return t('sidebar.navPlugins')
    case 'team':
      return t('raccoon.teamSync.teamPageTitle')
    case 'trash':
      return t('sidebar.navTrash')
    case 'settings':
      return t('sidebar.navSettings')
    default:
      return 'Raccoon'
  }
}

export function NativeApplication() {
  useAppKeys()
  useThemeBridge()
  const t = useT()
  const plugins = usePluginCatalog((current) => current.plugins)
  const activePluginId = usePluginCatalog((current) => current.activeId)
  const labUnlocked = useLabUnlock((current) => current.unlocked)
  const labStatus = useLaboratoryLicense((current) => current.status)
  const labLicensed = isLaboratoryLicensed(labStatus)
  const navigatingDetail = useRef<number | null>(null)
  useEffect(() => watchPluginCatalog(), [])
  useEffect(() => watchRaccoonSpace(), [])
  useEffect(() => startAgentDeepLinks(), [])
  useEffect(() => {
    void loadLaboratoryLicense().catch(() => {})
  }, [])
  const spaceState = useRaccoonSpace((current) => current.state)
  const activeTeam = activeJoinedTeam(spaceState)
  const state = useWorkspace()
  const [section, setSection] = useState<Section>(() => {
    const initial = useNav.getState().section
    return initial === 'proxyshard' ? 'settings' : initial
  })
  const folder = useProfileUi((s) => s.folder)
  const viewId = useProfileUi((s) => s.viewId)
  const views = useViews((s) => s.views)
  const connection = state.connections.find((row) => row.id === state.connectionId)
  const shardbrowser = connection?.providerId === 'shardbrowser'
  const supportsBookmarks = connectionSupportsChromiumBookmarks(connection)
  const supportsExtensions = connectionSupportsChromiumExtensions(connection)
  const chromiumLibraries = supportsBookmarks || supportsExtensions
  const bitbrowser = connection?.providerId === 'bitbrowser'
  useEffect(() => {
    if (state.loading) return
    let active = true
    const sync = () => {
      if (active)
        void kernelUpdates.sync(labLicensed ? state.connections : []).catch(() => {})
    }
    sync()
    const interval = setInterval(sync, KERNEL_UPDATE_CHECK_INTERVAL_MS)
    const progress = setInterval(() => {
      if (active && kernelUpdates.busy()) sync()
    }, 1500)
    return () => {
      active = false
      clearInterval(interval)
      clearInterval(progress)
    }
  }, [labLicensed, state.connections, state.loading])
  useEffect(() => {
    if (state.loading || !labLicensed) return
    const shardbrowser = state.connections.some(
      (row) => row.providerId === 'shardbrowser' && row.enabled,
    )
    if (!shardbrowser) return
    let active = true
    const sync = async () => {
      try {
        const status = (await nativeApi.call('shardbrowser_fingerprint_status')) as {
          phase: string
        }
        if (
          active &&
          !['checking', 'preparing', 'downloading', 'extracting', 'verifying'].includes(
            status.phase,
          )
        )
          await nativeApi.call('shardbrowser_fingerprint_sync')
      } catch {
        // Fingerprint sync is silent; the laboratory surfaces its status.
      }
    }
    const first = setTimeout(() => void sync(), 1200)
    const interval = setInterval(() => void sync(), KERNEL_UPDATE_CHECK_INTERVAL_MS)
    return () => {
      active = false
      clearTimeout(first)
      clearInterval(interval)
    }
  }, [labLicensed, state.connections, state.loading])
  useEffect(
    () =>
      watchDetailNavigation((request) => {
        const intentId = pendingDetailNavigation()?.intentId
        if (intentId === undefined) return
        if (navigatingDetail.current === intentId) return
        const current = () => pendingDetailNavigation()?.intentId === intentId
        const pluginId =
          request.kind === 'agent' || request.kind === 'account'
            ? 'studio.sales-agent'
            : request.kind === 'product'
              ? 'studio.products'
              : null
        if (pluginId && section === 'plugins' && activePluginId === pluginId) return
        if (
          pluginId &&
          !plugins.some(
            (plugin) =>
              plugin.id === pluginId && plugin.enabled && plugin.state !== 'available',
          )
        ) {
          if (usePluginCatalog.getState().loaded) {
            cancelDetailNavigation(intentId)
            toast.err(t('raccoon.shell.pluginNotInstalledOrEnabled'))
          }
          return
        }
        void (async () => {
          navigatingDetail.current = intentId
          if (!(await confirmLeave())) {
            if (current()) cancelDetailNavigation(intentId)
            return
          }
          if (!current()) return
          if (request.kind === 'window') {
            const profile = await findDetailProfile(request.id)
            if (!current()) return
            if (workspace.state.connectionId !== profile.connectionId)
              await workspace.select(profile.connectionId)
            if (!current()) return
            usePluginCatalog.setState({ activeId: null })
            setSection('profiles')
            useNav.setState({ section: 'profiles' })
            useProfileUi.getState().openPeek(profile.id)
            cancelDetailNavigation(intentId)
          } else {
            usePluginCatalog.setState({ activeId: pluginId })
            setSection('plugins')
            useNav.setState({ section: 'plugins' })
          }
        })()
          .catch((detail) =>
            failDetailNavigation(intentId, () =>
              toast.fail({ title: t('raccoon.shell.openLinkedRecordFailed'), detail }),
            ),
          )
          .finally(() => {
            if (navigatingDetail.current === intentId) navigatingDetail.current = null
          })
      }),
    [plugins, section, activePluginId, t],
  )
  useEffect(() => {
    if (!supportsExtensions || !connection?.enabled) return
    return watchExtensionUpdates()
  }, [connection?.id, connection?.enabled, supportsExtensions])
  useEffect(() => {
    const blocked =
      (section === 'fingerprints' && !shardbrowser) ||
      (section === 'extensions' && !supportsExtensions) ||
      (section === 'bookmarks' && !supportsBookmarks)
    if (state.loading || !blocked) return
    void useNav
      .getState()
      .setSection('profiles')
      .then((moved) => {
        if (moved) setSection('profiles')
      })
  }, [section, shardbrowser, supportsBookmarks, supportsExtensions, state.loading])
  useEffect(() => {
    if (connection?.providerId !== 'shardbrowser' || !connection.enabled) return
    let active = true
    useGpuCompat.setState({ caps: null, byId: {}, loaded: false, loading: false })
    void nativeFingerprintApi
      .list()
      .then((items) => {
        if (active) useFingerprint.setState({ items, status: 'ready', error: null })
      })
      .catch((error) => {
        if (active) useFingerprint.setState({ status: 'error', error: String(error) })
      })
    return () => {
      active = false
    }
  }, [connection?.id, connection?.providerId, connection?.enabled])
  useEffect(
    () =>
      useNav.subscribe((next, previous) => {
        if (next.section !== previous.section) {
          if (next.section !== 'plugins') {
            cancelDetailNavigation()
            usePluginCatalog.setState({ activeId: null })
          }
          setSection(next.section === 'proxyshard' ? 'settings' : next.section)
        }
      }),
    [],
  )
  const rows = useMemo<Profile[]>(
    () =>
      state.profiles.map((profile) => ({
        id: profile.id,
        providerId: profile.providerId,
        name: profile.name,
        folderId: profile.groupId,
        note: profile.settings.note,
        proxy: profile.proxyMode === 'direct' ? 'Direct' : 'Proxy',
        fingerprint: '',
        status:
          profile.state === 'running'
            ? 'running'
            : profile.state === 'stopped'
              ? 'stopped'
              : 'unknown',
        createdAt: profile.createdAt,
      })),
    [state.profiles],
  )
  useEffect(() => {
    let preferred: string | null = null
    try {
      preferred = localStorage.getItem('raccoon.v2.activeConnection')
    } catch {
      /* Use enabled ShardBrowser. */
    }
    void workspace
      .initialize(preferred)
      .catch((error) =>
        toast.fail({ title: t('raccoon.shell.workspaceLoadFailed'), detail: error }),
      )
  }, [t])
  const view = (Object.keys(VIEWS) as ViewId[]).find((id) => VIEWS[id] === viewId) ?? null
  const pending = state.operations.filter(
    (row) => !['committed', 'cancelled', 'failed'].includes(row.phase),
  )
  const hasActiveProfiles = state.profiles.some(
    (profile) =>
      profile.state === 'starting' ||
      profile.state === 'stopping' ||
      profile.state === 'running',
  )
  const pollDelay =
    section !== 'profiles'
      ? 20_000
      : pending.length > 0 || hasActiveProfiles
        ? 5_000
        : 10_000
  const isSalesAgentActive =
    section === 'plugins' && activePluginId === 'studio.sales-agent'
  const [salesAgentMounted, setSalesAgentMounted] = useState(isSalesAgentActive)
  useEffect(() => {
    if (isSalesAgentActive) setSalesAgentMounted(true)
  }, [isSalesAgentActive])
  useEffect(() => {
    if (state.loading) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const schedule = (wait = pollDelay) => {
      clearTimeout(timer)
      if (active && !document.hidden) timer = setTimeout(poll, wait)
    }
    const poll = async () => {
      if (!active || document.hidden) return
      await workspace.poll().catch(() => {})
      schedule()
    }
    const onVisibilityChange = () => {
      if (document.hidden) clearTimeout(timer)
      else schedule(0)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    schedule()
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [pollDelay, state.loading])
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return
    let active = true
    let stop: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ connectionId?: string | null }>(
          'raccoon://workspace-changed',
          (event) => {
            if (!active) return
            const targetConnectionId = event.payload?.connectionId
            if (targetConnectionId && targetConnectionId !== workspace.state.connectionId)
              return
            clearTimeout(timer)
            timer = setTimeout(() => {
              if (!active) return
              void workspace.poll().catch(() => {})
              void useTags.getState().reload()
            }, 120)
          },
        ),
      )
      .then((unlisten) => {
        if (!active) {
          unlisten()
          return
        }
        stop = unlisten
      })
      .catch(() => {})
    return () => {
      active = false
      clearTimeout(timer)
      stop?.()
    }
  }, [])
  async function navigate(next: Section) {
    const scope = captureAutomationScope()
    if (!(await confirmLeave())) return false
    if (!scope.current()) return false
    cancelDetailNavigation()
    usePluginCatalog.setState({ activeId: null })
    setSection(next)
    useNav.setState({ section: next })
    return true
  }
  async function openPlugin(id: string) {
    if (!(await navigate('plugins'))) return
    usePluginCatalog.setState({ activeId: id })
  }
  async function select(id: string) {
    try {
      await selectNativeWorkspace(id)
    } catch (error) {
      toast.fail({ title: t('raccoon.shell.workspaceLoadFailed'), detail: error })
    }
  }
  async function endOperation(id: string) {
    if (
      !(await confirmModal({
        title: t('raccoon.shell.endPendingOpTitle'),
        message: t('raccoon.shell.endPendingOpMessage'),
        confirmLabel: t('raccoon.shell.reconcileAndEnd'),
      }))
    )
      return
    await workspace
      .endOperation(id)
      .catch((error) =>
        toast.fail({ title: t('raccoon.shell.endOperationFailed'), detail: error }),
      )
  }
  return (
    <div
      data-shell
      className={cn(
        'relative isolate grid h-full grid-cols-[auto_minmax(0,1fr)] gap-panel overflow-hidden bg-bg-canvas',
        shellPadClass(),
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) titleBarOnMouseDown(event)
      }}
    >
      <PreviewSidebar
        native
        shardLibraries={chromiumLibraries}
        providerId={connection?.providerId ?? 'shardbrowser'}
        connectionId={state.connectionId}
        workspaces={state.connections
          .filter((row) => row.enabled)
          .map((row) => ({ id: row.id, name: row.name, initial: row.name.slice(0, 1) }))}
        onConnection={(id) => {
          void select(id)
        }}
        onProvider={() => {}}
        section={section}
        folderId={state.folders.find((row) => row.name === folder)?.id ?? null}
        viewId={view}
        customViewId={viewId && !view ? viewId : null}
        customViews={views
          .filter((row) => row.pinned)
          .map((row) => ({ id: row.id, name: row.name }))}
        profiles={rows}
        folders={state.folders.map((row) => ({
          id: row.id,
          name: row.name,
          providerId: connection?.providerId ?? 'shardbrowser',
        }))}
        plugins={plugins.filter(
          (plugin) => plugin.enabled && plugin.state !== 'available',
        )}
        activePluginId={activePluginId}
        onPlugin={(id) => {
          void openPlugin(id)
        }}
        onSection={(next) => {
          void navigate(next)
        }}
        onFolder={(id) => {
          void leaveList(() => {
            void navigate('profiles').then((ok) => {
              if (ok)
                useProfileUi
                  .getState()
                  .setFolder(state.folders.find((row) => row.id === id)?.name ?? 'all')
            })
          })
        }}
        onView={(id) => {
          void leaveList(() => {
            void navigate('profiles').then((ok) => {
              if (ok) useProfileUi.getState().applyView(VIEWS[id])
            })
          })
        }}
        onCustomView={(id) => {
          void leaveList(() => {
            void navigate('profiles').then((ok) => {
              if (ok) useProfileUi.getState().applyView(id)
            })
          })
        }}
        onNewFolder={() => {
          if (state.connectionId)
            useProfileUi.getState().setFolderDialog({ mode: 'create' })
        }}
      />
      <main
        data-section={section}
        className="page-ground flex min-w-0 flex-col overflow-hidden rounded-panel bg-bg-page"
      >
        {spaceState?.activeSpace.kind === 'team' &&
          (spaceState.status.state === 'revoked' ||
            spaceState.status.state === 'needs_invite') && (
            <div
              role="alert"
              className="mx-gutter mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-control bg-error-tint px-3 py-2 text-secondary text-error-text forced-edge"
            >
              <span>
                {spaceState.status.error ??
                  (spaceState.status.state === 'revoked'
                    ? t('raccoon.teamSync.revokedBannerText')
                    : t('raccoon.teamSync.needsInviteBannerText'))}
              </span>
              <div className="flex items-center gap-2">
                {spaceState.status.state === 'needs_invite' && activeTeam && (
                  <Button
                    size="3xsmall"
                    onClick={() =>
                      useRaccoonSpace
                        .getState()
                        .setJoinModal(true, `${activeTeam.server}#`)
                    }
                  >
                    {t('raccoon.teamSync.updateInviteButton')}
                  </Button>
                )}
                <Button
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  onClick={() => {
                    void useRaccoonSpace
                      .getState()
                      .switchSpace({ kind: 'personal' })
                      .catch((err) =>
                        toast.fail({
                          title: t('raccoon.teamSync.switchSpaceFailed'),
                          detail: err,
                        }),
                      )
                  }}
                >
                  {t('raccoon.teamSync.switchToPersonalButton')}
                </Button>
              </div>
            </div>
          )}
        {(salesAgentMounted || isSalesAgentActive) && (
          <Suspense fallback={null}>
            <RetainedAgentPage
              active={isSalesAgentActive}
              connectionId={state.connectionId}
              onManage={() => {
                cancelDetailNavigation()
                usePluginCatalog.setState({ activeId: null })
              }}
            />
          </Suspense>
        )}
        {isSalesAgentActive ? null : section === 'automation' ? (
          state.connectionId ? (
            <Suspense fallback={null}>
              <AutomationPage
                key={`${state.connectionId}:${captureAutomationScope().key}`}
              />
            </Suspense>
          ) : (
            <>
              <PageHeader title={t('sidebar.navProjects')} />
              <PageBody>
                <EmptyState title={t('raccoon.shell.selectWorkspace')} />
              </PageBody>
            </>
          )
        ) : section === 'assistant' ? (
          <Suspense fallback={null}>
            <AssistantPage />
          </Suspense>
        ) : section === 'plugins' ? (
          <Suspense fallback={null}>
            {activePluginId ? (
              <PluginPage
                key={`${activePluginId}:${activePluginId === 'studio.sales-agent' ? (state.connectionId ?? 'none') : 'global'}`}
                id={activePluginId}
                connectionId={state.connectionId}
                onManage={() => {
                  cancelDetailNavigation()
                  usePluginCatalog.setState({ activeId: null })
                }}
              />
            ) : (
              <PluginsPage
                onOpenPlugin={(id) => {
                  void openPlugin(id)
                }}
              />
            )}
          </Suspense>
        ) : section === 'settings' ? (
          <Suspense fallback={null}>
            <NativeSettingsPage />
          </Suspense>
        ) : section === 'team' ? (
          <Suspense fallback={null}>
            <NativeTeamPage />
          </Suspense>
        ) : section === 'trash' ? (
          <Suspense fallback={null}>
            <TrashPage />
          </Suspense>
        ) : section === 'proxies' ? (
          <Suspense fallback={null}>
            <ProxiesPage />
          </Suspense>
        ) : section === 'fingerprints' && shardbrowser ? (
          <Suspense fallback={null}>
            <FingerprintsPage key={connection?.id} />
          </Suspense>
        ) : section === 'extensions' && supportsExtensions ? (
          <Suspense fallback={null}>
            <ExtensionsPage key={connection?.id} />
          </Suspense>
        ) : section === 'bookmarks' && supportsBookmarks ? (
          <Suspense fallback={null}>
            <BookmarksPage key={connection?.id} />
          </Suspense>
        ) : section === 'profiles' ? (
          <>
            {state.error && (
              <div
                role="alert"
                className="flex items-center gap-3 px-gutter py-2 text-secondary text-error-text"
              >
                <span>{state.error}</span>
                <Button
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  onClick={() => {
                    void workspace.refresh().catch(() => {})
                  }}
                >
                  {t('raccoon.shell.recheck')}
                </Button>
              </div>
            )}
            {pending.length > 0 && (
              <div className="flex flex-col gap-2 px-gutter py-2 text-secondary">
                {pending.map((operation) => (
                  <div key={operation.id} className="flex items-center gap-3">
                    <span className="min-w-0 flex-1">
                      {operation.kind} / {operation.phase} {operation.message}
                    </span>
                    <Button
                      size="3xsmall"
                      mode="stroke"
                      variant="neutral"
                      onClick={() => {
                        void workspace.reconcile(operation.id).catch((error) =>
                          toast.fail({
                            title: t('raccoon.shell.reconcileFailed'),
                            detail: error,
                          }),
                        )
                      }}
                    >
                      {t('raccoon.shell.reconcile')}
                    </Button>
                    {['start', 'stop'].includes(operation.kind) &&
                      ['submitted', 'uncertain'].includes(operation.phase) && (
                        <Button
                          size="3xsmall"
                          mode="stroke"
                          variant="neutral"
                          onClick={() => {
                            void endOperation(operation.id)
                          }}
                        >
                          {t('raccoon.shell.reconcileAndEnd')}
                        </Button>
                      )}
                  </div>
                ))}
              </div>
            )}
            {state.connectionId ? (
              [
                'shardbrowser',
                'cloakbrowser',
                'bitbrowser',
                'adspower',
                'aliasmode',
                'camoufox',
              ].includes(connection?.providerId ?? '') ? (
                <ProfilesPage />
              ) : (
                <>
                  <PageHeader title={t('sidebar.allProfiles')} />
                  <PageBody>
                    <EmptyState
                      title={t('raccoon.shell.providerUnavailableTitle')}
                      hint={t('raccoon.shell.providerUnavailableHint')}
                    />
                  </PageBody>
                </>
              )
            ) : (
              <>
                <PageHeader title={t('sidebar.allProfiles')} />
                <PageBody>
                  {bitbrowser && !state.loading ? (
                    <BitBrowserGuide variant="empty" />
                  ) : (
                    <EmptyState
                      title={t('sidebar.configureConnection')}
                      hint={t('raccoon.shell.configureConnectionHint')}
                      actions={
                        <Button
                          size="xsmall"
                          onClick={() => {
                            void useNav
                              .getState()
                              .openSettings(labUnlocked ? 'laboratory' : 'other')
                          }}
                        >
                          {labUnlocked
                            ? t('raccoon.shell.openLaboratory')
                            : t('sidebar.connectionSettings')}
                        </Button>
                      }
                    />
                  )}
                </PageBody>
              </>
            )}
          </>
        ) : (
          <>
            <PageHeader title={sectionLabel(t, section)} />
            <PageBody>
              <EmptyState title={t('raccoon.shell.sectionUnavailable')} />
            </PageBody>
          </>
        )}
      </main>
      <PluginUiRuntime />
      <ToastHost />
      <ConfirmHost />
      <PasswordHost />
      <UnsavedGuard />
      <Suspense fallback={null}>
        <NativeProfileDialog />
      </Suspense>
      <NativeFolderDialog />
      <Suspense fallback={null}>
        <NativePaymentVerifyDialog />
      </Suspense>
      <Suspense fallback={null}>
        <NativeProfileCopyDialog />
      </Suspense>
      <Suspense fallback={null}>
        <NativeClearLocalDataDialog />
      </Suspense>
      <Suspense fallback={null}>
        <NativeAttachProfileDialog />
      </Suspense>
      <Suspense fallback={null}>
        <NativeSaveTemplateDialog />
      </Suspense>
      <Suspense fallback={null}>
        <ViewDialog />
      </Suspense>
      <Suspense fallback={null}>
        <AssignProxiesHost />
      </Suspense>
      <Suspense fallback={null}>
        <CommandPalette key={captureAutomationScope().key} />
      </Suspense>
      <Suspense fallback={null}>
        <AssistantHost />
      </Suspense>
      <Suspense fallback={null}>
        <ShortcutSheet />
      </Suspense>
      <NativeJoinTeamModal />
      <NativeSelfHostGuideModal />
      <NativePublishToTeamModal />
      <ShellWindowControls />
    </div>
  )
}
