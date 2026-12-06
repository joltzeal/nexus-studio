import { useRef, type KeyboardEvent } from 'react'
import { Button, cn, useTheme } from '@proxyshard/shardx-ui-kit'
import { useT } from '../i18n'
import { THEME_PRESETS, type ThemePreset } from '../model/themePreset'

const PRESET_LABELS: Record<ThemePreset, string> = {
  default: 'settings.themePresetDefault',
  graphite: 'settings.themePresetGraphite',
  ocean: 'settings.themePresetOcean',
  forest: 'settings.themePresetForest',
  sand: 'settings.themePresetSand',
}

/** Compact radio-pill selector for built-in multi-theme presets. */
export function ThemePresetPicker({
  value,
  onChange,
  ariaLabelledBy,
  ariaDescribedBy,
}: {
  value: ThemePreset
  onChange: (next: ThemePreset) => void
  ariaLabelledBy?: string
  ariaDescribedBy?: string
}) {
  const t = useT()
  const { resolvedTheme } = useTheme()
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let step = 0
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') step = 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') step = -1
    else if (event.key === 'Home') step = -index
    else if (event.key === 'End') step = THEME_PRESETS.length - 1 - index
    else return
    event.preventDefault()
    const nextIndex = (index + step + THEME_PRESETS.length) % THEME_PRESETS.length
    const next = THEME_PRESETS[nextIndex]
    onChange(next)
    refs.current[nextIndex]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      className="flex flex-wrap items-center gap-2"
    >
      {THEME_PRESETS.map((id, index) => {
        const active = value === id
        return (
          <Button
            key={id}
            ref={(el) => {
              refs.current[index] = el
            }}
            type="button"
            size="xsmall"
            variant={active ? 'primary' : 'neutral'}
            mode={active ? 'lighter' : 'stroke'}
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            data-theme-preset-option={id}
            leftIcon={
              <span
                aria-hidden
                data-theme={resolvedTheme}
                data-theme-preset={id}
                className="theme-preset-swatch forced-content inline-block size-[14px] shrink-0 rounded-full ring-1 ring-inset ring-stroke-image"
              />
            }
            className={cn(
              'gap-2 px-2.5',
              active && 'selected-ring aria-checked:forced-selected',
            )}
          >
            {t(PRESET_LABELS[id])}
          </Button>
        )
      })}
    </div>
  )
}
