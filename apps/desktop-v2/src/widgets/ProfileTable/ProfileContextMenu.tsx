import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  cn,
  Kbd,
  layoutRect,
  layoutToPointer,
  originFor,
  Portal,
  swallowFollowUpClick,
  toAriaKeyShortcuts,
  useDismiss,
  useFloatingPosition,
  useFocusTrap,
  usePresence,
  type ContextMenuOptions,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  ariaOf,
  capOf,
  commandsFor,
  iconOf,
  reasonOf,
  runCommand,
} from '../../features/commands'
import { keyWorksOn, type Command, type Subject } from '../../shared/commands'
import { t } from '../../shared/i18n'
import {
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  PasswordIcon,
  SyncedIcon,
  TickIcon,
} from '../../shared/icons'
import { useNav } from '../../shared/model/navigation'

export type CascadingSubmenuItem = {
  type: 'submenu'
  id: string
  label: string
  icon?: ReactNode
  children: MenuItem[]
}

export type CascadingMenuItem = MenuItem | CascadingSubmenuItem

type Point = { x: number; y: number }

const BASIC_RUN_IDS = new Set([
  'profile.start',
  'profile.stop',
  'profile.cancelStart',
  'profile.takeLease',
  'profile.showWindow',
])

const BASIC_CORE_IDS = new Set([
  'profile.openPeek',
  'profile.edit',
  'profile.rename',
  'profile.pin',
  'profile.unpin',
])

const ORGANIZE_IDS = new Set([
  'profile.moveToFolder',
  'profile.removeFromFolder',
  'profile.tags',
  'profile.proxy',
])

const COPY_TEMPLATE_IDS = new Set([
  'profile.clone',
  'profile.copyToWorkspace',
  'profile.saveAsTemplate',
  'profile.copyId',
])

const COOKIE_DATA_IDS = new Set([
  'profile.importCookies',
  'profile.exportCookies',
  'profile.clearCookies',
  'profile.clearCache',
])

const SYNC_TEAM_IDS = new Set([
  'profile.sync',
  'profile.stopSync',
  'raccoon.profile.sync',
  'raccoon.profile.stopSync',
  'raccoon.profile.publishTeam',
  'raccoon.profile.unpublishTeam',
  'raccoon.profile.removeRemote',
])

const SECURITY_RUN_IDS = new Set([
  'profile.startHeadless',
  'profile.copyCdp',
  'profile.verifyPayment',
  'profile.resetClosingState',
  'profile.setPassword',
  'profile.changePassword',
  'profile.removePassword',
])

function toActionMenuItem(
  c: Command,
  s: Subject,
  section: ReturnType<typeof useNav.getState>['section'],
): MenuItem {
  const reason = reasonOf(c, s)
  const keyed = keyWorksOn(c, section)
  return {
    label: c.menuLabel?.(s) ?? c.label(s.ids.length),
    icon: iconOf(c),
    shortcut: keyed ? capOf(c) : undefined,
    ariaKeyShortcuts: keyed ? ariaOf(c) : undefined,
    danger: c.danger,
    disabled: reason !== null,
    hint: reason ?? undefined,
    onSelect: () => {
      void runCommand(c, s, { from: 'rowMenu' })
    },
  }
}

/**
 * Builds the categorized Profile table context menu:
 * - Basic high-frequency actions stay top-level (Start/Stop, Open Peek, Edit, Rename, Pin, Move to Trash).
 * - Secondary actions are organized into clean submenus so the menu stays compact and scannable.
 */
