import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolveBrowserRuntimeRequire } from '../providers.js'
import { validateLoopbackCdpUrl } from './snapshot.js'

export interface LocatorLike {
  first(): LocatorLike
  click(options?: { timeout?: number }): Promise<void>
  hover(options?: { timeout?: number }): Promise<void>
  fill(value: string, options?: { timeout?: number }): Promise<void>
  type(value: string, options?: { timeout?: number }): Promise<void>
  selectOption(
    value: string | { label: string },
    options?: { timeout?: number },
  ): Promise<string[]>
  scrollIntoViewIfNeeded(options?: { timeout?: number }): Promise<void>
  waitFor(options?: { state?: 'visible' | 'attached'; timeout?: number }): Promise<void>
  innerText(options?: { timeout?: number }): Promise<string>
}

export interface PageLike {
  url(): string
  title(): Promise<string>
  isClosed(): boolean
  bringToFront(): Promise<void>
  close(): Promise<void>
  goto(
    url: string,
    options?: {
      waitUntil?: 'domcontentloaded' | 'load' | 'networkidle'
      timeout?: number
    },
  ): Promise<unknown>
  locator(selector: string): LocatorLike
  getByText(text: string): LocatorLike
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  evaluate<R = unknown>(expression: string): Promise<R>
  screenshot(options?: {
    type?: 'jpeg' | 'png'
    quality?: number
    fullPage?: boolean
  }): Promise<Buffer>
  viewportSize(): { width: number; height: number } | null
  keyboard: {
    press(key: string): Promise<void>
  }
  mouse: {
    wheel(deltaX: number, deltaY: number): Promise<void>
  }
}

export interface BrowserContextLike {
  pages(): PageLike[]
  newPage(): Promise<PageLike>
}

export interface BrowserLike {
  contexts(): BrowserContextLike[]
  isConnected(): boolean
  close(): Promise<void>
}

export type PlaywrightConnector = (cdpWsUrl: string) => Promise<BrowserLike>

export interface BrowserSessionRequest {
  sessionId: string
  profileId: string
  connectionId: string
  providerId: string
  cdpWsUrl: string
  shardMotionPath?: string | null
}

export interface ShardMotionClientLike {
  attachPage(opts?: { targetId?: string; urlIncludes?: string }): Promise<unknown>
  motion: {
    click(
      selector: string,
      opts?: { timeoutMs?: number; scroll?: boolean },
    ): Promise<unknown>
    moveTo(
      selector: string,
      opts?: { timeoutMs?: number; scroll?: boolean },
    ): Promise<unknown>
    fill(
      selector: string,
      text: string,
      opts?: { clear?: boolean; timeoutMs?: number; scroll?: boolean },
    ): Promise<unknown>
    wheel(deltaY: number, deltaX?: number): Promise<unknown>
    pressKey(key: string, modifiers?: string[]): Promise<unknown>
  }
  disconnect(): Promise<void>
}

export interface ActiveBrowserSession {
  key: string
  sessionId: string
  profileId: string
  connectionId: string
  providerId: string
  cdpWsUrl: string
  browser: BrowserLike
  activePageIndex: number
  shardMotionAvailable: boolean
  shardMotion: ShardMotionClientLike | null
}

function defaultPlaywrightConnector(cdpWsUrl: string): Promise<BrowserLike> {
  const req = resolveBrowserRuntimeRequire()
  const pw = req('playwright-core') as {
    chromium: {
      connectOverCDP(
        endpointURL: string,
        options?: { timeout?: number },
      ): Promise<BrowserLike>
    }
  }
  return pw.chromium.connectOverCDP(cdpWsUrl, { timeout: 15_000 })
}

