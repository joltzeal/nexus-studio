import { ASSISTANT_MAX_TOOL_OUTPUT_BYTES } from '@nexus/contracts/assistant'
import type {
  ActiveBrowserSession,
  BrowserSessionManager,
  LocatorLike,
  PageLike,
} from './session.js'
import {
  BROWSER_DOM_SNAPSHOT_SCRIPT,
  extractSafeOrigin,
  formatAriaSnapshot,
  isValidElementRef,
  sanitizeInlineText,
  validateNavigableUrl,
  wrapUntrustedWebContent,
  type PageSnapshotPayload,
} from './snapshot.js'

export interface WorkerBrowserExecParams {
  sessionId: string
  profileId: string
  connectionId: string
  providerId: string
  cdpWsUrl: string
  shardMotionPath?: string | null
  toolName: string
  args: Record<string, unknown>
}

export interface WorkerBrowserExecResult {
  summary: string
  modelContent: unknown
  detail?: unknown
  screenshotBase64?: string
  mimeType?: 'image/jpeg' | 'image/png'
  width?: number
  height?: number
  url?: string
  title?: string
}

function strArg(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key]
  if (typeof val !== 'string') return undefined
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function numArg(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
}

function boolArg(args: Record<string, unknown>, key: string): boolean {
  return args[key] === true
}

function resolveTargetCssSelector(args: Record<string, unknown>): string {
  const ref = strArg(args, 'ref')
  if (ref) {
    if (!isValidElementRef(ref)) {
      throw new Error(
        `Invalid element ref "${ref}". Expected a snapshot ref like "e12" from browser_snapshot.`,
      )
    }
    return `[data-raccoon-ai-ref="${ref}"]`
  }
  const selector = strArg(args, 'selector')
  if (selector) {
    if (selector.length > 512) {
      throw new Error('CSS selector exceeds 512 characters')
    }
    return selector
  }
  throw new Error('Either `ref` (from browser_snapshot) or `selector` is required')
}

function resolveTargetLocator(
  page: PageLike,
  args: Record<string, unknown>,
): LocatorLike {
  return page.locator(resolveTargetCssSelector(args)).first()
}

async function tryShardMotion<T>(
  session: ActiveBrowserSession,
  page: PageLike,
  fn: (client: NonNullable<ActiveBrowserSession['shardMotion']>) => Promise<T>,
): Promise<boolean> {
  const client = session.shardMotion
  if (!client) return false
  try {
    const url = page.url()
    if (url && !url.startsWith('about:')) {
      await client.attachPage({ urlIncludes: url }).catch(() => {})
    }
    await fn(client)
    return true
  } catch {
    return false
  }
}

function truncateTextBytes(
  text: string,
  maxBytes = ASSISTANT_MAX_TOOL_OUTPUT_BYTES,
): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let end = Math.min(text.length, maxBytes)
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes - 64) {
    end -= 64
  }
  return `${text.slice(0, Math.max(0, end))}\n…[output truncated to ${maxBytes} bytes]`
}

