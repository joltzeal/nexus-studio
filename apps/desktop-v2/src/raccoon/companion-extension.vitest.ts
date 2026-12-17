import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const extensionDir = fileURLToPath(
  new URL('../../../../extensions/raccoon-companion', import.meta.url),
)

describe('Raccoon Companion built-in browser extension', () => {
  it('enforces zero-fingerprint MV3 manifest invariants and strict offline CSP', () => {
    const raw = readFileSync(`${extensionDir}/manifest.json`, 'utf8')
    const manifest = JSON.parse(raw) as Record<string, unknown>

    expect(manifest.manifest_version).toBe(3)
    // Never ship a static public RSA key or web-accessible resources that sites could probe
    expect(manifest.key).toBeUndefined()
    expect(manifest.web_accessible_resources).toBeUndefined()
    expect(manifest.content_scripts).toBeUndefined()
    expect(manifest.host_permissions).toBeUndefined()
    expect(manifest.externally_connectable).toBeUndefined()
    // Per user decision: never override default New Tab page
    expect(manifest.chrome_url_overrides).toBeUndefined()

    expect(manifest.permissions).toEqual([
      'storage',
      'tabs',
      'sidePanel',
      'clipboardWrite',
      'nativeMessaging',
    ])
    expect(manifest.side_panel).toEqual({
      default_path: 'raccoon-companion.html?mode=sidepanel',
    })

    const csp = (manifest.content_security_policy as { extension_pages?: string })
      ?.extension_pages
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("frame-src 'self'")
    expect(csp).not.toContain('unsafe-inline')

    expect(existsSync(`${extensionDir}/raccoon-companion.html`)).toBe(true)
    expect(existsSync(`${extensionDir}/raccoon-companion.js`)).toBe(true)
    expect(existsSync(`${extensionDir}/raccoon-companion.css`)).toBe(true)
    expect(existsSync(`${extensionDir}/icons/32.png`)).toBe(true)
    expect(existsSync(`${extensionDir}/icons/128.png`)).toBe(true)

    const expectedSubmodules = [
      'who/egress.mjs',
      'who/infer.mjs',
      'who/models.mjs',
      'who/wasm.mjs',
      'who/exif.mjs',
      'who/regions.mjs',
      'who/sniffers.mjs',
      'who/i18n-zh.mjs',
      'who/i18n-en.mjs',
      'who/cities-zh-cn.mjs',
      'who/who-worker.js',
      'who/who-iframe.html',
      'who/who-engine.mjs',
      'who/who-panel.mjs',
      'who/who-boot.mjs',
      'payment/payment-panel.mjs',
    ]
    const rustEmbeds = readFileSync(
      fileURLToPath(
        new URL('../../../desktop/src-tauri/src/core/shardbrowser_extensions.rs', import.meta.url),
      ),
      'utf8',
    )
    for (const rel of expectedSubmodules) {
      expect(existsSync(`${extensionDir}/${rel}`), `missing ${rel}`).toBe(true)
      expect(rustEmbeds, `missing Rust embed for ${rel}`).toContain(`"${rel}"`)
    }

    const html = readFileSync(`${extensionDir}/raccoon-companion.html`, 'utf8')
    expect(html).toContain('who/who-boot.mjs')
    expect(html).toContain('payment/payment-panel.mjs')
    expect(html).toContain('id="rc-who-ad-slot"')
  })

  it('aligns extension CSS variables with ShardX UI Kit light and dark tokens', () => {
    const css = readFileSync(`${extensionDir}/raccoon-companion.css`, 'utf8')
    expect(css).toContain('--color-primary-base: #535efd;')
    expect(css).toContain('--bg-canvas: #f5f5f5;')
    expect(css).toMatch(/\[data-theme=['"]dark['"]\]/)
    expect(css).toContain('--bg-canvas: #121212;')
    expect(css).toContain('InterVariable.woff2')
  })

  it('redirects chrome://raccoon tabs to extension full page and registers sidePanel without touching web URLs', () => {
    const swCode = readFileSync(`${extensionDir}/raccoon-companion-sw.js`, 'utf8')
    const setPanelBehavior = vi.fn(() => Promise.resolve())
    const tabsUpdate = vi.fn(() => Promise.resolve())
    const sessionSet = vi.fn(() => Promise.resolve())

    let onUpdatedListener:
      | ((
          tabId: number,
          changeInfo: { url?: string; status?: string },
          tab?: { url?: string; pendingUrl?: string },
        ) => void)
      | null = null
    let onCreatedListener:
      | ((tab: { id?: number; url?: string; pendingUrl?: string }) => void)
      | null = null

    const sandbox: Record<string, unknown> = {
      Date,
      chrome: {
        sidePanel: { setPanelBehavior },
        runtime: {
          getURL: (p: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}`,
          onInstalled: { addListener: vi.fn() },
          onStartup: { addListener: vi.fn() },
        },
        tabs: {
          update: tabsUpdate,
          onCreated: {
            addListener: (fn: typeof onCreatedListener) => {
              onCreatedListener = fn
            },
          },
          onUpdated: {
            addListener: (fn: typeof onUpdatedListener) => {
              onUpdatedListener = fn
            },
          },
        },
        storage: {
          session: { set: sessionSet },
        },
      },
    }
    sandbox.globalThis = sandbox

    vm.runInNewContext(swCode, sandbox)

    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true })
    expect(onUpdatedListener).toBeTypeOf('function')
    expect(onCreatedListener).toBeTypeOf('function')

    // Normal web URLs must never be redirected or touched
    onUpdatedListener!(10, { url: 'https://www.vinted.fr/catalog' }, { url: 'https://www.vinted.fr/catalog' })
    onUpdatedListener!(11, { url: 'chrome://settings/' }, { url: 'chrome://settings/' })
    expect(tabsUpdate).not.toHaveBeenCalled()

    // chrome://raccoon variants redirect immediately to extension page mode
    onUpdatedListener!(12, { url: 'chrome://raccoon/' }, { url: 'chrome://raccoon/' })
    expect(tabsUpdate).toHaveBeenCalledWith(12, {
      url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/raccoon-companion.html?mode=page',
    })

    onCreatedListener!({ id: 13, pendingUrl: 'chrome://raccoon' })
    expect(tabsUpdate).toHaveBeenCalledWith(13, {
      url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/raccoon-companion.html?mode=page',
    })
  })
})
