import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { proxyPoolApi } from '../../../raccoon/plugins/proxy-pool/api'
import { proxySiteApi } from '../../../raccoon/plugins/proxy-pool/providers'
import type { ProxyRow } from '../../../raccoon/plugins/proxy-pool/model'
import type { PluginView } from '../../../raccoon/plugins/types'
import {
  poolDefaultChoice,
  poolProxyChoice,
  poolProxyEndpoint,
  profileProxyBinding,
  profileProxyChoice,
} from '../../../raccoon/profile-proxy'
import { ProxyChoiceList, usePoolProxyLabel } from './ProxyChoiceList'
import { PoolProxyCell } from './PoolProxyCell'
import { invalidateProxyPoolCache } from '../../../raccoon/plugins/proxy-pool/pool-cache'
import { useProfile, pluginsColumnWidth, type ProfileMeta } from '../../../entities/profile'
import { PluginNavigationIcon } from '../../../raccoon/plugins/PluginNavigationIcon'
import { loadLang, useLang } from '../../../shared/i18n'

vi.mock('../../../raccoon/store', () => ({ useWorkspace: () => ({}) }))
vi.mock('../../../raccoon/runtime', () => ({ isNativeRaccoon: () => true }))
vi.mock('../../../raccoon/plugins/proxy-pool/api', () => ({
  proxyPoolApi: { list: vi.fn(), groups: vi.fn(), get: vi.fn() },
}))
vi.mock('../../../raccoon/plugins/proxy-pool/providers', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../raccoon/plugins/proxy-pool/providers')
  >()),
  proxySiteApi: {
    providers: vi.fn(async () => []),
    accounts: vi.fn(async () => []),
    subscriptions: vi.fn(async () => []),
  },
}))

const plugin: PluginView = {
  id: 'studio.proxy-pool',
  name: '代理池',
  version: '1.0.5',
  apiVersion: 1,
  minCoreVersion: '0.1.35',
  capabilities: ['proxy.provider'],
  granted: ['proxy.provider'],
  permissions: {
    networkDomains: [],
    wantsBrowserAccess: false,
    storage: 'private',
    secrets: [],
  },
  source: 'workspace',
  state: 'running',
  enabled: true,
  methods: ['proxy.list', 'proxy.get', 'proxy.resolve', 'proxy.groups.list'],
  status: null,
  lastError: null,
  storageDurable: true,
  secretSlots: [],
  sourceDirectory: null,
  runtimeGeneration: 'first',
}

