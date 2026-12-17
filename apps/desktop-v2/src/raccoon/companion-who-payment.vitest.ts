import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browser,
  checks,
  device,
  grade,
  keystrokeStats,
  macOf,
  nationality,
  netKind,
  physicalScreen,
  splitOf,
  v6Type,
} from '../../../../extensions/raccoon-companion/who/infer.mjs'
import { appleModel, batteryReading, pcKind } from '../../../../extensions/raccoon-companion/who/models.mjs'
import { exifOf } from '../../../../extensions/raccoon-companion/who/exif.mjs'
import { flagEmoji, TW } from '../../../../extensions/raccoon-companion/who/regions.mjs'
import { SNIFFERS } from '../../../../extensions/raccoon-companion/who/sniffers.mjs'
import { createWhoController } from '../../../../extensions/raccoon-companion/who/who-engine.mjs'
import { mountWhoPanel } from '../../../../extensions/raccoon-companion/who/who-panel.mjs'
import {
  createPaymentController,
  mountPaymentPanel,
} from '../../../../extensions/raccoon-companion/payment/payment-panel.mjs'

function buildSampleNetworkProbe() {
  return {
    ok: true,
    providerProxyUnsupported: false,
    proxyMode: 'manual',
    checkedAt: 1734150000,
    srv: {
      ip: '203.0.113.42',
      v: 4,
      at: Date.now(),
      ptr: 'ec2-203-0-113-42.compute-1.amazonaws.com',
      cf: {
        country: 'US',
        city: 'Los Angeles',
        region: 'California',
        postalCode: '90001',
        latitude: 34.0522,
        longitude: -118.2437,
        timezone: 'America/Los_Angeles',
        asn: 16509,
        asOrganization: 'Amazon.com, Inc.',
        colo: 'LAX',
        httpProtocol: 'http/2',
        tlsVersion: 'TLSv1.3',
        clientTcpRtt: 142,
      },
      h: {},
    },
    trace: {
      ip: '203.0.113.42',
      loc: 'US',
      colo: 'LAX',
      http: 'http/2',
      tls: 'TLSv1.3',
      kex: 'X25519',
      sni: 'plaintext',
      warp: 'off',
      gateway: 'off',
    },
    rtt: {
      proxyMs: 142,
      samples: [168, 145, 142],
    },
    tor: { ok: true, tor: false, v6: false },
    dns: {
      first: { ip: '114.114.114.114', geo: 'China - China Telecom', ecs: '' },
      second: { ip: '114.114.114.114', geo: 'China - China Telecom', ecs: '' },
    },
    exits: {
      ex_cn: { ip: '198.51.100.7', cc: null, note: '中国 广东 深圳 电信' },
      ex_intl: { ip: '203.0.113.42', cc: 'US', note: 'Amazon.com, Inc.' },
      ex_gpt: { ip: '203.0.113.42', cc: 'US', note: 'LAX' },
      ex_claude: { ip: '203.0.113.42', cc: 'US', note: 'LAX' },
      ex_cf: { ip: '203.0.113.42', cc: 'US', note: 'LAX' },
    },
    stack: { v4: '203.0.113.42', v6: null },
    adblockNet: { adReachable: true, googleReachable: true },
  }
}

function buildMinimalExifJpeg(): Uint8Array {
  // Minimal JPEG SOI + APP1 Exif header (little-endian TIFF) with Make = "TestCam\0"
  const make = 'TestCam\0'
  // TIFF header (8B) + IFD0 count (2B) + 1 entry (12B) + next IFD (4B) = 26 bytes -> offset 26 for Make
  const tiff = new Uint8Array(26 + make.length)
  const v = new DataView(tiff.buffer)
  tiff[0] = 0x49
  tiff[1] = 0x49 // 'II' little-endian
  v.setUint16(2, 42, true)
  v.setUint32(4, 8, true) // IFD0 offset
  v.setUint16(8, 1, true) // 1 entry
  v.setUint16(10, 0x010f, true) // Make tag
  v.setUint16(12, 2, true) // ASCII
  v.setUint32(14, make.length, true)
  v.setUint32(18, 26, true) // value offset
  v.setUint32(22, 0, true) // next IFD
  for (let i = 0; i < make.length; i++) tiff[26 + i] = make.charCodeAt(i)

  const exifPrefix = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] // "Exif\0\0"
  const app1Len = 2 + exifPrefix.length + tiff.length
  const out = new Uint8Array(2 + 2 + app1Len + 2)
  out[0] = 0xff
  out[1] = 0xd8 // SOI
  out[2] = 0xff
  out[3] = 0xe1 // APP1
  out[4] = (app1Len >> 8) & 0xff
  out[5] = app1Len & 0xff
  out.set(exifPrefix, 6)
  out.set(tiff, 6 + exifPrefix.length)
  out[out.length - 2] = 0xff
  out[out.length - 1] = 0xd9 // EOI
  return out
}

