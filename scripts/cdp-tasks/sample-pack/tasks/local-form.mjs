import { createServer } from 'node:http'

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Raccoon Sample Form</title></head>
  <body>
    <form method="post" data-testid="sample-account-form" novalidate>
      <input id="fullName" name="fullName" type="text" required />
      <input id="username" name="username" type="text" required />
      <input id="email" name="email" type="text" required />
      <input id="password" name="password" type="password" required />
      <input id="postalCode" name="postalCode" type="text" required />
      <label for="agreeTerms" data-testid="terms-checkbox">
        <input id="agreeTerms" name="agreeTerms" data-testid="terms-checkbox--input" type="checkbox" value="1" />
        Agree
      </label>
      <div data-testid="form-error" role="alert"></div>
      <div id="status" data-testid="form-status"></div>
      <button type="submit">Continue</button>
    </form>
    <script>
      document.querySelector('form').addEventListener('submit', (e) => {
        e.preventDefault()
        document.getElementById('status').textContent = 'Submitted locally'
      })
    </script>
  </body>
</html>`

async function startEphemeralSampleForm() {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(SAMPLE_HTML)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const addr = server.address()
  return {
    url: `http://127.0.0.1:${addr.port}/sample-form`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

export async function run(fields, ctx) {
  let localServer = null
  const explicitUrl = String(fields.targetUrl || '').trim()

  try {
    const targetUrl = explicitUrl || (localServer = await startEphemeralSampleForm()).url
    ctx.log(`Opening form at ${targetUrl}`)

    const { page } = await ctx.connectCdp()
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 })

    const currentUrl = page.url()
    if (/\/(?:blocked|challenge)(?:[/?#]|$)/i.test(currentUrl)) {
      return {
        status: 'blocked',
        currentUrl,
        error: {
          code: 'blocked_url',
          message: `命中拦截页面，已立即中止：${currentUrl}`,
        },
      }
    }

    const pairs = [
      ['fullName', 'input#fullName', String(fields.fullName ?? '')],
      ['username', 'input#username', String(fields.username ?? '')],
      ['email', 'input#email', String(fields.email ?? '')],
      ['password', 'input#password', String(fields.password ?? '')],
      ['postalCode', 'input#postalCode', String(fields.postalCode ?? '')],
    ]

    const fieldReport = []
    for (const [name, selector, expected] of pairs) {
      const locator = page.locator(selector).first()
      await locator.waitFor({ state: 'visible', timeout: 10_000 })
      await locator.fill(expected)
      const actual = await locator.inputValue()
      fieldReport.push({
        name,
        verified: actual === expected,
        value: name === 'password' ? `[redacted:${actual.length}]` : actual,
      })
    }

    const checkbox = page.locator('input#agreeTerms').first()
    if (fields.agreeTerms !== false) {
      await checkbox.check()
    } else {
      await checkbox.uncheck()
    }
    const checked = await checkbox.isChecked()
    fieldReport.push({
      name: 'agreeTerms',
      verified: checked === (fields.agreeTerms !== false),
      value: checked,
    })

    const unverified = fieldReport.filter((item) => !item.verified)
    if (unverified.length > 0) {
      return {
        status: 'validation_error',
        currentUrl: page.url(),
        output: { fieldReport },
        error: {
          code: 'field_readback_mismatch',
          message: `回读校验未通过：${unverified.map((item) => item.name).join(', ')}`,
        },
      }
    }

    const submitBtn = page.locator('form button[type="submit"]').first()
    const submitReady = (await submitBtn.isVisible()) && (await submitBtn.isEnabled())

    if (!ctx.dryRun && submitReady) {
      ctx.log('dryRun=false: clicking submit on target form')
      await submitBtn.click()
    } else {
      ctx.log('dryRun=true: verified all fields without clicking submit')
    }

    return {
      status: ctx.dryRun ? 'dry_run_ok' : 'completed',
      currentUrl: page.url(),
      output: {
        submitReady,
        fieldReport,
      },
    }
  } finally {
    if (localServer) {
      await localServer.close()
    }
  }
}
