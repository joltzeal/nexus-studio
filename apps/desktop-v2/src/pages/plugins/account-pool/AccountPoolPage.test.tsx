import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_POOL_PUBLIC_METHODS,
  type AccountEntityRecord,
  type PlatformDefinition,
} from '@nexus/plugin-contracts/account-pool'
import { ENTITY_PROVIDER_METHODS } from '@nexus/plugin-contracts/entity-ref'
import { AccountPoolPage } from './index'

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

vi.mock('../../../raccoon/plugins/catalog', () => {
  const plugins = [
    {
      id: 'studio.account-pool',
      name: '账号池',
      version: '1.0.0',
      apiVersion: 1,
      minCoreVersion: '0.2.0',
      capabilities: ['account.pool'],
      granted: ['account.pool'],
      permissions: {
        networkDomains: [],
        wantsBrowserAccess: false,
        storage: 'private',
        secrets: [],
      },
      source: 'local',
      state: 'running',
      enabled: true,
      methods: [...ACCOUNT_POOL_PUBLIC_METHODS],
      status: {},
      lastError: null,
      storageDurable: true,
      secretSlots: [],
      sourceDirectory: null,
      ui: null,
      installation: 'inst-acc',
      runtimeGeneration: 'gen-acc',
      licenseRequired: false,
    },
    {
      id: 'studio.proxy-pool',
      name: '代理池',
      version: '1.3.0',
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
      source: 'local',
      state: 'running',
      enabled: true,
      methods: [...ENTITY_PROVIDER_METHODS],
      status: {},
      lastError: null,
      storageDurable: true,
      secretSlots: [],
      sourceDirectory: null,
      ui: null,
      installation: 'inst-proxy',
      runtimeGeneration: 'gen-proxy',
      licenseRequired: false,
    },
  ]
  return {
    usePluginCatalog: Object.assign(
      (select: (state: { plugins: typeof plugins }) => unknown) => select({ plugins }),
      {
        getState: () => ({ plugins, loaded: true, error: null, activeId: 'studio.account-pool' }),
        setState: vi.fn(),
      },
    ),
  }
})

const FIELD_EMAIL = '11111111-1111-4111-8111-111111111111'
const FIELD_PWD = '22222222-2222-4222-8222-222222222222'
const FIELD_PROXY = '33333333-3333-4333-8333-333333333333'
const FIELD_TOTP = '44444444-4444-4444-8444-444444444444'
const PLATFORM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ACCOUNT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const fixturePlatform: PlatformDefinition = {
  id: PLATFORM_ID,
  slug: 'platform-b',
  name: 'B 平台',
  iconKey: 'mail',
  accentTone: 'info',
  fields: [
    {
      id: FIELD_EMAIL,
      key: 'email',
      label: '登录邮箱',
      type: 'text',
      required: true,
      placeholder: '',
      copyable: true,
      semanticHint: 'email',
      pattern: null,
      unit: null,
      options: [],
      entityRefConfig: null,
    },
    {
      id: FIELD_PWD,
      key: 'password',
      label: '密码',
      type: 'secret',
      required: true,
      placeholder: '',
      copyable: true,
      semanticHint: 'login_secret',
      pattern: null,
      unit: null,
      options: [],
      entityRefConfig: null,
    },
    {
      id: FIELD_TOTP,
      key: '2fa',
      label: '2FA 验证码',
      type: 'totp',
      required: false,
      placeholder: '',
      copyable: true,
      semanticHint: 'totp_seed',
      pattern: null,
      unit: null,
      options: [],
      entityRefConfig: null,
    },
    {
      id: FIELD_PROXY,
      key: 'proxy',
      label: '关联代理',
      type: 'entity_ref',
      required: false,
      placeholder: '',
      copyable: true,
      semanticHint: 'proxy_ref',
      pattern: null,
      unit: null,
      options: [],
      entityRefConfig: {
        cardinality: 'one',
        filter: { capabilities: [], entityTypes: ['proxy.endpoint'] },
        sharePolicy: 'warn',
      },
    },
  ],
  displayRule: {
    titleFieldId: FIELD_EMAIL,
    subtitleFieldId: null,
    uniqueFieldIds: [FIELD_EMAIL],
    summaryFieldIds: [FIELD_EMAIL, FIELD_PROXY],
  },
  statusOptions: [{ code: 'active', label: '正常', tone: 'success' }],
  defaultStatusCode: 'active',
  createdAt: '2026-11-30T16:00:00Z',
  updatedAt: '2026-11-30T16:00:00Z',
  revision: 'rev-p1',
}