describe('who-are-you migrated core modules', () => {
  it('infers device, browser, nationality, network kind, IPv6 EUI-64, and disguise grades', () => {
    const dv = device('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136.0.0.0', {
      platform: 'macOS',
      platformVersion: '15.3.0',
    })
    expect(dv.os).toBe('macOS')
    expect(dv.osv).toBe('15.3')
    expect(dv.kind).toBe('mac')

    const br = browser('Mozilla/5.0 Chrome/136.0.0.0 Safari/537.36', [
      { brand: 'Chromium', version: '136' },
      { brand: 'Google Chrome', version: '136' },
    ])
    expect(br.name).toBe('Chrome')
    expect(br.v).toBe('136')

    expect(nationality({ langs: ['zh-CN'], tz: 'Asia/Shanghai', ipcc: 'US' })?.cc).toBe('CN')
    expect(netKind(16509, 'Amazon.com, Inc.')).toBe('dc')
    expect(
      splitOf([
        ['anchor_cn', '198.51.100.7'],
        ['anchor_intl', '203.0.113.42'],
        ['ip', '203.0.113.42'],
        ['ex_cn', '198.51.100.7'],
        ['ex_intl', '203.0.113.42'],
      ]),
    ).toBeTruthy()
    expect(physicalScreen(1920, 1080, 2)).toEqual([3840, 2160])

    expect(macOf('2001:db8::211:22ff:fe33:4455')).toBe('00:11:22:33:44:55')
    expect(v6Type(['2002:cb00:7101::1'])).toBe('6to4')

    const res = checks({
      tz: 'Asia/Shanghai',
      tzOff: '+08:00',
      ipTzOff: '-07:00',
      ipTz: 'America/Los_Angeles',
      ipcc: 'US',
      langs: ['zh-CN'],
      dnsCC: 'CN',
      dnsOrg: 'China Telecom',
      exits: [
        ['anchor_cn', '198.51.100.7'],
        ['anchor_intl', '203.0.113.42'],
        ['ip', '203.0.113.42'],
        ['ex_cn', '198.51.100.7'],
        ['ex_intl', '203.0.113.42'],
      ],
      rtc: ['203.0.113.42'],
      ip: '203.0.113.42',
      asn: 16509,
      org: 'Amazon.com',
      uaOS: 'macOS',
      real: true,
      rand: false,
      noise: false,
      webdriver: false,
    })
    expect(res.tz?.[0]).toBe('bad')
    expect(res.dc?.[0]).toBe('warn')
    expect(res.split?.[0]).toBe('warn')
    expect(grade(res, ['tz', 'dc', 'split', 'webrtc']).score).toBeLessThan(100)

    const ks = keystrokeStats([
      [100, 180],
      [280, 350],
      [460, 540],
      [640, 720],
      [820, 900],
      [1000, 1090],
    ])
    expect(ks.keys).toBe(6)
    expect(ks.held).toBeGreaterThan(70)
  })

  it('identifies Apple models, PC form factors, battery readings, regional flags, and JPEG EXIF', () => {
    const am = appleModel({ kind: 'mac', os: 'macOS', ua: 'Macintosh', w: 1512, h: 982, dpr: 2, gpu: 'Apple M3 Pro' })
    expect(am?.name).toContain('MacBook Pro')
    expect(pcKind({ battery: { level: 0.72, charging: false, chargingTime: Infinity }, gpu: '', batteryTrusted: true })).toBe('laptop')
    expect(batteryReading({ level: Number.NaN, charging: false, chargingTime: 0 })).toBeNull()

    expect(flagEmoji('US')).toBe('🇺🇸')
    expect(flagEmoji('TW')).toBe('🇨🇳')
    expect(TW['zh-CN']).toBe('中国台湾')

    const exif = exifOf(buildMinimalExifJpeg())
    expect(exif?.cam).toBe('TestCam')
  })
})

