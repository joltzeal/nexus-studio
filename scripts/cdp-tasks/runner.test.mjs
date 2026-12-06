import { describe, expect, it } from 'vitest'

import {
  TASK_STATUS,
  createSampleFormServer,
  extractPath,
  runCdpFormTask,
  sampleFormTask,
} from './index.mjs'

function createFakePage({
  finalUrl = 'http://127.0.0.1:4173/sample-form',
  blockedSelectors = [],
  inlineErrors = [],
  readbackOverrides = {},
  submitEnabled = true,
  formMissing = false,
} = {}) {
  let currentUrl = 'about:blank'
  const values = new Map()
  const checked = new Map()
  const clicked = []
  const screenshots = []

  function makeLocator(selector) {
    const isErrorSelector =
      selector === '[data-testid="form-error"]' || selector === '[role="alert"]'
    const isGateSelector = sampleFormTask.blockedSelectors.includes(selector)
    const isBlockedSelector = blockedSelectors.includes(selector)
    const isSubmitSelector = selector === sampleFormTask.submitSelector

    const item = {
      first() {
        return item
      },
      nth(index) {
        return {
          async isVisible() {
            return isErrorSelector && index < inlineErrors.length
          },
          async textContent() {
            return isErrorSelector ? (inlineErrors[index] ?? '') : ''
          },
        }
      },
      async count() {
        if (isGateSelector) return isBlockedSelector ? 1 : 0
        if (isErrorSelector) {
          return selector === '[data-testid="form-error"]' ? inlineErrors.length : 0
        }
        if (isSubmitSelector) return 1
        if (selector === sampleFormTask.formSelector && formMissing) return 0
        return 1
      },
      async isVisible() {
        if (isGateSelector) return isBlockedSelector
        if (isSubmitSelector) return true
        if (selector === sampleFormTask.formSelector && formMissing) return false
        return true
      },
      async isEnabled() {
        return isSubmitSelector ? submitEnabled : true
      },
      async waitFor() {
        if (selector === sampleFormTask.formSelector && formMissing) {
          const err = new Error('Timeout 500ms exceeded waiting for form')
          err.name = 'TimeoutError'
          throw err
        }
      },
      async fill(text) {
        values.set(selector, text)
      },
      async selectOption(text) {
        values.set(selector, text)
      },
      async inputValue() {
        if (Object.hasOwn(readbackOverrides, selector)) {
          return readbackOverrides[selector]
        }
        return values.get(selector) ?? ''
      },
      async check() {
        checked.set(selector, true)
      },
      async uncheck() {
        checked.set(selector, false)
      },
      async isChecked() {
        if (Object.hasOwn(readbackOverrides, selector)) {
          return Boolean(readbackOverrides[selector])
        }
        return checked.get(selector) === true
      },
      async click() {
        clicked.push(selector)
      },
    }
    return item
  }

  return {
    state: { values, checked, clicked, screenshots },
    page: {
      url() {
        return currentUrl
      },
      async goto(url) {
        currentUrl = finalUrl ?? url
      },
      locator(selector) {
        return makeLocator(selector)
      },
      async screenshot(opts) {
        screenshots.push(opts.path)
      },
    },
  }
}

function createFakeKit({ reused = true, pluginResponses = {}, cdpError = null } = {}) {
  const pluginCalls = []
  const stoppedProfiles = []
  const cdpCalls = []

  return {
    calls: { pluginCalls, stoppedProfiles, cdpCalls },
    kit: {
      async callPlugin(pluginId, method, payload, options) {
        pluginCalls.push({ pluginId, method, payload, options })
        const key = `${pluginId}:${method}`
        if (!Object.hasOwn(pluginResponses, key)) {
          throw new Error(`Unexpected plugin call: ${key}`)
        }
        return pluginResponses[key]
      },
      async ensureProfileCdp(profileId, options) {
        cdpCalls.push({ profileId, options })
        if (cdpError) throw cdpError
        return {
          reused,
          cdp: {
            port: 9222,
            http_url: 'http://127.0.0.1:9222',
            web_socket_debugger_url: 'ws://127.0.0.1:9222/devtools/browser/fake',
          },
        }
      },
      async stopProfile(profileId, connectionId) {
        stoppedProfiles.push({ profileId, connectionId })
        return { stopped: true }
      },
    },
  }
}

