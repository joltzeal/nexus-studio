import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useProfileUi } from '../../../entities/profile'
import { useToastStore } from '../../../shared/model/toast'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import {
  listAllProxies,
  proxyPoolApi,
} from '../../../raccoon/plugins/proxy-pool/api'
import { PROXY_POOL_PAGE_METHODS } from '../../../raccoon/plugins/proxy-pool/page-contract'
import { PROXY_PLUGIN_ID, type ProxyRow } from '../../../raccoon/plugins/proxy-pool/model'
import { ProxyPoolPage } from './index'

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../raccoon/runtime')>(),
  isNativeRaccoon: () => true,
}))
vi.mock('../../../raccoon/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../raccoon/api')>(),
  nativeApi: { call: async () => [] },
}))
vi.mock('../../../raccoon/workspace-nav', () => ({
  selectNativeWorkspace: vi.fn(async () => true),
}))
vi.mock('../../../raccoon/plugins/catalog', () => ({
  usePluginCatalog: (select: (state: { plugins: unknown[] }) => unknown) => select({
    plugins: [{ id: PROXY_PLUGIN_ID, state: 'running', enabled: true, methods: [...PROXY_POOL_PAGE_METHODS, 'proxy.get', 'proxy.facets'] }],
  }),
}))
vi.mock('../../../raccoon/plugins/proxy-pool/api', () => ({
  proxyPoolApi: { list: vi.fn(), groups: vi.fn(), config: vi.fn(), get: vi.fn(), check: vi.fn(), facets: vi.fn(), remove: vi.fn(), usage: vi.fn() },
  listAllProxies: vi.fn(),
}))

