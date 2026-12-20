import type { ReactNode } from 'react'
import { Badge, NavItem, Tooltip, cn } from '@proxyshard/shardx-ui-kit'
import {
  AssistantIcon,
  DisplayIcon,
  NavAutomationIcon,
  NavBrowsersIcon,
  NavSettingsIcon,
  NavShopIcon,
  NavTrashIcon,
  SpaceTeamIcon,
} from '../shared/icons'
import { titleBarOnMouseDown } from '../shared/lib/dragWindow'
import { useT } from '../shared/i18n'
import type { Section } from '../raccoon-preview/sidebar'
import type { SidebarDomain } from '../widgets/Sidebar/prefs'

type DomainItem = {
  id: SidebarDomain
  label: string
  shortcut: string
  icon: ReactNode
  badgeDot?: 'warning' | 'success' | 'primary'
  pulse?: boolean
}

const RAIL_STEP_PX = 40 // 36px button + 4px gap-1

export function DomainRail({
  native,
  domain,
  panelOpen,
  onSelectDomain,
  appName,
  spaceLabel,
  onOpenSpaceMenu,
  section,
  onSection,
  runningCount,
  extensionUpdateCount,
  pluginCount,
  pluginAlert,
  pluginUpdateCount,
  assistantPending,
  assistantShortcut,
  assistantAriaKey,
  showTeam,
  teamLabel,
  hasConnection,
  updateReady,
  versionLabel,
  onVersionClick,
}: {
  native: boolean
  domain: SidebarDomain
  panelOpen: boolean
  onSelectDomain: (next: SidebarDomain) => void
  appName: string
  spaceLabel: string
  onOpenSpaceMenu?: (anchor: HTMLElement) => void
  section: Section
  onSection: (section: Section) => void
  runningCount: number
  extensionUpdateCount: number
  pluginCount: number
  pluginAlert: boolean
  pluginUpdateCount: number
  assistantPending: number
  assistantShortcut?: string
  assistantAriaKey?: string
  showTeam: boolean
  teamLabel: string
  hasConnection: boolean
  updateReady: boolean
  versionLabel: string
  onVersionClick: () => void
}) {
  const t = useT()
  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
  const mod = isMac ? '⌘' : 'Ctrl+'

  const domains: DomainItem[] = [
    {
      id: 'profiles',
      label:
        runningCount > 0
          ? `${t('sidebar.domainProfiles')} (${runningCount})`
          : t('sidebar.domainProfiles'),
      shortcut: `${mod}1`,
      icon: <NavBrowsersIcon className="size-[16px]" />,
      badgeDot: runningCount > 0 ? 'success' : undefined,
    },
    {
      id: 'resources',
      label:
        extensionUpdateCount > 0
          ? `${t('sidebar.domainResources')} (${extensionUpdateCount})`
          : t('sidebar.domainResources'),
      shortcut: `${mod}2`,
      icon: <DisplayIcon className="size-[16px]" />,
      badgeDot: extensionUpdateCount > 0 ? 'warning' : undefined,
    },
    {
      id: 'plugins',
      label:
        pluginCount > 0
          ? `${t('sidebar.domainPlugins')} (${pluginCount})`
          : t('sidebar.domainPlugins'),
      shortcut: `${mod}3`,
      icon: <NavShopIcon className="size-[16px]" />,
      badgeDot: pluginAlert
        ? 'warning'
        : pluginUpdateCount > 0
          ? 'primary'
          : undefined,
      pulse: pluginAlert,
    },
    {
      id: 'automation',
      label: t('sidebar.domainAutomation'),
      shortcut: `${mod}4`,
      icon: <NavAutomationIcon className="size-[16px]" />,
    },
  ]

  const activeIndex = Math.max(
    0,
    domains.findIndex((entry) => entry.id === domain),
  )

  const isUtilityActive = (id: Section) => section === id

  return (
    <div
      data-domain-rail
      className={cn(
        'flex w-[52px] shrink-0 flex-col items-center bg-bg-weak-50 pb-2',
        panelOpen
          ? 'rounded-l-panel border-r border-stroke-soft-200'
          : 'rounded-panel',
      )}
    >
      <div
        className="flex h-[52px] w-full shrink-0 items-center justify-center"
        onMouseDown={titleBarOnMouseDown}
      >
        {native && onOpenSpaceMenu ? (
          <Tooltip content={spaceLabel} side="right">
            {/* eslint-disable-next-line no-restricted-syntax -- brand mascot trigger for Personal/Team space menu */}
            <button
              type="button"
              data-brand
              aria-haspopup="menu"
              aria-label={t('raccoon.teamSync.switchSpaceAria')}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => onOpenSpaceMenu(e.currentTarget)}
              className="flex size-[32px] items-center justify-center rounded-control focus-ring transition-opacity hover:opacity-90"
            >
              <img
                src="/raccoon.png"
                alt=""
                className="size-[30px] rounded-control"
              />
            </button>
          </Tooltip>
        ) : (
          <Tooltip content={appName} side="right">
            <span data-brand className="flex size-[32px] items-center justify-center">
              <img
                src="/raccoon.png"
                alt=""
                className="size-[30px] rounded-control"
              />
            </span>
          </Tooltip>
        )}
      </div>

      <nav
        aria-label={t('sidebar.domainNavLabel')}
        className="relative flex w-full flex-col items-center gap-1 px-1.5 pt-1"
      >
        <span
          aria-hidden="true"
          data-rail-indicator
          className="pointer-events-none absolute left-0 top-[11px] h-[20px] w-[2px] rounded-r-full bg-primary-base transition-transform duration-(--motion-base) ease-out"
          style={{ transform: `translateY(${activeIndex * RAIL_STEP_PX}px)` }}
        />
        <span
          aria-hidden="true"
          data-rail-pill
          className="pointer-events-none absolute left-[8px] top-[4px] size-[36px] rounded-control bg-bg-active transition-transform duration-(--motion-base) ease-out"
          style={{ transform: `translateY(${activeIndex * RAIL_STEP_PX}px)` }}
        />
        {domains.map((entry) => {
          const active = domain === entry.id
          return (
            <Tooltip
              key={entry.id}
              content={`${entry.label} (${entry.shortcut})`}
              side="right"
            >
              {/* eslint-disable-next-line no-restricted-syntax -- compact icon-rail domain switcher button */}
              <button
                type="button"
                data-domain={entry.id}
                aria-label={entry.label}
                aria-pressed={active && panelOpen}
                onClick={() => onSelectDomain(entry.id)}
                className={cn(
                  'relative z-10 flex size-[36px] items-center justify-center rounded-control focus-ring transition-hover',
                  active
                    ? 'text-text-strong-950'
                    : 'text-text-sub-600 hover:bg-bg-hover hover:text-text-strong-950',
                )}
              >
                {entry.icon}
                {entry.badgeDot && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute right-1.5 top-1.5 size-[6px] rounded-full forced-content',
                      entry.badgeDot === 'warning'
                        ? 'bg-warning-base'
                        : entry.badgeDot === 'primary'
                          ? 'bg-primary-base'
                          : 'bg-success-base',
                      entry.pulse && 'animate-pulse',
                    )}
                  />
                )}
              </button>
            </Tooltip>
          )
        })}
      </nav>

      <div
        data-sidebar-footer
        className="mt-auto flex w-full flex-col items-center gap-1 px-1.5 pt-2"
      >
        <div
          aria-hidden="true"
          className="mb-1 w-[24px] border-t border-stroke-soft-200"
        />
        <NavItem
          size="small"
          data-nav="assistant"
          collapsed
          icon={
            assistantPending > 0 ? (
              <span className="relative flex">
                <AssistantIcon className="size-3.5" />
                <Badge
                  aria-hidden="true"
                  color="warning"
                  size="small"
                  shape="pill"
                  className="absolute -top-2 left-2 min-w-[14px] px-[3px]! leading-none"
                >
                  {assistantPending}
                </Badge>
              </span>
            ) : (
              <AssistantIcon className="size-3.5" />
            )
          }
          label={t('assistant.sidebarLabel')}
          shortcut={assistantShortcut}
          aria-keyshortcuts={assistantAriaKey}
          active={isUtilityActive('assistant')}
          onClick={() => onSection('assistant')}
        />
        {showTeam && (
          <NavItem
            size="small"
            data-nav="team"
            collapsed
            icon={<SpaceTeamIcon className="size-3.5" />}
            label={teamLabel}
            active={isUtilityActive('team')}
            onClick={() => onSection('team')}
          />
        )}
        <NavItem
          size="small"
          data-nav="trash"
          collapsed
          icon={<NavTrashIcon className="size-3.5" />}
          label={t('sidebar.navTrash')}
          active={isUtilityActive('trash')}
          onClick={() => onSection('trash')}
        />
        <NavItem
          size="small"
          data-nav="settings"
          collapsed
          icon={<NavSettingsIcon className="size-3.5" />}
          label={t('sidebar.navSettings')}
          active={isUtilityActive('settings')}
          onClick={() => onSection('settings')}
        />
        <Tooltip content={versionLabel} side="right">
          {/* eslint-disable-next-line no-restricted-syntax -- subtle connection/version indicator dot in icon rail */}
          <button
            type="button"
            data-version-dot
            aria-label={versionLabel}
            onClick={onVersionClick}
            className="mt-0.5 flex size-[24px] items-center justify-center rounded-full focus-ring hover:bg-bg-hover"
          >
            <span
              aria-hidden="true"
              className={cn(
                'size-[7px] rounded-full forced-content',
                updateReady
                  ? 'bg-warning-base'
                  : hasConnection
                    ? 'bg-success-base'
                    : 'bg-idle',
              )}
            />
          </button>
        </Tooltip>
      </div>
    </div>
  )
}