export async function executeBrowserAction(
  manager: BrowserSessionManager,
  params: WorkerBrowserExecParams,
): Promise<WorkerBrowserExecResult> {
  const session = await manager.getOrConnect({
    sessionId: params.sessionId,
    profileId: params.profileId,
    connectionId: params.connectionId,
    providerId: params.providerId,
    cdpWsUrl: params.cdpWsUrl,
    ...(params.shardMotionPath ? { shardMotionPath: params.shardMotionPath } : {}),
  })

  const args = params.args ?? {}

  switch (params.toolName) {
    case 'browser_tabs_list': {
      const { pages, index } = await manager.resolveActivePage(session)
      const tabs = await Promise.all(
        pages.map(async (p, idx) => ({
          tabIndex: idx,
          active: idx === index,
          url: p.url(),
          title: sanitizeInlineText(await p.title().catch(() => ''), 160),
        })),
      )
      return {
        summary: `当前浏览器共有 ${tabs.length} 个标签页（活动标签 #${index}）`,
        modelContent: {
          activeTabIndex: index,
          shardMotionAvailable: session.shardMotionAvailable,
          tabs,
        },
        detail: { tabs },
      }
    }

    case 'browser_snapshot': {
      const { page, index } = await manager.resolveActivePage(session)
      const maxChars = numArg(args, 'maxChars') ?? 8_000
      const raw = await page.evaluate<PageSnapshotPayload>(BROWSER_DOM_SNAPSHOT_SCRIPT)
      const formatted = formatAriaSnapshot(raw, maxChars)
      return {
        summary: `已读取页面快照（${formatted.origin}，${formatted.refCount} 个可交互元素）`,
        modelContent: {
          tabIndex: index,
          origin: formatted.origin,
          refCount: formatted.refCount,
          truncated: formatted.truncated,
          snapshot: formatted.framedText,
        },
        detail: {
          url: raw.url,
          title: raw.title,
          refCount: formatted.refCount,
          truncated: formatted.truncated,
        },
      }
    }

    case 'browser_screenshot': {
      const { page } = await manager.resolveActivePage(session)
      const fullPage = boolArg(args, 'fullPage')
      const buffer = await page.screenshot({
        type: 'jpeg',
        quality: 75,
        fullPage,
      })
      const viewport = page.viewportSize()
      const url = page.url()
      const title = await page.title().catch(() => '')
      return {
        summary: `已捕获页面截图（${extractSafeOrigin(url)}）`,
        modelContent: { url, title, byteSize: buffer.byteLength },
        screenshotBase64: buffer.toString('base64'),
        mimeType: 'image/jpeg',
        ...(viewport ? { width: viewport.width, height: viewport.height } : {}),
        url,
        title,
      }
    }

    case 'browser_extract_text': {
      const { page } = await manager.resolveActivePage(session)
      const selector = strArg(args, 'selector')
      if (selector && selector.length > 512) {
        throw new Error('CSS selector exceeds 512 characters')
      }
      const maxChars = Math.min(14_000, Math.max(200, numArg(args, 'maxChars') ?? 8_000))
      const rawText = selector
        ? await page.locator(selector).first().innerText({ timeout: 10_000 })
        : await page.evaluate<string>(
            'document.body ? (document.body.innerText || "") : ""',
          )
      const trimmed = rawText.trim()
      const sliced =
        trimmed.length > maxChars
          ? `${trimmed.slice(0, maxChars)}\n…[truncated ${trimmed.length - maxChars} chars]`
          : trimmed
      const origin = extractSafeOrigin(page.url())
      const framed = truncateTextBytes(wrapUntrustedWebContent(origin, sliced))
      return {
        summary: `已提取页面文本（${origin}，${sliced.length} 字符）`,
        modelContent: {
          origin,
          url: page.url(),
          text: framed,
        },
        detail: { origin, charCount: sliced.length },
      }
    }

    case 'browser_navigate': {
      const rawUrl = strArg(args, 'url')
      if (!rawUrl) throw new Error('Missing required `url` parameter')
      const parsed = validateNavigableUrl(rawUrl)
      const waitUntilRaw = strArg(args, 'waitUntil')
      const waitUntil: 'domcontentloaded' | 'load' | 'networkidle' =
        waitUntilRaw === 'load' || waitUntilRaw === 'networkidle'
          ? waitUntilRaw
          : 'domcontentloaded'
      const { page } = await manager.resolveActivePage(session)
      await page.goto(parsed.toString(), { waitUntil, timeout: 30_000 })
      const finalUrl = page.url()
      const title = await page.title().catch(() => '')
      return {
        summary: `已导航至 ${extractSafeOrigin(finalUrl)}`,
        modelContent: { url: finalUrl, title },
        detail: { url: finalUrl, title },
      }
    }

    case 'browser_tab_open': {
      const ctx = session.browser.contexts()[0]
      if (!ctx) throw new Error('No open browser context available')
      const page = await ctx.newPage()
      const rawUrl = strArg(args, 'url')
      if (rawUrl) {
        const parsed = validateNavigableUrl(rawUrl)
        await page.goto(parsed.toString(), {
          waitUntil: 'domcontentloaded',
          timeout: 30_000,
        })
      }
      const pages = manager.listPages(session)
      const newIndex = Math.max(0, pages.indexOf(page))
      session.activePageIndex = newIndex
      const url = page.url()
      const title = await page.title().catch(() => '')
      return {
        summary: `已打开新标签页 #${newIndex}（${extractSafeOrigin(url)}）`,
        modelContent: { tabIndex: newIndex, url, title },
        detail: { tabIndex: newIndex, url, title },
      }
    }

    case 'browser_tab_switch': {
      const tabIndex = numArg(args, 'tabIndex')
      if (tabIndex === undefined || !Number.isInteger(tabIndex) || tabIndex < 0) {
        throw new Error('Valid integer `tabIndex` is required')
      }
      const pages = manager.listPages(session)
      const target = pages[tabIndex]
      if (!target) {
        throw new Error(
          `Tab index ${tabIndex} out of range (0..${Math.max(0, pages.length - 1)})`,
        )
      }
      await target.bringToFront()
      session.activePageIndex = tabIndex
      const url = target.url()
      const title = await target.title().catch(() => '')
      return {
        summary: `已切换至标签页 #${tabIndex}（${sanitizeInlineText(title, 60) || extractSafeOrigin(url)}）`,
        modelContent: { tabIndex, url, title },
        detail: { tabIndex, url, title },
      }
    }

    case 'browser_tab_close': {
      const tabIndex = numArg(args, 'tabIndex')
      if (tabIndex === undefined || !Number.isInteger(tabIndex) || tabIndex < 0) {
        throw new Error('Valid integer `tabIndex` is required')
      }
      const pages = manager.listPages(session)
      if (pages.length <= 1) {
        throw new Error('Refusing to close the last remaining browser tab')
      }
      const target = pages[tabIndex]
      if (!target) {
        throw new Error(`Tab index ${tabIndex} out of range`)
      }
      await target.close()
      session.activePageIndex = Math.min(
        session.activePageIndex,
        Math.max(0, pages.length - 2),
      )
      return {
        summary: `已关闭标签页 #${tabIndex}`,
        modelContent: { closedTabIndex: tabIndex, remainingTabs: pages.length - 1 },
      }
    }

    case 'browser_click': {
      const { page } = await manager.resolveActivePage(session)
      const cssSelector = resolveTargetCssSelector(args)
      const usedMotion = await tryShardMotion(session, page, (client) =>
        client.motion.click(cssSelector, { timeoutMs: 15_000, scroll: true }),
      )
      if (!usedMotion) {
        const locator = resolveTargetLocator(page, args)
        await locator.click({ timeout: 15_000 })
      }
      const url = page.url()
      const title = await page.title().catch(() => '')
      return {
        summary: `已点击目标元素（${strArg(args, 'ref') ?? strArg(args, 'selector') ?? ''}）`,
        modelContent: { clicked: true, naturalMotion: usedMotion, url, title },
        detail: { url, title, naturalMotion: usedMotion },
      }
    }

    case 'browser_hover': {
      const { page } = await manager.resolveActivePage(session)
      const cssSelector = resolveTargetCssSelector(args)
      const usedMotion = await tryShardMotion(session, page, (client) =>
        client.motion.moveTo(cssSelector, { timeoutMs: 15_000, scroll: true }),
      )
      if (!usedMotion) {
        const locator = resolveTargetLocator(page, args)
        await locator.hover({ timeout: 15_000 })
      }
      return {
        summary: `已悬停目标元素（${strArg(args, 'ref') ?? strArg(args, 'selector') ?? ''}）`,
        modelContent: { hovered: true, naturalMotion: usedMotion, url: page.url() },
      }
    }

    case 'browser_type': {
      const text = typeof args.text === 'string' ? args.text : undefined
      if (text === undefined) {
        throw new Error('Missing required `text` parameter')
      }
      const { page } = await manager.resolveActivePage(session)
      const cssSelector = resolveTargetCssSelector(args)
      const clear = args.clear !== false
      const usedMotion = await tryShardMotion(session, page, (client) =>
        client.motion.fill(cssSelector, text, { clear, timeoutMs: 15_000, scroll: true }),
      )
      if (!usedMotion) {
        const locator = resolveTargetLocator(page, args)
        if (clear) {
          await locator.fill(text, { timeout: 15_000 })
        } else {
          await locator.type(text, { timeout: 15_000 })
        }
      }
      if (boolArg(args, 'pressEnter')) {
        const pressedMotion = usedMotion
          ? await tryShardMotion(session, page, (client) =>
              client.motion.pressKey('Enter'),
            )
          : false
        if (!pressedMotion) {
          await page.keyboard.press('Enter')
        }
      }
      return {
        summary: `已输入文本（${text.length} 字符）`,
        modelContent: {
          typed: true,
          naturalMotion: usedMotion,
          charLength: text.length,
          pressedEnter: boolArg(args, 'pressEnter'),
          url: page.url(),
        },
      }
    }

    case 'browser_select': {
      const value = strArg(args, 'value')
      if (!value) throw new Error('Missing required `value` parameter')
      const { page } = await manager.resolveActivePage(session)
      const locator = resolveTargetLocator(page, args)
      let selected: string[]
      try {
        selected = await locator.selectOption(value, { timeout: 15_000 })
      } catch {
        selected = await locator.selectOption({ label: value }, { timeout: 15_000 })
      }
      return {
        summary: `已选择下拉选项：${value}`,
        modelContent: { selected, url: page.url() },
      }
    }

    case 'browser_scroll': {
      const { page } = await manager.resolveActivePage(session)
      const ref = strArg(args, 'ref')
      if (ref) {
        const locator = resolveTargetLocator(page, args)
        await locator.scrollIntoViewIfNeeded({ timeout: 10_000 })
        return {
          summary: `已将元素 ${ref} 滚动至可视区域`,
          modelContent: { scrolledToRef: ref },
        }
      }
      const deltaY = Math.min(
        10_000,
        Math.max(-10_000, Math.round(numArg(args, 'deltaY') ?? 600)),
      )
      const deltaX = Math.min(
        10_000,
        Math.max(-10_000, Math.round(numArg(args, 'deltaX') ?? 0)),
      )
      const usedMotion = await tryShardMotion(session, page, (client) =>
        client.motion.wheel(deltaY, deltaX),
      )
      if (!usedMotion) {
        await page.mouse.wheel(deltaX, deltaY)
      }
      return {
        summary: `已滚动页面（dx=${deltaX}, dy=${deltaY}）`,
        modelContent: { scrolled: true, naturalMotion: usedMotion, deltaX, deltaY },
      }
    }

    case 'browser_wait': {
      const { page } = await manager.resolveActivePage(session)
      const timeoutMs = Math.min(
        30_000,
        Math.max(500, numArg(args, 'timeoutMs') ?? 10_000),
      )
      const selector = strArg(args, 'selector')
      const text = strArg(args, 'text')
      if (selector) {
        await page.waitForSelector(selector, { timeout: timeoutMs })
        return {
          summary: `目标选择器已出现：${selector}`,
          modelContent: { matched: 'selector', selector },
        }
      }
      if (text) {
        await page
          .getByText(text)
          .first()
          .waitFor({ state: 'visible', timeout: timeoutMs })
        return {
          summary: `目标文本已出现：${sanitizeInlineText(text, 60)}`,
          modelContent: { matched: 'text', text },
        }
      }
      const ms = Math.min(15_000, Math.max(50, Math.round(numArg(args, 'ms') ?? 1_000)))
      await new Promise((resolve) => setTimeout(resolve, ms))
      return {
        summary: `已等待 ${ms} ms`,
        modelContent: { waitedMs: ms },
      }
    }

    case 'browser_press_key': {
      const key = strArg(args, 'key')
      if (!key) throw new Error('Missing required `key` parameter')
      const { page } = await manager.resolveActivePage(session)
      const usedMotion = await tryShardMotion(session, page, (client) =>
        client.motion.pressKey(key),
      )
      if (!usedMotion) {
        await page.keyboard.press(key)
      }
      return {
        summary: `已按下按键：${key}`,
        modelContent: { pressed: key, naturalMotion: usedMotion, url: page.url() },
      }
    }

    case 'browser_evaluate': {
      const expression = strArg(args, 'expression')
      if (!expression) throw new Error('Missing required `expression` parameter')
      const { page } = await manager.resolveActivePage(session)
      const rawResult = await page.evaluate<unknown>(expression)
      let serialized: string
      try {
        serialized = JSON.stringify(rawResult, null, 2) ?? 'undefined'
      } catch {
        serialized = String(rawResult)
      }
      const origin = extractSafeOrigin(page.url())
      const framed = truncateTextBytes(
        wrapUntrustedWebContent(origin, serialized),
        12_000,
      )
      return {
        summary: `已在页面上下文执行脚本表达式（${origin}）`,
        modelContent: { origin, result: framed },
        detail: { origin, preview: serialized.slice(0, 1000) },
      }
    }

    default:
      throw new Error(`Unsupported browser tool: ${params.toolName}`)
  }
}