export function groupedProfileRowMenu(subject: Subject): CascadingMenuItem[] {
  const section = useNav.getState().section
  const all = commandsFor('rowMenu', 'profiles', subject)

  const basicRun: MenuItem[] = []
  const basicCore: MenuItem[] = []
  const organize: MenuItem[] = []
  const copyTemplate: MenuItem[] = []
  const cookieData: MenuItem[] = []
  const syncTeam: MenuItem[] = []
  const securityRun: MenuItem[] = []
  const destructive: MenuItem[] = []

  for (const cmd of all) {
    const item = toActionMenuItem(cmd, subject, section)
    if (cmd.id === 'profile.trash') {
      destructive.push(item)
    } else if (BASIC_RUN_IDS.has(cmd.id)) {
      basicRun.push(item)
    } else if (BASIC_CORE_IDS.has(cmd.id)) {
      basicCore.push(item)
    } else if (ORGANIZE_IDS.has(cmd.id)) {
      organize.push(item)
    } else if (COPY_TEMPLATE_IDS.has(cmd.id)) {
      copyTemplate.push(item)
    } else if (COOKIE_DATA_IDS.has(cmd.id)) {
      cookieData.push(item)
    } else if (SYNC_TEAM_IDS.has(cmd.id)) {
      syncTeam.push(item)
    } else if (SECURITY_RUN_IDS.has(cmd.id)) {
      securityRun.push(item)
    } else {
      securityRun.push(item)
    }
  }

  const submenus: CascadingSubmenuItem[] = []
  if (organize.length > 0) {
    submenus.push({
      type: 'submenu',
      id: 'organize',
      label: t('rowMenu.groupOrganize'),
      icon: <FolderIcon className="size-3.5" />,
      children: organize,
    })
  }
  if (copyTemplate.length > 0) {
    submenus.push({
      type: 'submenu',
      id: 'copy',
      label: t('rowMenu.groupCopy'),
      icon: <CopyIcon className="size-3.5" />,
      children: copyTemplate,
    })
  }
  if (cookieData.length > 0) {
    submenus.push({
      type: 'submenu',
      id: 'data',
      label: t('rowMenu.groupData'),
      icon: <DownloadIcon className="size-3.5" />,
      children: cookieData,
    })
  }
  if (syncTeam.length > 0) {
    submenus.push({
      type: 'submenu',
      id: 'sync',
      label: t('rowMenu.groupSync'),
      icon: <SyncedIcon className="size-3.5" />,
      children: syncTeam,
    })
  }
  if (securityRun.length > 0) {
    submenus.push({
      type: 'submenu',
      id: 'advanced',
      label: t('rowMenu.groupAdvanced'),
      icon: <PasswordIcon className="size-3.5" />,
      children: securityRun,
    })
  }

  const out: CascadingMenuItem[] = []
  const pushBlock = (block: CascadingMenuItem[]) => {
    if (block.length === 0) return
    if (out.length > 0) out.push({ type: 'separator' })
    out.push(...block)
  }

  pushBlock(basicRun)
  pushBlock(basicCore)
  pushBlock(submenus)
  pushBlock(destructive)

  return out
}

const MENU_NAV_KEYS = new Set([
  'Enter',
  ' ',
  'Escape',
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])

const ITEM_SELECTOR =
  '[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]'

function matchesShortcut(e: KeyboardEvent, shortcutAttr: string): boolean {
  const parts = shortcutAttr.split(/\s+/).filter(Boolean)
  for (const part of parts) {
    const tokens = part.split('+')
    const keyToken = tokens[tokens.length - 1] ?? ''
    const needMeta = tokens.includes('Meta') || tokens.includes('Command')
    const needCtrl = tokens.includes('Control')
    const needAlt = tokens.includes('Alt')
    const needShift = tokens.includes('Shift')
    if (
      e.metaKey !== needMeta ||
      e.ctrlKey !== needCtrl ||
      e.altKey !== needAlt ||
      e.shiftKey !== needShift
    ) {
      continue
    }
    if (e.key.toLowerCase() === keyToken.toLowerCase()) return true
  }
  return false
}