const endpoint: ProxyRow = {
  id: '1', name: '代理一', host: 'pool.example.test', port: 8080, schemes: ['http'],
  username: 'fixture', enabled: true, udp: false, hasPassword: true, password: 'fixture-pass', groupId: null,
  checkStatus: 'unknown', checkedScheme: null, checkedAt: null, exitIp: null,
  previousExitIp: null, previousExitIpCheckedAt: null, exitIpChanged: false,
  geo: null, reputation: null, latencyMs: null, checkError: null,
}
let rows: ProxyRow[]
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800)
  rows = [endpoint, { ...endpoint, id: '2', name: '代理二' }, { ...endpoint, id: '3', name: '暂停代理', enabled: false }]
  vi.mocked(proxyPoolApi.list).mockImplementation(async (query) => ({ items: rows.slice(), total: rows.length, limit: query.limit, offset: query.offset }))
  vi.mocked(listAllProxies).mockImplementation(async () => rows.slice())
  vi.mocked(proxyPoolApi.groups).mockResolvedValue([])
  vi.mocked(proxyPoolApi.facets).mockResolvedValue({
    countries: [{ value: 'DE', label: 'Germany', count: 2 }],
    cities: [{ value: 'Berlin', label: 'Berlin', count: 2 }],
    postalCodes: [{ value: '10115', label: '10115', count: 1 }],
    isps: [],
    asns: [],
    networkTypes: [],
  })
  vi.mocked(proxyPoolApi.config).mockResolvedValue({
    defaultEndpointId: '1',
    risk: {
      enabled: true,
      source: 'proxycheck.io',
      cacheSeconds: 3600,
      hasApiKey: false,
    },
  })
  vi.mocked(proxyPoolApi.get).mockImplementation(async (id) => rows.find((row) => row.id === String(id))!)
  vi.mocked(proxyPoolApi.usage).mockResolvedValue([])
  useToastStore.setState({ items: [] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function clickButton(label: string) {
  const button = [...document.body.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

it('opens the shared adjacent Peek and refreshes its saved exit data after checking selected rows', async () => {
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const row = container.querySelector<HTMLElement>('[data-row-id="1"]')!
  expect(row.style.height).toBe('36px')
  await act(async () => row.click())
  const peek = container.querySelector('[data-peek]')
  expect(peek?.previousElementSibling?.contains(row)).toBe(true)
  expect(container.querySelector('[data-row-id="1"]')?.getAttribute('aria-current')).toBe('true')
  expect(proxyPoolApi.get).toHaveBeenCalledWith(1)

  const checkedAt = '2026-11-23T08:00:00Z'
  vi.mocked(proxyPoolApi.check).mockImplementation(async (id) => {
    if (id === '1') {
      rows = rows.map((entry) => entry.id === id ? {
        ...entry, checkStatus: 'ok', checkedAt, checkedScheme: 'http', latencyMs: 35,
        exitIp: '203.0.113.9', exitIpCheckedAt: checkedAt,
        ipHistory: [{ ip: '203.0.113.9', countryCode: 'DE', city: 'Berlin', postalCode: '10115', firstSeen: checkedAt, lastSeen: checkedAt }],
      } : entry)
    }
    return { ok: id === '1', saved: true, row: null }
  })
  await act(async () => container.querySelector<HTMLInputElement>('[aria-label="全选"]')!.click())
  await clickButton('检测选中')
  expect(proxyPoolApi.check).toHaveBeenCalledTimes(2)
  expect(proxyPoolApi.check).toHaveBeenCalledWith('1', null)
  expect(proxyPoolApi.check).toHaveBeenCalledWith('2', null)
  expect(container.querySelector('[data-peek] [data-test-result]')?.textContent).toContain('35 ms')
  expect(container.querySelector('[data-peek] [data-history-item]')?.textContent).toContain('203.0.113.9')
})

it('checks only the selected endpoint or the currently opened endpoint', async () => {
  vi.mocked(proxyPoolApi.check).mockResolvedValue({ ok: true, saved: true, row: null })
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const row = container.querySelector<HTMLElement>('[data-row-id="2"]')!
  await act(async () => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
  await clickButton('检测选中')
  expect(vi.mocked(proxyPoolApi.check).mock.calls).toEqual([['2', null]])
  await act(async () => container.querySelector<HTMLElement>('[data-row-id="1"]')!.click())
  await clickButton('检测出口')
  expect(vi.mocked(proxyPoolApi.check).mock.calls).toEqual([['2', null], ['1', null]])
})

it('keeps check progress out of the page above the table', async () => {
  const resolvers: (() => void)[] = []
  vi.mocked(proxyPoolApi.check).mockImplementation(() => new Promise((resolve) => {
    resolvers.push(() => resolve({ ok: true, saved: true, row: null }))
  }))
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))

  await act(async () => container.querySelector<HTMLInputElement>('[aria-label="全选"]')!.click())
  await clickButton('检测选中')
  expect(container.textContent).not.toContain('已检测')
  expect(container.textContent).not.toContain('同时检测')

  await act(async () => resolvers.splice(0).forEach((resolve) => resolve()))
})

it('exposes batch add in the toolbar, omits top batch check, and stops queued batch checks on demand', async () => {
  rows = Array.from({ length: 12 }, (_, index) => ({
    ...endpoint,
    id: String(index + 1),
    name: `代理 ${index + 1}`,
  }))
  const resolvers: (() => void)[] = []
  vi.mocked(proxyPoolApi.check).mockImplementation(() => new Promise((resolve) => {
    resolvers.push(() => resolve({ ok: true, saved: true, row: null }))
  }))

  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))

  const toolbarLabels = [...container.querySelectorAll('button')].map((item) => item.textContent?.trim())
  expect(toolbarLabels).toContain('批量添加')
  expect(toolbarLabels).not.toContain('批量检测')

  await clickButton('批量添加')
  expect(document.body.textContent).toContain('批量添加代理')
  await clickButton('关闭')

  await act(async () => container.querySelector<HTMLInputElement>('[aria-label="全选"]')!.click())
  await clickButton('检测选中')
  expect(proxyPoolApi.check).toHaveBeenCalledTimes(10)

  await clickButton('停止检测')
  expect(document.body.textContent).toContain('正在停止…')

  await act(async () => resolvers.splice(0).forEach((resolve) => resolve()))
  expect(proxyPoolApi.check).toHaveBeenCalledTimes(10)
  expect(useToastStore.getState().items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'info',
        title: '已停止批量检测 / 已检测 10/12 条，10 条通过',
      }),
    ]),
  )
})