describe('Companion Who-Are-You engine & panel integration', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = '<div id="mount"></div><div id="modal-root"></div><div id="rc-who-ad-slot"></div>'
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('completes all 136 sniffers, renders verdict/target/export, and executes interactive probes', async () => {
    const rpc = vi.fn(async (method: string) => {
      if (method === 'companion.who.networkProbe') return buildSampleNetworkProbe()
      if (method === 'companion.who.trackerProbe') {
        return {
          items: [
            { name: 'Google Analytics', status: 'blocked', latencyMs: 12 },
            { name: 'Google Ads', status: 'blocked', latencyMs: 14 },
            { name: 'Meta Pixel', status: 'ok', latencyMs: 190 },
            { name: 'Microsoft Ads', status: 'ok', latencyMs: 210 },
            { name: 'TikTok Pixel', status: 'net', latencyMs: 7001 },
            { name: '百度统计', status: 'ok', latencyMs: 120 },
            { name: 'Hotjar', status: 'blocked', latencyMs: 15 },
          ],
        }
      }
      throw new Error(`unexpected rpc ${method}`)
    })

    const controller = createWhoController({
      rpc,
      getSnapshot: () => ({ profile: { name: 'US Checkout #01' } }),
    })
    const mount = document.getElementById('mount') as HTMLElement
    const copySpy = vi.fn()
    const panel = mountWhoPanel(mount, controller, { mode: 'page', onCopy: copySpy })

    await controller.run()
    expect(rpc).toHaveBeenCalledWith('companion.who.networkProbe', {})
    expect(controller.state.completed).toBe(true)
    expect(controller.state.doneIds.size).toBe(SNIFFERS.length)
    expect(controller.state.checks.dc?.level).toBe('warn')
    expect(controller.state.checks.split?.level).toBe('warn')
    expect(controller.state.grade?.grade).toMatch(/^(A\+|A|B|C|D|F)$/)

    // Target region switch
    controller.setTargetCC('JP')
    expect(controller.state.targetChecklist?.targetCC).toBe('JP')
    expect(controller.state.targetChecklist?.left).toBeGreaterThan(0)

    // Scene toggle recalculates counted checks
    controller.setScene('priv')
    expect(controller.state.checks.dc?.counted).toBe(false)
    expect(controller.state.checks.dns?.counted).toBe(true)

    // Mask & text/JSON export
    controller.toggleMask()
    expect(mount.querySelector('.rc-who-root')?.classList.contains('is-masked')).toBe(true)
    const reportText = controller.asText()
    expect(reportText).toContain('•••')
    const exported = controller.exportData()
    expect(exported.readings).toHaveLength(SNIFFERS.length)
    expect(exported.profile).toBe('US Checkout #01')

    // Interactive trackers probe via Rust RPC
    await controller.runTrackers()
    expect(rpc).toHaveBeenCalledWith('companion.who.trackerProbe', {})
    expect(controller.state.rows.trackers?.text).toContain('3/7')

    // Interactive typing evaluation (reject paste, accept real timings)
    expect(controller.evaluateTyping([], true)).toContain('粘贴')
    const typingResult = controller.evaluateTyping(
      [
        [100, 175],
        [270, 350],
        [450, 535],
        [630, 710],
        [810, 895],
        [990, 1080],
      ],
      false,
    )
    expect(typingResult).toContain('6')

    // Forget local visit history
    await controller.forgetHistory()
    expect(localStorage.getItem('who:last')).toBeNull()
    expect(localStorage.getItem('who:hist')).toBeNull()

    panel.destroy()
    controller.detachAgentListeners()
  })
})

