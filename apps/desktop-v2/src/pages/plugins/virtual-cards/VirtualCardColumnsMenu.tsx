import { useRef, useState } from 'react'
import { Button, Checkbox, IconButton, Popover, Tooltip } from '@proxyshard/shardx-ui-kit'
import { DisplayIcon, SortAscIcon, SortDescIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import {
  placeBefore,
  setShown,
  type ColumnDef,
  type ColumnsApi,
} from '../../../shared/lib/tableColumns'
import { SelectField } from '../../../shared/ui/SelectField'
import type { ListSort } from '../../../shared/ui/listHeader'

/**
 * Display menu modeled 1:1 after `全部配置` (`ProfileDisplayMenu`) and `ProxyDisplayMenu`:
 * lives in `PageHeader` actions under `显示`, controlling sort order, column visibility,
 * and column sequence reordering (alongside native header drag-and-drop).
 */
export function VirtualCardColumnsMenu<Id extends string>({
  defs,
  api,
  sort,
  onSortChange,
  disabled = false,
}: {
  defs: readonly ColumnDef<Id>[]
  api: ColumnsApi<Id>
  sort: ListSort<Id>
  onSortChange: (next: ListSort<Id>) => void
  disabled?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const byId = new Map(defs.map((d) => [d.id, d]))
  const hiddenSet = new Set(api.set.hidden)

  const movableOrder = api.set.order.filter((id) => byId.get(id)?.movable)
  const titleText = t('profileDisplay.title')

  const moveOrder = (id: Id, dir: -1 | 1) => {
    const idx = movableOrder.indexOf(id)
    if (idx < 0) return
    if (dir === -1 && idx > 0) {
      api.setSet(placeBefore(defs, api.set, id, movableOrder[idx - 1]!))
    } else if (dir === 1 && idx < movableOrder.length - 1) {
      const afterNext = movableOrder[idx + 2] ?? null
      api.setSet(placeBefore(defs, api.set, id, afterNext))
    }
  }

  const sortValue = sort ? `${sort.id}:${sort.dir}` : 'default'
  const sortOptions = [
    { value: 'default', label: t('profileFilterBar.orderAdded') },
    { value: 'createdAt:descending', label: '创建时间 ↓' },
    { value: 'createdAt:ascending', label: '创建时间 ↑' },
    { value: 'cardBin:ascending', label: '卡 BIN ↑' },
    { value: 'cardBin:descending', label: '卡 BIN ↓' },
    { value: 'expiry:ascending', label: '有效期 ↑' },
    { value: 'expiry:descending', label: '有效期 ↓' },
    { value: 'country:ascending', label: '国家 ↑' },
    { value: 'cardholder:ascending', label: '持卡人 ↑' },
  ]

  return (
    <>
      <Tooltip content={titleText} whenTruncated>
        <Button
          ref={triggerRef}
          data-display-trigger
          size="xsmall"
          mode="stroke"
          variant="neutral"
          disabled={disabled}
          leftIcon={<DisplayIcon className="size-3.5" />}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {titleText}
        </Button>
      </Tooltip>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        align="end"
        aria-label={titleText}
        className="flex w-[264px] flex-col gap-3 p-3"
      >
        <SelectField
          label={t('profileFilterBar.orderTitle')}
          value={sortValue}
          options={sortOptions}
          onChange={(val) => {
            if (val === 'default') {
              onSortChange(null)
              return
            }
            const [colId, dir] = val.split(':') as [Id, 'ascending' | 'descending']
            onSortChange({ id: colId, dir })
          }}
        />

        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1.5 p-0 text-section-title text-text-strong-950">
            {t('profileDisplay.columns')}
          </legend>
          <div className="flex max-h-[280px] flex-col gap-0.5 overflow-y-auto pr-0.5">
            {api.set.order.map((id) => {
              const def = byId.get(id)
              if (!def) return null
              const checked = !hiddenSet.has(id)
              const movIdx = movableOrder.indexOf(id)
              const canMoveUp = def.movable && movIdx > 0
              const canMoveDown =
                def.movable && movIdx >= 0 && movIdx < movableOrder.length - 1
              const label = def.title(t)

              return (
                <div
                  key={id}
                  data-column-option={id}
                  className="group/col flex items-center justify-between gap-2 rounded-control px-1.5 py-0.5 transition-hover hover:bg-bg-hover"
                >
                  <Checkbox
                    wrapperClassName="min-w-0 grow"
                    label={label}
                    checked={checked}
                    disabled={!def.hideable}
                    onChange={(e) =>
                      api.setSet(setShown(defs, api.set, id, e.target.checked))
                    }
                  />
                  {!def.movable ? (
                    <span className="shrink-0 text-micro text-text-soft-400">固定</span>
                  ) : (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-hover group-hover/col:opacity-100 group-focus-within/col:opacity-100">
                      <IconButton
                        size="3xsmall"
                        label={`前移 ${label}`}
                        disabled={!canMoveUp}
                        icon={<SortAscIcon className="size-3.5" />}
                        onClick={() => moveOrder(id, -1)}
                      />
                      <IconButton
                        size="3xsmall"
                        label={`后移 ${label}`}
                        disabled={!canMoveDown}
                        icon={<SortDescIcon className="size-3.5" />}
                        onClick={() => moveOrder(id, 1)}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </fieldset>

        {!api.pristine && (
          <Button
            variant="neutral"
            mode="ghost"
            size="2xsmall"
            className="self-start"
            data-display-reset
            onClick={api.reset}
          >
            {t('profileDisplay.reset')}
          </Button>
        )}
      </Popover>
    </>
  )
}
