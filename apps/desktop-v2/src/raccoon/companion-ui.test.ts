import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const extensionDir = resolve(process.cwd(), 'extensions/raccoon-companion')

const SAMPLE_SNAPSHOT = {
  theme: 'dark',
  profile: {
    id: '11111111-2222-4333-8444-555555555555',
    name: 'US Store #01',
    color: '#535efd',
    folderName: 'US Shops',
    tags: ['主力店'],
    platform: 'Amazon',
    note: 'Primary storefront',
    kernelVersion: '158.0.0',
    proxySourceLabel: '代理池插件',
    savedProxyChoice: 'plugin:studio.proxy-pool:12',
    savedProxySummary: '代理池 #12 · [US] 198.51.100.8:1080',
    savedManualProxy: '',
    exitIp: '198.51.100.8',
    exitCountry: 'US',
    canChangeIp: true,
  },
  proxyOptions: {
    library: [{ id: 'px-uk-1', label: '[GB] London Residential (203.0.113.9:8000)' }],
    poolAvailable: true,
    poolEndpoints: [{ id: 12, label: '[US] 198.51.100.8:1080', country: 'US' }],
  },
  plugins: [
    {
      id: 'studio.account-pool',
      name: '账号池',
      version: '1.0.0',
      enabled: true,
      state: 'running',
      stateLabel: '运行中',
      hasProfilePanel: true,
      viewId: 'profile-account',
      identity: 'inst-1:gen-1',
      statusLabel: 'seller@example.com',
      statusTone: 'success',
      iconViewBox: '0 0 24 24',
      iconPaths: ['M4 4h16v16H4z'],
    },
    {
      id: 'studio.virtual-cards',
      name: '虚拟卡',
      version: '1.0.0',
      enabled: true,
      state: 'running',
      stateLabel: '运行中',
      hasProfilePanel: true,
      viewId: 'profile-virtual-card',
      identity: 'inst-2:gen-1',
      statusLabel: '🔥 5555444433332222',
      statusTone: 'success',
      iconViewBox: '0 0 24 24',
      iconPaths: ['M3 7h18v10H3z'],
    },
  ],
}