describe('Companion Payment Verification panel integration', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="pay-mount"></div>'
  })

  it('surfaces HTTP 403 blocks, switches provider proxy to live CDP, and switches gateways', async () => {
    const rpc = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      const gateway = String(params?.gateway ?? 'stripe')
      const mode = String(params?.mode ?? 'fast')
      expect(method).toBe('companion.payment.verify')
      if (gateway === 'stripe' && mode === 'fast') {
        return {
          profileId: 'p-1',
          profileName: 'US Store #01',
          connectionId: 'builtin-shardbrowser',
          providerId: 'shardbrowser',
          proxyMode: 'manual',
          proxyLabel: '代理库 / US ISP #1',
          gateway: 'stripe',
          mode: 'fast',
          verdict: 'blocked',
          summary: '代理拒绝连接到 api.stripe.com（HTTP 403）',
          checkedAt: 1734150000,
          supportsLiveCdp: true,
          live: null,
          endpoints: [
            {
              host: 'js.stripe.com',
              port: 443,
              role: 'script',
              required: true,
              status: 'ok',
              httpStatus: 200,
              socksReply: null,
              latencyMs: 118,
              detail: 'CONNECT 隧道畅通',
            },
            {
              host: 'api.stripe.com',
              port: 443,
              role: 'api',
              required: true,
              status: 'proxy_blocked_403',
              httpStatus: 403,
              socksReply: null,
              latencyMs: 95,
              detail: '代理返回 HTTP 403 Forbidden，屏蔽了支付接口',
            },
          ],
        }
      }
      if (gateway === 'paypal' && mode === 'fast') {
        return {
          profileId: 'p-1',
          profileName: 'US Store #01',
          connectionId: 'builtin-adspower',
          providerId: 'adspower',
          proxyMode: 'provider',
          proxyLabel: '厂商内置代理',
          gateway: 'paypal',
          mode: 'fast',
          verdict: 'unsupported_provider_proxy',
          summary: '外部环境使用厂商内置代理，请使用浏览器表单实测',
          checkedAt: 1734150010,
          supportsLiveCdp: true,
          live: null,
          endpoints: [],
        }
      }
      return {
        profileId: 'p-1',
        profileName: 'US Store #01',
        connectionId: 'builtin-adspower',
        providerId: 'adspower',
        proxyMode: 'provider',
        proxyLabel: '厂商内置代理',
        gateway,
        mode: 'live',
        verdict: 'pass',
        summary: '运行中浏览器已成功挂载 Stripe Payment Element 表单',
        checkedAt: 1734150020,
        supportsLiveCdp: true,
        endpoints: [],
        live: {
          ready: true,
          loadError: null,
          durationMs: 1420,
          failedRequests: [],
          summary: '运行中浏览器已成功挂载 Stripe Payment Element 表单',
        },
      }
    })

    const controller = createPaymentController({
      rpc,
      getSnapshot: () => ({ profile: { name: 'US Store #01', proxySourceLabel: '代理库' } }),
    })
    const mount = document.getElementById('pay-mount') as HTMLElement
    const copySpy = vi.fn()
    const panel = mountPaymentPanel(mount, controller, { mode: 'sidepanel', onCopy: copySpy })

    // Run default Stripe fast verification
    await controller.verify()
    expect(mount.textContent).toContain('代理拦截')
    expect(mount.textContent).toContain('api.stripe.com')
    expect(mount.textContent).toContain('HTTP 403')
    expect(controller.formatReportText()).toContain('api.stripe.com')

    // Switch to PayPal -> receives unsupported_provider_proxy with quick switch button
    controller.setGateway('paypal')
    await controller.verify()
    const switchBtn = mount.querySelector('.rc-pay-switch-btn') as HTMLButtonElement | null
    expect(switchBtn).not.toBeNull()

    switchBtn!.click()
    await vi.waitFor(() => {
      expect(rpc).toHaveBeenCalledWith('companion.payment.verify', {
        gateway: 'paypal',
        mode: 'live',
      })
    })
    expect(mount.textContent).toContain('Stripe Payment Element 实时挂载')
    expect(mount.textContent).toContain('1420ms')

    panel.destroy()
  })
})
