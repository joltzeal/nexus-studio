import { useEffect, useRef, type ReactNode } from 'react'
import {
  Button,
  IconButton,
  Tooltip,
  useLatched,
} from '@proxyshard/shardx-ui-kit'
import { CloseIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { keyboardIsTaken, overlayHasKeyboard } from '../../shared/lib/keyboard'
import { BulkBarFrame } from '../../shared/ui/BulkBarFrame'
import { PropertyRow, PropertyValue } from '../../shared/ui/peek'

export function PluginBulkBar({
  count,
  onClear,
  onClosedWithFocus,
  children,
}: {
  count: number
  onClear: () => void
  onClosedWithFocus?: () => void
  children: (narrow: boolean) => ReactNode
}) {
  const t = useT()
  const shown = useLatched(count > 0 ? count : null)
  const label = t('bulkActionsBar.selectedCount', { n: shown ?? 0 })
  return (
    <BulkBarFrame
      open={count > 0}
      label={label}
      onClosedWithFocus={onClosedWithFocus}
    >
      {(narrow) => (
        <>
          <span className="mr-1.5 text-secondary font-medium text-text-strong-950 tabular-nums">
            {label}
          </span>
          {children(narrow)}
          <IconButton
            label={t('commands.clearSelection')}
            icon={<CloseIcon className="size-3.5" />}
            size="3xsmall"
            onClick={onClear}
          />
        </>
      )}
    </BulkBarFrame>
  )
}

export function PluginBulkAction({
  label,
  icon,
  narrow,
  keepLabel = false,
  disabled = false,
  isLoading = false,
  danger = false,
  onClick,
}: {
  label: string
  icon?: ReactNode
  narrow: boolean
  keepLabel?: boolean
  disabled?: boolean
  isLoading?: boolean
  danger?: boolean
  onClick: () => void
}) {
  const variant = danger ? 'error' : 'neutral'
  const iconOnly = narrow && !keepLabel && Boolean(icon)
  const button = (
    <Button
      size="3xsmall"
      variant={variant}
      mode="ghost"
      aria-label={label}
      leftIcon={icon}
      onlyIcon={iconOnly}
      isLoading={isLoading}
      disabled={disabled}
      onClick={onClick}
    >
      {iconOnly ? null : label}
    </Button>
  )
  return iconOnly ? <Tooltip content={label}>{button}</Tooltip> : button
}

export function usePeekDismiss(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (overlayHasKeyboard() || keyboardIsTaken(event.target)) return
      event.preventDefault()
      closeRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])
}

export function focusPluginRow(
  rowId?: string | null,
  scope: ParentNode | null = typeof document !== 'undefined' ? document : null,
) {
  if (!scope) return
  requestAnimationFrame(() => {
    const rows = scope.querySelectorAll<HTMLElement>('[data-row-id]')
    const match = rowId
      ? [...rows].find((el) => el.getAttribute('data-row-id') === rowId)
      : null
    if (match) {
      match.focus({ preventScroll: true })
      return
    }
    scope
      .querySelector<HTMLElement>('[data-row-id][tabindex="0"]')
      ?.focus({ preventScroll: true })
  })
}

export function LoadMoreSentinel({
  hasMore,
  loading = false,
  disabled = false,
  countText,
  label,
  onLoadMore,
}: {
  hasMore: boolean
  loading?: boolean
  disabled?: boolean
  countText?: string
  label?: string
  onLoadMore: () => void
}) {
  const t = useT()
  const resolvedLabel = label ?? t('raccoon.plugins.loadMore')
  const ref = useRef<HTMLDivElement>(null)
  const loadRef = useRef(onLoadMore)
  loadRef.current = onLoadMore

  useEffect(() => {
    if (!hasMore || loading || disabled || typeof IntersectionObserver === 'undefined') {
      return
    }
    const node = ref.current
    if (!node) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadRef.current()
        }
      },
      { rootMargin: '160px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [disabled, hasMore, loading])

  if (!hasMore && !countText) return null
  return (
    <div
      ref={ref}
      className="mt-2 flex shrink-0 items-center justify-center gap-2 py-1 text-secondary text-text-soft-400"
    >
      {countText && <span className="tabular-nums">{countText}</span>}
      {hasMore && (
        <Button
          size="3xsmall"
          mode="stroke"
          variant="neutral"
          isLoading={loading}
          disabled={disabled || loading}
          onClick={onLoadMore}
        >
          {resolvedLabel}
        </Button>
      )}
    </div>
  )
}

export function PluginPropertyRow({
  id,
  label,
  value,
  empty = false,
  wrap = false,
  mono = false,
  selectable = false,
  action,
}: {
  id: string
  label: string
  value: ReactNode
  empty?: boolean
  wrap?: boolean
  mono?: boolean
  selectable?: boolean
  action?: ReactNode
}) {
  return (
    <PropertyRow id={id} label={label}>
      {() => (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <PropertyValue
            empty={empty}
            wrap={wrap}
            className={mono ? 'mono' : undefined}
          >
            <span
              data-selectable={selectable || undefined}
              className={
                wrap
                  ? 'min-w-0 break-words [overflow-wrap:anywhere]'
                  : 'min-w-0 truncate'
              }
            >
              {value}
            </span>
          </PropertyValue>
          {action}
        </div>
      )}
    </PropertyRow>
  )
}