function CascadingMenuSurface({
  open,
  onOpenChange,
  anchor,
  align = 'start',
  items,
  heading,
  ariaLabel,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchor: Point | React.RefObject<HTMLElement | null>
  align?: 'start' | 'end'
  items: CascadingMenuItem[]
  heading?: string
  ariaLabel?: string
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const subRef = useRef<HTMLDivElement>(null)
  const triggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const uid = useId()
  const anchorRef = 'current' in anchor ? anchor : null

  const [exit, setExit] = useState<'animate' | 'instant'>('animate')
  const [openSubId, setOpenSubId] = useState<string | null>(null)
  const [subPos, setSubPos] = useState<{ left: number; top: number; flipLeft: boolean } | null>(
    null,
  )
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setExit('animate')
      setOpenSubId(null)
    }
  }

  useEffect(() => {
    return () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current)
    }
  }, [])

  const presence = usePresence(open, { group: 'overlay', exit })
  const fromKeys = presence.attrs['data-input'] === 'keyboard'
  const pos = useFloatingPosition(anchor, rootRef, {
    open: presence.mounted,
    side: 'bottom',
    align,
    offset: anchorRef ? 6 : 2,
  })
  const close = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    setOpenSubId(null)
    onOpenChange(false)
  }

  useDismiss({
    enabled: open,
    onDismiss: close,
    refs: anchorRef ? [rootRef, subRef, anchorRef] : [rootRef, subRef],
    layer: rootRef,
  })

  useFocusTrap(rootRef, open && presence.mounted && pos !== null, {
    restoreFocus: true,
    trapTab: false,
    initialFocusRef: fromKeys ? undefined : rootRef,
  })

  const activeSubmenu = useMemo(
    () =>
      items.find(
        (it): it is CascadingSubmenuItem =>
          it.type === 'submenu' && it.id === openSubId,
      ) ?? null,
    [items, openSubId],
  )

  useLayoutEffect(() => {
    if (!activeSubmenu || !open) {
      setSubPos(null)
      return
    }
    const trigger = triggerRefs.current.get(activeSubmenu.id)
    const subEl = subRef.current
    if (!trigger || !subEl) return
    const tr = trigger.getBoundingClientRect()
    const sr = subEl.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pad = 8
    const fitsRight = tr.right + 4 + sr.width <= vw - pad
    const left = fitsRight
      ? Math.min(vw - sr.width - pad, tr.right + 4)
      : Math.max(pad, tr.left - sr.width - 4)
    const top = Math.max(pad, Math.min(vh - sr.height - pad, tr.top - 4))
    setSubPos({ left, top, flipLeft: !fitsRight })
  }, [activeSubmenu, open, pos])

  const clearHoverTimer = () => {
    if (hoverTimer.current) {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
  }

  const scheduleSubmenu = (nextId: string | null, delay = 90) => {
    clearHoverTimer()
    if (nextId === openSubId) return
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null
      setOpenSubId(nextId)
    }, delay)
  }

  const flatActionItems = useMemo(() => {
    const out: Exclude<MenuItem, { type: 'separator' } | { type: 'label'; label: string }>[] = []
    for (const it of items) {
      if (it.type === 'separator' || it.type === 'label') continue
      if (it.type === 'submenu') {
        for (const child of it.children) {
          if (child.type !== 'separator' && child.type !== 'label') out.push(child)
        }
      } else {
        out.push(it)
      }
    }
    return out
  }, [items])

  const handleShortcutKey = (e: React.KeyboardEvent): boolean => {
    if (MENU_NAV_KEYS.has(e.key) && !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)) {
      return false
    }
    const matched = flatActionItems.find((item) => {
      if (item.type === 'checkbox' || item.type === 'radio') return false
      const attr = item.shortcut
        ? (item.ariaKeyShortcuts ?? toAriaKeyShortcuts(item.shortcut))
        : undefined
      return !!attr && matchesShortcut(e.nativeEvent, attr)
    })
    if (!matched) return false
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat || matched.disabled) return true
    setExit('instant')
    close()
    matched.onSelect()
    return true
  }

  const onMenuKeyDown = (e: React.KeyboardEvent, inSubmenu: boolean) => {
    if (e.key === 'Tab') {
      e.preventDefault()
      close()
      return
    }
    if (inSubmenu && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
      e.preventDefault()
      e.stopPropagation()
      const parentId = openSubId
      setOpenSubId(null)
      if (parentId) {
        requestAnimationFrame(() =>
          triggerRefs.current.get(parentId)?.focus({ preventScroll: true }),
        )
      }
      return
    }
    if (!inSubmenu && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (handleShortcutKey(e)) return

    const container = inSubmenu ? subRef.current : rootRef.current
    const list = [...(container?.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR) ?? [])]
    if (list.length === 0) return
    const at = list.indexOf(document.activeElement as HTMLButtonElement)
    const focusAt = (idx: number) =>
      list[(idx + list.length) % list.length]?.focus({ preventScroll: true })

    if (!inSubmenu && e.key === 'ArrowRight') {
      const subId = (document.activeElement as HTMLElement | null)?.dataset.submenuId
      if (subId) {
        e.preventDefault()
        e.stopPropagation()
        clearHoverTimer()
        setOpenSubId(subId)
        requestAnimationFrame(() => {
          const first = subRef.current?.querySelector<HTMLButtonElement>(ITEM_SELECTOR)
          first?.focus({ preventScroll: true })
        })
        return
      }
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusAt(at < 0 ? 0 : at + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusAt(at < 0 ? list.length - 1 : at - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      focusAt(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      focusAt(list.length - 1)
    }
  }

  const firstEnabledRoot = items.findIndex(
    (it) =>
      it.type !== 'separator' &&
      it.type !== 'label' &&
      (it.type === 'submenu' || !it.disabled),
  )

  const renderActionRow = (
    item: Exclude<MenuItem, { type: 'separator' } | { type: 'label'; label: string }>,
    i: number,
    inSubmenu: boolean,
  ) => {
    const choice = item.type === 'checkbox' || item.type === 'radio' ? item : null
    const plain = item.type === undefined || item.type === 'item' ? item : null
    const hintId = item.hint ? `${uid}-${inSubmenu ? 'sub' : 'root'}-hint-${i}` : undefined
    const secondLine = plain !== null && !!item.hint
    const labelNode = (
      <span className={item.content ? 'flex min-w-0 items-center' : undefined}>
        {item.content ?? item.label}
      </span>
    )

    return (
      // eslint-disable-next-line no-restricted-syntax -- WAI-ARIA role="menuitem" inside cascading context menu (matches ShardX Menu)
      <button
        key={`${item.label}-${i}`}
        type="button"
        role={
          item.type === 'checkbox'
            ? 'menuitemcheckbox'
            : item.type === 'radio'
              ? 'menuitemradio'
              : 'menuitem'
        }
        data-label={item.label}
        data-autofocus={!inSubmenu && fromKeys && i === firstEnabledRoot ? '' : undefined}
        aria-checked={choice ? choice.checked : undefined}
        aria-disabled={item.disabled || undefined}
        aria-describedby={hintId}
        aria-keyshortcuts={
          plain?.shortcut
            ? (plain.ariaKeyShortcuts ?? toAriaKeyShortcuts(plain.shortcut))
            : undefined
        }
        onPointerEnter={() => {
          if (!inSubmenu) scheduleSubmenu(null, 110)
          else clearHoverTimer()
        }}
        onPointerMove={(e) => {
          if (document.activeElement !== e.currentTarget) {
            e.currentTarget.focus({ preventScroll: true })
          }
        }}
        onClick={(e) => {
          if (!open || item.disabled) return
          if (item.type === 'checkbox') {
            item.onSelect()
            return
          }
          if (e.detail > 0) swallowFollowUpClick(e)
          setExit('instant')
          close()
          item.onSelect()
        }}
        onKeyDown={(e) => {
          if (item.type === 'checkbox' && e.repeat && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
          }
        }}
        className={cn(
          'group flex w-full items-center gap-[7px] rounded-control px-[8px] py-[5px] text-left text-ui focus:outline-hidden',
          'forced-colors:enabled:focus:-outline-offset-2',
          item.disabled
            ? 'text-text-disabled-300 focus:bg-bg-hover'
            : plain?.danger
              ? 'text-error-text focus:bg-error-tint-menu'
              : 'text-text-strong-950 focus:bg-bg-hover enabled:active:bg-bg-active',
        )}
      >
        {plain?.icon && (
          <span
            className={cn(
              'flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5',
              item.disabled || plain.danger ? 'text-current' : 'text-icon-sub-600',
            )}
          >
            {plain.icon}
          </span>
        )}
        {secondLine ? (
          <span className="flex min-w-0 flex-1 flex-col">
            {labelNode}
            <span
              id={hintId}
              aria-hidden="true"
              className="max-w-[240px] text-pretty text-secondary text-text-soft-400 group-focus:text-text-sub-600"
            >
              {item.hint}
            </span>
          </span>
        ) : (
          <>
            <span className={item.content ? 'flex min-w-0 flex-1 items-center' : 'flex-1'}>
              {item.content ?? item.label}
            </span>
            {item.hint && (
              <span
                id={hintId}
                aria-hidden="true"
                className="shrink-0 text-secondary text-text-soft-400 group-focus:text-text-sub-600"
              >
                {item.hint}
              </span>
            )}
          </>
        )}
        {plain?.shortcut && <Kbd aria-hidden="true">{plain.shortcut}</Kbd>}
        {choice && (
          <span
            aria-hidden="true"
            className="flex size-3.5 shrink-0 items-center justify-center text-icon-sub-600"
          >
            {choice.checked && <TickIcon className="size-3.5" />}
          </span>
        )}
      </button>
    )
  }

  const renderSubmenuTrigger = (sub: CascadingSubmenuItem, i: number) => {
    const expanded = openSubId === sub.id
    return (
      // eslint-disable-next-line no-restricted-syntax -- WAI-ARIA role="menuitem" with aria-haspopup="menu" for submenu flyout
      <button
        key={`sub-${sub.id}-${i}`}
        ref={(el) => {
          if (el) triggerRefs.current.set(sub.id, el)
          else triggerRefs.current.delete(sub.id)
        }}
        type="button"
        role="menuitem"
        data-label={sub.label}
        data-submenu-id={sub.id}
        data-autofocus={fromKeys && i === firstEnabledRoot ? '' : undefined}
        aria-haspopup="menu"
        aria-expanded={expanded}
        onPointerEnter={() => scheduleSubmenu(sub.id, 40)}
        onPointerMove={(e) => {
          if (document.activeElement !== e.currentTarget) {
            e.currentTarget.focus({ preventScroll: true })
          }
        }}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          clearHoverTimer()
          setOpenSubId(sub.id)
          requestAnimationFrame(() => {
            const first = subRef.current?.querySelector<HTMLButtonElement>(ITEM_SELECTOR)
            first?.focus({ preventScroll: true })
          })
        }}
        className={cn(
          'group flex w-full items-center gap-[7px] rounded-control px-[8px] py-[5px] text-left text-ui text-text-strong-950 focus:bg-bg-hover focus:outline-hidden',
          'forced-colors:enabled:focus:-outline-offset-2',
          expanded && 'bg-bg-hover',
        )}
      >
        {sub.icon && (
          <span className="flex size-3.5 shrink-0 items-center justify-center text-icon-sub-600 [&>svg]:size-3.5">
            {sub.icon}
          </span>
        )}
        <span className="flex-1">{sub.label}</span>
        <ChevronRightIcon className="size-3.5 shrink-0 text-icon-soft-400 group-focus:text-icon-sub-600" />
      </button>
    )
  }

  if (!presence.mounted) return null

  return (
    <Portal>
      <div
        {...presence.rootProps}
        ref={(node) => {
          rootRef.current = node
          const pRef = presence.rootProps.ref
          if (typeof pRef === 'function') pRef(node)
          else if (pRef && typeof pRef === 'object') {
            ;(pRef as React.MutableRefObject<HTMLDivElement | null>).current = node
          }
        }}
        role="menu"
        aria-label={ariaLabel ?? heading}
        tabIndex={-1}
        onKeyDown={(e) => onMenuKeyDown(e, false)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        style={{
          left: pos?.x ?? 0,
          top: pos?.y ?? 0,
          visibility: pos ? 'visible' : 'hidden',
          transformOrigin: originFor(pos?.side, align),
        }}
        className={cn(
          'fixed z-(--layer-overlay) max-h-[calc(var(--viewport-h)-16px)] min-w-[184px] max-w-[300px] overflow-auto overscroll-contain rounded-surface bg-bg-popover p-[4px] shadow-(--shadow-float) focus-visible:outline-hidden forced-edge',
          'transition-[opacity,scale] duration-(--motion-fast) ease-out',
          'data-starting-style:opacity-0 data-starting-style:scale-(--motion-scale-in) data-[input=keyboard]:data-starting-style:scale-100',
          'data-ending-style:opacity-0 data-ending-style:duration-(--motion-exit-fast) data-ending-style:pointer-events-none',
        )}
      >
        {heading && (
          <div
            role="presentation"
            className="truncate px-[8px] py-[5px] text-secondary text-text-soft-400"
          >
            {heading}
          </div>
        )}
        {items.map((item, i) => {
          if (item.type === 'separator') {
            return (
              <div
                key={`sep-${i}`}
                role="separator"
                className="my-[3px] h-px bg-stroke-soft-200"
              />
            )
          }
          if (item.type === 'label') {
            return (
              <div
                key={`lbl-${i}`}
                className="px-[8px] pb-[2px] pt-[4px] text-secondary font-medium text-text-soft-400"
              >
                {item.label}
              </div>
            )
          }
          if (item.type === 'submenu') {
            return renderSubmenuTrigger(item, i)
          }
          return renderActionRow(item, i, false)
        })}
      </div>

      {open && activeSubmenu && (
        <div
          ref={subRef}
          role="menu"
          aria-label={activeSubmenu.label}
          tabIndex={-1}
          onPointerEnter={clearHoverTimer}
          onKeyDown={(e) => onMenuKeyDown(e, true)}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
          style={{
            left: subPos?.left ?? -9999,
            top: subPos?.top ?? -9999,
            visibility: subPos ? 'visible' : 'hidden',
            transformOrigin: subPos?.flipLeft ? 'top right' : 'top left',
          }}
          className="fixed z-(--layer-overlay) max-h-[calc(var(--viewport-h)-16px)] min-w-[184px] max-w-[300px] overflow-auto overscroll-contain rounded-surface bg-bg-popover p-[4px] shadow-(--shadow-float) focus-visible:outline-hidden forced-edge"
        >
          {activeSubmenu.children.map((child, idx) => {
            if (child.type === 'separator') {
              return (
                <div
                  key={`sub-sep-${idx}`}
                  role="separator"
                  className="my-[3px] h-px bg-stroke-soft-200"
                />
              )
            }
            if (child.type === 'label') {
              return (
                <div
                  key={`sub-lbl-${idx}`}
                  className="px-[8px] pb-[2px] pt-[4px] text-secondary font-medium text-text-soft-400"
                >
                  {child.label}
                </div>
              )
            }
            return renderActionRow(child, idx, true)
          })}
        </div>
      )}
    </Portal>
  )
}

type OpenedState = {
  anchor: Point | React.RefObject<HTMLElement | null>
  align: 'start' | 'end'
  subject: HTMLElement | null
  expands: boolean
  items: CascadingMenuItem[]
  options?: ContextMenuOptions
  session: number
}

type HostHandle = {
  show: (next: Omit<OpenedState, 'session'>) => void
  hide: () => void
}

const ProfileContextMenuHost = forwardRef<HostHandle>(function ProfileContextMenuHost(
  _,
  ref,
) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<OpenedState | null>(null)
  useImperativeHandle(
    ref,
    () => ({
      show: (o) => {
        setAt((prev) => ({ ...o, session: (prev?.session ?? 0) + 1 }))
        setOpen(true)
      },
      hide: () => setOpen(false),
    }),
    [],
  )
  useLayoutEffect(() => {
    const el = at?.subject
    if (!el) return
    if (open) el.setAttribute('data-menu-open', '')
    else el.removeAttribute('data-menu-open')
    if (at.expands) el.setAttribute('aria-expanded', String(open))
    return () => {
      el.removeAttribute('data-menu-open')
      if (at.expands) el.setAttribute('aria-expanded', 'false')
    }
  }, [at, open])

  if (!at) return null
  return (
    <CascadingMenuSurface
      key={at.session}
      open={open}
      onOpenChange={setOpen}
      anchor={at.anchor}
      align={at.align}
      items={at.items}
      heading={at.options?.heading}
      ariaLabel={at.options?.['aria-label']}
    />
  )
})

