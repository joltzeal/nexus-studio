import { useId, useMemo, useRef, useState } from 'react'
import {
  Button,
  cn,
  IconButton,
  Label,
  Popover,
  Select,
} from '@proxyshard/shardx-ui-kit'
import {
  ChevronDownIcon,
  ClockIcon,
  MoveLeftIcon,
  MoveRightIcon,
} from '../../../shared/icons'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => {
  const padded = String(hour).padStart(2, '0')
  return { value: padded, label: `${padded} 时` }
})

const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, minute) => {
  const padded = String(minute).padStart(2, '0')
  return { value: padded, label: `${padded} 分` }
})

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

export function formatLocalDateTimeValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function parseLocalDateTimeValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const parsed = new Date(year, month, day, hour, minute, 0, 0)
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hour ||
    parsed.getMinutes() !== minute
  ) {
    return null
  }
  return parsed
}

function buildCalendarCells(year: number, month: number) {
  const firstDay = new Date(year, month, 1)
  const startOffset = (firstDay.getDay() + 6) % 7
  const cells: { date: Date; inMonth: boolean; key: string }[] = []
  for (let index = 0; index < 42; index += 1) {
    const cellDate = new Date(year, month, 1 - startOffset + index)
    const key = `${cellDate.getFullYear()}-${pad2(cellDate.getMonth() + 1)}-${pad2(cellDate.getDate())}`
    cells.push({
      date: cellDate,
      inMonth: cellDate.getMonth() === month && cellDate.getFullYear() === year,
      key,
    })
  }
  return cells
}

export function ExpiryDateTimePicker({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const id = useId()
  const triggerId = `${id}-expiry`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)

  const parsed = useMemo(() => parseLocalDateTimeValue(value), [value])
  const initialRefDate = parsed ?? new Date()
  const [viewYear, setViewYear] = useState(() => initialRefDate.getFullYear())
  const [viewMonth, setViewMonth] = useState(() => initialRefDate.getMonth())

  const selectedKey = parsed
    ? `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`
    : null
  const now = new Date()
  const todayKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  const hourValue = parsed ? pad2(parsed.getHours()) : '23'
  const minuteValue = parsed ? pad2(parsed.getMinutes()) : '59'

  const cells = useMemo(
    () => buildCalendarCells(viewYear, viewMonth),
    [viewMonth, viewYear],
  )

  function openPopover() {
    if (disabled) return
    const target = parsed ?? new Date()
    setViewYear(target.getFullYear())
    setViewMonth(target.getMonth())
    setOpen((current) => !current)
  }

  function stepMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
  }

  function applyDate(cellDate: Date) {
    const next = new Date(
      cellDate.getFullYear(),
      cellDate.getMonth(),
      cellDate.getDate(),
      Number(hourValue),
      Number(minuteValue),
      0,
      0,
    )
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
    onChange(formatLocalDateTimeValue(next))
  }

  function applyTime(nextHour: string, nextMinute: string) {
    const base = parsed ?? new Date()
    const next = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate(),
      Number(nextHour),
      Number(nextMinute),
      0,
      0,
    )
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
    onChange(formatLocalDateTimeValue(next))
  }

  function applyPreset(days: number) {
    const nowTime = new Date()
    const base = parsed && parsed.getTime() > nowTime.getTime() ? new Date(parsed) : nowTime
    const next = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + days,
      parsed ? parsed.getHours() : 23,
      parsed ? parsed.getMinutes() : 59,
      0,
      0,
    )
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
    onChange(formatLocalDateTimeValue(next))
  }

  const displayLabel = parsed
    ? `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())} ${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`
    : ''

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={triggerId}>{label}</Label>
      <Button
        id={triggerId}
        ref={triggerRef}
        size="xsmall"
        mode="stroke"
        variant="neutral"
        contentAlign="start"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-expiry-trigger=""
        onClick={openPopover}
        className="w-full"
        leftIcon={<ClockIcon className="size-3.5 text-text-sub-600" />}
        rightIcon={<ChevronDownIcon className="size-3.5 text-text-sub-600" />}
      >
        <span
          className={cn(
            'flex-1 truncate text-left tabular-nums',
            displayLabel ? 'text-text-strong-950' : 'text-text-soft-400',
          )}
        >
          {displayLabel || '选择到期日期与时间'}
        </span>
      </Button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        align="start"
        aria-label={label}
        className="w-[304px] p-3"
      >
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => applyPreset(7)}
            >
              +7 天
            </Button>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => applyPreset(30)}
            >
              +30 天
            </Button>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => applyPreset(90)}
            >
              +90 天
            </Button>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => applyPreset(365)}
            >
              +1 年
            </Button>
          </div>

          <div className="flex items-center justify-between gap-1">
            <IconButton
              size="3xsmall"
              label="上个月"
              icon={<MoveLeftIcon className="size-3.5" />}
              onClick={() => stepMonth(-1)}
            />
            <span className="text-secondary font-medium text-text-strong-950 tabular-nums">
              {viewYear} 年 {pad2(viewMonth + 1)} 月
            </span>
            <IconButton
              size="3xsmall"
              label="下个月"
              icon={<MoveRightIcon className="size-3.5" />}
              onClick={() => stepMonth(1)}
            />
          </div>

          <div className="grid grid-cols-7 gap-0.5 text-center">
            {WEEKDAYS.map((weekday) => (
              <span
                key={weekday}
                className="py-0.5 text-secondary font-medium text-text-soft-400"
              >
                {weekday}
              </span>
            ))}
            {cells.map((cell) => {
              const isSelected = cell.key === selectedKey
              const isToday = cell.key === todayKey
              return (
                <Button
                  key={cell.key}
                  size="3xsmall"
                  mode={isSelected ? 'filled' : isToday ? 'lighter' : 'ghost'}
                  variant={isSelected ? 'primary' : 'neutral'}
                  data-calendar-date={cell.key}
                  aria-pressed={isSelected}
                  onClick={() => applyDate(cell.date)}
                  className={cn(
                    'w-full px-0 tabular-nums',
                    !isSelected && !cell.inMonth && 'text-text-soft-400',
                  )}
                >
                  {cell.date.getDate()}
                </Button>
              )
            })}
          </div>

          <div className="flex items-center justify-between gap-1.5 border-t border-stroke-soft-200 pt-2.5">
            <div className="flex items-center gap-1">
              <Select
                aria-label="到期小时"
                size="xsmall"
                className="w-[82px]"
                value={hourValue}
                options={HOUR_OPTIONS}
                onChange={(nextHour) => applyTime(nextHour, minuteValue)}
              />
              <Select
                aria-label="到期分钟"
                size="xsmall"
                className="w-[82px]"
                value={minuteValue}
                options={MINUTE_OPTIONS}
                onChange={(nextMinute) => applyTime(hourValue, nextMinute)}
              />
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                onClick={() => applyTime('23', '59')}
              >
                23:59
              </Button>
            </div>
            <Button
              size="3xsmall"
              mode="filled"
              variant="primary"
              onClick={() => setOpen(false)}
            >
              完成
            </Button>
          </div>
        </div>
      </Popover>
    </div>
  )
}