describe('cdp-tasks framework', () => {
  it('extracts nested object and array paths safely and rejects prototype keys', () => {
    const sample = { items: [{ email: 'alice@example.test' }] }
    expect(extractPath(sample, 'items.0.email')).toBe('alice@example.test')
    expect(extractPath(sample, 'items.1.email')).toBeUndefined()
    expect(() => extractPath(sample, '__proto__.polluted')).toThrow(
      /Invalid binding path segment/,
    )
    expect(() => extractPath(sample, 'items.0.constructor')).toThrow(
      /Invalid binding path segment/,
    )
  })

  it('resolves plugin bindings, verifies read-back in dryRun mode without clicking submit, and redacts passwords', async () => {
    const { kit, calls } = createFakeKit({
      pluginResponses: {
        'studio.email:email.accounts.list': {
          items: [{ id: 'acc-1', email: 'plugin.user@example.test' }],
        },
      },
    })
    const { page, state } = createFakePage()
    let disconnected = false

    const result = await runCdpFormTask(
      sampleFormTask,
      {
        connectionId: 'conn-1',
        profileId: 'prof-1',
        targetUrl: 'http://127.0.0.1:4173/sample-form',
        bindings: {
          email: {
            pluginId: 'studio.email',
            method: 'email.accounts.list',
            payload: {},
            path: 'items.0.email',
          },
        },
        fields: {
          fullName: 'Alex Example',
          username: 'alex_2026',
          password: 'SamplePass2026',
          postalCode: '10001',
        },
      },
      {
        kit,
        connectOverCdp: async () => ({
          page,
          async disconnect() {
            disconnected = true
          },
        }),
      },
    )

    expect(result.ok).toBe(true)
    expect(result.status).toBe(TASK_STATUS.DRY_RUN_OK)
    expect(result.dryRun).toBe(true)
    expect(result.reusedCdp).toBe(true)
    expect(result.submitReady).toBe(true)
    expect(result.profileStopped).toBe(false)
    expect(disconnected).toBe(true)
    expect(state.clicked).toEqual([])
    expect(calls.stoppedProfiles).toEqual([])
    expect(calls.pluginCalls).toHaveLength(1)

    const emailEntry = result.fieldReport.find((entry) => entry.name === 'email')
    expect(emailEntry).toMatchObject({
      source: 'plugin:studio.email:email.accounts.list',
      verified: true,
      value: 'plugin.user@example.test',
    })

    const passwordEntry = result.fieldReport.find((entry) => entry.name === 'password')
    expect(passwordEntry).toMatchObject({
      verified: true,
      value: '[redacted:14]',
    })
    expect(JSON.stringify(result)).not.toContain('SamplePass2026')
  })

  it('fails fast before touching CDP when local field validation fails', async () => {
    const { kit, calls } = createFakeKit()
    const result = await runCdpFormTask(
      sampleFormTask,
      {
        connectionId: 'conn-1',
        profileId: 'prof-1',
        targetUrl: 'http://127.0.0.1:4173/sample-form',
        fields: {
          fullName: 'Alex Example',
          username: 'alex_2026',
          email: 'not-an-email',
          password: 'short',
          postalCode: '10001',
        },
      },
      { kit },
    )

    expect(result.ok).toBe(false)
    expect(result.status).toBe(TASK_STATUS.VALIDATION_ERROR)
    expect(result.step).toBe('resolve_data')
    expect(result.validationErrors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'email', code: 'pattern_mismatch' }),
        expect.objectContaining({ field: 'password', code: 'min_length' }),
        expect.objectContaining({ field: 'password', code: 'pattern_mismatch' }),
      ]),
    )
    expect(calls.cdpCalls).toEqual([])
  })

  it('fails fast with blocked status on challenge/blocked redirects and stops the profile when configured', async () => {
    const { kit, calls } = createFakeKit()
    const { page, state } = createFakePage({
      finalUrl: 'http://127.0.0.1:4173/blocked',
      blockedSelectors: ['[data-testid="gate-blocked"]'],
    })

    const result = await runCdpFormTask(
      sampleFormTask,
      {
        connectionId: 'conn-1',
        profileId: 'prof-blocked',
        targetUrl: 'http://127.0.0.1:4173/sample-form',
        stopProfileOnBlocked: true,
        fields: {
          fullName: 'Alex Example',
          username: 'alex_2026',
          email: 'alex@example.test',
          password: 'SamplePass2026',
          postalCode: '10001',
        },
      },
      {
        kit,
        connectOverCdp: async () => ({
          page,
          async disconnect() {},
        }),
      },
    )

    expect(result.ok).toBe(false)
    expect(result.status).toBe(TASK_STATUS.BLOCKED)
    expect(result.step).toBe('navigate')
    expect(result.block?.reason).toBe('blocked_url')
    expect(result.profileStopped).toBe(true)
    expect(state.values.size).toBe(0)
    expect(calls.stoppedProfiles).toEqual([
      { profileId: 'prof-blocked', connectionId: 'conn-1' },
    ])
  })

  it('reports validation_error when a controlled input fails read-back or shows inline errors', async () => {
    const { kit, calls } = createFakeKit()
    const { page } = createFakePage({
      readbackOverrides: { 'input#username[name="username"]': '' },
      inlineErrors: ['Username is required.'],
    })

    const result = await runCdpFormTask(
      sampleFormTask,
      {
        connectionId: 'conn-1',
        profileId: 'prof-2',
        targetUrl: 'http://127.0.0.1:4173/sample-form',
        stopProfileOnFailure: true,
        fields: {
          fullName: 'Alex Example',
          username: 'alex_2026',
          email: 'alex@example.test',
          password: 'SamplePass2026',
          postalCode: '10001',
        },
      },
      {
        kit,
        connectOverCdp: async () => ({
          page,
          async disconnect() {},
        }),
      },
    )

    expect(result.ok).toBe(false)
    expect(result.status).toBe(TASK_STATUS.VALIDATION_ERROR)
    expect(result.step).toBe('verify_form')
    expect(result.inlineErrors).toHaveLength(1)
    expect(result.profileStopped).toBe(true)
    expect(calls.stoppedProfiles).toEqual([
      { profileId: 'prof-2', connectionId: 'conn-1' },
    ])
  })

  it('returns profile_error when Raccoon cannot expose CDP for the profile', async () => {
    const { kit } = createFakeKit({
      cdpError: new Error('unsupported: Firefox provider has no CDP'),
    })
    const result = await runCdpFormTask(
      sampleFormTask,
      {
        connectionId: 'conn-ff',
        profileId: 'prof-ff',
        targetUrl: 'http://127.0.0.1:4173/sample-form',
        fields: {
          fullName: 'Alex Example',
          username: 'alex_2026',
          email: 'alex@example.test',
          password: 'SamplePass2026',
          postalCode: '10001',
        },
      },
      { kit },
    )

    expect(result.ok).toBe(false)
    expect(result.status).toBe(TASK_STATUS.PROFILE_ERROR)
    expect(result.step).toBe('connect_cdp')
    expect(result.error?.message).toContain('unsupported')
  })

  it('serves the local loopback sample form and blocked fixture cleanly', async () => {
    const server = await createSampleFormServer()
    try {
      const formRes = await fetch(server.formUrl)
      expect(formRes.status).toBe(200)
      const formHtml = await formRes.text()
      expect(formHtml).toContain('data-testid="sample-account-form"')
      expect(formHtml).toContain('data-testid="terms-checkbox--input"')

      const blockedRes = await fetch(server.blockedUrl)
      expect(blockedRes.status).toBe(200)
      const blockedHtml = await blockedRes.text()
      expect(blockedHtml).toContain('data-testid="gate-blocked"')
    } finally {
      await server.close()
    }
  })
})