export function isInspectablePage(page: PageLike): boolean {
  if (page.isClosed()) return false
  const url = page.url() || ''
  return (
    !url.startsWith('devtools://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('chrome://extensions')
  )
}

export class BrowserSessionManager {
  private readonly sessions = new Map<string, ActiveBrowserSession>()
  private readonly connector: PlaywrightConnector

  constructor(connector: PlaywrightConnector = defaultPlaywrightConnector) {
    this.connector = connector
  }

  private keyOf(sessionId: string, profileId: string): string {
    return `${sessionId}::${profileId}`
  }

  async getOrConnect(req: BrowserSessionRequest): Promise<ActiveBrowserSession> {
    validateLoopbackCdpUrl(req.cdpWsUrl)
    const key = this.keyOf(req.sessionId, req.profileId)
    const existing = this.sessions.get(key)
    if (
      existing &&
      existing.cdpWsUrl === req.cdpWsUrl &&
      existing.browser.isConnected()
    ) {
      return existing
    }
    if (existing) {
      await Promise.all([
        existing.browser.close().catch(() => {}),
        existing.shardMotion?.disconnect().catch(() => {}),
      ])
      this.sessions.delete(key)
    }

    const browser = await this.connector(req.cdpWsUrl)
    let shardMotionAvailable = false
    let shardMotion: ShardMotionClientLike | null = null
    if (
      req.providerId === 'shardbrowser' &&
      req.shardMotionPath &&
      existsSync(req.shardMotionPath)
    ) {
      try {
        const mod = (await import(pathToFileURL(req.shardMotionPath).href)) as {
          connectShardMotion?: (
            wsUrl: string,
            opts?: { timeoutMs?: number; verifyNativeShard?: boolean },
          ) => Promise<ShardMotionClientLike>
        }
        if (typeof mod.connectShardMotion === 'function') {
          shardMotionAvailable = true
          shardMotion = await mod
            .connectShardMotion(req.cdpWsUrl, {
              timeoutMs: 10_000,
              verifyNativeShard: true,
            })
            .catch(() => null)
        }
      } catch {
        shardMotionAvailable = false
        shardMotion = null
      }
    }

    const session: ActiveBrowserSession = {
      key,
      sessionId: req.sessionId,
      profileId: req.profileId,
      connectionId: req.connectionId,
      providerId: req.providerId,
      cdpWsUrl: req.cdpWsUrl,
      browser,
      activePageIndex: 0,
      shardMotionAvailable,
      shardMotion,
    }
    this.sessions.set(key, session)
    return session
  }

  listPages(session: ActiveBrowserSession): PageLike[] {
    const pages: PageLike[] = []
    for (const ctx of session.browser.contexts()) {
      for (const page of ctx.pages()) {
        if (isInspectablePage(page)) {
          pages.push(page)
        }
      }
    }
    return pages
  }

  async resolveActivePage(session: ActiveBrowserSession): Promise<{
    page: PageLike
    pages: PageLike[]
    index: number
  }> {
    let pages = this.listPages(session)
    if (pages.length === 0) {
      const ctx = session.browser.contexts()[0]
      if (!ctx) {
        throw new Error('No open browser context available on CDP endpoint')
      }
      const created = await ctx.newPage()
      pages = [created]
      session.activePageIndex = 0
      return { page: created, pages, index: 0 }
    }
    const clamped = Math.min(Math.max(0, session.activePageIndex), pages.length - 1)
    session.activePageIndex = clamped
    return { page: pages[clamped]!, pages, index: clamped }
  }

  async release(sessionId: string, profileId: string): Promise<boolean> {
    const key = this.keyOf(sessionId, profileId)
    const existing = this.sessions.get(key)
    if (!existing) return false
    this.sessions.delete(key)
    await Promise.all([
      existing.browser.close().catch(() => {}),
      existing.shardMotion?.disconnect().catch(() => {}),
    ])
    return true
  }

  async releaseAll(): Promise<void> {
    const entries = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(
      entries.map((entry) =>
        Promise.all([
          entry.browser.close().catch(() => {}),
          entry.shardMotion?.disconnect().catch(() => {}),
        ]),
      ),
    )
  }
}
