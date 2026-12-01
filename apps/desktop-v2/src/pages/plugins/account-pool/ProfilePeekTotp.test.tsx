import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AccountEntityRecord,
  PlatformDefinition,
  ProfileBindingRecord,
} from '@nexus/plugin-contracts/account-pool'
import { PluginUiViewSchema } from '@nexus/plugin-sdk/ui'
import { computeTotpCodeSync } from '../../../raccoon/plugins/account-pool/totp'
import { clip } from '../../../shared/lib/clipboard'
import { PluginViewRenderer } from '../../../widgets/PluginPanel/PluginViewRenderer'

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: () => false,
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

const PROFILE_ID = '30000000-0000-4000-8000-000000000001'
const PLATFORM_ID = '40000000-0000-4000-8000-000000000001'
const ACCOUNT_ID = '50000000-0000-4000-8000-000000000001'
const FIELD_EMAIL = '11111111-1111-4111-8111-111111111111'
const FIELD_TOTP = '22222222-2222-4222-8222-222222222222'
const SEED = 'JBSWY3DPEHPK3PXP'

const platform: PlatformDefinition = {
  id: PLATFORM_ID,
  slug: 'vinted-eu',
  name: 'Vinted',
  iconKey: 'store',
  accentTone: 'info',
  fields: [
    {
      id: FIELD_EMAIL,
      key: 'email',
      label: '邮箱',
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
  ],
  displayRule: {
    titleFieldId: FIELD_EMAIL,
    subtitleFieldId: null,
    uniqueFieldIds: [FIELD_EMAIL],
    summaryFieldIds: [FIELD_EMAIL],
  },
  statusOptions: [{ code: 'active', label: '正常', tone: 'success' }],
  defaultStatusCode: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  revision: 'rev-plat-1',
}

const account: AccountEntityRecord = {
  id: ACCOUNT_ID,
  platformId: PLATFORM_ID,
  statusCode: 'active',
  values: {
    [FIELD_EMAIL]: 'seller@vinted.example',
    [FIELD_TOTP]: SEED,
  },
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  revision: 'rev-acc-1',
}

const binding: ProfileBindingRecord = {
  windowId: PROFILE_ID,
  accountId: ACCOUNT_ID,
  boundAt: '2026-12-01T00:00:00.000Z',
  bindingRevision: '60000000-0000-4000-8000-000000000001',
}

describe('Profile PeekPanel live 2FA TOTP countdown and rollover', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T00:00:24.000Z'))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockInvoke.mockImplementation(async (cmd: string, args?: { input?: { method?: string } }) => {
      if (cmd === 'plugin_call') {
        const method = args?.input?.method
        if (method === 'accountPool.bindings.list') {
          return {
            items: [
              {
                binding,
                summary: {
                  pointer: {
                    pluginId: 'studio.account-pool',
                    capability: 'account.pool',
                    entityType: 'account.item',
                    entityId: ACCOUNT_ID,
                  },
                  title: 'seller@vinted.example',
                  subtitle: null,
                  group: {
                    id: PLATFORM_ID,
                    label: 'Vinted',
                    tone: 'info',
                  },
                  status: { code: 'active', label: '正常', tone: 'success' },
                  badges: [],
                  attributes: [],
                  shallowRelations: [],
                  updatedAt: '2026-12-01T00:00:00.000Z',
                  revision: 'rev-acc-1',
                },
              },
            ],
            storageDurable: true,
          }
        }
        if (method === 'accountPool.accounts.get') {
          return {
            platform,
            account,
            bindings: [binding],
            storageDurable: true,
          }
        }
      }
      throw new Error(`Unexpected invoke: ${cmd}`)
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
    mockInvoke.mockReset()
  })

  it('ticks every second, turns red at <= 5s, and refreshes to the next OTP code at 30s rollover', async () => {
    const initialOtp = computeTotpCodeSync(SEED, Date.parse('2026-12-02T00:00:24.000Z'))!
    const rolloverOtp = computeTotpCodeSync(SEED, Date.parse('2026-12-02T00:00:30.000Z'))!
    expect(initialOtp.remainingSeconds).toBe(6)
    expect(rolloverOtp.remainingSeconds).toBe(30)
    expect(rolloverOtp.code).not.toBe(initialOtp.code)

    const view = PluginUiViewSchema.parse({
      protocolVersion: 1,
      revision: 'rev-view-1',
      title: 'Vinted - seller@vinted.example',
      saved: false,
      sections: [
        {
          id: 'account_properties',
          title: '账号字段资料',
          properties: [
            { label: '所属平台', value: 'Vinted', copyable: false },
            { label: '状态', value: '正常', copyable: false },
            { label: '邮箱', value: 'seller@vinted.example', copyable: true },
            { label: '2FA 验证码 (6s)', value: initialOtp.code, copyable: true },
          ],
          actions: [
            { id: 'open_edit', label: '编辑', placement: 'header' },
            { id: 'refresh_view', label: '刷新', placement: 'header' },
          ],
        },
      ],
    })

    const writeSpy = vi.spyOn(clip, 'write').mockResolvedValue(undefined)

    await act(async () => {
      root.render(
        <PluginViewRenderer
          view={view}
          target={{
            pluginId: 'studio.account-pool',
            viewId: 'profile-account',
            profileId: PROFILE_ID,
            connectionId: 'builtin-shardbrowser',
            identity: 'inst-acc:gen-acc',
          }}
          busy={false}
          dispatch={vi.fn(async () => null)}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const codeEl = () => container.querySelector<HTMLElement>('[data-totp-peek-code]')
    const countdownEl = () => container.querySelector<HTMLElement>('[data-totp-countdown]')

    // At t=24s: 6s remaining, not expiring (neutral, not red), clean label without "(6s)"
    expect(codeEl()?.textContent).toBe(initialOtp.formatted)
    expect(countdownEl()?.textContent).toBe('6s')
    expect(countdownEl()?.hasAttribute('data-expiring')).toBe(false)
    expect(countdownEl()?.className).not.toContain('text-error-text')
    expect(container.textContent).not.toContain('2FA 验证码 (6s)')
    expect(container.textContent).toContain('2FA 验证码')

    // Advance 1s to t=25s -> 5s remaining -> turns RED (`data-expiring`, `text-error-text`)
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(countdownEl()?.textContent).toBe('5s')
    expect(countdownEl()?.hasAttribute('data-expiring')).toBe(true)
    expect(countdownEl()?.className).toContain('text-error-text')

    // Advance 5s to t=30s -> period rollover -> new 6-digit OTP code + 30s neutral countdown
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(codeEl()?.textContent).toBe(rolloverOtp.formatted)
    expect(countdownEl()?.textContent).toBe('30s')
    expect(countdownEl()?.hasAttribute('data-expiring')).toBe(false)

    // Clicking copy on the 2FA row copies the newly refreshed 6-digit code, not the initial snapshot
    const copyButtons = Array.from(container.querySelectorAll('button'))
    const copyTotpBtn = copyButtons.find((btn) =>
      (btn.getAttribute('aria-label') ?? '').includes('2FA 验证码'),
    )
    expect(copyTotpBtn).toBeDefined()
    await act(async () => {
      copyTotpBtn!.click()
    })
    expect(writeSpy).toHaveBeenCalledWith(rolloverOtp.code)
  })

  it('auto-dispatches refresh_view on countdown expiry when direct account lookup is unavailable', async () => {
    mockInvoke.mockRejectedValue(new Error('plugin_call unavailable'))
    const dispatch = vi.fn(async () => null)

    const view = PluginUiViewSchema.parse({
      protocolVersion: 1,
      revision: 'rev-view-fallback-1',
      title: 'Vinted - seller@vinted.example',
      saved: false,
      sections: [
        {
          id: 'account_properties',
          title: '账号字段资料',
          properties: [
            { label: '所属平台', value: 'Vinted', copyable: false },
            { label: '状态', value: '正常', copyable: false },
            { label: '2FA 验证码 (2s)', value: '123456', copyable: true },
          ],
          actions: [{ id: 'refresh_view', label: '刷新', placement: 'header' }],
        },
      ],
    })

    await act(async () => {
      root.render(
        <PluginViewRenderer
          view={view}
          target={{
            pluginId: 'studio.account-pool',
            viewId: 'profile-account',
            profileId: PROFILE_ID,
            connectionId: 'builtin-shardbrowser',
            identity: 'inst-acc:gen-acc',
          }}
          busy={false}
          dispatch={dispatch}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const countdownEl = () => container.querySelector<HTMLElement>('[data-totp-countdown]')
    expect(countdownEl()?.textContent).toBe('2s')
    expect(countdownEl()?.hasAttribute('data-expiring')).toBe(true)
    expect(countdownEl()?.className).toContain('text-error-text')
    expect(dispatch).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(2000)
      await Promise.resolve()
    })

    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith('refresh_view', {})
  })
})
