import { useId, useMemo, useState, type ReactNode } from 'react'
import {
  IconButton,
  NavItem,
  useContextMenu,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { useSidebarPrefs, type GroupId } from './prefs'
import { useLang, useT } from '../../shared/i18n'
import {
  profileStatus,
  proxyMissing,
  useProfile,
  useProfileUi,
  useSaving,
  type ProfileMeta,
} from '../../entities/profile'
import { menuItemsFor } from '../../features/commands'
import { useNow } from '../../shared/lib/useNow'
import { rowButtonHoverClass } from '../../shared/ui/RowHoverActions'
import { rowActionIcons } from '../../shared/ui/rowActionIcons'
import { FoldHeading } from '../../shared/ui/FoldHeading'
import { initialsOf } from '../../shared/lib/initials'
import { StatusDot } from '../../shared/ui/StatusDot'

/// A sidebar group: a named list (A11Y-19) whose heading folds it (owner
/// feedback 5s, LAYOUT-01). The heading is the small muted caps the owner
/// approved. In the compact rail it is a divider and nothing folds: every
/// item always shows there, whatever the saved state says.
export function SidebarGroup({
  id,
  label,
  action,
  count,
  persist = true,
  compact,
  children,
}: {
  id: GroupId
  label: string
  action?: ReactNode
  count?: number
  persist?: boolean
  compact: boolean
  children: ReactNode
}) {
  const [localCollapsed, setLocalCollapsed] = useState(false)
  const savedCollapsed = useSidebarPrefs((s) => !!s.collapsed[id])
  const collapsed = persist ? savedCollapsed : localCollapsed
  const toggleGroup = useSidebarPrefs((s) => s.toggleGroup)
  const labelId = useId()
  const listId = useId()
  if (compact) {
    return (
      <div
        role="group"
        aria-labelledby={labelId}
        data-group={id}
        className="flex flex-col gap-0.5"
      >
        <span id={labelId} className="sr-only">
          {label}
        </span>
        <div aria-hidden="true" className="mx-2 my-1.5 border-t border-stroke-soft-200" />
        {children}
      </div>
    )
  }
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-group={id}
      className="flex flex-col gap-0.5"
    >
      <div className="flex h-[24px] items-center gap-1.5 pl-2.5">
        <FoldHeading
          label={label}
          labelId={labelId}
          open={!collapsed}
          controls={listId}
          after={
            count !== undefined && (
              <span className="text-micro tabular-nums">{count}</span>
            )
          }
          onToggle={() => (persist ? toggleGroup(id) : setLocalCollapsed(!collapsed))}
        />
        <span className="min-w-0 flex-1" />
        {action}
      </div>
      {!collapsed && (
        <div id={listId} className="flex flex-col gap-0.5">
          {children}
        </div>
      )}
    </div>
  )
}

/// Pinned profiles: a click shows one in the list and in Peek; its play (or
/// stop) button runs it (6.2, EMIL O-1).
export function PinnedGroup({ compact }: { compact: boolean }) {
  const t = useT()
  const profiles = useProfile((s) => s.profiles)
  const pinned = useMemo(() => profiles.filter((p) => p.pinned), [profiles])
  const ctx = useContextMenu()
  if (pinned.length === 0) return null
  return (
    <SidebarGroup id="pinned" label={t('sidebar.groupPinned')} compact={compact}>
      {pinned.map((p) => (
        <PinnedItem key={p.id} profile={p} compact={compact} onMenu={ctx.open} />
      ))}
      {ctx.node}
    </SidebarGroup>
  )
}

/// A pinned profile. A click shows it in the list and in Peek, never starts
/// it: a start is a deliberate act, and a click that sometimes starts and
/// sometimes shows was two meanings on one gesture (6.2, EMIL O-1). The play
/// (or stop) button that shows on hover or focus runs it; its state is a
/// word, never the dot alone (Task 5f).
function PinnedItem({
  profile: p,
  compact,
  onMenu,
}: {
  profile: ProfileMeta
  compact: boolean
  onMenu: (e: React.MouseEvent, items: MenuItem[], options?: { heading?: string }) => void
}) {
  const t = useT()
  const lang = useLang((s) => s.lang)
  const now = useNow()
  const runningSince = useProfile((s) => s.running[p.id])
  const isRunning = runningSince !== undefined
  const startBusy = useProfile((s) => s.startBusy.has(p.id))
  const cancelled = useProfile((s) => s.cancelled.has(p.id))
  const stopping = useProfile((s) => s.pending[p.id]?.kind === 'stop')
  const failedAt = useProfile((s) => s.startFailed[p.id])
  const saving = useSaving((s) => s.ids.has(p.id))
  const proxies = useProfile((s) => s.proxies)
  const startStop = useProfile((s) => s.startStop)
  const show = () => {
    const ui = useProfileUi.getState()
    void ui.showInList(p.id).then((ok) => {
      if (ok) ui.openPeek(p.id)
    })
  }
  const handOnFocus = () => {
    const items = [...document.querySelectorAll<HTMLElement>('aside [data-pinned]')]
    const at = items.findIndex((el) => el.dataset.pinned === p.id)
    const next =
      (items[at + 1] ?? items[at - 1])?.querySelector<HTMLElement>('button') ??
      document.querySelector<HTMLElement>("aside [data-nav='profiles']")
    requestAnimationFrame(() => next?.focus())
  }
  const status = profileStatus(p, {
    starting: startBusy,
    cancelled,
    stopping,
    runningSince,
    failedAt,
    saving,
    now,
    lang,
    proxyMissing: proxyMissing(p, proxies),
  })
  return (
    <div data-pinned={p.id} className="group/pin relative">
      <NavItem
        size="small"
        label={
          compact && isRunning ? t('sidebar.pinnedRunning', { name: p.name }) : p.name
        }
        collapsed={compact}
        icon={
          compact ? (
            <span
              data-initials
              aria-hidden="true"
              className="text-micro text-text-sub-600"
            >
              {initialsOf(p.name)}
            </span>
          ) : (
            rowActionIcons.pin({ className: 'size-3.5' })
          )
        }
        aria-description={compact && isRunning ? undefined : status.label}
        badge={
          <span
            data-running={isRunning || undefined}
            className="inline-flex items-center gap-1 text-secondary text-text-sub-600 group-hover/pin:invisible group-focus-within/pin:invisible"
          >
            <StatusDot
              tone={status.dot}
              pulse={status.tone === 'starting' || status.tone === 'stopping'}
              halo={status.tone === 'running'}
            />
            {status.label}
          </span>
        }
        onClick={show}
        onContextMenu={(e) =>
          onMenu(
            e,
            menuItemsFor(
              'pinnedMenu',
              'profiles',
              { ids: [p.id] },
              {
                onRun: (c) => {
                  if (c.id === 'profile.unpin') handOnFocus()
                },
              },
            ),
            { heading: p.name },
          )
        }
      />
      {!compact && (
        <span
          data-pinned-action
          className="invisible absolute inset-y-0 right-[2px] flex items-center group-hover/pin:visible group-focus-within/pin:visible"
        >
          <IconButton
            size="3xsmall"
            label={
              isRunning
                ? t('sidebar.stopProfile', { name: p.name })
                : t('sidebar.startProfile', { name: p.name })
            }
            icon={rowActionIcons[isRunning ? 'stop' : 'start']({ className: 'size-3.5' })}
            className={rowButtonHoverClass}
            onClick={() => void startStop(p)}
          />
        </span>
      )}
    </div>
  )
}
