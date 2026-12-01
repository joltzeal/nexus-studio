import { useState } from 'react'
import { Button } from '@proxyshard/shardx-ui-kit'
import {
  entityPointerKey,
  type EntityRefRecord,
} from '@nexus/plugin-contracts/entity-ref'
import type { EntityRefTargetFilter } from '@nexus/plugin-contracts/account-pool'
import { AddIcon } from '../../../shared/icons'
import type { LiveEntityResolution } from '../../../raccoon/plugins/entity-ref/client'
import { EntityChip } from './EntityCell'
import { EntityPickerModal } from './EntityPickerModal'

export function EntityFormField({
  label,
  required = false,
  cardinality = 'one',
  filter,
  value,
  resolutions = {},
  occupancyByPointerKey,
  disabled = false,
  hint,
  error,
  onChange,
}: {
  label: string
  required?: boolean
  cardinality?: 'one' | 'many'
  filter?: EntityRefTargetFilter | null
  value: EntityRefRecord | EntityRefRecord[] | null | undefined
  resolutions?: Readonly<Record<string, LiveEntityResolution>>
  occupancyByPointerKey?: Readonly<Record<string, number>>
  disabled?: boolean
  hint?: string
  error?: string
  onChange: (next: EntityRefRecord | EntityRefRecord[] | null) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)

  const list: EntityRefRecord[] = !value
    ? []
    : Array.isArray(value)
      ? value
      : [value]

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-field-label text-text-strong-950">
          {label}
          {required ? ' *' : ''}
        </span>
        {(cardinality === 'many' || list.length === 0) && (
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            disabled={disabled}
            leftIcon={<AddIcon className="size-3.5" />}
            onClick={() => setPickerOpen(true)}
          >
            {cardinality === 'many' ? '添加关联' : '选择关联'}
          </Button>
        )}
      </div>

      {list.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-control bg-bg-weak-50 px-2.5 py-2">
          {list.map((ref) => {
            const key = entityPointerKey(ref.pointer)
            return (
              <EntityChip
                key={key}
                entityRef={ref}
                resolution={resolutions[key]}
                disabled={disabled}
                hideCopyIcon
                onReplace={() => setPickerOpen(true)}
                onUnlink={() => {
                  if (cardinality === 'one') {
                    onChange(null)
                  } else {
                    onChange(list.filter((r) => entityPointerKey(r.pointer) !== key))
                  }
                }}
              />
            )
          })}
        </div>
      ) : (
        <div
          className={`rounded-control bg-bg-weak-50 px-3 py-2 text-secondary ${
            error ? 'ring-1 ring-inset ring-error-base text-error-text' : 'text-text-soft-400'
          }`}
        >
          未选择关联项
        </div>
      )}

      {(error || hint) && (
        <p
          className={`m-0 text-secondary ${
            error ? 'text-error-text' : 'text-text-sub-600'
          }`}
        >
          {error ?? hint}
        </p>
      )}

      {pickerOpen && (
        <EntityPickerModal
          open={pickerOpen}
          title={`选择 ${label}`}
          cardinality={cardinality}
          filter={filter}
          initialSelection={list}
          occupancyByPointerKey={occupancyByPointerKey}
          onClose={() => setPickerOpen(false)}
          onConfirm={(selected) => {
            setPickerOpen(false)
            if (cardinality === 'one') {
              onChange(selected[0] ?? null)
            } else {
              onChange(selected)
            }
          }}
        />
      )}
    </div>
  )
}
