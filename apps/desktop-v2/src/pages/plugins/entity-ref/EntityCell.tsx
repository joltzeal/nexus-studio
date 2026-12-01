import { useRef, useState, type CSSProperties } from 'react'
import {
  Alert,
  Badge,
  Button,
  IconButton,
  Popover,
  Tooltip,
  cn,
} from '@proxyshard/shardx-ui-kit'
import {
  entityPointerKey,
  type EntityRefRecord,
} from '@nexus/plugin-contracts/entity-ref'
import {
  CopyIcon,
  DeleteIcon,
  ExternalLinkIcon,
  ReplaceLinkIcon,
} from '../../../shared/icons'
import { labelColor } from '../../../shared/constants'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import { PropertySheet } from '../../../shared/ui/peek'
import { openExternalUrl } from '../../../raccoon/external-url'
import type { LiveEntityResolution } from '../../../raccoon/plugins/entity-ref/client'
import { navigateToEntitySource } from '../../../raccoon/plugins/entity-ref/navigation'
import {
  badgeColorForTone,
  labelColorIdForTone,
} from '../../../raccoon/plugins/entity-ref/tone'
import { PluginPropertyRow } from '../PluginControls'
import { PluginRowAction } from '../PluginRowAction'

function copyValue(value: string, label: string) {
  void clip.write(value).then(
    () => toast.ok(`${label}已复制`),
    (cause) => toast.fail({ title: `${label}复制失败`, detail: cause }),
  )
}

export function EntityChip({
  entityRef,
  resolution,
  onReplace,
  onUnlink,
  disabled = false,
  hideCopyIcon = false,
}: {
  entityRef: EntityRefRecord
  resolution?: LiveEntityResolution
  onReplace?: () => void
  onUnlink?: () => void
  disabled?: boolean
  hideCopyIcon?: boolean
}) {
  const triggerRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  const liveSummary = resolution?.status === 'live' ? resolution.summary : null
  const displayTitle = liveSummary?.title ?? entityRef.snapshot.title
  const displaySubtitle = liveSummary?.subtitle ?? entityRef.snapshot.subtitle
  const groupLabel = liveSummary?.group?.label ?? entityRef.snapshot.groupLabel
  const groupTone = liveSummary?.group?.tone ?? entityRef.snapshot.groupTone
  const statusBadge = liveSummary?.status ?? entityRef.snapshot.status
  const sourcePluginName = resolution?.pluginName ?? entityRef.pointer.pluginId

  const effectiveTone =
    resolution?.status === 'missing'
      ? 'danger'
      : resolution?.status === 'offline'
        ? 'warning'
        : (groupTone ?? statusBadge?.tone ?? 'info')
  const chipColorId = labelColorIdForTone(effectiveTone)

  const stateSuffix =
    resolution?.status === 'missing'
      ? '已失效'
      : resolution?.status === 'offline'
        ? '快照'
        : statusBadge?.label

  return (
    <div
      ref={triggerRef}
      className="group/entity inline-flex max-w-full min-w-0 items-center gap-0.5"
    >
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          if (!disabled) setOpen((current) => !current)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            e.stopPropagation()
            if (!disabled) setOpen((current) => !current)
          }
        }}
        style={
          chipColorId
            ? ({ '--label': labelColor(chipColorId) } as CSSProperties)
            : undefined
        }
        className={cn(
          'focus-ring forced-edge inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-chip-sm px-1.5 py-0.5 align-middle text-secondary transition-hover aria-disabled:opacity-50',
          chipColorId ? 'label-chip' : 'bg-bg-on-tile text-text-sub-600 hover:bg-bg-hover',
        )}
      >
        {groupLabel && groupLabel !== displayTitle && (
          <span className="shrink-0 opacity-80">{groupLabel}</span>
        )}
        {groupLabel && groupLabel !== displayTitle && (
          <span aria-hidden className="shrink-0 opacity-50">
            /
          </span>
        )}
        <Tooltip content={displayTitle} whenTruncated warm={false}>
          <span className="min-w-0 truncate font-medium">{displayTitle}</span>
        </Tooltip>
        {stateSuffix && (
          <>
            <span aria-hidden className="shrink-0 opacity-50">
              /
            </span>
            <span className="shrink-0 opacity-85">{stateSuffix}</span>
          </>
        )}
      </div>

      {!hideCopyIcon && (
        <span className="shrink-0 opacity-0 transition-hover group-hover/entity:opacity-100 group-focus-within/entity:opacity-100">
          <PluginRowAction
            label={`复制 ${displayTitle}`}
            icon={<CopyIcon className="size-3.5" />}
            onClick={() => copyValue(displayTitle, '关联标识')}
          />
        </span>
      )}

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        aria-label={`关联详情 ${displayTitle}`}
        className="w-[336px] p-3"
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-1">
                {groupLabel && (
                  <Badge size="small" color={badgeColorForTone(groupTone)}>
                    {groupLabel}
                  </Badge>
                )}
                {statusBadge && (
                  <Badge size="small" color={badgeColorForTone(statusBadge.tone)}>
                    {statusBadge.label}
                  </Badge>
                )}
                {liveSummary?.badges.map((badge) => (
                  <Badge
                    key={badge.label}
                    size="small"
                    color={badgeColorForTone(badge.tone)}
                  >
                    {badge.label}
                  </Badge>
                ))}
              </div>
              <span
                data-selectable
                className="break-words text-secondary font-medium text-text-strong-950"
              >
                {displayTitle}
              </span>
              {displaySubtitle && (
                <span data-selectable className="break-words text-micro text-text-sub-600">
                  {displaySubtitle}
                </span>
              )}
            </div>
            <IconButton
              size="3xsmall"
              label="复制标识"
              icon={<CopyIcon className="size-3.5" />}
              onClick={() => copyValue(displayTitle, '关联标识')}
            />
          </div>

          {resolution?.status === 'missing' && (
            <Alert status="error" variant="lighter" title="源记录已被删除">
              {`插件 ${sourcePluginName} 中已不存在该实体，建议更换或解除关联。`}
            </Alert>
          )}
          {resolution?.status === 'offline' && (
            <Alert status="warning" variant="lighter" title="源插件未运行">
              {`当前展示关联时保存的本地快照（来源：${sourcePluginName}）。`}
            </Alert>
          )}

          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="entity-source"
                label="来源插件"
                value={sourcePluginName}
              />
              {liveSummary?.attributes.map((attr) => (
                <PluginPropertyRow
                  key={attr.key}
                  id={`entity-attr-${attr.key}`}
                  label={attr.label}
                  value={attr.value}
                  mono={attr.mono}
                  selectable
                  action={
                    <div className="flex shrink-0 items-center gap-0.5">
                      {attr.copyable && (
                        <IconButton
                          size="3xsmall"
                          label={`复制 ${attr.label}`}
                          icon={<CopyIcon className="size-3.5" />}
                          onClick={() => copyValue(attr.value, attr.label)}
                        />
                      )}
                      {attr.href && (
                        <IconButton
                          size="3xsmall"
                          label={`打开 ${attr.label}`}
                          icon={<ExternalLinkIcon className="size-3.5" />}
                          onClick={() => {
                            void openExternalUrl(attr.href!).catch((cause) =>
                              toast.fail({ title: '无法打开外部链接', detail: cause }),
                            )
                          }}
                        />
                      )}
                    </div>
                  }
                />
              ))}
              {liveSummary?.shallowRelations.map((rel) => (
                <PluginPropertyRow
                  key={`${rel.label}:${rel.title}`}
                  id={`entity-rel-${rel.label}`}
                  label={rel.label}
                  value={rel.title}
                />
              ))}
              <PluginPropertyRow
                id="entity-linked-at"
                label="关联时间"
                value={new Date(entityRef.linkedAt).toLocaleString()}
              />
            </div>
          </PropertySheet>

          <div className="row-line flex flex-wrap items-center justify-between gap-1.5 pt-2.5">
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              leftIcon={<ExternalLinkIcon className="size-3.5" />}
              onClick={() => {
                setOpen(false)
                if (!navigateToEntitySource(entityRef.pointer)) {
                  toast.err('目标插件当前未启用或未安装')
                }
              }}
            >
              前往源插件
            </Button>
            <div className="flex items-center gap-1">
              {onReplace && (
                <Button
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  disabled={disabled}
                  leftIcon={<ReplaceLinkIcon className="size-3.5" />}
                  onClick={() => {
                    setOpen(false)
                    onReplace()
                  }}
                >
                  更换
                </Button>
              )}
              {onUnlink && (
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="error"
                  disabled={disabled}
                  leftIcon={<DeleteIcon className="size-3.5" />}
                  onClick={() => {
                    setOpen(false)
                    onUnlink()
                  }}
                >
                  解除关联
                </Button>
              )}
            </div>
          </div>
        </div>
      </Popover>
    </div>
  )
}

