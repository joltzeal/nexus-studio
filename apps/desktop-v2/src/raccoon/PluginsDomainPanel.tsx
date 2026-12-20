import { useMemo, useRef, useState } from 'react'
import {
  Badge,
  IconButton,
  Input,
  NavItem,
  Tooltip,
  cn,
  useContextMenu,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  AddIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockedIcon,
  NavShopIcon,
} from '../shared/icons'
import { rowButtonHoverClass } from '../shared/ui/RowHoverActions'
import { clip } from '../shared/lib/clipboard'
import { confirmModal } from '../shared/lib/confirm'
import { toast } from '../shared/model/toast'
import { useT } from '../shared/i18n'
import {
  useSidebarPrefs,
  type PluginGroupPref,
} from '../widgets/Sidebar/prefs'
import { SidebarGroup } from '../widgets/Sidebar/PinnedGroup'
import type { PluginUiSidebarPanel } from '@nexus/plugin-sdk/ui'
import { pluginApi } from './plugins/api'
import { refreshPluginCatalog } from './plugins/catalog'
import { PluginNavigationIcon } from './plugins/PluginNavigationIcon'
import { usePluginSidebarBadge } from './plugins/sidebar-badge'
import {
  canExpandSidebarPanel,
  PluginSidebarPanel,
  SidebarPanelBadge,
  useRegisteredSidebarPanel,
} from './plugins/sidebar-panel'
import type { PluginView } from './plugins/types'

function pluginStateLabel(t: ReturnType<typeof useT>, state: PluginView['state']) {
  if (state === 'running') return t('sidebar.pluginStateRunning')
  if (state === 'starting') return t('sidebar.pluginStateStarting')
  if (state === 'retrying') return t('sidebar.pluginStateRetrying')
  if (state === 'unlicensed') return t('sidebar.pluginStateUnlicensed')
  return t('sidebar.pluginStateAvailable')
}

