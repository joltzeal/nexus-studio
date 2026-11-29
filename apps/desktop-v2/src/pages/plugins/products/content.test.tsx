import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  PRODUCTS_PLUGIN_ID,
  type Product,
  type ProductSummary,
} from '@nexus/plugin-contracts/products'
import { productApi, listAllProductPublications } from '../../../raccoon/plugins/products/api'
import { ProductFilters } from './ProductFilters'
import { ProductsPage } from './index'

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/runtime')>()),
  isNativeRaccoon: () => true,
}))

vi.mock('../../../raccoon/plugins/catalog', () => ({
  usePluginCatalog: (select: (state: { plugins: unknown[] }) => unknown) =>
    select({
      plugins: [
        {
          id: PRODUCTS_PLUGIN_ID,
          state: 'running',
          enabled: true,
          storageDurable: true,
          capabilities: ['product.catalog'],
          granted: ['product.catalog'],
          methods: [
            'products.list',
            'products.get',
            'products.save',
            'products.images.read',
            'products.images.discard',
            'products.upload.begin',
            'products.upload.chunk',
            'products.upload.finish',
            'products.upload.abort',
            'products.import',
            'products.remove',
            'products.publications.list',
          ],
        },
      ],
    }),
}))

vi.mock('../../../raccoon/plugins/products/api', () => ({
  productApi: {
    list: vi.fn(),
    get: vi.fn(),
    remove: vi.fn(),
    listPublications: vi.fn(),
  },
  listAllProductPublications: vi.fn(),
  openPublication: vi.fn(),
  supportsProductPage: () => true,
  supportsProduct: () => false,
}))

const sampleSummary: ProductSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  sequence: 1,
  name: '羊毛针织开衫',
  title: 'Vintage Wool Cardigan',
  sku: 'CARD-01',
  price: 49,
  currency: 'EUR',
  category: '女装',
  status: 'ready',
  source: { kind: 'manual' },
  cover: null,
  imageCount: 0,
  publicationCount: 1,
  latestPublication: {
    id: '33333333-3333-4333-8333-333333333333',
    operationId: '44444444-4444-4444-8444-444444444444',
    productRevision: 1,
    platform: 'vinted',
    listingId: '998877',
    listingUrl: 'https://www.vinted.fr/items/998877',
    windowId: '22222222-2222-4222-8222-222222222222',
    windowName: 'Paris Shop',
    publishedAt: '2026-11-20T09:00:00Z',
    recordedAt: '2026-11-20T09:00:02Z',
  },
  revision: 1,
  createdAt: '2026-11-20T08:00:00Z',
  updatedAt: '2026-11-20T09:00:00Z',
}

const sampleProduct: Product = {
  ...sampleSummary,
  description: '经典复古剪裁，保存完好。',
  brand: 'A.P.C.',
  size: 'M',
  condition: '9成新',
  tags: ['复古', '羊毛'],
  note: '',
  platformFacts: { vinted: [] },
  source: { kind: 'manual' },
  images: [],
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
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
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.mocked(productApi.list).mockResolvedValue({
    items: [
      sampleSummary,
      {
        ...sampleSummary,
        id: '33333333-3333-4333-8333-333333333333',
        name: '牛仔夹克',
      },
    ],
    total: 2,
    page: 1,
    pageSize: 50,
    storageDurable: true,
  })
  vi.mocked(productApi.get).mockResolvedValue(sampleProduct)
  vi.mocked(listAllProductPublications).mockResolvedValue({
    productId: sampleSummary.id,
    productRevision: 1,
    total: 1,
    items: [sampleSummary.latestPublication!],
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps typed search and enumerated controls in one full-width filter row', () => {
  const markup = renderToStaticMarkup(
    <ProductFilters query={{ page: 1, pageSize: 50, query: '' }} onChange={vi.fn()} />,
  )
  expect(markup).toContain('aria-label="商品筛选条件"')
  expect(markup).toContain('flex-nowrap')
  expect(markup).toContain('overflow-x-auto')
  expect(markup).not.toContain('flex-wrap')
})

it('renders all products without pagination and wires multi-select bulk bar and adjacent PeekPanel', async () => {
  await act(async () => {
    root.render(<ProductsPage onManage={vi.fn()} />)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  await act(async () => {})

  expect(container.textContent).toContain('羊毛针织开衫')
  expect(container.textContent).toContain('牛仔夹克')
  const labels = [...container.querySelectorAll('button')].map((button) =>
    button.textContent?.trim(),
  )
  expect(labels).not.toContain('上一页')
  expect(labels).not.toContain('下一页')
  expect(container.textContent).not.toContain('每页')

  // Multi-select opens floating bottom BulkBarFrame
  const checkbox = container.querySelector<HTMLInputElement>(
    `[data-row-id="${sampleSummary.id}"] input[type="checkbox"]`,
  )
  await act(async () => checkbox?.click())
  const bar = container.querySelector<HTMLElement>('[data-bulk-bar]')
  expect(bar?.getAttribute('data-state')).toBe('open')
  expect(bar?.textContent).toContain('删除')

  // Clicking row opens adjacent PeekPanel with details + publication history
  const row = container.querySelector<HTMLElement>(
    `[data-row-id="${sampleSummary.id}"]`,
  )!
  await act(async () => row.click())
  const peek = container.querySelector('[data-peek]')
  expect(peek?.previousElementSibling?.contains(row)).toBe(true)
  expect(peek?.textContent).toContain('经典复古剪裁')
  expect(peek?.textContent).toContain('998877')
})