it('renders the full inventory without pagination controls', async () => {
  rows = Array.from({ length: 620 }, (_, index) => ({
    ...endpoint,
    id: String(index + 1),
    name: `代理 ${index + 1}`,
  }))
  vi.mocked(listAllProxies).mockResolvedValue(rows)

  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))

  expect(container.textContent).toContain('620')
  expect(container.querySelector('[aria-label="全选"]')).not.toBeNull()
  const labels = [...container.querySelectorAll('button')].map((button) => button.textContent?.trim())
  expect(labels).not.toContain('上一页')
  expect(labels).not.toContain('下一页')
  expect(container.textContent).not.toContain('每页')
})

it('shows the shared bottom action bar for a multi-selection', async () => {
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const checkbox = container.querySelector<HTMLInputElement>(
    '[data-row-id="1"] input[type="checkbox"]',
  )
  await act(async () => checkbox?.click())

  const bar = container.querySelector<HTMLElement>('[data-bulk-bar]')
  expect(bar?.getAttribute('data-state')).toBe('open')
  expect(bar?.textContent).toMatch(/1 selected|已选择 1 个/)
  expect(bar?.textContent).toContain('检测选中')
  await act(async () => {
    bar?.querySelector<HTMLElement>('button[aria-label="取消选择"]')?.click()
  })
  expect(container.querySelector('[data-bulk-bar]')?.getAttribute('data-state')).toBe('closed')
})

it('shows every inventory column by default and toggles sorting from a header', async () => {
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const header = container.querySelector('[data-list-header]')
  for (const title of ['用户名', '分组', '状态', '出口评分', '密码']) {
    expect(header?.textContent).toContain(title)
  }
  expect(container.textContent).toContain('fixture-pass')
  const scoreHeader = container.querySelector<HTMLElement>('[data-col="score"]')
  expect(scoreHeader?.getAttribute('aria-sort')).toBeNull()
  await act(async () => scoreHeader?.querySelector<HTMLElement>('[data-col-title]')?.click())
  expect(scoreHeader?.getAttribute('aria-sort')).toBe('ascending')
  await act(async () => scoreHeader?.querySelector<HTMLElement>('[data-col-title]')?.click())
  expect(scoreHeader?.getAttribute('aria-sort')).toBe('descending')
})

it('opens the advanced filters with visitable sections', async () => {
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  await clickButton('高级筛选')
  for (const text of ['位置', '网络', '出口评分', '网络属性', '邮编']) {
    expect(document.body.textContent).toContain(text)
  }
})

it('shows the exit score and security flags as badges, including postal code', async () => {
  const checkedAt = '2026-11-23T08:00:00Z'
  rows = [{
    ...endpoint,
    checkStatus: 'ok',
    checkedAt,
    checkedScheme: 'http',
    latencyMs: 42,
    exitIp: '203.0.113.9',
    exitIpCheckedAt: checkedAt,
    geo: {
      status: 'ok',
      country: 'Germany',
      countryCode: 'DE',
      region: 'Berlin',
      city: 'Berlin',
      postalCode: '10115',
      timezone: 'Europe/Berlin',
      isp: 'Berlin Fiber',
      error: null,
    },
    reputation: {
      status: 'ok',
      source: 'proxycheck.io',
      confidence: 92,
      tor: false,
      compromised: false,
      scraper: false,
      residential: null,
      broadcast: null,
      checkedAt,
      cached: false,
      risk: 4,
      proxy: true,
      vpn: false,
      hosting: false,
      networkType: 'Residential',
      provider: 'Berlin Fiber',
      asn: 'AS64500',
      error: null,
    },
  }]
  vi.mocked(proxyPoolApi.list).mockImplementation(async (query) => ({ items: rows.slice(), total: rows.length, limit: query.limit, offset: query.offset }))
  vi.mocked(proxyPoolApi.get).mockImplementation(async (id) => rows.find((row) => row.id === String(id))!)
  vi.mocked(proxyPoolApi.usage).mockResolvedValue([])
  useToastStore.setState({ items: [] })
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  await act(async () => container.querySelector<HTMLElement>('[data-row-id="1"]')?.click())
  const peek = container.querySelector('[data-peek]')
  expect(peek?.textContent).toContain('低风险')
  expect(peek?.textContent).toContain('代理 / 已识别')
  expect(peek?.textContent).toContain('Tor / 未检出')
  expect(peek?.textContent).toContain('10115')
  expect(peek?.textContent).toContain('Europe/Berlin')
  expect(peek?.textContent).toContain('风险分 4 / 100')
})

