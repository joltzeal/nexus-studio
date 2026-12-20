import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntityRefRecord } from '@nexus/plugin-contracts/entity-ref'
import {
  DEFAULT_VIRTUAL_CARD_BUSINESS_TAGS,
  VIRTUAL_CARD_PUBLIC_METHODS,
  type VirtualCardRecord,
} from '@nexus/plugin-contracts/virtual-cards'
import { clip } from '../../../shared/lib/clipboard'
import { VirtualCardsPage } from './index'

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: () => false,
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/runtime')>()),
  isNativeRaccoon: () => true,
}))

vi.mock('../../../shared/lib/clipboard', () => ({
  clip: {
    write: vi.fn(async () => undefined),
  },
}))

vi.mock('../../../raccoon/plugins/catalog', () => {
  const plugins = [
    {
      id: 'studio.virtual-cards',
      name: '虚拟卡',
      version: '1.0.0',
      apiVersion: 1,
      minCoreVersion: '0.2.0',
      capabilities: ['virtual.card'],
      granted: ['virtual.card'],
      permissions: {
        networkDomains: [],
        wantsBrowserAccess: false,
        storage: 'private',
        secrets: [],
      },
      source: 'local',
      state: 'running',
      enabled: true,
      methods: [...VIRTUAL_CARD_PUBLIC_METHODS],
      status: {},
      lastError: null,
      storageDurable: true,
      secretSlots: [],
      sourceDirectory: null,
      ui: null,
      installation: 'inst-vc',
      runtimeGeneration: 'gen-vc',
      licenseRequired: false,
    },
  ]
  return {
    usePluginCatalog: Object.assign(
      (select: (state: { plugins: typeof plugins }) => unknown) => select({ plugins }),
      {
        getState: () => ({
          plugins,
          loaded: true,
          error: null,
          activeId: 'studio.virtual-cards',
        }),
        setState: vi.fn(),
      },
    ),
  }
})

const linkedAccountRef = createEntityRefRecord(
  {
    pointer: {
      pluginId: 'studio.account-pool',
      capability: 'account.pool',
      entityType: 'account.entity',
      entityId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    },
    title: 'demo.holder@example.com',
    subtitle: 'Amazon UK',
    group: { id: 'plat-uk', label: 'Amazon UK', tone: 'info' },
    status: { code: 'active', label: '正常', tone: 'success' },
    badges: [],
    attributes: [],
    shallowRelations: [],
    updatedAt: '2026-12-01T00:00:00Z',
    revision: 'rev-acc-1',
  },
  '2026-12-01T00:00:00Z',
)

const ashleyCard: VirtualCardRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  cardBin: '424242',
  cardNumber: '4242424242424242',
  expiry: '01/31',
  cvv: '888',
  cardholder: 'Ashley pointer',
  fullName: 'Ashley Pointer',
  firstName: 'Ashley',
  lastName: 'Pointer',
  phone: '07808560282',
  email: 'demo.holder@example.com',
  country: 'GB',
  state: 'WEST MIDLANDS',
  city: 'Coventry',
  address1: '10 Bakewell Close',
  postalCode: 'CV3 2FN',
  note: '',
  businessTagIds: ['ok'],
  accountRefs: [linkedAccountRef],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  revision: 'rev-vc-1',
}

const secondCard: VirtualCardRecord = {
  ...ashleyCard,
  id: '22222222-2222-4222-8222-222222222222',
  cardBin: '532959',
  cardNumber: '5329590000111122',
  cardholder: 'John Smith',
  fullName: 'John Smith',
  country: 'US',
  businessTagIds: [],
  accountRefs: [],
}

