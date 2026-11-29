import { buildLaunchOptions } from 'cloakbrowser'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prepareBrowserProxy } from './browser-proxy.js'
import { resolveOnlineProxyGeo } from './online-proxy-geo.js'

vi.mock('cloakbrowser', () => ({ buildLaunchOptions: vi.fn() }))
vi.mock('./online-proxy-geo.js', () => ({ resolveOnlineProxyGeo: vi.fn() }))

let controller: AbortController

beforeEach(() => {
  controller = new AbortController()
  vi.mocked(buildLaunchOptions).mockReset()
  vi.mocked(resolveOnlineProxyGeo).mockReset().mockResolvedValue({
    ip: '81.2.69.160',
    timezone: 'Europe/London',
    locale: 'en-GB',
  })
})

afterEach(() => controller.abort())

it('resolves online without invoking the SDK database path and preserves native SOCKS5 URLs', async () => {
  const socks = 'socks5://account:p%40ss@proxy.example:1080'
  const options = await prepareBrowserProxy(
    {
      userDataDir: '/unused',
      proxy: socks,
      geoip: true,
      args: ['--fingerprint=12345'],
    },
    controller.signal,
  )
  expect(resolveOnlineProxyGeo).toHaveBeenCalledWith(socks, controller.signal, {
    requireTimezone: true,
    requireLocale: true,
  })
  expect(buildLaunchOptions).not.toHaveBeenCalled()
  expect(options.geoip).toBe(false)
  expect(options.args).toContain('--fingerprint-webrtc-ip=81.2.69.160')
  expect(options.args).toContain('--fingerprint=12345')
  expect(options.timezone).toBe('Europe/London')
  expect(options.locale).toBe('en-GB')
  expect(options.proxy).toBe(socks)
})

it('preserves manual timezone, locale, and explicit manual WebRTC IP when GeoIP is enabled', async () => {
  const options = await prepareBrowserProxy(
    {
      userDataDir: '/unused',
      proxy: 'http://proxy.example:8080',
      geoip: true,
      timezone: 'America/New_York',
      locale: 'fr-FR',
      args: ['--fingerprint=12345', '--fingerprint-webrtc-ip=203.0.113.9'],
    },
    controller.signal,
  )
  expect(options.timezone).toBe('America/New_York')
  expect(options.locale).toBe('fr-FR')
  expect(options.args).toContain('--fingerprint-webrtc-ip=203.0.113.9')
  expect(options.args).not.toContain('--fingerprint-webrtc-ip=81.2.69.160')
  expect(resolveOnlineProxyGeo).toHaveBeenCalledWith(
    'http://proxy.example:8080',
    controller.signal,
    { requireTimezone: false, requireLocale: false },
  )
})

it('resolves WebRTC exit IP via online lookup when geoip is off but webrtcIp is auto', async () => {
  const options = await prepareBrowserProxy(
    {
      userDataDir: '/unused',
      proxy: 'socks5://user:pass@proxy.example:1080',
      geoip: false,
      args: ['--fingerprint=12345', '--fingerprint-webrtc-ip=auto'],
    },
    controller.signal,
  )
  expect(resolveOnlineProxyGeo).toHaveBeenCalledWith(
    'socks5://user:pass@proxy.example:1080',
    controller.signal,
    { requireTimezone: false, requireLocale: false },
  )
  expect(options.timezone).toBeUndefined()
  expect(options.locale).toBeUndefined()
  expect(options.args).toEqual([
    '--fingerprint=12345',
    '--fingerprint-webrtc-ip=81.2.69.160',
  ])
})

it('keeps explicitly disabled GeoIP free of resolution requests', async () => {
  const input = {
    userDataDir: '/unused',
    proxy: 'http://proxy.example:8080',
    geoip: false,
  }
  expect(await prepareBrowserProxy(input, controller.signal)).toEqual(input)
  expect(buildLaunchOptions).not.toHaveBeenCalled()
  expect(resolveOnlineProxyGeo).not.toHaveBeenCalled()
})

it('skips GeoIP resolution and WebRTC injection when nativeFingerprint (--fingerprint=off) is active', async () => {
  const options = await prepareBrowserProxy(
    {
      userDataDir: '/unused',
      proxy: 'http://proxy.example:8080',
      geoip: true,
      args: ['--no-sandbox', '--fingerprint=off'],
    },
    controller.signal,
  )
  expect(options.geoip).toBe(false)
  expect(options.args).toEqual(['--no-sandbox', '--fingerprint=off'])
  expect(resolveOnlineProxyGeo).not.toHaveBeenCalled()
})

it('always disables SDK database lookups even if a direct profile retains the matching preference', async () => {
  const options = await prepareBrowserProxy(
    {
      userDataDir: '/unused',
      geoip: true,
      args: ['--fingerprint=12345', '--fingerprint-webrtc-ip=auto'],
    },
    controller.signal,
  )
  expect(options.geoip).toBe(false)
  expect(options.args).toEqual(['--fingerprint=12345'])
  expect(resolveOnlineProxyGeo).not.toHaveBeenCalled()
  expect(buildLaunchOptions).not.toHaveBeenCalled()
})
