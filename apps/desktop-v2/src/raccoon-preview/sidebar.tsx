import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  Badge,
  Button,
  CountRoll,
  IconButton,
  Kbd,
  NavItem,
  Tooltip,
  cn,
  useContextMenu,
  useRovingFocus,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { rowButtonHoverClass } from '../shared/ui/RowHoverActions'
import { ViewIcon } from '../shared/ui/ViewIcon'
import {
  leaveList,
  useAllViews,
  useFolderMeta,
  useProfile,
  useProfileUi,
  useRunningCount,
  useViewCounts,
  useViews,
  viewName,
} from '../entities/profile'
import { useProxy } from '../entities/proxy'
import { useFingerprint } from '../entities/fingerprint'
import { updatableCount, useExtensionUpdates } from '../entities/extension'
import { leaveEditor } from '../entities/automation'
import { deleteView } from '../features/manage-views'
import { LABEL_COLORS, labelColor, type LabelColorId } from '../shared/constants'
import { titleBarOnMouseDown } from '../shared/lib/dragWindow'
import { useNarrowWindow } from '../shared/hooks/useNarrowWindow'
import {
  isContextMenuKey,
  isMod,
  openContextMenuFromKeys,
  overlayHasKeyboard,
} from '../shared/lib/keyboard'
import { readDragIds } from '../shared/lib/profileDrag'
import { useKeyPrefs } from '../shared/model/keyPrefs'
import { useT } from '../shared/i18n'
import type { Section as AppSection } from '../shared/types'
import { usePalette } from '../features/command-palette'
import { ariaOf, capOf, menuItemsFor } from '../features/commands'
import { command, findCommand } from '../shared/commands'
import { useNav } from '../shared/model/navigation'
import { toast } from '../shared/model/toast'
import { confirmModal } from '../shared/lib/confirm'
import {
  FOLDER_CAP,
  useSidebarPrefs,
  type SidebarDomain,
} from '../widgets/Sidebar/prefs'
import { DomainRail } from '../raccoon/DomainRail'
import { PluginsDomainPanel } from '../raccoon/PluginsDomainPanel'
import { pluginApi } from '../raccoon/plugins/api'
import { PinnedGroup, SidebarGroup } from '../widgets/Sidebar/PinnedGroup'
import { useRailKey } from '../widgets/Sidebar/useRailKey'
import { APP_NAME, useAppVersion, useLabUnlock } from '../raccoon/app-meta'
import { formatDownloadRate, useAppUpdate } from '../raccoon/update'
import type { PluginView } from '../raccoon/plugins/types'
import { teamSyncApi } from '../raccoon/team-sync/api'
import {
  resolvePluginGate,
  serverHostOf,
  teamDisplayLabel,
} from '../raccoon/team-sync/rbac'
import { activeJoinedTeam, useRaccoonSpace } from '../raccoon/team-sync/store'
import { useAssistant } from '../raccoon/assistant/store'
import {
  AssistantIcon,
  ClockIcon,
  FolderAddIconApp,
  FolderIcon,
  FOLDER_ICON_GLYPHS,
  GlobeIcon,
  MoreIcon,
  NavAutomationIcon,
  NavBookmarksIcon,
  NavBrowsersIcon,
  NavExtensionsIcon,
  NavFingerprintsIcon,
  NavProxiesIcon,
  NavSettingsIcon,
  PlayIcon,
  SearchIcon,
  SidebarIcon,
  SpaceTeamIcon,
  UnfoldMoreIcon,
  UploadIcon,
} from '../shared/icons'

export type ProviderId =
  'adspower' | 'bitbrowser' | 'shardbrowser' | 'cloakbrowser' | 'aliasmode' | 'camoufox'
export type Section = Exclude<AppSection, 'proxyshard'>
export type ViewId = 'running' | 'direct' | 'recent'
export type Folder = { id: string; providerId: ProviderId; name: string }
export type Profile = {
  id: string
  providerId: ProviderId
  name: string
  folderId: string | null
  note: string
  proxy: string
  fingerprint: string
  status: 'running' | 'stopped' | 'unknown'
  createdAt: number
}

export const providers: {
  id: ProviderId
  name: string
  kind: string
  initial: string
}[] = [
  { id: 'adspower', name: 'AdsPower', kind: 'Local API', initial: 'A' },
  { id: 'bitbrowser', name: 'BitBrowser', kind: 'Local API', initial: 'B' },
  { id: 'shardbrowser', name: 'ShardBrowser', kind: 'Managed kernel', initial: 'S' },
  { id: 'cloakbrowser', name: 'CloakBrowser', kind: 'Managed kernel', initial: 'C' },
  { id: 'aliasmode', name: 'AliasMode', kind: 'Managed kernel', initial: 'M' },
  { id: 'camoufox', name: 'Camoufox', kind: 'Managed kernel', initial: 'F' },
]

type Props = {
  workspaces?: { id: string; name: string; initial: string }[]
  connectionId?: string | null
  onConnection?: (id: string) => void
  native?: boolean
  shardLibraries?: boolean
  providerId: ProviderId
  section: Section
  folderId: string | null
  viewId: ViewId | null
  customViewId: string | null
  customViews: { id: string; name: string }[]
  folders: Folder[]
  profiles: Profile[]
  plugins?: PluginView[]
  activePluginId?: string | null
  onPlugin?: (id: string) => void
  onProvider: (id: ProviderId) => void
  onSection: (section: Section) => void
  onFolder: (id: string | null) => void
  onView: (id: ViewId) => void
  onCustomView: (id: string) => void
  onNewFolder: () => void
}

