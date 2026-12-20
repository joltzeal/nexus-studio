import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_METHODS, type MailboxView } from '../../../raccoon/plugins/email/model'
import { useToastStore } from '../../../shared/model/toast'

const mocks = vi.hoisted(() => ({
  listAllMailboxes: vi.fn<
    () => Promise<{ items: MailboxView[]; total: number; storageDurable: boolean }>
  >(),
  listMessages: vi.fn<
    () => Promise<{
      items: {
        id: string
        subject: string
        from: { name: string; address: string }
        receivedAt: string | null
        isRead: boolean
        hasAttachments: boolean
        preview: string
      }[]
      nextCursor: string | null
      total: number
      unread: number
    }>
  >(() => Promise.resolve({ items: [], nextCursor: null, total: 0, unread: 0 })),
  setMessagesRead: vi.fn<() => Promise<{ updatedIds: string[]; failures: []; isRead: boolean }>>(
    () => Promise.resolve({ updatedIds: [], failures: [], isRead: true }),
  ),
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
      listMessages: mocks.listMessages,
      setMessagesRead: mocks.setMessagesRead,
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

import { resetGraphReadStateCacheForTests } from '../../../raccoon/plugins/email/graph-read-state'
import { EmailPage } from './index'

function makeMailbox(index: number): MailboxView {
  return {
    id: `mail-${index}`,
    provider: 'microsoft',
    transport: index % 5 === 0 ? 'imap' : 'graph',
    authMode: 'oauth',
    email: `account.${index}@outlook.com`,
    clientId: '00000000-0000-4000-8000-000000000001',
    hasClientSecret: false,
    imapPreset: 'outlook',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    smtpSecure: false,
    pinned: index <= 2,
    capabilities: {
      canRead: true,
      canSend: index % 5 !== 0,
      canModifyFlags: true,
      canMoveDelete: true,
      supportsThreads: true,
      supportsAttachments: true,
      supportsOAuth: true,
    },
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
    resetGraphReadStateCacheForTests()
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

  it('virtualizes 3,000 mailboxes in management mode without mounting thousands of DOM rows and copies email inline', async () => {
    localStorage.setItem('raccoon.email.mode.v2', 'manage')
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
    localStorage.setItem('raccoon.email.mode.v2', 'manage')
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

  it('defaults to 3-pane inbox with wide drill-down mailbox list, folders back button, and zero horizontal overflow on reader', async () => {
    const dataset = [makeMailbox(1), makeMailbox(2), makeMailbox(3)]
    mocks.listAllMailboxes.mockResolvedValueOnce({
      items: dataset,
      total: 3,
      storageDurable: true,
    })

    await act(async () => {
      root.render(<EmailPage onManage={() => undefined} />)
    })

    // Default Level 1 shows unified inbox + full email addresses
    expect(host.textContent).toContain('全部邮箱 / 统一收件箱')
    expect(host.textContent).toContain('account.1@outlook.com')
    expect(host.textContent).toContain('account.2@outlook.com')

    // Rightmost reader pane enforces zero horizontal scrollbar
    const readerMain = host.querySelector('main')
    expect(readerMain).not.toBeNull()
    expect(readerMain?.className).toContain('overflow-x-hidden')

    // Click mailbox to drill into Level 2 folders view
    const rowBtn = Array.from(host.querySelectorAll('[role="button"], button')).find((b) =>
      b.textContent?.includes('account.1@outlook.com'),
    ) as HTMLElement | undefined
    expect(rowBtn).toBeTruthy()
    await act(async () => {
      rowBtn?.click()
    })

    expect(host.textContent).toContain('返回邮箱列表')
    expect(host.textContent).toContain('垃圾邮件')
    expect(host.textContent).toContain('已加星标')

    // Return back to Level 1 mailbox list
    const backBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('返回邮箱列表'),
    )
    await act(async () => {
      backBtn?.click()
    })
    expect(host.textContent).toContain('全部邮箱 / 统一收件箱')
  })

  it('renders bordered inputs, omits left vertical accent bars, and marks Outlook Graph threads read locally', async () => {
    const graphMailbox: MailboxView = {
      ...makeMailbox(1),
      transport: 'graph',
      reception: {
        ...makeMailbox(1).reception,
        inbox: { total: 2, unread: 2 },
      },
    }
    mocks.listAllMailboxes.mockResolvedValueOnce({
      items: [graphMailbox],
      total: 1,
      storageDurable: true,
    })
    mocks.listMessages.mockResolvedValue({
      items: [
        {
          id: 'gm-1',
          subject: 'Verify your email',
          from: { name: 'Vinted', address: 'no-reply@vinted.com' },
          receivedAt: '2026-12-04T09:50:00.000Z',
          isRead: false,
          hasAttachments: false,
          preview: 'Code 163796',
        },
        {
          id: 'gm-2',
          subject: 'Security alert',
          from: { name: 'Microsoft', address: 'security@microsoft.com' },
          receivedAt: '2026-12-04T09:40:00.000Z',
          isRead: false,
          hasAttachments: false,
          preview: 'New sign-in',
        },
      ],
      nextCursor: null,
      total: 2,
      unread: 2,
    })

    await act(async () => {
      root.render(<EmailPage onManage={() => undefined} />)
    })

    // Inputs & Selects have explicit sub-300 borders for dark/light visual hierarchy
    const mbSearch = host.querySelector('[aria-label="搜索邮箱"]')
    expect(mbSearch?.parentElement?.className).toContain('border-stroke-sub-300')
    const groupSelect = host.querySelector('[aria-label="分组筛选"]')
    expect(groupSelect?.parentElement?.className).toContain(
      '[&>[role=combobox]]:border-stroke-sub-300',
    )

    // No 3px vertical orange/accent stripe on thread rows
    expect(host.querySelector('.w-\\[3px\\]')).toBeNull()
    expect(host.textContent).toContain('2 未读')

    // Click "全部已读" in thread list header
    const markAllBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('全部已读'),
    )
    expect(markAllBtn).toBeTruthy()
    expect(markAllBtn?.disabled).toBe(false)

    await act(async () => {
      markAllBtn?.click()
    })

    expect(host.textContent).toContain('0 未读')
    expect(mocks.setMessagesRead).not.toHaveBeenCalled()
    expect(useToastStore.getState().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'ok',
          title: expect.stringContaining('本机'),
        }),
      ]),
    )
  })
})