export function EntityCell({
  value,
  resolutions,
  emptyLabel = '未关联',
  disabled = false,
  hideCopyIcon = false,
  wrap = false,
  onPick,
  onUnlinkOne,
}: {
  value: EntityRefRecord | readonly EntityRefRecord[] | null | undefined
  resolutions: Readonly<Record<string, LiveEntityResolution>>
  emptyLabel?: string
  disabled?: boolean
  hideCopyIcon?: boolean
  wrap?: boolean
  onPick?: () => void
  onUnlinkOne?: (target: EntityRefRecord) => void
}) {
  const list: EntityRefRecord[] = !value
    ? []
    : Array.isArray(value)
      ? [...value]
      : [value as EntityRefRecord]

  if (list.length === 0) {
    if (!onPick) {
      return <span className="text-secondary text-text-soft-400">—</span>
    }
    return (
      <Button
        size="3xsmall"
        mode="ghost"
        variant="neutral"
        static
        disabled={disabled}
        className="-mx-1 text-secondary text-text-soft-400 hover:text-text-sub-600"
        onClick={(e) => {
          e.stopPropagation()
          onPick()
        }}
      >
        {emptyLabel}
      </Button>
    )
  }

  const shown = wrap ? list : list.slice(0, 1)
  const extraCount = wrap ? 0 : list.length - shown.length

  return (
    <div
      className={cn(
        'flex max-w-full min-w-0 items-center gap-1',
        wrap ? 'flex-wrap' : 'overflow-hidden',
      )}
    >
      {shown.map((ref) => {
        const key = entityPointerKey(ref.pointer)
        return (
          <EntityChip
            key={key}
            entityRef={ref}
            resolution={resolutions[key]}
            disabled={disabled}
            hideCopyIcon={hideCopyIcon}
            onReplace={onPick}
            onUnlink={onUnlinkOne ? () => onUnlinkOne(ref) : undefined}
          />
        )
      })}
      {extraCount > 0 && (
        <Button
          size="3xsmall"
          mode="ghost"
          variant="neutral"
          static
          disabled={disabled || !onPick}
          className="shrink-0 tabular-nums"
          onClick={(e) => {
            e.stopPropagation()
            onPick?.()
          }}
        >
          {`+${extraCount}`}
        </Button>
      )}
    </div>
  )
}
