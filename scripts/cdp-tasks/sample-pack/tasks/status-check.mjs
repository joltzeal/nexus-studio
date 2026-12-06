export async function run(fields, ctx) {
  const targetUrl = String(fields.targetUrl || 'https://example.com/').trim()
  const expectedSelector = String(fields.expectedSelector || '').trim()

  ctx.log(`Connecting over CDP and inspecting ${targetUrl}`)
  const { page } = await ctx.connectCdp()
  const response = await page.goto(targetUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 20_000,
  })

  const envSummary = await page.evaluate(() => ({
    title: globalThis.document.title,
    userAgent: globalThis.navigator.userAgent,
    language: globalThis.navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    viewport: {
      width: globalThis.innerWidth,
      height: globalThis.innerHeight,
    },
  }))

  let selectorMatched = null
  if (expectedSelector) {
    const locator = page.locator(expectedSelector).first()
    selectorMatched = (await locator.count()) > 0 && (await locator.isVisible())
    ctx.log(`Selector "${expectedSelector}" visible=${String(selectorMatched)}`)
  }

  return {
    status: ctx.dryRun ? 'dry_run_ok' : 'completed',
    currentUrl: page.url(),
    output: {
      httpStatus: response?.status() ?? null,
      ...envSummary,
      ...(expectedSelector ? { expectedSelector, selectorMatched } : {}),
    },
  }
}
