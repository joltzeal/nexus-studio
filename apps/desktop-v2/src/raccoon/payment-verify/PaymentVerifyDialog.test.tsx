// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativePaymentVerifyDialog } from './PaymentVerifyDialog'
import { nativeApi } from '../api'
import { workspace } from '../store'
import { usePaymentVerifyStore } from './store'

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api')
  return {
    ...actual,
    nativeApi: {
      ...actual.nativeApi,
      call: vi.fn(),
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mockCall = vi.mocked(nativeApi.call)

let host: HTMLDivElement
let root: Root

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('NativePaymentVerifyDialog', () => {
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    mockCall.mockReset()
    usePaymentVerifyStore.setState({
      open: false,
      target: null,
      gateway: 'stripe',
      mode: 'fast',
      loading: false,
      error: null,
      proxyResults: null,
      profileResult: null,
      requestSeq: 0,
    })
    workspace.state.connectionId = 'conn-bit'
    workspace.state.profiles = [
      {
        id: 'prof-bit-1',
        name: 'Bit Account',
        providerId: 'bitbrowser',
        connectionId: 'conn-bit',
        protected: false,
      } as never,
      {
        id: 'prof-camou-1',
        name: 'Camoufox Account',
        providerId: 'camoufox',
        connectionId: 'conn-camou',
        protected: false,
      } as never,
      {
        id: 'prof-cloak-1',
        name: 'Cloak Account',
        providerId: 'cloakbrowser',
        connectionId: 'conn-cloak',
        protected: false,
      } as never,
    ]
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })

  it('displays batch proxy 403 and pass verdicts and switches gateway to paypal', async () => {
    mockCall.mockResolvedValueOnce([
      {
        proxyId: 'proxy-1',
        proxyName: 'Mock Residential Pass',
        proxyKind: 'http',
        proxyAddress: 'mock-proxy-ok.example:10001',
        gateway: 'stripe',
        verdict: 'pass',
        summary: 'Stripe 关键域名隧道可达',
        checkedAt: 1700000000,
        endpoints: [
          {
            host: 'js.stripe.com',
            port: 443,
            role: 'checkout_script',
            required: true,
            status: 'ok',
            httpStatus: 200,
            socksReply: null,
            latencyMs: 120,
            detail: 'CONNECT 200',
          },
        ],
      },
      {
        proxyId: 'proxy-2',
        proxyName: 'Mock Residential 403',
        proxyKind: 'http',
        proxyAddress: 'mock-proxy-403.example:10002',
        gateway: 'stripe',
        verdict: 'blocked',
        summary: '代理禁止连接 Stripe 核心域名 (HTTP 403)',
        checkedAt: 1700000001,
        endpoints: [
          {
            host: 'js.stripe.com',
            port: 443,
            role: 'checkout_script',
            required: true,
            status: 'proxy_blocked_403',
            httpStatus: 403,
            socksReply: null,
            latencyMs: 42,
            detail: 'CONNECT 返回 HTTP 403 Forbidden',
          },
        ],
      },
    ])

    await act(async () => {
      root.render(<NativePaymentVerifyDialog />)
      usePaymentVerifyStore.getState().openForProxies(['proxy-1', 'proxy-2'])
    })
    await flushUi()

    expect(document.body.textContent).toContain('Mock Residential Pass')
    expect(document.body.textContent).toContain('Mock Residential 403')
    expect(document.body.textContent).toContain('Blocked (403)')
    expect(document.body.textContent).toContain('Pass')
    expect(mockCall).toHaveBeenCalledWith('browser_payment_verify_proxies', {
      proxyIds: ['proxy-1', 'proxy-2'],
      gateway: 'stripe',
    })

    mockCall.mockResolvedValueOnce([
      {
        proxyId: 'proxy-1',
        proxyName: 'Mock Residential Pass',
        proxyKind: 'socks5',
        proxyAddress: 'mock-proxy-ok.example:10001',
        gateway: 'paypal',
        verdict: 'pass',
        summary: 'PayPal 关键域名隧道可达',
        checkedAt: 1700000005,
        endpoints: [
          {
            host: 'www.paypal.com',
            port: 443,
            role: 'checkout_script',
            required: true,
            status: 'ok',
            httpStatus: null,
            socksReply: 0,
            latencyMs: 88,
            detail: 'SOCKS5 握手成功',
          },
        ],
      },
    ])

    await act(async () => {
      await usePaymentVerifyStore.getState().runVerify({ gateway: 'paypal' })
    })
    await flushUi()

    expect(mockCall).toHaveBeenLastCalledWith('browser_payment_verify_proxies', {
      proxyIds: ['proxy-1', 'proxy-2'],
      gateway: 'paypal',
    })
    expect(document.body.textContent).toContain('www.paypal.com')
  })

  it('offers switch to live CDP mode when provider-managed proxy cannot be inspected fast', async () => {
    mockCall.mockResolvedValueOnce({
      profileId: 'prof-bit-1',
      profileName: 'Bit Account',
      connectionId: 'conn-bit',
      providerId: 'bitbrowser',
      proxyMode: 'provider',
      proxyLabel: 'Provider built-in proxy',
      gateway: 'stripe',
      mode: 'fast',
      verdict: 'unsupported_provider_proxy',
      summary: '该外部环境使用厂商内置代理，无法离线读取凭据',
      checkedAt: 1700000010,
      endpoints: [],
      live: null,
      supportsLiveCdp: true,
    })

    await act(async () => {
      root.render(<NativePaymentVerifyDialog />)
      usePaymentVerifyStore.getState().openForProfile('prof-bit-1', 'conn-bit')
    })
    await flushUi()

    const liveButton = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Run live browser check'),
    )
    expect(liveButton).toBeTruthy()

    mockCall.mockResolvedValueOnce({
      profileId: 'prof-bit-1',
      profileName: 'Bit Account',
      connectionId: 'conn-bit',
      providerId: 'bitbrowser',
      proxyMode: 'provider',
      proxyLabel: 'Provider built-in proxy',
      gateway: 'stripe',
      mode: 'live',
      verdict: 'pass',
      summary: '浏览器已成功挂载 Stripe Payment Element',
      checkedAt: 1700000015,
      endpoints: [],
      live: {
        ready: true,
        loadError: null,
        durationMs: 910,
        failedRequests: [],
        summary: 'Stripe Payment Element 就绪（910 ms）',
      },
      supportsLiveCdp: true,
    })

    await act(async () => {
      liveButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()

    expect(mockCall).toHaveBeenLastCalledWith('browser_payment_verify_profile', {
      connectionId: 'conn-bit',
      profileId: 'prof-bit-1',
      gateway: 'stripe',
      mode: 'live',
    })
    expect(document.body.textContent).toContain('Form ready')
    expect(document.body.textContent).toContain('910 ms')
  })

  it('shows unsupported live CDP hint for Camoufox profiles and renders failed live requests', async () => {
    mockCall.mockResolvedValueOnce({
      profileId: 'prof-camou-1',
      profileName: 'Camoufox Account',
      connectionId: 'conn-camou',
      providerId: 'camoufox',
      proxyMode: 'direct',
      proxyLabel: 'Direct',
      gateway: 'stripe',
      mode: 'fast',
      verdict: 'pass',
      summary: '直连支付网关通畅',
      checkedAt: 1700000020,
      endpoints: [],
      live: null,
      supportsLiveCdp: false,
    })

    await act(async () => {
      root.render(<NativePaymentVerifyDialog />)
      usePaymentVerifyStore.getState().openForProfile('prof-camou-1', 'conn-camou')
    })
    await flushUi()

    expect(document.body.textContent).toContain(
      'Camoufox does not support live CDP browser verification; only fast proxy probing is available.',
    )

    mockCall.mockResolvedValueOnce({
      profileId: 'prof-cloak-1',
      profileName: 'Cloak Account',
      connectionId: 'conn-cloak',
      providerId: 'cloakbrowser',
      proxyMode: 'manual',
      proxyLabel: 'HTTP mock-proxy-403.example:10002',
      gateway: 'stripe',
      mode: 'live',
      verdict: 'blocked',
      summary: 'Payment Element 加载失败',
      checkedAt: 1700000025,
      endpoints: [],
      live: {
        ready: false,
        loadError: 'Failed to load Stripe.js',
        durationMs: 1450,
        failedRequests: [
          {
            url: 'https://js.stripe.com/v3/',
            errorText: 'net::ERR_TUNNEL_CONNECTION_FAILED',
          },
        ],
        summary: 'Stripe Payment Element 加载失败',
      },
      supportsLiveCdp: true,
    })

    await act(async () => {
      usePaymentVerifyStore.getState().openForProfile('prof-cloak-1', 'conn-cloak')
    })
    await flushUi()

    expect(document.body.textContent).toContain('Failed to load Stripe.js')
    expect(document.body.textContent).toContain('net::ERR_TUNNEL_CONNECTION_FAILED')
  })
})
