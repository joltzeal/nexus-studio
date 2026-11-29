import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ACCOUNT_PLUGIN_ID,
  type Account,
} from '../../../raccoon/plugins/vinted-accounts/model'
import { accountsApi } from '../../../raccoon/plugins/vinted-accounts/api'
import { VintedAccountsPage } from './index'

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/runtime')>()),
  isNativeRaccoon: () => true,
}))

vi.mock('../../../raccoon/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/api')>()),
  nativeApi: { call: async () => [] },
}))

vi.mock('../../../raccoon/plugins/catalog', () => ({
  usePluginCatalog: Object.assign(
    (select: (state: { plugins: unknown[] }) => unknown) =>
      select({
        plugins: [
          {
            id: ACCOUNT_PLUGIN_ID,
            state: 'running',
            enabled: true,
            installation: 'inst-1',
            runtimeGeneration: 'gen-1',
            version: '1.0.0',
            capabilities: ['account.pool'],
            granted: ['account.pool'],
            methods: [
              'vinted.accounts.list',
              'vinted.accounts.save',
              'vinted.accounts.remove',
              'vinted.accounts.import',
              'vinted.accounts.template',
              'vinted.accounts.otp',
              'vinted.accounts.bindings',
              'vinted.accounts.bind',
              'vinted.accounts.unbind',
            ],
          },
        ],
      }),
    { getState: () => ({ plugins: [] }) },
  ),
}))

vi.mock('../../../raccoon/plugins/vinted-accounts/api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../raccoon/plugins/vinted-accounts/api')>()
  return {
    ...actual,
    accountsApi: {
      ...actual.accountsApi,
      listAccounts: vi.fn(),
      removeAccount: vi.fn(),
    },
  }
})

const fixtureAccount: Account = {
  id: 'acc-1',
  account: 'alpha@vinted.test',
  password: 'secret-password',
  loginMethod: 'email',
  phone: '+33600000001',
  emailOtpUrl: '',
  smsOtpUrl: '',
  status: 'active',
  note: '法国主力号',
  homepageUrl: 'https://www.vinted.fr/member/1',
  mailbox: null,
  address: {
    id: 'addr-1',
    street: 'Rue de Rivoli',
    houseNumber: '12',
    city: 'Paris',
    state: null,
    county: null,
    postalCode: '75001',
    countryCode: 'FR',
    latitude: 48.85,
    longitude: 2.35,
    source: 'map',
    sourceUrl: 'https://maps.google.com/?q=48.85,2.35',
    approximate: false,
    firstName: 'Jean',
    lastName: 'Dupont',
    username: 'jeandupont',
    linkedAt: '2026-11-20T10:00:00Z',
  },
  createdAt: '2026-11-20T09:00:00Z',
  updatedAt: '2026-11-20T10:00:00Z',
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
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
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(960)
  vi.mocked(accountsApi.listAccounts).mockResolvedValue({
    items: Array.from({ length: 25 }, (_, index) => ({
      ...fixtureAccount,
      id: `acc-${index + 1}`,
      account: `seller-${index + 1}@vinted.test`,
    })),
    bindings: [],
    total: 25,
    storageDurable: true,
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

it('renders all accounts without pagination and opens BulkBarFrame and adjacent AccountPeek', async () => {
  await act(async () =>
    root.render(<VintedAccountsPage connectionId="conn-1" onManage={vi.fn()} />),
  )

  expect(container.textContent).toContain('25')
  const buttons = [...container.querySelectorAll('button')].map((item) =>
    item.textContent?.trim(),
  )
  expect(buttons).not.toContain('上一页')
  expect(buttons).not.toContain('下一页')
  expect(container.textContent).not.toContain('每页账号数')

  const checkbox = container.querySelector<HTMLInputElement>(
    '[data-row-id="acc-1"] input[type="checkbox"]',
  )
  await act(async () => checkbox?.click())
  const bar = container.querySelector<HTMLElement>('[data-bulk-bar]')
  expect(bar?.getAttribute('data-state')).toBe('open')
  expect(bar?.textContent).toContain('批量创建 Profile')
  expect(bar?.textContent).toContain('删除')

  const row = container.querySelector<HTMLElement>('[data-row-id="acc-1"]')!
  await act(async () => row.click())
  const peek = container.querySelector('[data-peek]')
  expect(peek?.previousElementSibling?.contains(row)).toBe(true)
  expect(peek?.textContent).toContain('Rue de Rivoli')
  expect(peek?.textContent).toContain('法国主力号')
})