export type ProfileContextMenuApi = {
  open: (
    e: React.MouseEvent | MouseEvent,
    items: CascadingMenuItem[],
    options?: ContextMenuOptions,
  ) => void
  close: () => void
  node: ReactNode
}

export function useProfileContextMenu(): ProfileContextMenuApi {
  const host = useRef<HostHandle>(null)
  return useMemo<ProfileContextMenuApi>(() => {
    const openFrom = (
      el: HTMLElement,
      items: CascadingMenuItem[],
      options?: ContextMenuOptions,
    ) =>
      host.current?.show({
        anchor: { current: el },
        align: 'end',
        subject: el,
        expands: true,
        items,
        options,
      })

    const openAtPointer = (
      e: React.MouseEvent | MouseEvent,
      items: CascadingMenuItem[],
      options?: ContextMenuOptions,
    ) => {
      e.preventDefault()
      const el = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
      const anchor =
        el && e.clientX === 0 && e.clientY === 0
          ? (() => {
              const r = layoutRect(el)
              return layoutToPointer({ x: r.left, y: r.bottom })
            })()
          : { x: e.clientX, y: e.clientY }
      host.current?.show({
        anchor,
        align: 'start',
        subject: el,
        expands: false,
        items,
        options,
      })
    }

    const open: ProfileContextMenuApi['open'] = (e, items, options) => {
      if (e.type === 'click' && e.currentTarget instanceof HTMLElement) {
        e.preventDefault()
        openFrom(e.currentTarget, items, options)
      } else {
        openAtPointer(e, items, options)
      }
    }

    return {
      open,
      close: () => host.current?.hide(),
      node: <ProfileContextMenuHost ref={host} />,
    }
  }, [])
}