it('shows ippure-specific traits without pretending proxy flags are known', async () => {
  const checkedAt = '2026-11-23T08:00:00Z'
  rows = [{
    ...endpoint,
    checkStatus: 'ok',
    checkedAt,
    checkedScheme: 'http',
    latencyMs: 42,
    exitIp: '203.0.113.9',
    exitIpCheckedAt: checkedAt,
    geo: {
      status: 'ok',
      country: 'United States',
      countryCode: 'US',
      region: 'Illinois',
      city: 'West Chicago',
      postalCode: '60185',
      timezone: 'America/Chicago',
      isp: 'Example Hosting',
      error: null,
    },
    reputation: {
      status: 'ok',
      source: 'ippure',
      confidence: null,
      tor: null,
      compromised: null,
      scraper: null,
      residential: false,
      broadcast: false,
      checkedAt,
      cached: false,
      risk: 75,
      proxy: null,
      vpn: null,
      hosting: null,
      networkType: null,
      provider: 'Example Hosting',
      asn: 'AS64500',
      error: null,
    },
  }]
  vi.mocked(proxyPoolApi.list).mockImplementation(async (query) => ({
    items: rows.slice(),
    total: rows.length,
    limit: query.limit,
    offset: query.offset,
  }))
  vi.mocked(proxyPoolApi.get).mockImplementation(async (id) =>
    rows.find((row) => row.id === String(id))!)
  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  await act(async () => container.querySelector<HTMLElement>('[data-row-id="1"]')?.click())
  const peek = container.querySelector('[data-peek]')
  expect(peek?.textContent).toContain('数据源 / ippure')
  expect(peek?.textContent).toContain('住宅网络 / 未检出')
  expect(peek?.textContent).toContain('广播网络 / 未检出')
  expect(peek?.textContent).toContain('ippure 不提供代理 / VPN / Tor 识别')
  expect(peek?.textContent).toContain('60185')
  expect(peek?.textContent).toContain('America/Chicago')
})

it('removes provider-sourced rows through the local batch delete flow', async () => {
  rows = [{
    ...endpoint,
    origin: {
      accountId: '00000000-0000-4000-8000-000000000001',
      subscriptionId: '00000000-0000-4000-8000-000000000002',
    },
  }]
  vi.mocked(proxyPoolApi.list).mockImplementation(async (query) => ({
    items: rows.slice(),
    total: rows.length,
    limit: query.limit,
    offset: query.offset,
  }))
  vi.mocked(proxyPoolApi.remove).mockResolvedValue(1)

  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const checkbox = container.querySelector<HTMLInputElement>(
    '[data-row-id="1"] input[type="checkbox"]',
  )
  await act(async () => checkbox?.click())
  await clickButton('删除')
  await clickButton('删除代理')

  expect(proxyPoolApi.remove).toHaveBeenCalledWith(['1'])
})

