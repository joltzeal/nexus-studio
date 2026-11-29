import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatRelativeUpdate } from '../../../raccoon/plugins/vinted-monitor/model'
import { VINTED_METHODS } from '../../../raccoon/plugins/vinted-monitor/page-contract'
import { vintedMonitorApi } from '../../../raccoon/plugins/vinted-monitor/api'
import { VintedMonitorPage } from './index'

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/runtime')>()),
  isNativeRaccoon: () => true,
}))

vi.mock('../../../raccoon/plugins/catalog', () => ({
  usePluginCatalog: (select: (state: { plugins: unknown[] }) => unknown) =>
    select({
      plugins: [
        {
          id: 'studio.vinted-monitor',
          version: '1.0.0',
          capabilities: ['monitor.collector'],
          granted: ['monitor.collector'],
          methods: [...VINTED_METHODS.base, ...VINTED_METHODS.images],
          enabled: true,
          state: 'running',
        },
      ],
    }),
}))

vi.mock('../ai-image', () => ({
  AiImagePage: () => null,
  SourceImageHistoryDialog: () => null,
}))

vi.mock('../../../raccoon/plugins/vinted-monitor/image-transfer', () => ({
  loadVintedImage: vi.fn(
    async () => new Blob(['fixture-image'], { type: 'image/jpeg' }),
  ),
}))

vi.mock('../../../raccoon/plugins/vinted-monitor/api', () => ({
  vintedMonitorApi: {
    monitors: vi.fn(),
    proxies: vi.fn(),
    items: vi.fn(),
    getItem: vi.fn(),
    runMonitor: vi.fn(),
    removeMonitor: vi.fn(),
    removeItem: vi.fn(),
    starItem: vi.fn(),
    reviewItem: vi.fn(),
  },
}))

const now = Date.now()
const item = {
  id: 'item-1',
  externalId: '123',
  domain: 'vinted.fr',
  monitorId: 'monitor-1',
  monitorIds: ['monitor-1'],
  title: 'Fixture 商品标题',
  price: '12.00',
  currency: 'EUR',
  brand: 'Fixture',
  size: 'M',
  condition: '良好',
  url: 'https://www.vinted.fr/items/123',
  imageUrl: 'https://images.vinted.net/123.jpg',
  seller: 'seller',
  userId: 'user-1',
  sellerProfile: null,
  favouriteCount: 7,
  viewCount: 20,
  starred: false,
  availabilityStatus: 'available' as const,
  missingSince: null,
  missingMonitorId: null,
  statusCheckedAt: null,
  statusNote: null,
  collectedAt: new Date(now - 86_400_000).toISOString(),
  listedAt: null,
  firstSeenAt: new Date(now - 86_400_000).toISOString(),
  lastSeenAt: new Date(now - 5 * 60_000).toISOString(),
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800)
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:preview'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  })
  vi.mocked(vintedMonitorApi.monitors).mockResolvedValue({
    items: [
      {
        id: 'monitor-1',
        name: 'Fixture 监控',
        searchUrl: 'https://www.vinted.fr/catalog?search_text=fixture',
        kind: 'catalog',
        host: 'www.vinted.fr',
        userId: null,
        proxyId: null,
        intervalMinutes: 10,
        maxPages: 3,
        perPage: 20,
        enabled: true,
        createdAt: new Date(now - 86_400_000).toISOString(),
        updatedAt: new Date(now - 86_400_000).toISOString(),
        lastRunAt: null,
        lastStatus: null,
      },
    ],
    total: 1,
    itemCounts: { 'monitor-1': 1 },
    storageDurable: true,
  })
  vi.mocked(vintedMonitorApi.proxies).mockResolvedValue({
    items: [],
    defaultProxyId: null,
    storageDurable: true,
  })
  vi.mocked(vintedMonitorApi.items).mockResolvedValue({
    items: [item],
    page: 0,
    pageSize: 100,
    total: 1,
    totalPages: 1,
  })
  vi.mocked(vintedMonitorApi.getItem).mockResolvedValue({
    item: {
      ...item,
      sellerProfile: null,
      images: [item.imageUrl],
      detail: { description: '经典法式风衣' },
    },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220)
  })
  await act(async () => {})
}

