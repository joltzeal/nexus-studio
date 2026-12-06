// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@proxyshard/shardx-ui-kit'
import { NativeThemeSync } from '../../app/nativeTheme'
import { THEME_PRESETS, type ThemePreset } from '../model/themePreset'
import { ThemePresetPicker } from './ThemePresetPicker'

function stubMatchMedia(dark: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('dark') ? dark : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
}

describe('ThemePresetPicker & cross-window theme sync', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-theme-preset')
    stubMatchMedia(false)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('renders all 5 presets with isolated polarity swatches and supports keyboard navigation', async () => {
    window.localStorage.setItem('shardx-ui-kit-theme', 'dark')
    let selected: ThemePreset = 'default'
    const onChange = vi.fn((next: ThemePreset) => {
      selected = next
    })
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ThemePresetPicker value={selected} onChange={onChange} />
        </ThemeProvider>,
      )
    })

    const radios = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    expect(radios).toHaveLength(THEME_PRESETS.length)
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')

    for (const preset of THEME_PRESETS) {
      const swatch = host.querySelector(
        `[data-theme-preset-option="${preset}"] .theme-preset-swatch`,
      )
      expect(swatch).not.toBeNull()
      expect(swatch!.getAttribute('data-theme')).toBe('dark')
      expect(swatch!.getAttribute('data-theme-preset')).toBe(preset)
    }

    await act(async () => {
      radios[0]!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      )
    })
    expect(onChange).toHaveBeenCalledWith('graphite')

    await act(async () => {
      root.render(
        <ThemeProvider>
          <ThemePresetPicker value="graphite" onChange={onChange} />
        </ThemeProvider>,
      )
    })
    const updatedRadios = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    )
    await act(async () => {
      updatedRadios[1]!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      )
    })
    expect(onChange).toHaveBeenCalledWith('sand')

    await act(async () => {
      updatedRadios[2]!.click()
    })
    expect(onChange).toHaveBeenCalledWith('ocean')
  })

  it('updates ThemeProvider polarity when another window writes shardx-ui-kit-theme', async () => {
    window.localStorage.setItem('shardx-ui-kit-theme', 'light')
    await act(async () => {
      root.render(
        <ThemeProvider>
          <NativeThemeSync />
          <div>shell</div>
        </ThemeProvider>,
      )
    })
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')

    await act(async () => {
      window.localStorage.setItem('shardx-ui-kit-theme', 'dark')
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'shardx-ui-kit-theme',
          newValue: 'dark',
        }),
      )
    })
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })
})