it('shows bound Profiles from usage in Peek and navigates across Workspaces on click', async () => {
  vi.mocked(proxyPoolApi.usage).mockResolvedValue([
    {
      id: 'profile-alpha',
      name: 'Alpha Shop',
      connectionId: 'conn-bitbrowser',
      endpoint: 1,
      followsDefault: false,
    },
  ])
  const showInList = vi.spyOn(useProfileUi.getState(), 'showInList').mockResolvedValue(true)

  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  await act(async () => container.querySelector<HTMLElement>('[data-row-id="1"]')?.click())

  expect(proxyPoolApi.usage).toHaveBeenCalledWith([1])
  const peek = container.querySelector('[data-peek]')
  expect(peek?.textContent).toContain('关联 Profile')
  expect(peek?.textContent).toContain('Alpha Shop')

  await clickButton('Alpha Shop')
  expect(selectNativeWorkspace).toHaveBeenCalledWith('conn-bitbrowser', { section: 'profiles' })
  expect(showInList).toHaveBeenCalledWith('profile-alpha')
})

it('surfaces structured PROXY_IN_USE refusal via toast.fail without removing the row', async () => {
  vi.mocked(proxyPoolApi.remove).mockRejectedValue(
    Object.assign(new Error('已被 Alpha Shop 使用'), {
      code: 'PROXY_IN_USE',
      retryable: false,
    }),
  )

  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const checkbox = container.querySelector<HTMLInputElement>(
    '[data-row-id="1"] input[type="checkbox"]',
  )
  await act(async () => checkbox?.click())
  await clickButton('删除')
  await clickButton('删除代理')

  expect(proxyPoolApi.remove).toHaveBeenCalledWith(['1'])
  expect(container.querySelector('[data-row-id="1"]')).not.toBeNull()
  expect(useToastStore.getState().items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'err',
        title: '代理正在被 Profile 使用，无法删除',
        detail: '已被 Alpha Shop 使用',
      }),
    ]),
  )
})

it('prompts secondary confirmation and automatically releases bound Profiles before deleting a proxy', async () => {
  const { nativeApi } = await import('../../../raccoon/api')
  const callSpy = vi.spyOn(nativeApi, 'call').mockImplementation(async (command) => {
    if (command === 'browser_window_list') {
      return [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Alpha Shop',
          protected: false,
          temporary: false,
          providerId: 'shardbrowser',
          connectionId: 'conn-1',
          providerProfileId: 'prov-1',
          origin: 'created',
          state: 'stopped',
          version: '1',
          groupId: null,
          proxyMode: 'plugin',
          proxyId: null,
          proxy: null,
          proxyPlugin: PROXY_PLUGIN_ID,
          proxyEndpoint: 2,
          kernelVersion: null,
          createdAt: 1700000000,
          lastOpenedAt: null,
          sortOrder: 0,
          settings: {
            platform: 'Vinted',
            startUrl: '',
            note: '',
            geoip: true,
            timezone: '',
            locale: '',
            viewport: 'default',
            fingerprintSeed: null,
            aliasEngine: null,
            operatingSystem: 'host',
            cpuCores: null,
            extraLaunchArgs: '',
          },
        },
      ]
    }
    return {}
  })
  vi.mocked(proxyPoolApi.remove).mockResolvedValue(1)

  await act(async () => root.render(<ProxyPoolPage onManage={vi.fn()} />))
  const checkbox = container.querySelector<HTMLInputElement>(
    '[data-row-id="2"] input[type="checkbox"]',
  )
  await act(async () => checkbox?.click())
  await clickButton('删除')

  expect(document.body.textContent).toContain('Alpha Shop')
  expect(document.body.textContent).toContain('自动释放')
  await clickButton('释放绑定并删除')

  expect(callSpy).toHaveBeenCalledWith(
    'browser_window_update',
    expect.objectContaining({
      input: expect.objectContaining({
        id: '11111111-1111-4111-8111-111111111111',
        proxyMode: 'direct',
        proxyPlugin: null,
        proxyEndpoint: null,
      }),
    }),
  )
  expect(proxyPoolApi.remove).toHaveBeenCalledWith(['2'])
})