async function click(label: string) {
  const button = [...document.body.querySelectorAll('button')].find(
    (entry) => entry.textContent?.trim() === label,
  )
  expect(button).toBeDefined()
  await act(async () => button!.click())
  await act(async () => {})
}

async function clickElement(element: HTMLElement) {
  await act(async () => element.click())
  await act(async () => {})
}

it('formats the update time relative to now', () => {
  expect(formatRelativeUpdate(item.lastSeenAt, now)).toBe('5 分钟前更新')
})

it('renders DataList without pagination controls or status column, and opens BulkBarFrame and PeekPanel', async () => {
  await act(async () => root.render(<VintedMonitorPage onManage={vi.fn()} />))
  await settle()

  expect(container.textContent).toContain('图片')
  expect(container.textContent).toContain('Fixture 商品标题')
  expect(container.textContent).toContain('5 分钟前更新')
  const head = container.querySelector('[data-list-header]')?.textContent ?? ''
  expect(head).toContain('采集时间')
  expect(head).not.toContain('状态')
  expect(document.querySelector('[aria-label="每页商品数"]')).toBeNull()
  const buttonLabels = [...container.querySelectorAll('button')].map((b) =>
    b.textContent?.trim(),
  )
  expect(buttonLabels).not.toContain('上一页')
  expect(buttonLabels).not.toContain('下一页')

  const checkbox = container.querySelector<HTMLInputElement>(
    '[data-row-id="item-1"] input[type="checkbox"]',
  )
  await act(async () => checkbox?.click())
  const bar = container.querySelector<HTMLElement>('[data-bulk-bar]')
  expect(bar?.getAttribute('data-state')).toBe('open')
  expect(bar?.textContent).toContain('删除归档')

  const row = container.querySelector<HTMLElement>('[data-row-id="item-1"]')!
  await clickElement(row)
  const peek = container.querySelector('[data-peek]')
  expect(peek?.previousElementSibling?.contains(row)).toBe(true)
  expect(peek?.textContent).toContain('经典法式风衣')

  await click('监控配置 / 1')
  expect(document.body.textContent).toContain('1 个采集任务')
  expect(document.body.textContent).toContain('Fixture 监控')
})

it('keeps favourite-count filtering visible without control labels or a more-filters menu', async () => {
  await act(async () => root.render(<VintedMonitorPage onManage={vi.fn()} />))
  await settle()

  const filters = container.querySelector<HTMLElement>(
    '[role="group"][aria-label="商品归档筛选"]',
  )
  expect(filters).not.toBeNull()
  expect(filters?.querySelectorAll('[id$="-label"]')).toHaveLength(0)
  expect(filters?.querySelector('[aria-label="收藏数筛选"]')).not.toBeNull()
  expect(filters?.querySelector('input[aria-label="来源商品 ID"]')).toBeNull()
  expect(filters?.textContent).not.toContain('更多筛选')
})

it('sorts the favourite column from its header', async () => {
  await act(async () => root.render(<VintedMonitorPage onManage={vi.fn()} />))
  await settle()

  const header = container.querySelector<HTMLElement>('[data-sort="favourite"]')
  const trigger = header?.querySelector<HTMLElement>('button')
  expect(header?.getAttribute('aria-sort')).toBe('none')
  expect(trigger).not.toBeNull()

  await clickElement(trigger!)
  expect(header?.getAttribute('aria-sort')).toBe('descending')
  await settle()
  expect(vintedMonitorApi.items).toHaveBeenLastCalledWith(
    expect.objectContaining({ order: 'favourite_desc' }),
  )

  await clickElement(trigger!)
  expect(header?.getAttribute('aria-sort')).toBe('ascending')
  await settle()
  expect(vintedMonitorApi.items).toHaveBeenLastCalledWith(
    expect.objectContaining({ order: 'favourite_asc' }),
  )
})

it('opens a larger preview when the cover image is clicked', async () => {
  await act(async () => root.render(<VintedMonitorPage onManage={vi.fn()} />))
  await settle()

  const thumbnail = container.querySelector<HTMLButtonElement>(
    '[data-image-thumbnail]',
  )
  expect(thumbnail?.getAttribute('aria-disabled')).toBeNull()
  await clickElement(thumbnail!)

  const preview = document.querySelector<HTMLElement>('[data-image-preview]')
  expect(preview).not.toBeNull()
  expect(preview?.querySelector('img')?.getAttribute('src')).toBe('blob:preview')
})