const fixtureAccount: AccountEntityRecord = {
  id: ACCOUNT_ID,
  platformId: PLATFORM_ID,
  statusCode: 'active',
  values: {
    [FIELD_EMAIL]: 'merchant@platform-b.example',
    [FIELD_PWD]: 'PlainSecret#123',
    [FIELD_TOTP]: 'JBSWY3DPEHPK3PXP',
    [FIELD_PROXY]: {
      pointer: {
        pluginId: 'studio.proxy-pool',
        capability: 'proxy.provider',
        entityType: 'proxy.endpoint',
        entityId: '88',
      },
      snapshot: {
        title: 'LA-ISP-88',
        subtitle: 'socks5 / 203.0.113.88:1080',
        groupLabel: 'US Pool',
        groupTone: 'info',
        status: { code: 'ok', label: '评分 96', tone: 'success' },
      },
      linkedAt: '2026-11-30T16:00:00Z',
    },
  },
  createdAt: '2026-11-30T16:00:00Z',
  updatedAt: '2026-11-30T16:00:00Z',
  revision: 'rev-a1',
}

function setNativeInputValue(el: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('AccountPoolPage & unified EntityCell', () => {
  let container: HTMLDivElement
  let root: Root
  let copiedClipboardTexts: string[]

  beforeEach(() => {
    copiedClipboardTexts = []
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
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    mockInvoke.mockImplementation(async (cmd: unknown, args: unknown) => {
      if (cmd === 'browser_clipboard_write' || cmd === 'clipboard_write') {
        copiedClipboardTexts.push((args as { text: string }).text)
        return null
      }
      const input = (args as { input?: { id: string; method: string } })?.input
      if (!input) return {}
      if (input.id === 'studio.account-pool' && input.method === 'accountPool.accounts.list') {
        return {
          platforms: [fixturePlatform],
          items: [fixtureAccount],
          bindings: [],
          total: 1,
          page: 1,
          pageSize: 50,
          revision: 'snap-1',
          storageDurable: true,
        }
      }
      if (input.id === 'studio.proxy-pool' && input.method === 'entity.resolve') {
        return {
          results: {
            'proxy.endpoint:88': {
              state: 'found',
              summary: {
                pointer: {
                  pluginId: 'studio.proxy-pool',
                  capability: 'proxy.provider',
                  entityType: 'proxy.endpoint',
                  entityId: '88',
                },
                title: 'LA-ISP-88',
                subtitle: 'socks5 / 203.0.113.88:1080',
                group: { id: 'group:1', label: 'US Pool', tone: 'info' },
                status: { code: 'ok', label: '评分 96', tone: 'success' },
                badges: [{ label: 'SOCKS5', tone: 'neutral', mono: true }],
                attributes: [
                  {
                    key: 'endpoint',
                    label: '代理地址',
                    value: '203.0.113.88:1080',
                    mono: true,
                    copyable: true,
                  },
                ],
                shallowRelations: [],
                updatedAt: '2026-11-30T16:00:00Z',
                revision: 'rev-proxy-88',
              },
            },
          },
        }
      }
      return {}
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    mockInvoke.mockReset()
  })

  it('renders live OTP code instead of raw 2FA secret, copies 6-digit OTP on click, and never leaks secrets', async () => {
    await act(async () => {
      root.render(<AccountPoolPage connectionId={null} onManage={() => {}} />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    const text = container.textContent ?? ''
    expect(text).toContain('B 平台')
    expect(text).toContain('merchant@platform-b.example')
    expect(text).toContain('LA-ISP-88')
    expect(text).toContain('评分 96')
    expect(text).not.toContain('PlainSecret#123')
    expect(text).not.toContain('JBSWY3DPEHPK3PXP')
    expect(container.querySelector('[data-filter-trigger]')).not.toBeNull()

    const totpCell = container.querySelector<HTMLElement>('[data-totp-cell]')
    expect(totpCell).not.toBeNull()
    expect(totpCell?.textContent ?? '').toMatch(/\d{3}\s\d{3}/)

    await act(async () => {
      totpCell!.click()
      await Promise.resolve()
    })
    expect(copiedClipboardTexts.length).toBe(1)
    expect(copiedClipboardTexts[0]).toMatch(/^\d{6}$/)

    // Switch to the specific platform tab and verify dedicated 2FA column also renders OTP only
    const platTab = container.querySelector<HTMLElement>(
      `[role="tab"][data-value="${PLATFORM_ID}"]`,
    )
    expect(platTab).not.toBeNull()
    await act(async () => {
      platTab!.click()
      await Promise.resolve()
    })

    const platText = container.textContent ?? ''
    expect(platText).toContain('2FA 验证码')
    expect(platText).not.toContain('JBSWY3DPEHPK3PXP')
    expect(container.querySelector('[data-totp-cell]')).not.toBeNull()
  })

  it('opens streamlined Create Platform modal and shows accurate inline validation', async () => {
    await act(async () => {
      root.render(<AccountPoolPage connectionId={null} onManage={() => {}} />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    const createPlatBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '新建平台',
    )
    expect(createPlatBtn).toBeDefined()
    await act(async () => {
      createPlatBtn!.click()
    })

    const bodyText = document.body.textContent ?? ''
    expect(bodyText).toContain('1. 平台基本信息')
    expect(bodyText).toContain('快速添加：')
    expect(bodyText).toContain('2FA 动态码')

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '完成创建平台',
    )
    expect(confirmBtn).toBeDefined()
    await act(async () => {
      confirmBtn!.click()
    })

    expect(document.body.textContent ?? '').toContain(
      '请填写平台名称（例如：Amazon UK、TikTok、PayPal）',
    )
  })

  it('shows exact per-field errors and live OTP preview in DynamicAccountModal without echoing raw 2FA seed', async () => {
    await act(async () => {
      root.render(<AccountPoolPage connectionId={null} onManage={() => {}} />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    const createAccBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '新建账号',
    )
    expect(createAccBtn).toBeDefined()
    await act(async () => {
      createAccBtn!.click()
    })

    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '创建账号',
    )
    expect(submitBtn).toBeDefined()
    await act(async () => {
      submitBtn!.click()
    })

    const errText = document.body.textContent ?? ''
    expect(errText).toContain('请填写「登录邮箱」')
    expect(errText).toContain('请填写「密码」')

    // Type invalid Base32 characters into 2FA input and check live accurate diagnostic
    const totpInput = Array.from(document.body.querySelectorAll('input')).find((el) =>
      el.placeholder.includes('Base32'),
    )
    expect(totpInput).toBeDefined()

    await act(async () => {
      setNativeInputValue(totpInput!, '0189INVALID')
    })
    expect(document.body.textContent ?? '').toContain('不支持 0、1、8、9')

    // Paste an otpauth:// URI and verify live 6-digit OTP preview appears without leaking raw secret in text
    await act(async () => {
      setNativeInputValue(
        totpInput!,
        'otpauth://totp/PlatformB:merchant?secret=JBSWY3DPEHPK3PXP&issuer=PlatformB',
      )
    })
    const liveCodeEl = document.body.querySelector(`[data-totp-live-code="${FIELD_TOTP}"]`)
    expect(liveCodeEl).not.toBeNull()
    expect(liveCodeEl?.textContent ?? '').toMatch(/^\d{3}\s\d{3}$/)
    expect(document.body.textContent ?? '').not.toContain('JBSWY3DPEHPK3PXP')
  })
})