function PluginRow({
  plugin,
  active,
  expanded,
  updateVersion,
  onOpen,
  onToggleExpand,
  onMenu,
}: {
  plugin: PluginView
  active: boolean
  expanded: boolean
  updateVersion?: string
  onOpen: () => void
  onToggleExpand: () => void
  onMenu: (anchor: HTMLElement | null, event?: React.MouseEvent) => void
}) {
  const t = useT()
  const badge = usePluginSidebarBadge(plugin)
  const fallbackPanel = useRegisteredSidebarPanel(plugin.id)
  const expandable = canExpandSidebarPanel(plugin, fallbackPanel)
  const [liveBadge, setLiveBadge] = useState<PluginUiSidebarPanel['badge'] | null>(null)
  const storageLabel =
    plugin.permissions.storage === 'private'
      ? t('sidebar.pluginStoragePrivate')
      : t('sidebar.pluginStorageNone')
  const tipLines = [
    `${plugin.name} ${t('sidebar.pluginVersionInfo', { v: plugin.version })}`,
    `${pluginStateLabel(t, plugin.state)} / ${storageLabel}`,
    updateVersion ? t('sidebar.pluginUpdateAvailable', { v: updateVersion }) : null,
    plugin.lastError ? plugin.lastError : null,
  ].filter(Boolean)

  // Only show a status indicator when attention is genuinely needed.
  const stateGlyph =
    plugin.state === 'unlicensed' ? (
      <LockedIcon className="size-3.5 shrink-0 text-text-soft-400" />
    ) : plugin.state === 'retrying' || plugin.state === 'starting' ? (
      <span
        aria-hidden="true"
        className="size-[6px] shrink-0 animate-pulse rounded-full bg-warning-base forced-content"
      />
    ) : plugin.lastError ? (
      <span
        aria-hidden="true"
        className="size-[6px] shrink-0 rounded-full bg-warning-base forced-content"
      />
    ) : null

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col',
        expandable && expanded && 'mb-1',
      )}
    >
      <div
        className={cn(
          'group/plugin flex h-[28px] min-w-0 items-center rounded-control transition-hover',
          active
            ? 'bg-bg-hover text-text-strong-950'
            : expandable && expanded
              ? 'bg-bg-weak-50 text-text-strong-950'
              : 'text-text-sub-600 hover:bg-bg-hover hover:text-text-strong-950',
        )}
        onContextMenu={(event) => onMenu(null, event)}
      >
        <Tooltip content={tipLines.join('\n')} side="right">
          {/* eslint-disable-next-line no-restricted-syntax -- primary plugin row button aligned strictly on the shared 8px left icon axis */}
          <button
            type="button"
            data-plugin={plugin.id}
            aria-current={active ? 'page' : undefined}
            onClick={onOpen}
            className={cn(
              'flex h-full min-w-0 flex-1 items-center gap-[8px] rounded-control pl-[8px] text-left text-ui focus-ring',
              expandable ? 'pr-1' : 'pr-[8px]',
              (active || (expandable && expanded)) && 'font-medium',
            )}
          >
            <span
              className={cn(
                'flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5',
                active || (expandable && expanded)
                  ? 'text-icon-strong-950'
                  : 'text-icon-soft-400',
              )}
            >
              <PluginNavigationIcon plugin={plugin} className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate">{plugin.name}</span>
            {(updateVersion || badge || liveBadge || stateGlyph) && (
              <span className="flex shrink-0 items-center gap-1.5 text-micro tabular-nums text-text-soft-400">
                {updateVersion && (
                  <Badge color="information" size="small">
                    {t('sidebar.pluginUpdateBadge')}
                  </Badge>
                )}
                {badge ?? <SidebarPanelBadge badge={liveBadge} />}
                {stateGlyph}
              </span>
            )}
          </button>
        </Tooltip>
        {expandable && (
          <Tooltip
            content={
              expanded
                ? t('sidebar.pluginCollapseItem', { name: plugin.name })
                : t('sidebar.pluginExpandItem', { name: plugin.name })
            }
            side="right"
          >
            {/* eslint-disable-next-line no-restricted-syntax -- quiet right-aligned disclosure chevron matching Quire/Atrium hierarchy */}
            <button
              type="button"
              tabIndex={-1}
              data-expand-plugin={plugin.id}
              aria-expanded={expanded}
              aria-label={
                expanded
                  ? t('sidebar.pluginCollapseItem', { name: plugin.name })
                  : t('sidebar.pluginExpandItem', { name: plugin.name })
              }
              onClick={(event) => {
                event.stopPropagation()
                onToggleExpand()
              }}
              className="mr-[4px] flex size-[22px] shrink-0 items-center justify-center rounded-control text-icon-soft-400 focus-ring transition-hover hover:bg-bg-active hover:text-icon-strong-950"
            >
              {expanded ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </button>
          </Tooltip>
        )}
      </div>
      {expandable && expanded && (
        <PluginSidebarPanel
          plugin={plugin}
          fallback={fallbackPanel}
          onOpenPlugin={() => onOpen()}
          onBadge={setLiveBadge}
        />
      )}
    </div>
  )
}