const endpoint: ProxyRow = {
  id: '109',
  name: '巴黎住宅',
  groupId: '1',
  schemes: ['socks5'],
  host: 'proxy.example.test',
  port: 1080,
  username: '',
  enabled: true,
  udp: false,
  hasPassword: true,
  password: 'fixture-pass',
  checkStatus: 'ok',
  checkedScheme: 'socks5',
  checkedAt: null,
  exitIp: null,
  previousExitIp: null,
  previousExitIpCheckedAt: null,
  exitIpChanged: false,
  latencyMs: 128,
  checkError: null,
  geo: null,
  reputation: {
    status: 'ok',
    source: 'proxycheck.io',
    confidence: 90,
    tor: false,
    compromised: false,
    scraper: false,
    residential: null,
    broadcast: null,
    checkedAt: null,
    cached: false,
    risk: 12,
    proxy: null,
    vpn: null,
    hosting: null,
    networkType: '住宅',
    provider: 'Decodo',
    asn: null,
    error: null,
  },
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.resetAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await loadLang('zh')
  useLang.getState().setLang('zh')
  useProfile.setState({ profiles: [] })
  usePluginCatalog.setState({ plugins: [plugin] })
  invalidateProxyPoolCache()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.mocked(proxyPoolApi.groups).mockResolvedValue([
    { id: 1, name: '欧洲组', createdAt: '' },
  ])
  vi.mocked(proxyPoolApi.list).mockImplementation(async ({ limit, offset }) => ({
    items:
      offset === 0
        ? [{ ...endpoint, id: '110', name: '伦敦节点', enabled: false }]
        : [endpoint],
    total: 101,
    limit,
    offset,
  }))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function click(selector: string, text: string) {
  const node = [...container.querySelectorAll<HTMLElement>(selector)].find((item) =>
    item.textContent?.includes(text),
  )
  expect(node).toBeDefined()
  await act(async () => node!.click())
}

it('keeps native entries at the top level and loads the pool only after drilling in', async () => {
  const onChange = vi.fn()
  await act(async () =>
    root.render(
      <ProxyChoiceList
        label="代理"
        options={[{ value: 'native', label: '香港办公' }]}
        allowPool
        value={null}
        onChange={onChange}
      />,
    ),
  )
  expect(container.textContent).not.toContain('直连')
  expect(proxyPoolApi.list).not.toHaveBeenCalled()
  const input = container.querySelector<HTMLInputElement>('input')!
  const poolBtn = container.querySelector('button')!
  expect(poolBtn.textContent).toBe('代理池')
  // Search input is always positioned above the Proxy Pool entry row.
  expect(
    input.compareDocumentPosition(poolBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await click('[role="option"]', '香港办公')
  expect(onChange).toHaveBeenCalledWith('native')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '香港',
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('button', '代理池')
  expect(proxyPoolApi.list).toHaveBeenCalledTimes(2)
  expect(container.textContent).toContain('欧洲组')
  expect(container.textContent).toContain('proxy.example.test:1080')
  expect(container.textContent).toContain('88分')
  expect(container.textContent).not.toContain('风险 12/100')
  await click('[role="option"]', '伦敦节点')
  expect(onChange).toHaveBeenCalledTimes(1)
  await click('[role="option"]', '巴黎住宅')
  expect(onChange).toHaveBeenLastCalledWith(poolProxyChoice(109))
  await click('button[aria-label="返回代理列表"]', '代理池')
  expect(container.querySelector('[aria-label="搜索代理池"]')).toBeNull()
  expect(container.querySelector('input')).toBe(input)
  expect(input.value).toBe('香港')
})

it('retries the pool independently of the native choices', async () => {
  vi.mocked(proxyPoolApi.list).mockRejectedValueOnce(new Error('unavailable'))
  const onChange = vi.fn()
  await act(async () =>
    root.render(
      <ProxyChoiceList
        label="代理"
        options={[]}
        allowPool
        value={null}
        onChange={onChange}
      />,
    ),
  )
  await click('button', '代理池')
  expect(container.textContent).toContain('代理池读取失败')
  await click('button', '重试')
  await click('[role="option"]', '巴黎住宅')
  expect(onChange.mock.calls).toEqual([[poolProxyChoice(109)]])
})

it('keeps the original binding label when the endpoint or plugin is unavailable', async () => {
  function BoundProxy({ choice }: { choice: string }) {
    return <span>{usePoolProxyLabel(choice)}</span>
  }
  vi.mocked(proxyPoolApi.get).mockRejectedValue(new Error('missing'))
  await act(async () => root.render(<BoundProxy choice={poolProxyChoice(109)} />))
  expect(container.textContent).toBe('代理池 / #109（端点不可用）')
  await act(async () => root.render(<BoundProxy choice={poolDefaultChoice} />))
  expect(container.textContent).toBe('代理池 / 默认分配')
  await act(async () =>
    usePluginCatalog.setState({ plugins: [{ ...plugin, enabled: false }] }),
  )
  expect(container.textContent).toBe('代理池 / 默认分配（插件不可用）')
  await act(async () => root.render(<BoundProxy choice={poolProxyChoice(109)} />))
  expect(container.textContent).toBe('代理池 / #109（插件不可用）')
})

it('encodes plugin:studio.proxy-pool choices while still reading legacy nul-prefixed endpoints', () => {
  expect(poolProxyChoice(42)).toBe('plugin:studio.proxy-pool:42')
  expect(poolDefaultChoice).toBe('plugin:studio.proxy-pool:default')
  expect(poolProxyEndpoint('plugin:studio.proxy-pool:42')).toBe(42)
  expect(poolProxyEndpoint('\u0000proxy-pool:42')).toBe(42)
  expect(poolProxyEndpoint(poolDefaultChoice)).toBeNull()
  expect(profileProxyBinding(poolDefaultChoice)).toEqual({
    proxyMode: 'plugin',
    proxyId: null,
    proxy: null,
    proxyPlugin: 'studio.proxy-pool',
    proxyEndpoint: null,
  })
  expect(
    profileProxyChoice({
      id: 'profile-1',
      proxyMode: 'plugin',
      proxyPlugin: 'studio.proxy-pool',
      proxyEndpoint: null,
    } as never),
  ).toBe(poolDefaultChoice)
  expect(
    profileProxyChoice({
      id: 'profile-1',
      proxyMode: 'provider',
      proxyPlugin: null,
      proxyEndpoint: null,
    } as never),
  ).toBeNull()
})

it('does not show the submenu for an unsupported browser connection', async () => {
  await act(async () =>
    root.render(
      <ProxyChoiceList
        label="代理"
        options={[]}
        allowPool={false}
        value={null}
        onChange={vi.fn()}
      />,
    ),
  )
  expect(container.querySelector('button')).toBeNull()
  expect(proxyPoolApi.list).not.toHaveBeenCalled()
})

it('keeps native and plugin selections together in multiple mode', async () => {
  function MultiplePicker() {
    const [selected, setSelected] = useState<string[]>([])
    return (
      <>
        <ProxyChoiceList
          label="代理"
          options={[{ value: 'native', label: '香港办公' }]}
          allowPool
          multiple
          value={selected}
          onChange={(id, checked) =>
            setSelected((values) =>
              checked ? [...values, id] : values.filter((value) => value !== id),
            )
          }
        />
        <output>{selected.length}</output>
      </>
    )
  }
  await act(async () => root.render(<MultiplePicker />))
  await click('[role="option"]', '香港办公')
  await click('button', '代理池')
  await click('[role="option"]', '巴黎住宅')
  expect(container.querySelector('output')?.textContent).toBe('2')
  await click('button[aria-label="返回代理列表"]', '代理池')
  expect(
    container.querySelector('[role="option"][aria-selected="true"]')?.textContent,
  ).toBe('香港办公')
})

it('drills down through 代理池 -> Decodo -> Subscribe -> proxylist and steps back cleanly', async () => {
  const subscriptionId = '9784c74b-fcbc-46d9-b65d-f74dbdbb0dfc'
  const onChange = vi.fn()
  vi.mocked(proxyPoolApi.list).mockResolvedValue({
    items: [
      {
        ...endpoint,
        id: '110',
        name: 'isp.decodo.com:10099',
        host: 'isp.decodo.com',
        port: 10099,
        geo: {
          status: 'ok',
          countryCode: 'US',
          country: 'United States',
          region: 'California',
          city: 'Palo Alto',
          postalCode: '94301',
          timezone: 'America/Los_Angeles',
          isp: 'Comcast Cable',
          error: null,
        },
        origin: {
          accountId: '23d4283e-3867-445e-b54e-ba78240ab051',
          subscriptionId,
        },
      },
    ],
    total: 1,
    limit: 100,
    offset: 0,
  })
  vi.mocked(proxySiteApi.subscriptions).mockResolvedValue([
    {
      id: subscriptionId,
      accountId: '23d4283e-3867-445e-b54e-ba78240ab051',
      providerId: 'decodo',
      name: 'Decodo ISP / Office',
      productType: 'isp',
      source: 'manual',
      scheme: 'socks5',
      expiresAt: '2026-12-22T00:00:00.000Z',
      createdAt: '',
      updatedAt: '',
      enabled: true,
      expired: false,
      memberCount: 1,
    },
  ])
  await act(async () =>
    usePluginCatalog.setState({
      plugins: [
        {
          ...plugin,
          methods: [...plugin.methods, 'proxy.providerSubscriptions.list'],
        },
      ],
    }),
  )
  await act(async () =>
    root.render(
      <ProxyChoiceList
        label="代理"
        options={[]}
        allowPool
        value={null}
        onChange={onChange}
      />,
    ),
  )
  await click('button', '代理池')
  await vi.waitFor(() => expect(container.textContent).toContain('Decodo'))
  expect(container.textContent).not.toContain('isp.decodo.com')
  const poolSearch = container.querySelector<HTMLInputElement>('[aria-label="搜索代理池"]')!
  const decodoBtn = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Decodo'),
  )!
  expect(
    poolSearch.compareDocumentPosition(decodoBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()

  await click('button', 'Decodo')
  await vi.waitFor(() => expect(container.textContent).toContain('Decodo ISP / Office'))
  expect(container.textContent).not.toContain('isp.decodo.com')

  await click('button', 'Decodo ISP / Office')
  await vi.waitFor(() => expect(container.textContent).toContain('isp.decodo.com'))
  expect(container.textContent).toContain('US / Palo Alto / Comcast Cable')
  await click('[role="option"]', 'isp.decodo.com')
  expect(onChange).toHaveBeenCalledWith(poolProxyChoice(110))

  await click('button[aria-label="返回 Decodo"]', 'Decodo / Decodo ISP / Office')
  expect(container.textContent).toContain('Decodo ISP / Office')
  await click('button[aria-label="返回代理池"]', '代理池 / Decodo')
  expect(container.textContent).toContain('Decodo')
})

it('renders PoolProxyCell in unified Row 2 host:port format and refreshes when deleted', async () => {
  vi.mocked(proxyPoolApi.list).mockResolvedValue({
    items: [
      {
        ...endpoint,
        id: '1000',
        name: '127.0.0.1:7904',
        host: '127.0.0.1',
        port: 7904,
        geo: {
          status: 'ok',
          countryCode: 'GB',
          country: 'United Kingdom',
          region: 'England',
          city: 'London',
          postalCode: null,
          timezone: 'Europe/London',
          isp: 'BT',
          error: null,
        },
      },
    ],
    total: 1,
    limit: 200,
    offset: 0,
  })

  await act(async () => root.render(<PoolProxyCell choice={poolProxyChoice(1000)} />))
  await vi.waitFor(() => {
    expect(container.querySelector('[data-proxy-address]')?.textContent).toBe(
      '127.0.0.1:7904',
    )
  })
  expect(container.textContent).not.toContain('#1000')

  vi.mocked(proxyPoolApi.list).mockResolvedValue({
    items: [],
    total: 0,
    limit: 200,
    offset: 0,
  })
  await act(async () => invalidateProxyPoolCache())
  await vi.waitFor(() => {
    expect(container.textContent).toContain('代理缺失')
  })
})

it('explicitly labels proxies used by other profiles or the current profile', async () => {
  const mkProfile = (id: string, name: string, proxyId: string): ProfileMeta => ({
    id,
    name,
    notes: '',
    proxy_id: proxyId,
    folder: '',
    created_at: '',
    last_launched_at: null,
    pinned: false,
    color: null,
    total_runtime_ms: 0,
    extensions: [],
    mobile: false,
  })
  useProfile.setState({
    profiles: [
      mkProfile('p-current', '当前店', poolDefaultChoice),
      mkProfile('p-uk', '英国一号店', poolProxyChoice(109)),
      mkProfile('p-fr-1', '法国一店', poolProxyChoice(110)),
      mkProfile('p-fr-2', '法国二店', poolProxyChoice(110)),
    ],
  })
  await act(async () =>
    root.render(
      <ProxyChoiceList
        label="代理"
        options={[]}
        allowPool
        currentProfileId="p-current"
        value={poolDefaultChoice}
        onChange={vi.fn()}
      />,
    ),
  )
  await click('button', '代理池')
  await vi.waitFor(() => {
    expect(container.textContent).toContain('占用 1 个配置')
    expect(container.textContent).toContain('占用 2 个配置')
    expect(container.textContent).toContain('当前')
  })
})

it('computes non-scrolling plugin column widths and renders standard icons for account-pool and virtual-cards', async () => {
  expect(pluginsColumnWidth(0)).toBe(44)
  expect(pluginsColumnWidth(1)).toBe(44)
  expect(pluginsColumnWidth(3)).toBe(90)
  expect(pluginsColumnWidth(4)).toBe(117)

  await act(async () =>
    root.render(
      <div>
        <PluginNavigationIcon plugin={{ id: 'studio.account-pool' }} className="size-3.5" />
        <PluginNavigationIcon plugin={{ id: 'studio.virtual-cards' }} className="size-3.5" />
      </div>,
    ),
  )
  expect(container.querySelector('[data-icon="plugin-account-pool"]')).not.toBeNull()
  expect(container.querySelector('[data-icon="plugin-virtual-cards"]')).not.toBeNull()
})
