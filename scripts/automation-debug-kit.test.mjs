import { describe, expect, it } from 'vitest'
import { createDebugKit, createShardMotion } from './automation-debug-kit.mjs'

const baseConfig = {
  endpoint: 'http://127.0.0.1:40325',
  token: 'debug-token',
  connectionId: 'builtin-shardbrowser',
}

describe('automation debug kit', () => {
  it('reuses live CDP endpoint before attempting profile start', async () => {
    const calls = []
    const kit = createDebugKit({
      ...baseConfig,
      fetchImpl: async (url, options) => {
        calls.push({ path: url.pathname, method: options.method, query: url.search })
        return Response.json({
          id: 'prof-1',
          cdp: {
            port: 9222,
            http_url: 'http://127.0.0.1:9222',
            web_socket_debugger_url: 'ws://127.0.0.1:9222/devtools/browser/live',
          },
        })
      },
    })
    const result = await kit.ensureProfileCdp('prof-1')
    expect(result.reused).toBe(true)
    expect(result.cdp.port).toBe(9222)
    expect(calls).toEqual([
      {
        path: '/profiles/prof-1/cdp',
        method: 'GET',
        query: '?connectionId=builtin-shardbrowser',
      },
    ])
  })

  it('falls back to start with cdp=true when profile is stopped', async () => {
    const calls = []
    const kit = createDebugKit({
      ...baseConfig,
      fetchImpl: async (url, options) => {
        calls.push({
          path: url.pathname,
          method: options.method,
          body: options.body ? JSON.parse(options.body) : null,
        })
        if (url.pathname.endsWith('/cdp')) {
          return Response.json(
            { code: 'unavailable', error: 'Profile is not running' },
            { status: 503 },
          )
        }
        return Response.json({
          started: true,
          cdp: {
            port: 9333,
            http_url: 'http://127.0.0.1:9333',
            web_socket_debugger_url: 'ws://127.0.0.1:9333/devtools/browser/new',
          },
        })
      },
    })
    const result = await kit.ensureProfileCdp('prof-1', { confirmDirect: true })
    expect(result.reused).toBe(false)
    expect(result.cdp.port).toBe(9333)
    expect(calls).toEqual([
      { path: '/profiles/prof-1/cdp', method: 'GET', body: null },
      {
        path: '/profiles/prof-1/start',
        method: 'POST',
        body: { cdp: true, confirmDirect: true },
      },
    ])
  })

  it('polls studio.sim8 until a new OTP code arrives', async () => {
    const replies = [
      { tel: '+15550001111', result: { code: '111111', body: 'old code 111111' } },
      { tel: '+15550001111', result: { code: null, body: '' } },
      { tel: '+15550001111', result: { code: '849201', body: 'Your code is 849201' } },
    ]
    let clock = 0
    const kit = createDebugKit({
      ...baseConfig,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
      },
      fetchImpl: async (url, options) => {
        expect(url.pathname).toBe('/plugins/studio.sim8/call')
        expect(JSON.parse(options.body)).toEqual({
          method: 'sim8.sms.read',
          payload: { tel: '+15550001111' },
        })
        return Response.json(replies.shift())
      },
    })
    const sms = await kit.waitForSim8Sms(
      { tel: '+15550001111' },
      { previousCode: '111111', intervalMs: 1_000, timeoutMs: 10_000 },
    )
    expect(sms.code).toBe('849201')
    expect(clock).toBe(2_000)
  })

  it('filters studio.email messages by since timestamp and regex match across folders', async () => {
    const calls = []
    let clock = 0
    const kit = createDebugKit({
      ...baseConfig,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
      },
      fetchImpl: async (url, options) => {
        expect(url.pathname).toBe('/plugins/studio.email/call')
        const body = JSON.parse(options.body)
        calls.push(body)
        if (body.method === 'email.receive.queue') {
          return Response.json({ queued: 1, skipped: 0 })
        }
        if (body.method === 'email.messages.list' && body.payload.folder === 'inbox') {
          return Response.json({
            items: [
              { id: 'old-msg', subject: 'Welcome', receivedAt: '2026-12-04T00:00:00Z' },
            ],
          })
        }
        if (
          body.method === 'email.messages.list' &&
          body.payload.folder === 'junkemail'
        ) {
          return Response.json({
            items: [
              {
                id: 'otp-msg',
                subject: 'Verify email',
                receivedAt: '2026-12-05T01:00:10Z',
              },
            ],
          })
        }
        if (body.method === 'email.messages.get') {
          return Response.json({
            id: 'otp-msg',
            subject: 'Verify email',
            receivedAt: '2026-12-05T01:00:10Z',
            body: 'Your verification code is 654321.',
            html: null,
          })
        }
        throw new Error(`unexpected call ${body.method}`)
      },
    })
    const found = await kit.waitForEmailMessage('11111111-1111-4111-8111-111111111111', {
      since: '2026-12-05T01:00:00Z',
      match: /\b(\d{6})\b/,
      intervalMs: 1_000,
      timeoutMs: 10_000,
    })
    expect(found.folder).toBe('junkemail')
    expect(found.match[1]).toBe('654321')
    expect(calls.some((entry) => entry.method === 'email.receive.queue')).toBe(true)
    expect(calls.some((entry) => entry.payload?.messageId === 'old-msg')).toBe(false)
  })

  it('sends native Motion and Script commands through createShardMotion', async () => {
    const sent = []
    const motion = createShardMotion({
      send: async (method, params) => {
        sent.push({ method, params })
        return { result: '"ok"' }
      },
    })
    await motion.clickLocator({
      boundingBox: async () => ({ x: 100, y: 200, width: 40, height: 20 }),
    })
    await motion.enterText('hello')
    await motion.runScript('document.title')
    expect(sent).toEqual([
      { method: 'Motion.createPointer', params: { x: 120, y: 210 } },
      { method: 'Motion.glideTo', params: { x: 120, y: 210 } },
      { method: 'Motion.tap', params: { button: 'left', clickCount: 1 } },
      { method: 'Motion.enterText', params: { text: 'hello' } },
      { method: 'Script.run', params: { source: 'document.title', world: 'isolated' } },
    ])
  })

  it('stops a running profile with explicit connection scope', async () => {
    const calls = []
    const kit = createDebugKit({
      ...baseConfig,
      fetchImpl: async (url, options) => {
        calls.push({ path: url.pathname, method: options.method, query: url.search })
        return Response.json({ stopped: true })
      },
    })
    const result = await kit.stopProfile('prof-9')
    expect(result).toEqual({ stopped: true })
    expect(calls).toEqual([
      {
        path: '/profiles/prof-9/stop',
        method: 'POST',
        query: '?connectionId=builtin-shardbrowser',
      },
    ])
  })
})
