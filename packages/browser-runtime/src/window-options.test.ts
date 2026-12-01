import { describe, expect, it } from 'vitest'
import { runtimeWindow } from '../fixtures/runtime-window.js'
import { browserOptionsForWindow } from './profile-runtime.js'

describe('window browser options', () => {
  it('exposes an ephemeral loopback CDP endpoint only for an interactive automation launch', () => {
    const options = browserOptionsForWindow('/data/profile', runtimeWindow(), true)
    expect(options.args).toEqual([
      '--fingerprint=123456789',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
    ])
    expect(browserOptionsForWindow('/data/profile', runtimeWindow()).args).toEqual([
      '--fingerprint=123456789',
    ])
  })

  it('blocks a plugin window if its resolved connection never reaches the adapter', () => {
    expect(() =>
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          proxy: null,
          proxy_plugin: 'studio.proxy-pool',
          proxy_mode: 'plugin',
        }),
      ),
    ).toThrow('PROFILE_PROXY_MISSING')
  })

  it('passes the selected connection and authentication to the browser', () => {
    const proxy = 'socks5://account:p%40ss@selected.example:1080'
    expect(
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          proxy,
          proxy_plugin: 'studio.proxy-pool',
          proxy_mode: 'plugin',
        }),
      ).proxy,
    ).toBe(proxy)
  })

  it('enables online IP matching for a proxy with the saved preference', () => {
    expect(
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          proxy: 'http://account:password@proxy.example:8080',
          proxy_mode: 'manual',
        }),
      ).geoip,
    ).toBe(true)
  })

  it('ignores the auto GeoIP preference on a direct connection', () => {
    expect(
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          proxy: null,
          settings: {
            platform: '',
            note: '',
            geoip: true,
            timezone: '',
            locale: '',
            viewport: 'default',
            fingerprintSeed: 123456789,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: '',
          },
        }),
      ).geoip,
    ).not.toBe(true)
  })

  it('honors an explicitly disabled GeoIP preference with a proxy', () => {
    expect(
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          proxy: 'socks5://proxy.example:1080',
          proxy_mode: 'manual',
          settings: {
            platform: '',
            note: '',
            geoip: false,
            timezone: '',
            locale: '',
            viewport: 'default',
            fingerprintSeed: 123456789,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: '',
          },
        }),
      ).geoip,
    ).not.toBe(true)
  })

  it('maps saved settings without detectable CDP viewport emulation or duplicate flags', () => {
    expect(
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          proxy: 'socks5://proxy.local:1080',
          proxy_mode: 'manual',
          settings: {
            platform: 'Vinted',
            note: '',
            geoip: true,
            timezone: 'America/New_York',
            locale: 'en-US',
            viewport: '1440x900',
            fingerprintSeed: 42,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: 'https://www.vinted.com',
          },
        }),
      ),
    ).toEqual({
      userDataDir: '/data/profile',
      headless: false,
      proxy: 'socks5://proxy.local:1080',
      geoip: true,
      timezone: 'America/New_York',
      locale: 'en-US',
      args: ['--fingerprint=42', '--window-size=1440,900'],
    })
  })

  it('supports comma-separated multi-locale lists without passing comma lists to --lang', () => {
    const options = browserOptionsForWindow(
      '/data/profile',
      runtimeWindow({
        settings: {
          platform: '',
          note: '',
          geoip: false,
          timezone: '',
          locale: 'en-US, el-GR, en',
          viewport: 'default',
          fingerprintSeed: 42069,
          aliasEngine: null,
          operatingSystem: 'host',
          cpuCores: null,
          startUrl: '',
        },
      }),
    )
    expect(options.locale).toBeUndefined()
    expect(options.args).toEqual([
      '--fingerprint=42069',
      '--lang=en-US',
      '--fingerprint-locale=en-US,el-GR,en',
    ])
  })

  it('forwards valid CloakBrowser overrides and gates platform/proxy-specific flags', () => {
    const linuxOptions = browserOptionsForWindow(
      '/data/profile',
      runtimeWindow({
        proxy: 'socks5://proxy.local:1080',
        proxy_mode: 'manual',
        settings: {
          platform: '',
          note: '',
          geoip: false,
          timezone: '',
          locale: '',
          viewport: 'default',
          fingerprintSeed: 42069,
          aliasEngine: null,
          operatingSystem: 'host',
          cpuCores: null,
          startUrl: '',
          cloakbrowser: {
            platform: 'windows',
            gpuVendor: 'nvidia',
            hardwareConcurrency: 12,
            deviceMemory: 16,
            screenWidth: 2560,
            screenHeight: 1440,
            platformVersion: '15.0.0',
            storageQuota: 2048,
            taskbarHeight: 0,
            webrtcIp: 'auto',
            noise: false,
            allowThirdPartyCookies: true,
            sapiVoices: false,
            maxTouchPoints: 0,
            searchEngine: 'duckduckgo',
            transparentProxy: true,
            transparentProxyDns: 'local',
            portableCookies: true,
            humanize: true,
            humanPreset: 'careful',
            licenseRoute: 'proxy',
            colorScheme: 'dark',
            extensionPaths: ['/opt/extensions/wallet'],
          },
        },
      }),
      false,
      'linux',
    )
    expect(linuxOptions.humanize).toBe(true)
    expect(linuxOptions.humanPreset).toBe('careful')
    expect(linuxOptions.colorScheme).toBe('dark')
    expect(linuxOptions.extensionPaths).toEqual(['/opt/extensions/wallet'])
    expect(linuxOptions.args).toEqual([
      '--fingerprint=42069',
      '--license-route=proxy',
      '--fingerprint-platform=windows',
      '--fingerprint-gpu-vendor=NVIDIA',
      '--fingerprint-hardware-concurrency=12',
      '--fingerprint-device-memory=16',
      '--fingerprint-screen-width=2560',
      '--fingerprint-screen-height=1440',
      '--fingerprint-platform-version=15.0.0',
      '--fingerprint-storage-quota=2048',
      '--fingerprint-taskbar-height=0',
      '--fingerprint-webrtc-ip=auto',
      '--fingerprint-noise=false',
      '--fingerprint-allow-3p-cookies',
      '--fingerprint-sapi-voices=false',
      '--fingerprint-max-touch-points=0',
      '--fingerprint-search-engine=duckduckgo',
      '--fingerprint-transparent-proxy',
      '--fingerprint-transparent-proxy-dns=local',
      '--fingerprint-portable-cookies',
    ])

    // On macOS or direct connection, unsupported/inapplicable flags are omitted.
    const macDirectOptions = browserOptionsForWindow(
      '/data/profile',
      runtimeWindow({
        proxy: null,
        proxy_mode: 'direct',
        settings: {
          platform: '',
          note: '',
          geoip: false,
          timezone: '',
          locale: '',
          viewport: 'default',
          fingerprintSeed: 42069,
          aliasEngine: null,
          operatingSystem: 'host',
          cpuCores: null,
          startUrl: '',
          cloakbrowser: {
            platform: 'macos',
            screenWidth: 2560,
            webrtcIp: 'auto',
            sapiVoices: false,
            transparentProxy: true,
            transparentProxyDns: 'local',
          },
        },
      }),
      false,
      'darwin',
    )
    expect(macDirectOptions.args).toEqual([
      '--fingerprint=42069',
      '--fingerprint-platform=macos',
    ])
  })

  it('uses clean passthrough (--fingerprint=off, stealthArgs:false) for nativeFingerprint without leaking spoofed overrides', () => {
    const options = browserOptionsForWindow(
      '/data/profile',
      runtimeWindow({
        proxy: 'http://proxy.local:8080',
        proxy_mode: 'manual',
        settings: {
          platform: '',
          note: '',
          geoip: true,
          timezone: 'Asia/Tokyo',
          locale: 'ja-JP',
          viewport: '1920x1080',
          fingerprintSeed: 42069,
          aliasEngine: null,
          operatingSystem: 'host',
          cpuCores: null,
          startUrl: '',
          cloakbrowser: {
            nativeFingerprint: true,
            platform: 'windows',
            gpuVendor: 'nvidia',
            hardwareConcurrency: 16,
          },
        },
      }),
    )
    expect(options).toEqual({
      userDataDir: '/data/profile',
      headless: false,
      stealthArgs: false,
      proxy: 'http://proxy.local:8080',
      timezone: 'Asia/Tokyo',
      locale: 'ja-JP',
      args: ['--no-sandbox', '--fingerprint=off'],
    })
  })

  it('appends safe operator extraLaunchArgs while rejecting managed switches', () => {
    const options = browserOptionsForWindow(
      '/data/profile',
      runtimeWindow({
        settings: {
          platform: '',
          note: '',
          geoip: false,
          timezone: '',
          locale: '',
          viewport: 'default',
          fingerprintSeed: 42069,
          aliasEngine: null,
          operatingSystem: 'host',
          cpuCores: null,
          startUrl: '',
          extraLaunchArgs: '--disable-http2\n--enable-blink-features="FakeShadowRoot"',
        },
      }),
    )
    expect(options.args).toEqual([
      '--fingerprint=42069',
      '--disable-http2',
      '--enable-blink-features=FakeShadowRoot',
    ])

    expect(() =>
      browserOptionsForWindow(
        '/data/profile',
        runtimeWindow({
          settings: {
            platform: '',
            note: '',
            geoip: false,
            timezone: '',
            locale: '',
            viewport: 'default',
            fingerprintSeed: 42069,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            startUrl: '',
            extraLaunchArgs: '--fingerprint-platform=windows',
          },
        }),
      ),
    ).toThrow('PROFILE_RECORD_INVALID')
  })
})