describe('VirtualCardsPage table UX, columns, scrollbar, emoji status & links', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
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
    // Narrower than all 19 columns combined -> horizontal overflow active
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(920)

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    mockInvoke.mockImplementation(async (_cmd: string, args: unknown) => {
      const req = (args as { input?: { method?: string } })?.input
      if (req?.method === 'virtualCards.tags.toggle') {
        return {
          updatedCards: [{ ...ashleyCard, businessTagIds: ['ok', 'fav'] }],
          businessTags: [...DEFAULT_VIRTUAL_CARD_BUSINESS_TAGS],
          storageDurable: true,
        }
      }
      return {
        items: [ashleyCard, secondCard],
        businessTags: [...DEFAULT_VIRTUAL_CARD_BUSINESS_TAGS],
        profileBindings: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            cardId: ashleyCard.id,
            profileId: '44444444-4444-4444-8444-444444444444',
            boundAt: '2026-12-01T00:00:00Z',
          },
        ],
        facets: {
          bins: [
            { bin: '424242', count: 1 },
            { bin: '532959', count: 1 },
          ],
          countries: [
            { country: 'GB', count: 1 },
            { country: 'US', count: 1 },
          ],
          businessTags: [{ tagId: 'ok', count: 1 }],
        },
        total: 2,
        unfilteredTotal: 2,
        page: 1,
        pageSize: 150,
        revision: 'snap-vc',
        storageDurable: true,
      }
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    mockInvoke.mockReset()
    vi.mocked(clip.write).mockClear()
  })

  it('shows row-start emoji status, persistent horizontal scrollbar, column show/reorder, direct cell copy without copy icons, and Profile/Account links', async () => {
    await act(async () => {
      root.render(<VirtualCardsPage onManage={() => {}} />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    const text = container.textContent ?? ''
    expect(text).toContain('4242424242424242')
    expect(text).toContain('👍 可用')
    expect(text).toContain('Amazon UK')
    expect(text).toContain('Profile 44444444')
    expect(text).toContain('CV3 2FN')
    expect(text).not.toContain('••••••••')

    // 1. No PeekPanel mounted
    expect(container.querySelector('aside')).toBeNull()

    // 2. Persistent horizontal scrollbar is rendered at table bottom when content overflows
    const persistentScrollbar = container.querySelector('[data-persistent-x-scrollbar]')
    expect(persistentScrollbar).not.toBeNull()

    // 3. First data column header at row start is `businessStatus`
    const colHeaders = [...container.querySelectorAll('[role="columnheader"][data-col]')].map(
      (el) => el.getAttribute('data-col'),
    )
    expect(colHeaders[0]).toBe('businessStatus')
    expect(colHeaders[1]).toBe('cardBin')
    expect(colHeaders[2]).toBe('cardNumber')
    expect(colHeaders).toContain('createdAt')
    expect(container.querySelector('time')?.getAttribute('dateTime')).toBe(
      ashleyCard.createdAt,
    )

    // 4. No trailing copy icon button after field values; clicking valued cell copies directly
    expect(container.querySelector('button[aria-label="复制卡号"]')).toBeNull()
    const cardNumberCell = container.querySelector(
      '[aria-label="复制卡号 4242424242424242"]',
    ) as HTMLElement | null
    expect(cardNumberCell).not.toBeNull()
    await act(async () => {
      cardNumberCell?.click()
    })
    expect(clip.write).toHaveBeenCalledWith('4242424242424242')

    // 5. Clicking row-start business status cell opens TagPicker-style Combobox & toggles 💗 常用
    const statusTrigger = container.querySelector(
      `[data-business-status-trigger="${ashleyCard.id}"]`,
    ) as HTMLElement | null
    expect(statusTrigger).not.toBeNull()
    await act(async () => {
      statusTrigger?.click()
    })
    const favOption = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent?.includes('💗 常用'),
    )
    expect(favOption).toBeDefined()
    await act(async () => {
      favOption?.click()
    })
    expect(container.textContent).toContain('💗 常用')

    // 6. Header FilterMenu + Display menu (`[data-display-trigger]`) for column visibility & ordering
    expect(container.querySelector('[data-filter-trigger]')).not.toBeNull()
    const colConfigBtn = container.querySelector<HTMLButtonElement>('[data-display-trigger]')
    expect(colConfigBtn).not.toBeNull()
    await act(async () => {
      colConfigBtn?.click()
    })

    // Reorder `cardNumber` ahead of `cardBin`
    const moveCardNumberUp = document.body.querySelector(
      'button[aria-label="前移 卡号"]',
    ) as HTMLButtonElement | null
    expect(moveCardNumberUp).not.toBeNull()
    await act(async () => {
      moveCardNumberUp?.click()
    })

    const reorderedHeaders = [
      ...container.querySelectorAll('[role="columnheader"][data-col]'),
    ].map((el) => el.getAttribute('data-col'))
    expect(reorderedHeaders[0]).toBe('businessStatus')
    expect(reorderedHeaders[1]).toBe('cardNumber')
    expect(reorderedHeaders[2]).toBe('cardBin')

    // Hide `cvv` column
    const cvvOptionRow = document.body.querySelector('[data-column-option="cvv"]')
    const cvvCheckbox = cvvOptionRow?.querySelector('input[type="checkbox"]') as
      | HTMLInputElement
      | undefined
    expect(cvvCheckbox).toBeDefined()
    await act(async () => {
      cvvCheckbox?.click()
    })
    const headersAfterHide = [
      ...container.querySelectorAll('[role="columnheader"][data-col]'),
    ].map((el) => el.getAttribute('data-col'))
    expect(headersAfterHide).not.toContain('cvv')
  })
})