function defaultFolderColor(name: string): LabelColorId {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return LABEL_COLORS[h % LABEL_COLORS.length].id
}

function moveDropped(ids: string[], folder: string) {
  if (ids.length === 1) void useProfile.getState().setProfileFolder(ids[0], folder)
  else void useProfile.getState().moveMany(ids, folder)
}

function useDropTarget(
  enabled: boolean,
  key: string,
  onDropProfiles: (ids: string[]) => void,
) {
  const dropActive = useProfileUi((s) => enabled && s.dropTarget === key)
  const setDropTarget = useProfileUi((s) => s.setDropTarget)
  if (!enabled) return {}
  return {
    dropActive,
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (!dropActive) setDropTarget(key)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropTarget(null)
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setDropTarget(null)
      const known = new Set(useProfile.getState().profiles.map((p) => p.id))
      const ids = readDragIds(e.dataTransfer).filter((id) => known.has(id))
      if (ids.length > 0) onDropProfiles(ids)
    },
  }
}

function useRailState(native: boolean, section: Section) {
  const chosen = useSidebarPrefs((s) => s.rail)
  const overPeek = useSidebarPrefs((s) => s.overPeek)
  const narrow = useNarrowWindow()
  const profilePeek = useProfileUi(
    (s) => native && narrow && section === 'profiles' && s.peekId !== null,
  )
  const proxyPeek = useProxy(
    (s) => native && narrow && section === 'proxies' && s.peekId !== null,
  )
  const fingerprintPeek = useFingerprint(
    (s) => native && narrow && section === 'fingerprints' && s.peekId !== null,
  )
  const byPeek = profilePeek || proxyPeek || fingerprintPeek
  return { rail: chosen || (byPeek && !overPeek), byPeek }
}

function countProfilesWords(t: ReturnType<typeof useT>, n: number): string {
  return n === 1 ? t('sidebar.countProfilesOne') : t('sidebar.countProfiles', { n })
}

const currentItem = (items: HTMLElement[]) =>
  items.find((el) => el.getAttribute('aria-current') === 'page')

function sectionToDomain(section: Section): SidebarDomain | null {
  if (section === 'profiles') return 'profiles'
  if (
    section === 'proxies' ||
    section === 'fingerprints' ||
    section === 'extensions' ||
    section === 'bookmarks'
  )
    return 'resources'
  if (section === 'plugins') return 'plugins'
  if (section === 'automation') return 'automation'
  return null
}

const DOMAIN_KEYS: Record<string, SidebarDomain> = {
  '1': 'profiles',
  '2': 'resources',
  '3': 'plugins',
  '4': 'automation',
}

function FolderRowItem({
  folder,
  native,
  rail,
  active,
  countValue,
  onOpen,
  onContextMenu,
}: {
  folder: Folder
  native: boolean
  rail: boolean
  active: boolean
  countValue?: number
  onOpen: () => void
  onContextMenu?: (e: React.MouseEvent) => void
}) {
  const t = useT()
  const look = useFolderMeta((s) => s.byName[folder.name])
  const drop = useDropTarget(native, folder.name, (ids) => moveDropped(ids, folder.name))
  const Glyph =
    native && look ? (FOLDER_ICON_GLYPHS[look.icon] ?? FolderIcon) : FolderIcon
  const color = native
    ? labelColor(look?.color ?? (rail ? defaultFolderColor(folder.name) : null))
    : undefined
  return (
    <NavItem
      size="small"
      data-folder={folder.name}
      title={rail ? undefined : folder.name}
      icon={
        <span
          data-folder-icon={look?.icon ?? 'folder'}
          className={cn('flex', color && 'text-(--label)')}
          style={color ? ({ '--label': color } as CSSProperties) : undefined}
        >
          <Glyph className="size-3.5" />
        </span>
      }
      label={folder.name}
      collapsed={rail}
      active={active}
      badge={
        countValue !== undefined ? (
          <span className="flex" data-count>
            <CountRoll value={countValue} />
          </span>
        ) : undefined
      }
      badgeLabel={
        countValue !== undefined ? countProfilesWords(t, countValue) : undefined
      }
      onClick={onOpen}
      onContextMenu={onContextMenu}
      {...drop}
    />
  )
}

