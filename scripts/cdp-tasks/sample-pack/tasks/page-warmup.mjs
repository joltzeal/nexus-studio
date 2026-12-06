function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Warmup cancelled'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Warmup cancelled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function run(fields, ctx) {
  const rawUrls = String(fields.urls || 'https://example.com/')
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
  const dwellMs = Math.min(Math.max(Number(fields.dwellMs) || 1200, 200), 15_000)

  if (rawUrls.length === 0) {
    return {
      status: 'validation_error',
      error: { code: 'empty_urls', message: '请至少填写一个有效的预热 URL' },
    }
  }

  const { page } = await ctx.connectCdp()
  const visited = []

  for (const targetUrl of rawUrls) {
    ctx.log(`Visiting ${targetUrl}`)
    const response = await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 25_000,
    })
    const currentUrl = page.url()
    if (/\/(?:blocked|challenge)(?:[/?#]|$)/i.test(currentUrl)) {
      return {
        status: 'blocked',
        currentUrl,
        output: { visited },
        error: {
          code: 'blocked_url',
          message: `命中拦截路径，已立即中止预热：${currentUrl}`,
        },
      }
    }

    await page.evaluate(() => {
      globalThis.scrollTo({
        top: Math.min(320, globalThis.document.body.scrollHeight / 3),
        behavior: 'smooth',
      })
    })
    await sleep(dwellMs, ctx.signal)
    visited.push({
      requestedUrl: targetUrl,
      finalUrl: currentUrl,
      title: await page.title(),
      httpStatus: response?.status() ?? null,
    })
  }

  return {
    status: ctx.dryRun ? 'dry_run_ok' : 'completed',
    currentUrl: page.url(),
    output: {
      visitedCount: visited.length,
      dwellMs,
      visited,
    },
  }
}
