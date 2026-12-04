import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileMeta } from '../entities/profile'
import type { ProxyEntry } from '../entities/proxy'

const mocks = vi.hoisted(() => ({
  clipWrite: vi.fn<(_text: string) => Promise<void>>(() => Promise.resolve()),
  copySecret: vi.fn<(_text: string) => Promise<void>>(() => Promise.resolve()),
  toastOk: vi.fn(),
  toastFail: vi.fn(),
  exportUrls: vi.fn<
    (_ids: string[], _scheme: string | null) => Promise<{ urls: string[] }>
  >(),
  poolConfig: vi.fn<() => Promise<{ defaultEndpointId: string | null }>>(),
  poolGet: vi.fn(),
  nativeFlag: true,
  nativeProfiles: [] as { id: string; proxy: string | null }[],
}))

vi.mock('../entities/profile', () => ({
  isProtected: (profile: { protected?: boolean }) => Boolean(profile.protected),
  profileRefusal: () => null,
}))

vi.mock('./store', () => ({
  workspace: {
    get state() {
      return { profiles: mocks.nativeProfiles }
    },
  },
}))

vi.mock('../shared/lib/clipboard', () => ({
  clip: { write: mocks.clipWrite },
  copySecret: mocks.copySecret,
}))

vi.mock('../shared/model/toast', () => ({
  toast: {
    ok: mocks.toastOk,
    fail: mocks.toastFail,
  },
}))

vi.mock('./plugins/proxy-pool/api', () => ({
  proxyPoolApi: {
    exportUrls: mocks.exportUrls,
    config: mocks.poolConfig,
    get: mocks.poolGet,
  },
}))

vi.mock('./runtime', () => ({
  isNativeRaccoon: () => mocks.nativeFlag,
}))

import { useProxyPoolCache } from './plugins/proxy-pool/pool-cache'
import {
  canCopyProfileProxyUrl,
  copyProfileProxyUrl,
} from './copy-profile-proxy-url'

function makeProfile(overrides: Partial<ProfileMeta> = {}): ProfileMeta {
  return {
    id: 'prof-1',
    name: 'Profile 1',
    notes: '',
    protected: false,
    proxy_id: null,
    folder: '',
    created_at: '2026-12-01T00:00:00.000Z',
    last_launched_at: null,
    pinned: false,
    color: null,
    extensions: [],
    mobile: false,
    total_runtime_ms: 0,
    ...overrides,
  }
}

const syntheticUnresolvedProxy: ProxyEntry = {
  id: 'plugin:studio.proxy-pool:109',
  name: '代理池 #109',
  kind: 'http',
  host: 'unresolved.invalid',
  port: 1,
  username: '',
  password: '',
  country: '',
  notes: '',
}

describe('copyProfileProxyUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useProxyPoolCache.setState({
      endpointsById: new Map(),
      defaultEndpointId: null,
    })
  })

  it('ignores synthetic unresolved.invalid proxy entries on Proxy Pool profiles and exports real pool URL', async () => {
    const profile = makeProfile({ proxy_id: 'plugin:studio.proxy-pool:109' })
    mocks.exportUrls.mockResolvedValueOnce({
      urls: ['socks5://alice:secret@198.51.100.24:1080'],
    })

    expect(canCopyProfileProxyUrl(profile, syntheticUnresolvedProxy)).toBe(true)
    await copyProfileProxyUrl(profile, syntheticUnresolvedProxy)

    expect(mocks.exportUrls).toHaveBeenCalledWith(['109'], null)
    expect(mocks.copySecret).toHaveBeenCalledWith(
      'socks5://alice:secret@198.51.100.24:1080',
    )
    expect(mocks.clipWrite).not.toHaveBeenCalled()
    expect(mocks.toastOk).toHaveBeenCalledTimes(1)
  })

  it('resolves default Proxy Pool endpoint even when proxyMap passes unresolved.invalid placeholder', async () => {
    const profile = makeProfile({ proxy_id: 'plugin:studio.proxy-pool:default' })
    const defaultPlaceholder: ProxyEntry = {
      ...syntheticUnresolvedProxy,
      id: 'plugin:studio.proxy-pool:default',
    }
    useProxyPoolCache.setState({ defaultEndpointId: '42' })
    mocks.exportUrls.mockResolvedValueOnce({
      urls: ['http://203.0.113.8:8080'],
    })

    await copyProfileProxyUrl(profile, defaultPlaceholder)

    expect(mocks.exportUrls).toHaveBeenCalledWith(['42'], null)
    expect(mocks.clipWrite).toHaveBeenCalledWith('http://203.0.113.8:8080')
    expect(mocks.toastOk).toHaveBeenCalledTimes(1)
  })

  it('never treats unresolved.invalid placeholder as a copyable library proxy', async () => {
    const profile = makeProfile({ proxy_id: 'custom-broken' })
    const brokenPlaceholder: ProxyEntry = {
      ...syntheticUnresolvedProxy,
      id: 'custom-broken',
    }

    expect(canCopyProfileProxyUrl(profile, brokenPlaceholder)).toBe(false)
    await copyProfileProxyUrl(profile, brokenPlaceholder)

    expect(mocks.clipWrite).not.toHaveBeenCalled()
    expect(mocks.copySecret).not.toHaveBeenCalled()
    expect(mocks.toastFail).toHaveBeenCalledTimes(1)
  })

  it('formats real library proxies with credentials via copySecret', async () => {
    const profile = makeProfile({ proxy_id: 'lib-1' })
    const libraryProxy: ProxyEntry = {
      id: 'lib-1',
      name: 'US Static',
      kind: 'socks5',
      host: '192.0.2.55',
      port: 1080,
      username: 'user1',
      password: 'pw1',
      country: 'US',
      notes: '',
    }

    expect(canCopyProfileProxyUrl(profile, libraryProxy)).toBe(true)
    await copyProfileProxyUrl(profile, libraryProxy)

    expect(mocks.copySecret).toHaveBeenCalledWith('socks5://user1:pw1@192.0.2.55:1080')
    expect(mocks.toastOk).toHaveBeenCalledTimes(1)
  })
})