function NativeViewsGroup({
  rail,
  section,
  viewId,
  customViewId,
  onSection,
  onView,
  onCustomView,
}: {
  rail: boolean
  section: Section
  viewId: ViewId | null
  customViewId: string | null
  onSection: (section: Section) => void
  onView: (id: ViewId) => void
  onCustomView: (id: string) => void
}) {
  const t = useT()
  const editView = useProfileUi((s) => s.editView)
  const setViewDialog = useProfileUi((s) => s.setViewDialog)
  const setPinned = useViews((s) => s.setPinned)
  const ctx = useContextMenu()
  const all = useAllViews()
  const activeViewId =
    viewId === 'running'
      ? 'builtin:running'
      : viewId === 'direct'
        ? 'builtin:no-proxy'
        : viewId === 'recent'
          ? 'builtin:recent'
          : customViewId
  const shown = useMemo(
    () =>
      all.filter(
        (v) => v.builtin || v.pinned || (section === 'profiles' && v.id === activeViewId),
      ),
    [all, section, activeViewId],
  )
  const counts = useViewCounts(shown)
  const ready = useProfile((s) => s.status === 'ready')

  return (
    <SidebarGroup id="views" label={t('sidebar.groupViews')} compact={rail}>
      {shown.map((v) => (
        <NavItem
          size="small"
          key={v.id}
          data-view={v.id}
          icon={<ViewIcon kind={v.icon} className="size-3.5" />}
          label={viewName(v, t)}
          collapsed={rail}
          active={section === 'profiles' && activeViewId === v.id}
          onClick={() => {
            if (v.id === 'builtin:running') onView('running')
            else if (v.id === 'builtin:no-proxy') onView('direct')
            else if (v.id === 'builtin:recent') onView('recent')
            else onCustomView(v.id)
          }}
          onContextMenu={
            v.builtin
              ? undefined
              : (e) =>
                  ctx.open(
                    e,
                    [
                      {
                        label: t('commands.editView'),
                        onSelect: () => {
                          void leaveList(() => {
                            editView(v.id)
                            onSection('profiles')
                          })
                        },
                      },
                      {
                        label: t('sidebar.viewRename'),
                        onSelect: () => setViewDialog({ mode: 'rename', id: v.id }),
                      },
                      v.pinned
                        ? {
                            label: t('sidebar.viewHide'),
                            onSelect: () => setPinned(v.id, false),
                          }
                        : {
                            label: t('sidebar.viewShow'),
                            onSelect: () => setPinned(v.id, true),
                          },
                      { type: 'separator' },
                      {
                        label: t('sidebar.viewDelete'),
                        onSelect: () => deleteView(v.id),
                        danger: true,
                      },
                    ],
                    { heading: v.name },
                  )
          }
          badge={
            ready ? (
              <span data-count className="flex">
                <CountRoll value={counts[v.id]} />
              </span>
            ) : undefined
          }
          badgeLabel={ready ? countProfilesWords(t, counts[v.id]) : undefined}
        />
      ))}
      {ctx.node}
    </SidebarGroup>
  )
}

