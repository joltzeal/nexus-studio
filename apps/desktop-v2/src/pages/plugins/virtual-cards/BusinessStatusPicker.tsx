import { useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Combobox,
  Popover,
  Tooltip,
  cn,
  type ComboboxOption,
} from '@proxyshard/shardx-ui-kit'
import type {
  VirtualCardBusinessTag,
  VirtualCardRecord,
} from '@nexus/plugin-contracts/virtual-cards'
import { labelColor, type LabelColorId } from '../../../shared/constants'
import { labelColorIdForTone } from '../../../raccoon/plugins/entity-ref/tone'

function colorIdForBusinessTag(tag: VirtualCardBusinessTag): LabelColorId | null {
  if (tag.id === 'fav' || tag.emoji === '💗' || tag.emoji === '❤️') return 'magenta'
  if (tag.id === 'hot' || tag.emoji === '🔥') return 'orange'
  if (tag.emoji === '⭐') return 'yellow'
  return labelColorIdForTone(tag.tone)
}

export function BusinessTagChip({ tag }: { tag: VirtualCardBusinessTag }) {
  const colorId = colorIdForBusinessTag(tag)
  const text = `${tag.emoji} ${tag.label}`
  return (
    <span
      data-tag={tag.id}
      style={colorId ? ({ '--label': labelColor(colorId) } as CSSProperties) : undefined}
      className={cn(
        'forced-edge inline-flex max-w-full min-w-0 shrink items-center gap-1 rounded-chip-sm px-1.5 py-0.5 align-middle text-secondary',
        colorId ? 'label-chip' : 'bg-bg-on-tile text-text-sub-600',
      )}
    >
      <span className="truncate">{text}</span>
    </span>
  )
}

/**
 * Row-start cell for Virtual Card internal business status (emoji tags like 👍 / 💗).
 * Styled identically to `全部配置` (`ProfilesPage`) `TagChips` cell.
 */
export function BusinessStatusCell({
  card,
  tagMap,
  disabled = false,
  onOpenPicker,
}: {
  card: VirtualCardRecord
  tagMap: ReadonlyMap<string, VirtualCardBusinessTag>
  disabled?: boolean
  onOpenPicker: (anchorEl: HTMLElement) => void
}) {
  const cellRef = useRef<HTMLDivElement>(null)
  const activeTags = card.businessTagIds
    .map((id) => tagMap.get(id))
    .filter((t): t is VirtualCardBusinessTag => Boolean(t))

  const handleOpen = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation()
    if (disabled || !cellRef.current) return
    onOpenPicker(cellRef.current)
  }

  return (
    <div ref={cellRef} className="group/cell flex min-w-0 items-center self-stretch">
      <Tooltip
        warm={false}
        content={
          activeTags.length > 0
            ? `${activeTags.map((t) => `${t.emoji} ${t.label}`).join(' / ')}（点击修改）`
            : '点击标记业务状态（👍 / 💗 等）'
        }
      >
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          data-business-status-trigger={card.id}
          aria-label={`设置虚拟卡 ${card.cardNumber} 业务状态`}
          onClick={handleOpen}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              handleOpen(e)
            }
          }}
          className="-mx-1 inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 overflow-hidden rounded-chip-sm px-1 py-0.5 transition-hover focus-ring hover:bg-bg-hover"
        >
          {activeTags.length === 0 ? (
            <span className="text-secondary text-text-soft-400 group-hover/cell:text-text-sub-600">
              —
            </span>
          ) : (
            <>
              {activeTags.slice(0, 2).map((tag) => (
                <BusinessTagChip key={tag.id} tag={tag} />
              ))}
              {activeTags.length > 2 && (
                <span className="shrink-0 text-micro text-text-sub-600 tabular-nums">
                  {`+${activeTags.length - 2}`}
                </span>
              )}
            </>
          )}
        </div>
      </Tooltip>
    </div>
  )
}

/**
 * Quick-select Popover for Virtual Card business status tags, modeled 1:1 after
 * `全部配置`'s `TagPicker.tsx`: clean `w-[260px] p-0` multi-select Combobox with
 * `.label-chip` rows, instant search, and Enter-to-create custom emoji tags.
 */
export function BusinessStatusPicker({
  open,
  cards,
  tags,
  anchorRef,
  anchorPoint,
  busy = false,
  onToggle,
  onCreate,
  onClose,
}: {
  open: boolean
  cards: readonly VirtualCardRecord[]
  tags: readonly VirtualCardBusinessTag[]
  anchorRef?: React.RefObject<HTMLElement | null>
  anchorPoint?: { x: number; y: number }
  busy?: boolean
  onToggle: (cardIds: string[], tagId: string) => void
  onCreate: (input: string, cardIds: string[]) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const cardIds = useMemo(() => cards.map((c) => c.id), [cards])

  const countOf = (tagId: string) =>
    cards.filter((c) => c.businessTagIds.includes(tagId)).length

  const allChecked = useMemo(
    () =>
      tags
        .filter((tag) => cards.length > 0 && countOf(tag.id) === cards.length)
        .map((tag) => tag.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- derived from cards & tags
    [cards, tags],
  )

  const someChecked = useMemo(
    () =>
      tags
        .filter((tag) => {
          const n = countOf(tag.id)
          return n > 0 && n < cards.length
        })
        .map((tag) => tag.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- derived from cards & tags
    [cards, tags],
  )

  const options = useMemo<ComboboxOption[]>(
    () =>
      tags.map((tag) => ({
        value: tag.id,
        label: `${tag.emoji} ${tag.label}`,
        content: <BusinessTagChip tag={tag} />,
      })),
    [tags],
  )

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setQuery('')
          onClose()
        }
      }}
      anchorRef={anchorRef}
      anchorPoint={anchorPoint}
      align="start"
      aria-label="选择业务状态"
      className="w-[260px] p-0"
    >
      <Combobox
        multiple
        aria-label="搜索或新建业务状态"
        placeholder="搜索或输入如 ⭐ 备用 新建…"
        options={options}
        value={allChecked}
        mixed={someChecked}
        query={query}
        onQueryChange={(q) => setQuery(q.replace(/\s+/g, ' ').slice(0, 40))}
        onChange={(tagId) => {
          if (!busy && cardIds.length > 0) onToggle(cardIds, tagId)
        }}
        onCreate={(rawName) => {
          if (busy || !rawName.trim()) return
          onCreate(rawName.trim(), cardIds)
          setQuery('')
        }}
        createLabel={(name) => `新建状态 “${name}”`}
        emptyText="暂无匹配状态，可直接回车新建"
      />
    </Popover>
  )
}
