import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Owner item 10: in dark, a popover, menu or select list blended into the
// list behind it (both were #222222). The popover has its own surface token.

const css = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf8')
const THEME_PRESETS = ['default', 'graphite', 'ocean', 'forest', 'sand'] as const

/** Reads custom properties declared in top-level blocks matching `selector`. */
function blockTokens(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`, 'g')
  for (const m of css.matchAll(re)) {
    const body = m[1].replace(/\/\*[\s\S]*?\*\//g, '')
    for (const d of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      out[d[1]] = d[2].trim()
    }
  }
  return out
}

function tokensFor(theme: 'light' | 'dark', preset: string): Record<string, string> {
  const out = { ...blockTokens(':root') }
  if (theme === 'dark') Object.assign(out, blockTokens('[data-theme="dark"]'))
  if (preset !== 'default') {
    Object.assign(out, blockTokens(`[data-theme="${theme}"][data-theme-preset="${preset}"]`))
  }
  return out
}

/** OKLab lightness of an sRGB hex. */
function lightness(hex: string): number {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = [lin(0), lin(1), lin(2)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
}

describe('popover surface (clarity fixes, item 10)', () => {
  it('defines light and dark --bg-popover tokens for every preset, keeping default light pure white', () => {
    expect(tokensFor('light', 'default')['--bg-popover'].toLowerCase()).toBe('#ffffff')
    for (const preset of THEME_PRESETS) {
      expect(tokensFor('light', preset)['--bg-popover']).toMatch(/^#[0-9a-f]{6}$/i)
      expect(tokensFor('dark', preset)['--bg-popover']).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('dark: the popover is at least 0.04 OKLCH lighter than the list tile across every preset', () => {
    const def = tokensFor('dark', 'default')
    expect(def['--bg-tile'].toLowerCase()).toBe('#222222')
    for (const preset of THEME_PRESETS) {
      const t = tokensFor('dark', preset)
      expect(lightness(t['--bg-popover']) - lightness(t['--bg-tile'])).toBeGreaterThanOrEqual(0.04)
    }
  })

  it('dark: the popover is lighter than the hovered row on a tile across every preset', () => {
    for (const preset of THEME_PRESETS) {
      const t = tokensFor('dark', preset)
      expect(lightness(t['--bg-popover']) - lightness(t['--bg-row-hover-tile'])).toBeGreaterThanOrEqual(0.02)
    }
  })

  it('is available as a utility (bg-bg-popover)', () => {
    expect(css).toMatch(/--color-bg-popover:\s*var\(--bg-popover\)/)
  })
})
