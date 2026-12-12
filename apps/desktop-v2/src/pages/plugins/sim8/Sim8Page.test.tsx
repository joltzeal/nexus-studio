import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sim8Api } from '../../../raccoon/plugins/sim8/api'
import type { SmsRecord } from '../../../raccoon/plugins/sim8/types'
import { Sim8Page } from './index'

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/runtime')>()),
  isNativeRaccoon: () => true,
}))

vi.mock('../../../raccoon/plugins/catalog', () => ({
  usePluginCatalog: (select: (state: { plugins: unknown[] }) => unknown) =>
    select({
      plugins: [
        {
          id: 'studio.sim8',
          version: '1.0.6',
          capabilities: ['verification.provider'],
          granted: ['verification.provider'],
          methods: [
            'sim8.config.get',
            'sim8.config.set',
            'sim8.profile',
            'sim8.catalog.categories',
            'sim8.catalog.apps',
            'sim8.buy.prefixes',
            'sim8.buy.create',
            'sim8.buy.deferred',
            'sim8.records.list',
            'sim8.records.remove',
            'sim8.records.clear',
            'sim8.sms.read',
          ],
          enabled: true,
          state: 'running',
        },
      ],
    }),
}))

vi.mock('../../../raccoon/plugins/sim8/api', () => ({
  sim8Api: {
    config: vi.fn(),
    records: vi.fn(),
    readSms: vi.fn(),
    removeRecord: vi.fn(),
    clearRecords: vi.fn(),
    categories: vi.fn(),
    apps: vi.fn(),
    prefixes: vi.fn(),
    buy: vi.fn(),
    deferredBuy: vi.fn(),
    expiryList: vi.fn(),
    expiryRefresh: vi.fn(),
    expiryDismiss: vi.fn(),
    saveConfig: vi.fn(),
    profile: vi.fn(),
  },
}))

const record: SmsRecord = {
  tel: '+14155550100',
  token: 'fixture-token',
  api: 'https://sms.example/read?token=fixture-token',
  apiId: 7,
  ordernum: 'ORD-1',
  appId: 9,
  cateId: 2,
  type: 1,
  endTime: '2030-01-01 00:00:00',
  remark: '',
  status: 1,
  renew: 0,
  smsCount: 0,
  voiceCount: 0,
  addedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastRead: null,
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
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
  vi.mocked(sim8Api.config).mockResolvedValue({
    baseUrl: 'https://api.cc',
    hasToken: true,
    profile: { username: 'user', nickname: 'Shop', avatar: '', money: 10 },
    profileAt: null,
    records: 1,
    storageDurable: true,
  })
  vi.mocked(sim8Api.records).mockResolvedValue({
    items: [record],
    total: 1,
    matched: 1,
    storageDurable: true,
  })
  vi.mocked(sim8Api.categories).mockResolvedValue({
    items: [{ id: 2, name: '社交', count: 1 }],
    total: 1,
  })
  vi.mocked(sim8Api.apps).mockResolvedValue({
    items: [{ id: 9, cateId: 2, name: 'Fixture 项目', price: 2.5, stock: 100 }],
    total: 1,
  })
  vi.mocked(sim8Api.buy).mockResolvedValue({
    ordernum: 'ORD-2',
    apiCount: 1,
    requested: 1,
    total: 1,
    truncated: false,
    records: [record],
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
})

async function click(label: string) {
  const button = [...document.body.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === label,
  )
  expect(button).toBeDefined()
  await act(async () => button!.click())
  await act(async () => {})
}

it('shows the project and SMS API on a record, and only buys after confirmation', async () => {
  await act(async () => root.render(<Sim8Page onManage={vi.fn()} />))
  await act(async () => {})

  expect(container.textContent).toContain('Fixture 项目')
  expect(container.textContent).toContain(record.api)

  const checkbox = container.querySelector<HTMLInputElement>(
    `[data-row-id="${record.tel}"] input[type="checkbox"]`,
  )
  await act(async () => checkbox?.click())
  const bar = container.querySelector<HTMLElement>('[data-bulk-bar]')
  expect(bar?.getAttribute('data-state')).toBe('open')
  expect(bar?.textContent).toContain('删除记录')

  const row = container.querySelector<HTMLElement>(`[data-row-id="${record.tel}"]`)!
  await act(async () => row.click())
  const peek = container.querySelector('[data-peek]')
  expect(peek?.previousElementSibling?.contains(row)).toBe(true)
  expect(peek?.textContent).toContain('ORD-1')

  await click('买号')
  expect(sim8Api.buy).not.toHaveBeenCalled()
  const searchInput = container.querySelector<HTMLInputElement>(
    'input[placeholder="按项目名搜索"]',
  )
  expect(searchInput?.closest('section')?.className).toContain('tile')
  expect(searchInput?.parentElement?.className).toContain('ring-stroke-soft-200')

  await click('购买')
  expect(sim8Api.buy).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('确认购买 1 个号码')

  await click('确认购买')
  expect(sim8Api.buy).toHaveBeenCalledWith({
    appId: 9,
    num: 1,
    type: 1,
    expiry: 0,
  })
})
