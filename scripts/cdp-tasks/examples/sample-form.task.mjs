import { createServer } from 'node:http'

/**
 * Example declarative CDP form task definition.
 *
 * Demonstrates stable semantic selectors (`#id` / `[name=...]` / `[data-testid=...]`),
 * local pre-validation, sensitive-field redaction, fail-fast block detection, and
 * `dryRun: true` read-back verification against a local sample form.
 */
export const sampleFormTask = {
  id: 'sample-account-form',
  description:
    'Example declarative CDP form task covering text, password, checkbox, local pre-validation, and dry-run verification.',
  formSelector: 'form[data-testid="sample-account-form"]',
  submitSelector: 'form[data-testid="sample-account-form"] button[type="submit"]',
  expectedUrlPattern: /^http:\/\/127\.0\.0\.1:\d+\/sample-form(?:\?.*)?$/,
  blockedUrlPatterns: [/\/blocked(?:[/?#]|$)/i, /\/challenge(?:[/?#]|$)/i],
  blockedSelectors: ['[data-testid="gate-blocked"]'],
  errorSelectors: ['[data-testid="form-error"]', '[role="alert"]'],
  fields: [
    {
      name: 'fullName',
      selector: 'input#fullName[name="fullName"]',
      type: 'text',
      required: true,
      minLength: 2,
    },
    {
      name: 'username',
      selector: 'input#username[name="username"]',
      type: 'text',
      required: true,
      minLength: 3,
      pattern: /^[A-Za-z0-9_.-]+$/,
      patternMessage: 'Username must contain only letters, numbers, or _ . -',
    },
    {
      name: 'email',
      selector: 'input#email[name="email"]',
      type: 'text',
      required: true,
      pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
      patternMessage: 'Email must be a valid email address',
    },
    {
      name: 'password',
      selector: 'input#password[name="password"]',
      type: 'password',
      required: true,
      secret: true,
      minLength: 7,
      pattern: /^(?=.*[A-Za-z])(?=.*\d).{7,}$/,
      patternMessage:
        'Password must be at least 7 characters and include at least 1 letter and 1 number',
    },
    {
      name: 'postalCode',
      selector: 'input#postalCode[name="postalCode"]',
      type: 'text',
      required: true,
      minLength: 3,
    },
    {
      name: 'agreeTerms',
      selector: 'input#agreeTerms[data-testid="terms-checkbox--input"]',
      labelSelector: 'label[for="agreeTerms"][data-testid="terms-checkbox"]',
      type: 'checkbox',
      required: true,
      defaultValue: true,
    },
  ],
}

const SAMPLE_FORM_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Raccoon CDP Sample Form</title>
    <style>
      body { font-family: system-ui, sans-serif; max-width: 480px; margin: 40px auto; padding: 0 16px; color: #1f2937; }
      label { display: block; margin-top: 14px; font-weight: 600; font-size: 14px; }
      input[type="text"], input[type="password"] { width: 100%; box-sizing: border-box; margin-top: 6px; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 6px; }
      .helper { font-size: 12px; color: #64748b; margin-top: 4px; }
      .terms { display: flex; gap: 8px; align-items: flex-start; margin-top: 16px; font-weight: 400; }
      button[type="submit"] { margin-top: 20px; width: 100%; padding: 10px 16px; border: 0; border-radius: 6px; background: #0f766e; color: #fff; font-weight: 600; cursor: pointer; }
      button[type="submit"]:disabled { opacity: 0.5; cursor: not-allowed; }
      [role="alert"] { margin-top: 12px; padding: 10px 12px; border-radius: 6px; background: #fef2f2; color: #991b1b; display: none; }
      [role="alert"].visible { display: block; }
      #status { margin-top: 12px; padding: 10px 12px; border-radius: 6px; background: #ecfdf5; color: #065f46; display: none; }
      #status.visible { display: block; }
    </style>
  </head>
  <body>
    <h1>Raccoon CDP Sample Form</h1>
    <p class="helper">Local loopback fixture for testing declarative CDP form filling, read-back checks, and dry-run mode.</p>
    <form method="post" data-testid="sample-account-form" novalidate>
      <label for="fullName">Full name</label>
      <input id="fullName" name="fullName" type="text" placeholder="Full name" required />

      <label for="username">Username</label>
      <input id="username" name="username" type="text" placeholder="Username" required />

      <label for="email">Email</label>
      <input id="email" name="email" type="text" placeholder="Email" required />

      <label for="password">Password</label>
      <input id="password" name="password" type="password" placeholder="Password" required />
      <div class="helper">At least 7 characters, including at least 1 letter and 1 number.</div>

      <label for="postalCode">Postal / ZIP code</label>
      <input id="postalCode" name="postalCode" type="text" placeholder="Postal / ZIP code" required />

      <label class="terms" for="agreeTerms" data-testid="terms-checkbox">
        <input id="agreeTerms" name="agreeTerms" data-testid="terms-checkbox--input" type="checkbox" value="1" />
        <span>I agree to the sample test terms.</span>
      </label>

      <div data-testid="form-error" role="alert"></div>
      <div id="status" data-testid="form-status"></div>

      <button type="submit">Continue</button>
    </form>
    <script>
      const form = document.querySelector('form')
      const alertBox = document.querySelector('[data-testid="form-error"]')
      const statusBox = document.querySelector('[data-testid="form-status"]')

      function validate() {
        const password = document.getElementById('password').value
        const email = document.getElementById('email').value
        if (password && !/^(?=.*[A-Za-z])(?=.*\\d).{7,}$/.test(password)) {
          alertBox.textContent = 'Password must have at least 7 characters, 1 letter, and 1 number.'
          alertBox.classList.add('visible')
          return false
        }
        if (email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
          alertBox.textContent = 'Please enter a valid email address.'
          alertBox.classList.add('visible')
          return false
        }
        alertBox.textContent = ''
        alertBox.classList.remove('visible')
        return true
      }

      form.addEventListener('input', validate)
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        if (!validate()) return
        if (!document.getElementById('agreeTerms').checked) {
          alertBox.textContent = 'Please accept the sample terms.'
          alertBox.classList.add('visible')
          return
        }
        statusBox.textContent = 'Sample form submitted locally (test fixture only).'
        statusBox.classList.add('visible')
      })
    </script>
  </body>
</html>
`

const BLOCKED_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Blocked Fixture</title></head>
  <body>
    <main data-testid="gate-blocked">
      <h1>Verification required</h1>
      <p>Local test fixture simulating a blocked or interstitial page.</p>
    </main>
  </body>
</html>
`

/**
 * Starts an ephemeral loopback HTTP server serving the local sample form at
 * `/sample-form` and a simulated block page at `/blocked`.
 */
export async function createSampleFormServer({ port = 0 } = {}) {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    if (pathname === '/blocked') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(BLOCKED_HTML)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(SAMPLE_FORM_HTML)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local sample form server')
  }
  const origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    formUrl: `${origin}/sample-form`,
    blockedUrl: `${origin}/blocked`,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