export function PluginsDomainPanel({
  native,
  plugins,
  activePluginId,
  centerActive,
  updateVersions,
  onOpenCenter,
  onOpenPlugin,
}: {
  native: boolean
  plugins: PluginView[]
  activePluginId: string | null
  centerActive: boolean
  updateVersions: Record<string, string>
  onOpenCenter: () => void
  onOpenPlugin: (id: string) => void
}) {
  const t = useT()
  const ctx = useContextMenu()
  const groupCtx = useContextMenu()
  const [creatingGroup, setCreatingGroup] = useState(false)
  const [groupDraft, setGroupDraft] = useState('')
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const newGroupInputRef = useRef<HTMLInputElement>(null)

  const pinnedIds = useSidebarPrefs((s) => s.pinnedPlugins)
  const expandedIds = useSidebarPrefs((s) => s.expandedPlugins)
  const pluginGroups = useSidebarPrefs((s) => s.pluginGroups)
  const pluginGroupById = useSidebarPrefs((s) => s.pluginGroupById)
  const togglePinnedPlugin = useSidebarPrefs((s) => s.togglePinnedPlugin)
  const movePinnedPlugin = useSidebarPrefs((s) => s.movePinnedPlugin)
  const toggleExpandedPlugin = useSidebarPrefs((s) => s.toggleExpandedPlugin)
  const createPluginGroup = useSidebarPrefs((s) => s.createPluginGroup)
  const renamePluginGroup = useSidebarPrefs((s) => s.renamePluginGroup)
  const deletePluginGroup = useSidebarPrefs((s) => s.deletePluginGroup)
  const togglePluginGroup = useSidebarPrefs((s) => s.togglePluginGroup)
  const setAllPluginGroupsOpen = useSidebarPrefs((s) => s.setAllPluginGroupsOpen)
  const setPluginGroup = useSidebarPrefs((s) => s.setPluginGroup)
  const forgetPlugin = useSidebarPrefs((s) => s.forgetPlugin)

  const pluginById = useMemo(
    () => new Map(plugins.map((plugin) => [plugin.id, plugin])),
    [plugins],
  )
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds])
  const pinnedList = useMemo(
    () =>
      pinnedIds
        .map((id) => pluginById.get(id))
        .filter((item): item is PluginView => Boolean(item)),
    [pinnedIds, pluginById],
  )

  const validGroupIds = useMemo(
    () => new Set(pluginGroups.map((group) => group.id)),
    [pluginGroups],
  )
  const ungroupedList = useMemo(
    () =>
      plugins.filter((plugin) => {
        if (pinnedSet.has(plugin.id)) return false
        const gid = pluginGroupById[plugin.id]
        return !gid || !validGroupIds.has(gid)
      }),
    [plugins, pinnedSet, pluginGroupById, validGroupIds],
  )

  const anyGroupOpen = pluginGroups.some((group) => group.open)
  const updateCount = Object.keys(updateVersions).length

  const submitNewGroup = () => {
    const name = groupDraft.trim()
    if (name) createPluginGroup(name)
    setGroupDraft('')
    setCreatingGroup(false)
  }

  const submitRenameGroup = (id: string) => {
    const name = renameDraft.trim()
    if (name) renamePluginGroup(id, name)
    setRenamingGroupId(null)
    setRenameDraft('')
  }

  const openPluginMenu = (
    plugin: PluginView,
    anchor: HTMLElement | null,
    event?: React.MouseEvent,
  ) => {
    const pinIndex = pinnedIds.indexOf(plugin.id)
    const isPinned = pinIndex !== -1
    const currentGroup = pluginGroupById[plugin.id] ?? null
    const items: MenuItem[] = [
      {
        label: t('sidebar.pluginOpen'),
        onSelect: () => onOpenPlugin(plugin.id),
      },
      {
        label: isPinned
          ? t('sidebar.unpinPlugin', { name: plugin.name })
          : t('sidebar.pinPlugin', { name: plugin.name }),
        onSelect: () => togglePinnedPlugin(plugin.id),
      },
      ...(isPinned
        ? [
            ...(pinIndex > 0
              ? [
                  {
                    label: t('sidebar.pluginMoveToTop'),
                    onSelect: () => movePinnedPlugin(plugin.id, 'top'),
                  } as MenuItem,
                  {
                    label: t('sidebar.pluginMoveUp'),
                    onSelect: () => movePinnedPlugin(plugin.id, 'up'),
                  } as MenuItem,
                ]
              : []),
            ...(pinIndex < pinnedIds.length - 1
              ? [
                  {
                    label: t('sidebar.pluginMoveDown'),
                    onSelect: () => movePinnedPlugin(plugin.id, 'down'),
                  } as MenuItem,
                ]
              : []),
          ]
        : []),
      ...(pluginGroups.length > 0
        ? [
            { type: 'separator' } as MenuItem,
            ...pluginGroups.map((group): MenuItem => ({
              type: 'radio',
              label: `${t('sidebar.pluginMoveToGroup')}: ${group.name}`,
              checked: currentGroup === group.id,
              onSelect: () => setPluginGroup(plugin.id, group.id),
            })),
            ...(currentGroup && validGroupIds.has(currentGroup)
              ? [
                  {
                    label: t('sidebar.pluginRemoveFromGroup'),
                    onSelect: () => setPluginGroup(plugin.id, null),
                  } as MenuItem,
                ]
              : []),
          ]
        : []),
      { type: 'separator' },
      {
        label: t('sidebar.pluginCopyId'),
        onSelect: () => {
          void clip
            .write(plugin.id)
            .then(() => toast.ok(t('kit.copied')))
            .catch((error) =>
              toast.fail({ title: t('copyField.failed'), detail: error }),
            )
        },
      },
      ...(plugin.lastError
        ? [
            {
              label: t('sidebar.pluginErrorDetail'),
              onSelect: () => {
                void confirmModal({
                  title: t('sidebar.pluginErrorTitle', { name: plugin.name }),
                  message: plugin.lastError ?? '',
                  confirmLabel: t('confirm.cancel'),
                })
              },
            } as MenuItem,
          ]
        : []),
      ...(plugin.licenseRequired || plugin.state === 'unlicensed'
        ? [
            {
              label: t('sidebar.pluginManageLicense'),
              onSelect: () => onOpenCenter(),
            } as MenuItem,
          ]
        : []),
      ...(native
        ? [
            { type: 'separator' } as MenuItem,
            {
              label: t('sidebar.pluginUninstall'),
              danger: true,
              onSelect: () => {
                void confirmModal({
                  title: t('sidebar.pluginUninstallTitle'),
                  message: t('sidebar.pluginUninstallConfirm', { name: plugin.name }),
                  confirmLabel: t('sidebar.pluginUninstall'),
                  danger: true,
                }).then((ok) => {
                  if (!ok) return
                  void pluginApi
                    .uninstall(plugin.id)
                    .then(() => {
                      forgetPlugin(plugin.id)
                      void refreshPluginCatalog()
                    })
                    .catch((error) =>
                      toast.fail({
                        title: t('sidebar.pluginUninstallFailed', {
                          name: plugin.name,
                        }),
                        detail: error,
                      }),
                    )
                })
              },
            } as MenuItem,
          ]
        : []),
    ]
    if (anchor) ctx.openFrom(anchor, items, { heading: plugin.name })
    else if (event) ctx.open(event, items, { heading: plugin.name })
  }

  const openGroupMenu = (group: PluginGroupPref, event: React.MouseEvent) => {
    const items: MenuItem[] = [
      {
        label: t('sidebar.pluginRenameGroup'),
        onSelect: () => {
          setRenamingGroupId(group.id)
          setRenameDraft(group.name)
        },
      },
      { type: 'separator' },
      {
        label: t('sidebar.pluginDeleteGroup'),
        danger: true,
        onSelect: () => {
          void confirmModal({
            title: t('sidebar.pluginDeleteGroupTitle'),
            message: t('sidebar.pluginDeleteGroupConfirm', { name: group.name }),
            confirmLabel: t('sidebar.pluginDeleteGroup'),
            danger: true,
          }).then((ok) => {
            if (ok) deletePluginGroup(group.id)
          })
        },
      },
    ]
    groupCtx.open(event, items, { heading: group.name })
  }

  const expandedSet = useMemo(() => new Set(expandedIds), [expandedIds])
  const renderRow = (plugin: PluginView) => (
    <PluginRow
      key={plugin.id}
      plugin={plugin}
      active={activePluginId === plugin.id}
      expanded={expandedSet.has(plugin.id)}
      updateVersion={updateVersions[plugin.id]}
      onOpen={() => onOpenPlugin(plugin.id)}
      onToggleExpand={() => toggleExpandedPlugin(plugin.id)}
      onMenu={(anchor, event) => openPluginMenu(plugin, anchor, event)}
    />
  )

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-1 px-1.5">
        <span className="text-micro font-medium text-text-soft-400">
          {t('sidebar.domainPlugins')}
        </span>
        <div className="flex items-center gap-0.5">
          {pluginGroups.length > 0 && (
            <IconButton
              size="3xsmall"
              tabIndex={-1}
              className={rowButtonHoverClass}
              label={
                anyGroupOpen
                  ? t('sidebar.pluginCollapseGroups')
                  : t('sidebar.pluginExpandGroups')
              }
              icon={
                anyGroupOpen ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )
              }
              onClick={() => setAllPluginGroupsOpen(!anyGroupOpen)}
            />
          )}
          <IconButton
            size="3xsmall"
            tabIndex={-1}
            data-new-plugin-group=""
            className={rowButtonHoverClass}
            label={t('sidebar.pluginNewGroup')}
            icon={<AddIcon className="size-3.5" />}
            onClick={() => {
              setCreatingGroup(true)
              requestAnimationFrame(() => newGroupInputRef.current?.focus())
            }}
          />
          <span className="pl-0.5 text-micro tabular-nums text-text-soft-400">
            {plugins.length}
          </span>
        </div>
      </div>

      <NavItem
        size="small"
        data-nav="plugins"
        icon={<NavShopIcon className="size-3.5" />}
        label={t('sidebar.navPlugins')}
        active={centerActive}
        badge={
          updateCount > 0 ? (
            <Badge color="information" size="small">
              {updateCount}
            </Badge>
          ) : undefined
        }
        onClick={onOpenCenter}
      />

      {creatingGroup && (
        <Input
          ref={newGroupInputRef}
          inputSize="xsmall"
          aria-label={t('sidebar.pluginGroupName')}
          placeholder={t('sidebar.pluginGroupName')}
          value={groupDraft}
          onChange={(event) => setGroupDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              submitNewGroup()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              setGroupDraft('')
              setCreatingGroup(false)
            }
          }}
          onBlur={submitNewGroup}
        />
      )}

      {pinnedList.length > 0 && (
        <SidebarGroup
          id="pinnedPlugins"
          label={t('sidebar.groupPinnedPlugins')}
          compact={false}
          persist={native}
          count={pinnedList.length}
        >
          {pinnedList.map(renderRow)}
        </SidebarGroup>
      )}

      {pluginGroups.map((group) => {
        const items = plugins.filter(
          (plugin) => !pinnedSet.has(plugin.id) && pluginGroupById[plugin.id] === group.id,
        )
        return (
          <div
            key={group.id}
            data-plugin-group={group.id}
            className="flex flex-col gap-0.5"
            onContextMenu={(event) => openGroupMenu(group, event)}
          >
            {renamingGroupId === group.id ? (
              <Input
                inputSize="xsmall"
                autoFocus
                aria-label={t('sidebar.pluginGroupName')}
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submitRenameGroup(group.id)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenamingGroupId(null)
                  }
                }}
                onBlur={() => submitRenameGroup(group.id)}
              />
            ) : (
              /* eslint-disable-next-line no-restricted-syntax -- collapsible custom plugin group heading */
              <button
                type="button"
                onClick={() => togglePluginGroup(group.id)}
                className="flex h-[24px] items-center gap-1 rounded-control px-2 text-left text-micro font-medium text-text-soft-400 focus-ring hover:bg-bg-hover hover:text-text-sub-600"
              >
                {group.open ? (
                  <ChevronDownIcon className="size-3.5 shrink-0" />
                ) : (
                  <ChevronRightIcon className="size-3.5 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{group.name}</span>
                <span className="tabular-nums">{items.length}</span>
              </button>
            )}
            {group.open && items.length > 0 && (
              <div className="flex flex-col gap-0.5">{items.map(renderRow)}</div>
            )}
          </div>
        )
      })}

      {ungroupedList.length > 0 && (
        <SidebarGroup
          id="plugins"
          label={
            pluginGroups.length > 0
              ? t('sidebar.pluginUngrouped')
              : t('sidebar.groupPlugins')
          }
          compact={false}
          persist={native}
          count={ungroupedList.length}
        >
          {ungroupedList.map(renderRow)}
        </SidebarGroup>
      )}

      {plugins.length === 0 && (
        <span
          role="status"
          className="px-2 py-3 text-center text-secondary text-text-soft-400"
        >
          {t('sidebar.noPlugins')}
        </span>
      )}

      {ctx.node}
      {groupCtx.node}
    </div>
  )
}