export function PreviewSidebar({
  workspaces,
  connectionId,
  onConnection,
  native = false,
  shardLibraries = false,
  providerId,
  section,
  folderId,
  viewId,
  customViewId,
  customViews,
  folders,
  profiles,
  plugins = [],
  activePluginId = null,
  onPlugin,
  onProvider,
  onSection,
  onFolder,
  onView,
  onCustomView,
  onNewFolder,
}: Props) {
  const t = useT()
  useKeyPrefs((s) => s.singleKeys)
  const sidebarRef = useRef<HTMLElement>(null)
  useRovingFocus(sidebarRef, {
    selector: 'nav button:not([role="radio"]), [data-sidebar-footer] button',
    typeahead: true,
    initial: currentItem,
  })
  const { rail, byPeek } = useRailState(native, section)
  const toggleRail = () => {
    const prefs = useSidebarPrefs.getState()
    if (!rail) prefs.setRail(true)
    else {
      prefs.setRail(false)
      if (byPeek) prefs.setOverPeek(true)
    }
  }
  useRailKey(toggleRail)
  useEffect(() => {
    if (!byPeek && useSidebarPrefs.getState().overPeek)
      useSidebarPrefs.getState().setOverPeek(false)
  }, [byPeek])

  const folderMenu = useContextMenu()
  const workspaceMenu = useContextMenu()
  const spaceMenu = useContextMenu()

  const spaceState = useRaccoonSpace((s) => (native ? s.state : null))
  const activeTeam = activeJoinedTeam(spaceState)
  const personalServerUnjoined =
    native &&
    spaceState?.personalSync?.admin === true &&
    !spaceState.teams.some((team) => team.serverId === spaceState.personalSync?.serverId)
      ? spaceState.personalSync
      : null
  const visiblePlugins = useMemo(() => {
    if (!native || spaceState?.activeSpace.kind !== 'team') return plugins
    return plugins.filter(
      (plugin) => resolvePluginGate(plugin.id, spaceState.pluginGates, true).visible,
    )
  }, [native, plugins, spaceState])

  const ready = useProfile((s) => (native ? s.status === 'ready' : true))
  const nativeRunning = useRunningCount()
  const uiFolder = useProfileUi((s) => s.folder)
  const followFolderRename = useProfileUi((s) => s.followFolderRename)
  const extensionUpdateCount = useExtensionUpdates((s) =>
    native ? updatableCount(s.byId) : 0,
  )

  useEffect(() => {
    if (!native || !ready) return
    if (uiFolder !== 'all' && !folders.some((f) => f.name === uiFolder)) {
      followFolderRename(uiFolder, 'all')
    }
  }, [native, ready, folders, uiFolder, followFolderRename])

  const allDrop = useDropTarget(native, '__all__', (ids) => moveDropped(ids, ''))

  const updatePhase = useAppUpdate((state) => state.phase)
  const updateVersion = useAppUpdate((state) => state.version)
  const updateProgress = useAppUpdate((state) => state.progress)
  const updateSpeed = useAppUpdate((state) => state.speedBytesPerSecond)
  const updateError = useAppUpdate((state) => state.error)
  const assistantPending = useAssistant((s) =>
    s.sessions.reduce((sum, entry) => sum + entry.pendingApprovalCount, 0),
  )
  const assistantCmd = findCommand('assistant.toggle')
  const checkUpdate = useAppUpdate((state) => state.check)
  const installUpdate = useAppUpdate((state) => state.install)
  const tapVersion = useLabUnlock((state) => state.tap)
  const version = useAppVersion((state) => state.version)
  const upgrade = async () => {
    if (updatePhase !== 'ready') return
    const confirmed = await confirmModal({
      title: t('sidebar.updateRestartTitle'),
      message: t('sidebar.updateRestartMessage', { v: updateVersion ?? '' }),
      confirmLabel: t('sidebar.updateRestartConfirm'),
    })
    if (!confirmed) return
    await installUpdate().catch((error) =>
      toast.fail({ title: t('sidebar.updateInstallFailed'), detail: error }),
    )
  }

  const current = native
    ? (workspaces?.find((item) => item.id === connectionId) ?? {
        name: t('sidebar.configureConnection'),
        initial: 'R',
      })
    : providers.find((item) => item.id === providerId)!

  const item = (
    id: Section,
    label: string,
    icon: ReactNode,
    badge?: ReactNode,
    badgeLabel?: string,
  ) => {
    const go = findCommand(`nav.${id}`)
    return (
      <NavItem
        key={id}
        size="small"
        data-nav={id}
        icon={icon}
        label={label}
        shortcut={go ? capOf(go) : undefined}
        aria-keyshortcuts={go ? ariaOf(go) : undefined}
        active={section === id}
        badge={badge}
        badgeLabel={badgeLabel}
        onClick={() => {
          if (native && id === 'automation' && section === 'automation') {
            void leaveEditor().then((ok) => {
              if (ok) onSection(id)
            })
            return
          }
          onSection(id)
        }}
      />
    )
  }

  const count = (value: number) => (
    <span className="flex" data-count>
      <CountRoll value={value} />
    </span>
  )

  const total = profiles.length
  const running = native
    ? nativeRunning
    : profiles.filter((p) => p.status === 'running').length
  const countWords =
    running > 0
      ? total === 1
        ? t('sidebar.allProfilesRunningTooltipOne')
        : t('sidebar.allProfilesRunningTooltip', { total, n: running })
      : total === 1
        ? t('sidebar.allProfilesCountOne')
        : t('sidebar.allProfilesCountMany', { total })

  const currentFolder =
    section === 'profiles' && !viewId && !customViewId ? folderId : null
  const showShardLibraries = native
    ? shardLibraries
    : providerId === 'shardbrowser' ||
      providerId === 'cloakbrowser' ||
      providerId === 'aliasmode'

  const folderCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of profiles) {
      if (p.folderId) m.set(p.folderId, (m.get(p.folderId) ?? 0) + 1)
    }
    return m
  }, [profiles])

  const previewViews: { id: ViewId; name: string; icon: ReactNode; count: number }[] = [
    {
      id: 'running',
      name: t('views.running'),
      icon: <PlayIcon className="size-3.5" />,
      count: profiles.filter((profile) => profile.status === 'running').length,
    },
    {
      id: 'direct',
      name: t('views.noProxy'),
      icon: <GlobeIcon className="size-3.5" />,
      count: profiles.filter((profile) => profile.proxy === 'Direct').length,
    },
    {
      id: 'recent',
      name: t('views.recent'),
      icon: <ClockIcon className="size-3.5" />,
      count: Math.min(profiles.length, 10),
    },
  ]

  const workspaceItems: MenuItem[] = native
    ? [
        ...(workspaces ?? []).map((entry): MenuItem => ({
          type: 'radio',
          label: entry.name,
          checked: entry.id === connectionId,
          onSelect: () => onConnection?.(entry.id),
        })),
        ...((workspaces?.length ?? 0) > 0 ? [{ type: 'separator' } as MenuItem] : []),
        {
          label: t('sidebar.connectionSettings'),
          icon: <NavSettingsIcon className="size-3.5" />,
          onSelect: () => onSection('settings'),
        },
      ]
    : providers.map((provider): MenuItem => ({
        type: 'radio',
        label: provider.name,
        checked: provider.id === providerId,
        onSelect: () => onProvider(provider.id),
      }))

  const domain = useSidebarPrefs((s) => s.domain)
  const setDomain = useSidebarPrefs((s) => s.setDomain)
  const foldersOpen = useSidebarPrefs((s) => s.foldersOpen)
  const setFoldersOpen = useSidebarPrefs((s) => s.setFoldersOpen)
  const [pluginUpdates, setPluginUpdates] = useState<Record<string, string>>({})
  const scrollRef = useRef<HTMLElement>(null)
  const scrollOffsetsRef = useRef<Record<SidebarDomain, number>>({
    profiles: 0,
    resources: 0,
    plugins: 0,
    automation: 0,
  })
  const prevDomainRef = useRef<SidebarDomain>(domain)

  useEffect(() => {
    const mapped = sectionToDomain(section)
    if (mapped) setDomain(mapped)
  }, [section, setDomain])

  // Check real store update versions gently in native mode (no mock fallbacks).
  useEffect(() => {
    if (!native) return
    let active = true
    pluginApi
      .marketStatus()
      .then((status) => {
        if (!active) return
        const next: Record<string, string> = {}
        for (const entry of status.entries) {
          if (entry.state === 'update') next[entry.id] = entry.version
        }
        setPluginUpdates(next)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [native, visiblePlugins.length])

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    if (prevDomainRef.current !== domain) {
      prevDomainRef.current = domain
      scroller.scrollTop = scrollOffsetsRef.current[domain] ?? 0
    }
  }, [domain])

  const handleSelectDomain = (next: SidebarDomain) => {
    if (scrollRef.current) {
      scrollOffsetsRef.current[domain] = scrollRef.current.scrollTop
    }
    setDomain(next)
    if (rail) toggleRail()
  }

  // Mod+1..4 quick domain switching (mirrors useRailKey guards).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isMod(event) || event.shiftKey || event.altKey || event.defaultPrevented) return
      const target = DOMAIN_KEYS[event.key]
      if (!target) return
      if (overlayHasKeyboard()) return
      const el = event.target
      if (
        el instanceof HTMLElement &&
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      )
        return
      event.preventDefault()
      handleSelectDomain(target)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  const extRailBadge = false

  const pluginAlert = useMemo(
    () =>
      visiblePlugins.some(
        (plugin) => plugin.state === 'retrying' || plugin.state === 'starting',
      ),
    [visiblePlugins],
  )
  const pluginUpdateCount = useMemo(
    () => visiblePlugins.filter((plugin) => Boolean(pluginUpdates[plugin.id])).length,
    [pluginUpdates, visiblePlugins],
  )

  const cappedFolders = !foldersOpen && folders.length > FOLDER_CAP
  const shownFolders = cappedFolders
    ? folders.filter((f, i) => i < FOLDER_CAP || f.id === currentFolder)
    : folders
  const hiddenFolderCount = folders.length - shownFolders.length

  const runningRatio =
    ready && total > 0 ? Math.min(100, Math.round((running / total) * 100)) : 0

  const spaceLabel = activeTeam
    ? `${teamDisplayLabel(activeTeam, spaceState!.teams)} (${t('raccoon.teamSync.spaceTeamBadge')})`
    : t('raccoon.teamSync.personalSpaceSubtitle')

  const versionText = `v${version}`
  const versionTooltip =
    updatePhase === 'ready'
      ? t('sidebar.updateReadyLabel', { v: updateVersion ?? '' })
      : `${APP_NAME} ${versionText}`

  const spaceMenuItems: MenuItem[] = native
    ? [
        {
          type: 'radio',
          label: t('raccoon.teamSync.personalSpaceLabel'),
          checked: (spaceState?.activeSpace.kind ?? 'personal') === 'personal',
          onSelect: () => {
            void useRaccoonSpace
              .getState()
              .switchSpace({ kind: 'personal' })
              .catch((err) =>
                toast.fail({
                  title: t('raccoon.teamSync.switchSpaceFailed'),
                  detail: err,
                }),
              )
          },
        },
        ...(personalServerUnjoined
          ? [
              {
                type: 'radio',
                label: personalServerUnjoined.serverName,
                hint: serverHostOf(personalServerUnjoined.server),
                checked: false,
                onSelect: () => {
                  void teamSyncApi.teamEnterPersonalServer().catch((err) =>
                    toast.fail({
                      title: t('raccoon.teamSync.switchSpaceFailed'),
                      detail: err,
                    }),
                  )
                },
              } as MenuItem,
            ]
          : []),
        ...(spaceState?.teams ?? [])
          .filter((team) => !team.revoked && !team.needsInvite)
          .map((team): MenuItem => ({
            type: 'radio',
            label: teamDisplayLabel(team, spaceState!.teams),
            hint: serverHostOf(team.server),
            checked:
              spaceState?.activeSpace.kind === 'team' &&
              spaceState.activeSpace.id === team.id,
            onSelect: () => {
              void useRaccoonSpace
                .getState()
                .switchSpace({ kind: 'team', id: team.id })
                .catch((err) =>
                  toast.fail({
                    title: t('raccoon.teamSync.switchSpaceFailed'),
                    detail: err,
                  }),
                )
            },
          })),
        { type: 'separator' },
        ...(activeTeam
          ? [
              {
                label: activeTeam.admin
                  ? t('sidebar.spaceManage')
                  : t('sidebar.spaceAccess'),
                icon: <SpaceTeamIcon className="size-3.5" />,
                onSelect: () => onSection('team'),
              } as MenuItem,
            ]
          : []),
        {
          label: t('raccoon.teamSync.joinTeamButton'),
          onSelect: () =>
            requestAnimationFrame(() => useRaccoonSpace.getState().setJoinModal(true)),
        },
        {
          label: t('sidebar.spaceCreate'),
          onSelect: () =>
            requestAnimationFrame(() => useRaccoonSpace.getState().setGuideModal(true)),
        },
        {
          label: t('raccoon.teamSync.syncSettingsMenu'),
          icon: <NavSettingsIcon className="size-3.5" />,
          onSelect: () => {
            void useNav.getState().openSettings('sync')
          },
        },
      ]
    : []

  const domainTitle =
    domain === 'profiles'
      ? t('sidebar.domainProfiles')
      : domain === 'resources'
        ? t('sidebar.domainResources')
        : domain === 'plugins'
          ? t('sidebar.domainPlugins')
          : t('sidebar.domainAutomation')

  return (
    <aside
      ref={sidebarRef}
      data-region="sidebar"
      data-tour="sidebar"
      data-rail={rail || undefined}
      data-domain-active={domain}
      className={cn(
        'white-surface flex min-h-0 flex-row rounded-panel bg-bg-white-0',
        rail ? 'w-[52px]' : 'w-[280px]',
      )}
      onKeyDown={(e) => {
        const target =
          e.target instanceof HTMLElement && e.currentTarget.contains(e.target)
            ? e.target.closest<HTMLElement>('button')
            : null
        if (!target || !isContextMenuKey(e.nativeEvent)) return
        e.preventDefault()
        if (!e.repeat) openContextMenuFromKeys(target)
      }}
    >
      <DomainRail
        native={native}
        domain={domain}
        panelOpen={!rail}
        onSelectDomain={handleSelectDomain}
        appName={APP_NAME}
        spaceLabel={spaceLabel}
        onOpenSpaceMenu={
          native
            ? (anchor) =>
                spaceMenu.openFrom(anchor, spaceMenuItems, {
                  heading: t('raccoon.teamSync.switchSpaceHeading'),
                })
            : undefined
        }
        section={section}
        onSection={onSection}
        runningCount={ready ? running : 0}
        extensionUpdateCount={showShardLibraries ? extensionUpdateCount : 0}
        pluginCount={visiblePlugins.length}
        pluginAlert={pluginAlert}
        pluginUpdateCount={pluginUpdateCount}
        assistantPending={assistantPending}
        assistantShortcut={assistantCmd ? capOf(assistantCmd) : undefined}
        assistantAriaKey={assistantCmd ? ariaOf(assistantCmd) : undefined}
        showTeam={!!activeTeam}
        teamLabel={
          activeTeam?.admin ? t('sidebar.spaceManage') : t('sidebar.spaceAccess')
        }
        hasConnection={!native || Boolean(connectionId)}
        updateReady={updatePhase === 'ready'}
        versionLabel={versionTooltip}
        onVersionClick={() => {
          if (updatePhase === 'ready') {
            void upgrade()
            return
          }
          if (tapVersion()) void useNav.getState().openSettings('laboratory')
        }}
      />

      {!rail && (
        <div
          data-context-panel
          className="flex min-h-0 min-w-0 flex-1 flex-col rounded-r-panel bg-bg-white-0"
        >
          <div
            className="flex h-[52px] shrink-0 items-center gap-1 px-2"
            onMouseDown={titleBarOnMouseDown}
          >
            <Button
              variant="neutral"
              mode="ghost"
              contentAlign="start"
              static
              data-nav="workspace"
              aria-haspopup="menu"
              aria-description={t('sidebar.switchWorkspace')}
              className="h-[34px] min-w-0 flex-1 px-2 text-text-strong-950"
              rightIcon={
                <UnfoldMoreIcon
                  aria-hidden="true"
                  className="size-3.5 text-icon-soft-400"
                />
              }
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) =>
                workspaceMenu.openFrom(e.currentTarget, workspaceItems, {
                  heading: t('sidebar.switchWorkspace'),
                })
              }
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="grid size-[20px] shrink-0 place-items-center rounded-chip bg-bg-weak-50 text-micro font-semibold text-text-strong-950">
                  {current.initial}
                </span>
                <span className="truncate text-ui font-semibold text-text-strong-950">
                  {current.name}
                </span>
              </span>
            </Button>
            <IconButton
              size="3xsmall"
              tabIndex={-1}
              label={t('sidebar.collapse')}
              tooltipSide="bottom"
              shortcut={capOf(command('app.toggleSidebar'))}
              aria-keyshortcuts={ariaOf(command('app.toggleSidebar'))}
              icon={<SidebarIcon className="size-3.5" />}
              onClick={toggleRail}
            />
          </div>

          <div className="shrink-0 px-2 pb-2">
            <NavItem
              size="small"
              data-nav="search"
              data-tour="search"
              className="h-[32px]! border border-stroke-soft-200 shadow-xs"
              icon={<SearchIcon className="size-3.5" />}
              label={t('palette.search')}
              shortcut={capOf(command('app.palette'))}
              aria-keyshortcuts={ariaOf(command('app.palette'))}
              onClick={() => usePalette.getState().setOpen(true)}
              badge={<Kbd aria-hidden="true">{capOf(command('app.palette'))}</Kbd>}
            />
          </div>

          <nav
            ref={scrollRef}
            aria-label={t('sidebar.navLabel')}
            data-sidebar-scroll
            onScroll={(event) => {
              scrollOffsetsRef.current[domain] = event.currentTarget.scrollTop
            }}
            className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-2 pb-3 pt-1"
          >
            <div
              key={domain}
              className="flex flex-col gap-3 transition-opacity duration-(--motion-base) ease-out starting:opacity-0"
            >
            {domain === 'profiles' && (
              <>
                <div className="flex flex-col gap-0.5">
                  <NavItem
                    size="small"
                    data-nav="profiles"
                    icon={<NavBrowsersIcon className="size-3.5" />}
                    label={t('sidebar.allProfiles')}
                    shortcut={capOf(command('nav.profiles'))}
                    aria-keyshortcuts={ariaOf(command('nav.profiles'))}
                    active={
                      section === 'profiles' &&
                      folderId === null &&
                      !viewId &&
                      !customViewId
                    }
                    badge={
                      ready ? (
                        <>
                          <Tooltip content={countWords}>
                            <span
                              aria-hidden="true"
                              className="pointer-events-auto flex"
                              data-running-of={running > 0 ? '' : undefined}
                            >
                              {running > 0 && (
                                <span className="flex transition-opacity duration-(--motion-base) ease-out starting:opacity-0">
                                  <span
                                    data-running
                                    data-slot={'0'.repeat(String(total).length)}
                                    className="grid justify-items-end before:invisible before:content-[attr(data-slot)] before:[grid-area:1/1] *:[grid-area:1/1]"
                                  >
                                    <CountRoll value={running} />
                                  </span>
                                  /
                                </span>
                              )}
                              <span data-total className="flex">
                                <CountRoll value={total} />
                              </span>
                            </span>
                          </Tooltip>
                          <span className="sr-only">{countWords}</span>
                        </>
                      ) : undefined
                    }
                    onClick={() => onFolder(null)}
                    {...allDrop}
                  />
                </div>
                {native && <PinnedGroup compact={false} />}
                <div data-tour="views-folders" className="flex flex-col gap-3">
                  <SidebarGroup
                    id="folders"
                    label={t('sidebar.groupFolders')}
                    compact={false}
                    persist={native}
                    count={folders.length}
                    action={
                      <IconButton
                        label={t('sidebar.newFolder')}
                        size="3xsmall"
                        className={rowButtonHoverClass}
                        disabled={native && !connectionId}
                        data-new-folder=""
                        icon={<FolderAddIconApp className="size-3.5" />}
                        onClick={onNewFolder}
                      />
                    }
                  >
                    {shownFolders.map((folder) => (
                      <FolderRowItem
                        key={folder.id}
                        folder={folder}
                        native={native}
                        rail={false}
                        active={currentFolder === folder.id}
                        countValue={ready ? (folderCounts.get(folder.id) ?? 0) : undefined}
                        onOpen={() => onFolder(folder.id)}
                        onContextMenu={
                          native
                            ? (event) =>
                                folderMenu.open(
                                  event,
                                  menuItemsFor('rowMenu', 'folders', {
                                    ids: [folder.name],
                                  }),
                                  { heading: folder.name },
                                )
                            : undefined
                        }
                      />
                    ))}
                    {(foldersOpen
                      ? folders.length > FOLDER_CAP
                      : hiddenFolderCount > 0) && (
                      <NavItem
                        size="small"
                        {...(foldersOpen
                          ? { 'data-show-less': '' }
                          : { 'data-show-more': '' })}
                        aria-expanded={foldersOpen}
                        icon={<MoreIcon className="size-3.5" />}
                        label={
                          foldersOpen
                            ? t('sidebar.showLess')
                            : t('sidebar.showMore', { n: hiddenFolderCount })
                        }
                        onClick={() => setFoldersOpen(!foldersOpen)}
                      />
                    )}
                    {folders.length === 0 && (
                      <span className="px-2 py-1.5 text-secondary text-text-soft-400">
                        {t('sidebar.noFolders')}
                      </span>
                    )}
                  </SidebarGroup>
                  {native ? (
                    <NativeViewsGroup
                      rail={false}
                      section={section}
                      viewId={viewId}
                      customViewId={customViewId}
                      onSection={onSection}
                      onView={onView}
                      onCustomView={onCustomView}
                    />
                  ) : (
                    <SidebarGroup
                      id="views"
                      label={t('sidebar.groupViews')}
                      compact={false}
                      persist={false}
                    >
                      {previewViews.map((view) => (
                        <NavItem
                          key={view.id}
                          size="small"
                          icon={view.icon}
                          label={view.name}
                          active={section === 'profiles' && viewId === view.id}
                          badge={count(view.count)}
                          onClick={() => onView(view.id)}
                        />
                      ))}
                      {customViews.map((view) => (
                        <NavItem
                          key={view.id}
                          size="small"
                          icon={<NavBookmarksIcon className="size-3.5" />}
                          label={view.name}
                          active={section === 'profiles' && customViewId === view.id}
                          onClick={() => onCustomView(view.id)}
                        />
                      ))}
                    </SidebarGroup>
                  )}
                </div>
              </>
            )}

            {domain === 'resources' && (
              <div className="flex flex-col gap-1">
                <div className="px-2.5 pb-1 text-micro font-medium text-text-soft-400">
                  {domainTitle}
                </div>
                {item(
                  'proxies',
                  t('sidebar.navProxies'),
                  <NavProxiesIcon className="size-3.5" />,
                )}
                {providerId === 'shardbrowser' &&
                  item(
                    'fingerprints',
                    t('sidebar.navFingerprints'),
                    <NavFingerprintsIcon className="size-3.5" />,
                  )}
                {showShardLibraries &&
                  item(
                    'extensions',
                    extRailBadge
                      ? extensionUpdateCount === 1
                        ? t('sidebar.extensionsRailOne', { n: extensionUpdateCount })
                        : t('sidebar.extensionsRailMany', { n: extensionUpdateCount })
                      : t('sidebar.navExtensions'),
                    <NavExtensionsIcon className="size-3.5" />,
                    extensionUpdateCount > 0 ? (
                      <Badge data-update-count color="warning" size="small">
                        {extensionUpdateCount}
                      </Badge>
                    ) : undefined,
                    extensionUpdateCount > 0
                      ? extensionUpdateCount === 1
                        ? t('sidebar.extensionUpdatesOne', { n: extensionUpdateCount })
                        : t('sidebar.extensionUpdatesMany', { n: extensionUpdateCount })
                      : undefined,
                  )}
                {showShardLibraries &&
                  item(
                    'bookmarks',
                    t('sidebar.navBookmarks'),
                    <NavBookmarksIcon className="size-3.5" />,
                  )}
              </div>
            )}

            {domain === 'plugins' && (
              <PluginsDomainPanel
                native={native}
                plugins={visiblePlugins}
                activePluginId={section === 'plugins' ? activePluginId : null}
                centerActive={section === 'plugins' && !activePluginId}
                updateVersions={pluginUpdates}
                onOpenCenter={() => onSection('plugins')}
                onOpenPlugin={(id) => onPlugin?.(id)}
              />
            )}

            {domain === 'automation' && (
              <div className="flex flex-col gap-1">
                <div className="px-2.5 pb-1 text-micro font-medium text-text-soft-400">
                  {domainTitle}
                </div>
                {item(
                  'automation',
                  t('sidebar.navProjects'),
                  <NavAutomationIcon className="size-3.5" />,
                )}
                <NavItem
                  size="small"
                  icon={<AssistantIcon className="size-3.5" />}
                  label={t('assistant.sidebarLabel')}
                  active={section === 'assistant'}
                  shortcut={assistantCmd ? capOf(assistantCmd) : undefined}
                  aria-keyshortcuts={assistantCmd ? ariaOf(assistantCmd) : undefined}
                  badge={
                    assistantPending > 0 ? (
                      <Badge size="small" color="warning" variant="soft">
                        {String(assistantPending)}
                      </Badge>
                    ) : assistantCmd ? (
                      <Kbd aria-hidden="true">{capOf(assistantCmd)}</Kbd>
                    ) : undefined
                  }
                  onClick={() => onSection('assistant')}
                />
              </div>
            )}
            </div>
          </nav>

          <div
            data-context-footer
            className="mx-2 flex shrink-0 flex-col gap-2 border-t border-stroke-soft-200 py-2"
          >
            {domain === 'profiles' && ready && total > 0 && (
              <div className="flex flex-col gap-1 px-2" data-profile-ratio>
                <div className="flex items-center justify-between text-micro text-text-soft-400">
                  <span>{t('sidebar.profileRatioLabel')}</span>
                  <span className="tabular-nums text-text-sub-600">
                    {running} / {total}
                  </span>
                </div>
                <div className="flex h-[4px] overflow-hidden rounded-full bg-bg-weak-50">
                  {runningRatio > 0 && (
                    <span
                      aria-hidden="true"
                      className="h-full rounded-full bg-success-base transition-transform duration-(--motion-base) ease-out"
                      style={{ width: `${runningRatio}%` }}
                    />
                  )}
                </div>
              </div>
            )}
            {updatePhase === 'checking' || updatePhase === 'downloading' ? (
              <div className="flex h-[32px] min-w-0 items-center justify-center">
                <span
                  role="status"
                  aria-label={
                    updatePhase === 'checking'
                      ? t('sidebar.updateCheckingLabel')
                      : t('sidebar.updateDownloadingLabel', {
                          v: updateVersion ?? '',
                          detail: `${updateProgress === null ? '' : `${Math.round(updateProgress * 100)}%, `}${formatDownloadRate(updateSpeed)}`,
                        })
                  }
                  className="flex h-[28px] max-w-full items-center gap-1.5 rounded-full border border-primary-base/20 bg-primary-tint px-2.5 text-ui text-primary-text"
                >
                  <UploadIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate whitespace-nowrap">
                    {updatePhase === 'checking'
                      ? t('sidebar.updateChecking')
                      : t('sidebar.updateDownloading', {
                          detail: `${updateProgress === null ? '' : `${Math.round(updateProgress * 100)}% / `}${formatDownloadRate(updateSpeed)}`,
                        })}
                  </span>
                </span>
              </div>
            ) : (
              <div className="flex min-h-[20px] min-w-0 items-center justify-between gap-1.5 px-2 text-micro text-text-soft-400">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{activeTeam ? spaceLabel : APP_NAME}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <Tooltip content={t('sidebar.labUnlockTip')} side="top">
                    <span
                      className="tabular-nums text-text-soft-400"
                      data-version
                      onClick={() => {
                        if (tapVersion())
                          void useNav.getState().openSettings('laboratory')
                      }}
                    >
                      {versionText}
                    </span>
                  </Tooltip>
                  {(updatePhase === 'ready' || updatePhase === 'installing') && (
                    <Button
                      size="3xsmall"
                      mode="lighter"
                      variant="neutral"
                      aria-label={t('sidebar.updateReadyLabel', {
                        v: updateVersion ?? '',
                      })}
                      className="rounded-full border border-primary-base/20 !bg-primary-tint !text-ui !text-primary-text"
                      isLoading={updatePhase === 'installing'}
                      onClick={() => void upgrade()}
                    >
                      {updatePhase === 'installing'
                        ? t('sidebar.updateInstalling')
                        : t('sidebar.updateInstallVersion', { v: updateVersion ?? '' })}
                    </Button>
                  )}
                  {updatePhase === 'error' && (
                    <Tooltip
                      content={updateError ?? t('sidebar.updateRetryLabel')}
                      side="top"
                    >
                      <Button
                        size="3xsmall"
                        mode="lighter"
                        variant="error"
                        aria-label={t('sidebar.updateRetryLabel')}
                        className="rounded-full"
                        onClick={() => void checkUpdate()}
                      >
                        {t('sidebar.updateRetry')}
                      </Button>
                    </Tooltip>
                  )}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
      {folderMenu.node}
      {workspaceMenu.node}
      {spaceMenu.node}
    </aside>
  )
}
