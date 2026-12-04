import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_METHODS, type MailboxView } from '../../../raccoon/plugins/email/model'
import { useToastStore } from '../../../shared/model/toast'

const mocks = vi.hoisted(() => ({
  listAllMailboxes: vi.fn<
    () => Promise<{ items: MailboxView[]; total: number; storageDurable: boolean }>
  >(),
  clipWrite: vi.fn<(_text: string) => Promise<void>>(() => Promise.resolve()),
}))

vi.mock('../../../raccoon/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../raccoon/runtime')>()),
  isNativeRaccoon: () => true,
}))

vi.mock('../../../shared/lib/clipboard', () => ({
  clip: {
    write: mocks.clipWrite,
  },
}))

vi.mock('../../../raccoon/plugins/email/api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../raccoon/plugins/email/api')>()
  return {
    ...actual,
    emailApi: {
      ...actual.emailApi,
      listAllMailboxes: mocks.listAllMailboxes,
    },
  }
})

vi.mock('../../../raccoon/plugins/catalog', () => {
  const allMethods = [
    ...EMAIL_METHODS.base,
    ...EMAIL_METHODS.removeMany,
    ...EMAIL_METHODS.targets,
    ...EMAIL_METHODS.export,
  ]
  const plugins = [
    {
      id: 'studio.email',
      name: '邮箱管理',
      version: '1.3.0',
      apiVersion: 1,
      minCoreVersion: '0.1.35',
      capabilities: ['email.provider'],
      granted: ['email.provider'],
      permissions: {
        networkDomains: [],
        wantsBrowserAccess: false,
        storage: 'private',
        secrets: [],
      },
      source: 'local',
      state: 'running',
      enabled: true,
      methods: allMethods,
      status: {},
      lastError: null,
      storageDurable: true,
      secretSlots: [],
      sourceDirectory: null,
      ui: null,
      installation: 'inst-email',
      runtimeGeneration: 'gen-email',
      licenseRequired: true,
    },
  ]
  return {
    usePluginCatalog: Object.assign(
      (select: (state: { plugins: typeof plugins }) => unknown) => select({ plugins }),
      { getState: () => ({ plugins }) },
    ),
  }
})

import { EmailPage } from './index'

function makeMailbox(index: number): MailboxView {
  return {
    id: `mail-${index}`,
    provider: 'microsoft',
    transport: index % 5 === 0 ? 'imap' : 'graph',
    email: `account.${index}@outlook.com`,
    clientId: '00000000-0000-4000-8000-000000000001',
    note: index % 3 === 0 ? `Note ${index}` : '',
    group: index % 2 === 0 ? 'VIP' : '',
    enabled: true,
    status: 'active',
    hasPassword: true,
    hasRefreshToken: true,
    refreshing: false,
    receiving: false,
    reception: {
      lastCheckedAt: '2026-12-04T10:00:00.000Z',
      nextCheckAt: '2026-12-04T10:05:00.000Z',
      latestReceivedAt: '2026-12-04T09:50:00.000Z',
      lastError: null,
      lastErrorCode: null,
      inbox: { total: 5, unread: index % 4 === 0 ? 2 : 0 },
      junkemail: { total: 0, unread: 0 },
    },
    accessExpiresAt: '2026-12-04T11:00:00.000Z',
    lastAttemptAt: '2026-12-04T10:00:00.000Z',
    lastRefreshedAt: '2026-12-04T10:00:00.000Z',
    lastRotatedAt: null,
    nextRefreshAt: '2026-12-04T10:55:00.000Z',
    lastError: null,
    lastErrorCode: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
  }
}

describe('EmailPage high-scale rendering', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver
    }
    vi.clearAllMocks()
    localStorage.clear()
    useToastStore.setState({ items: [] })
    host = document.createElement('div')
    host.style.height = '720px'
    host.style.width = '1200px'
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })

  it('virtualizes 3,000 mailboxes without mounting thousands of DOM rows and copies email inline', async () => {
    const dataset = Array.from({ length: 3000 }, (_, index) => makeMailbox(index + 1))
    mocks.listAllMailboxes.mockResolvedValueOnce({
      items: dataset,
      total: 3000,
      storageDurable: true,
    })

    await act(async () => {
      root.render(<EmailPage onManage={() => undefined} />)
    })

    const grid = host.querySelector('[role="treegrid"]')
    expect(grid).not.toBeNull()
    expect(grid?.getAttribute('aria-rowcount')).toBe('3001')

    const renderedDataRows = host.querySelectorAll('[data-row-id]')
    expect(renderedDataRows.length).toBeGreaterThan(0)
    expect(renderedDataRows.length).toBeLessThan(60)
    expect(mocks.listAllMailboxes).toHaveBeenCalledTimes(1)

    const copyBtn = host.querySelector(
      '[aria-label="复制邮箱 account.1@outlook.com"]',
    ) as HTMLElement | null
    expect(copyBtn).not.toBeNull()
    await act(async () => {
      copyBtn?.click()
    })
    expect(mocks.clipWrite).toHaveBeenCalledWith('account.1@outlook.com')
  })

  it('displays clear version-update guidance without mentioning removed app proxy on failure', async () => {
    mocks.listAllMailboxes.mockRejectedValueOnce(
      new Error(
        '当前已安装的邮箱管理插件版本较旧，请前往「插件中心」更新至最新版后重试。',
      ),
    )

    await act(async () => {
      root.render(<EmailPage onManage={() => undefined} />)
    })

    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).toContain('插件中心')
    expect(host.textContent).not.toContain('应用代理')
    expect(useToastStore.getState().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'err',
          title: '邮箱列表读取失败',
          detail: expect.stringContaining('插件中心'),
        }),
      ]),
    )
  })
})