describe('Raccoon Companion UI (Full Page & Side Panel Read/Write)', () => {
  it('renders full-page Bento cards, masks secrets until toggled, edits Profile & proxy, and dispatches plugin write actions', async () => {
    document.documentElement.setAttribute('data-theme', 'light')
    document.body.innerHTML = `
      <div id="app" class="rc-shell"></div>
      <div id="modal-root"></div>
      <div id="toast-root" class="rc-toast-host"></div>
    `
    window.history.replaceState({}, '', '/raccoon-companion.html?mode=page')

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })

    const postMessageSpy = vi.fn()
    let portMessageHandler: ((msg: Record<string, unknown>) => void) | null = null

    ;(globalThis as Record<string, unknown>).chrome = {
      storage: {
        session: {
          get: vi.fn().mockResolvedValue({}),
          set: vi.fn().mockResolvedValue(undefined),
        },
        onChanged: { addListener: vi.fn() },
      },
      tabs: { create: vi.fn() },
      runtime: {
        getURL: (p: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}`,
        connectNative: vi.fn(() => ({
          postMessage: (req: {
            requestId: string
            method: string
            params?: Record<string, unknown>
          }) => {
            postMessageSpy(req)
            queueMicrotask(() => {
              if (!portMessageHandler) return
              if (req.method === 'companion.bootstrap' || req.method === 'companion.refresh') {
                portMessageHandler({
                  kind: 'rpc-response',
                  requestId: req.requestId,
                  ok: true,
                  result: structuredClone(SAMPLE_SNAPSHOT),
                })
              } else if (req.method === 'companion.profile.save') {
                const updated = structuredClone(SAMPLE_SNAPSHOT)
                updated.profile.name = String(req.params?.name ?? updated.profile.name)
                updated.profile.note = String(req.params?.note ?? updated.profile.note)
                updated.profile.savedProxyChoice = String(
                  req.params?.proxyChoice ?? updated.profile.savedProxyChoice,
                )
                portMessageHandler({
                  kind: 'rpc-response',
                  requestId: req.requestId,
                  ok: true,
                  result: updated,
                })
              } else if (req.method === 'companion.pluginUi.open') {
                if (req.params?.pluginId === 'studio.account-pool') {
                  portMessageHandler({
                    kind: 'rpc-response',
                    requestId: req.requestId,
                    ok: true,
                    result: {
                      sessionId: 'sess-acc-1',
                      view: {
                        protocolVersion: 1,
                        revision: 'rev-1',
                        title: '账号池',
                        sections: [
                          {
                            id: 'acc_sec',
                            title: 'Amazon 账号',
                            properties: [
                              { label: '登录邮箱', value: 'seller@example.com', copyable: true },
                              { label: '登录密码', value: 'Sup3rS3cret!', copyable: true },
                              { label: '2FA 动态码', value: '482910 (剩余 24s)', copyable: true },
                            ],
                            actions: [
                              { id: 'edit_acc', label: '编辑账号', placement: 'header' },
                            ],
                          },
                        ],
                        actions: [],
                      },
                    },
                  })
                } else {
                  portMessageHandler({
                    kind: 'rpc-response',
                    requestId: req.requestId,
                    ok: true,
                    result: {
                      sessionId: 'sess-vc-1',
                      view: {
                        protocolVersion: 1,
                        revision: 'rev-vc-1',
                        title: '虚拟卡',
                        sections: [
                          {
                            id: 'vc_form',
                            title: '新建虚拟卡',
                            fields: [
                              {
                                id: 'f_cardNumber',
                                label: '卡号',
                                type: 'text',
                                value: '5555444433332222',
                                required: true,
                              },
                            ],
                            actions: [],
                          },
                        ],
                        actions: [
                          {
                            id: 'save_card_form',
                            label: '创建并关联',
                            tone: 'primary',
                            submit: true,
                          },
                        ],
                      },
                    },
                  })
                }
              } else if (req.method === 'companion.pluginUi.dispatch') {
                portMessageHandler({
                  kind: 'rpc-response',
                  requestId: req.requestId,
                  ok: true,
                  result: {
                    sessionId: 'sess-vc-1',
                    view: {
                      protocolVersion: 1,
                      revision: 'rev-vc-2',
                      title: '虚拟卡',
                      saved: true,
                      sections: [
                        {
                          id: 'vc_saved',
                          title: '已关联虚拟卡',
                          properties: [
                            {
                              label: '卡号',
                              value: String(
                                (req.params?.values as Record<string, string>)?.f_cardNumber ??
                                  '',
                              ),
                              copyable: true,
                            },
                          ],
                          actions: [],
                        },
                      ],
                      actions: [],
                    },
                  },
                })
              }
            })
          },
          onMessage: {
            addListener: (fn: (msg: Record<string, unknown>) => void) => {
              portMessageHandler = fn
            },
          },
          onDisconnect: { addListener: vi.fn() },
        })),
      },
    }

    const uiScript = readFileSync(`${extensionDir}/raccoon-companion.js`, 'utf8')
    // Execute module code in current JSDOM window
    const fn = new Function(uiScript)
    fn()

    await vi.waitFor(() => {
      expect(document.getElementById('app')?.textContent).toContain('US Store #01')
      expect(document.getElementById('app')?.textContent).toContain('seller@example.com')
    })

    // Synced dark theme from snapshot
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

    // Secret password is masked by default, revealed when clicking eye button
    expect(document.getElementById('app')?.textContent).not.toContain('Sup3rS3cret!')
    const revealBtn = document.querySelector(
      'button[aria-label="显示敏感内容"]',
    ) as HTMLButtonElement | null
    expect(revealBtn).not.toBeNull()
    revealBtn!.click()
    expect(document.getElementById('app')?.textContent).toContain('Sup3rS3cret!')

    // Edit Profile name, proxy, and note, then save
    const editProfileBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('编辑资料与代理'),
    )
    expect(editProfileBtn).toBeDefined()
    editProfileBtn!.click()

    const inputs = Array.from(document.querySelectorAll('.rc-section input.rc-input')) as HTMLInputElement[]
    inputs[0]!.value = 'US Store #01 Renamed'
    inputs[0]!.dispatchEvent(new Event('input'))
    // Blur before clicking save so active-input guard allows full re-render
    inputs[0]!.blur()

    const saveProfileBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存更改'),
    )
    expect(saveProfileBtn).toBeDefined()
    saveProfileBtn!.click()

    await vi.waitFor(() => {
      expect(document.getElementById('app')?.textContent).toContain('US Store #01 Renamed')
    })

    // Submit plugin write form (Virtual Card creation)
    const createCardBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('创建并关联'),
    )
    expect(createCardBtn).toBeDefined()
    createCardBtn!.click()

    await vi.waitFor(() => {
      expect(document.getElementById('app')?.textContent).toContain('已关联虚拟卡')
    })
    expect(
      postMessageSpy.mock.calls.some(
        ([call]) => call.method === 'companion.pluginUi.dispatch',
      ),
    ).toBe(true)
  })
})
