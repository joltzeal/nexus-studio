import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

async function loadPlaywrightCore() {
  try {
    return await import('playwright-core')
  } catch {
    const runtimePkgUrl = new URL(
      '../../packages/browser-runtime/package.json',
      import.meta.url,
    )
    const runtimeRequire = createRequire(runtimePkgUrl)
    const resolved = runtimeRequire.resolve('playwright-core')
    return await import(pathToFileURL(resolved).href)
  }
}

function isUsablePageUrl(url) {
  return (
    typeof url === 'string' &&
    (url === '' ||
      url === 'about:blank' ||
      url.startsWith('http://') ||
      url.startsWith('https://'))
  )
}

/**
 * Connects standard `playwright-core` to an already-running Raccoon Profile
 * via its CDP WebSocket URL (`connectOverCDP`).
 *
 * Calling `disconnect()` closes only the CDP client session and leaves the
 * externally managed Raccoon browser window open.
 */
export async function connectPlaywrightOverCdp(
  wsUrl,
  { timeoutMs = 15_000, reuseExistingPage = true, playwrightLoader } = {},
) {
  if (typeof wsUrl !== 'string' || !wsUrl.trim()) {
    throw new Error('CDP WebSocket URL is required')
  }
  const playwright = playwrightLoader
    ? await playwrightLoader()
    : await loadPlaywrightCore()
  const chromium = playwright?.chromium ?? playwright?.default?.chromium
  if (!chromium || typeof chromium.connectOverCDP !== 'function') {
    throw new Error('playwright-core chromium.connectOverCDP is unavailable')
  }

  const browser = await chromium.connectOverCDP(wsUrl, { timeout: timeoutMs })
  try {
    const contexts = browser.contexts()
    const context = contexts[0] ?? (await browser.newContext())
    let page = null
    if (reuseExistingPage) {
      const openPages = context.pages().filter((candidate) => !candidate.isClosed?.())
      const usablePages = openPages.filter((candidate) =>
        isUsablePageUrl(candidate.url()),
      )
      if (usablePages.length > 1) {
        for (const candidate of usablePages) {
          const isVisible = await candidate
            .evaluate(() => globalThis.document?.visibilityState === 'visible')
            .catch(() => false)
          if (isVisible) {
            page = candidate
            break
          }
        }
      }
      page = page ?? usablePages[0] ?? openPages[0] ?? null
    }
    if (!page) {
      page = await context.newPage()
    }
    await page.bringToFront?.().catch(() => {})
    return {
      browser,
      context,
      page,
      async disconnect() {
        try {
          await browser.close()
        } catch {
          // Ignore disconnect errors during teardown so primary results are preserved.
        }
      },
    }
  } catch (error) {
    try {
      await browser.close()
    } catch {
      // Ignore secondary teardown error.
    }
    throw error
  }
}
