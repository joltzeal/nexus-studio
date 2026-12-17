import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserConnection, BrowserWindow } from '@nexus/contracts/browser'
import { command, reasonOf } from '../../features/commands'
import { ImportProfilesButton } from '../../features/manage-profiles'
import { loadLang, useLang } from '../../shared/i18n'
import { workspace } from '../store'
import { useAttachProfiles } from './store'
import { NativeAttachProfileDialog } from './AttachProfileDialog'

const runtimeMock = vi.hoisted(() => ({ native: false }))

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>()
  return {
    ...actual,
    isNativeRaccoon: () => runtimeMock.native,
  }
})

const BIT_CAPABILITIES = {
  create: true,
  update: true,
  deleteEnvironment: true,
  attach: true,
  manualProxy: true,
  proxyPlugin: true,
  geoip: true,
  fingerprintSeed: false,
  kernelSelection: false,
  transfer: false,
  bookmarks: false,
  extensions: false,
}

const BIT_CONNECTION: BrowserConnection = {
  id: 'conn-bitbrowser',
  providerId: 'bitbrowser',
  name: '比特浏览器',
  endpoint: 'http://127.0.0.1:54345',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: 'demo',
  scopeId: 'bit-scope-1',
  scopeConfirmed: true,
  enabled: true,
  revision: 1,
  capabilities: BIT_CAPABILITIES,
}

function makeWindow(id: string, providerProfileId: string, name: string): BrowserWindow {
  return {
    id,
    name,
    protected: false,
    temporary: false,
    providerId: 'bitbrowser',
    connectionId: 'conn-bitbrowser',
    providerProfileId,
    origin: 'attached',
    state: 'stopped',
    version: '134',
    kernelVersion: '134',
    proxy: null,
    proxyPlugin: null,
    proxyEndpoint: null,
    proxyMode: 'provider',
    groupId: null,
    createdAt: 1,
    lastOpenedAt: null,
    sortOrder: 1,
    settings: {
      platform: '其他',
      note: '',
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: null,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      extraLaunchArgs: '',
    },
  }
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
  })
}

describe('NativeAttachProfileDialog', () => {
  const originalApi = workspace.api
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await loadLang('zh')
    useLang.getState().setLang('zh')
    useAttachProfiles.getState().close()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    runtimeMock.native = false
    useAttachProfiles.getState().close()
    workspace.api = originalApi
  })

  it('discovers remote profiles, marks already attached ones, and attaches selected ids', async () => {
    const existing = makeWindow('uuid-existing', 'remote-1', 'Shop Alpha')
    const newlyAttached = makeWindow('uuid-new', 'remote-2', 'Shop Beta')
    const attachCalls: unknown[] = []

    workspace.api = {
      call: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === 'browser_connection_list') return [BIT_CONNECTION]
        if (command === 'browser_connection_probe') {
          return {
            connected: true,
            message: '已连接',
            scopeId: 'bit-scope-1',
            capabilities: BIT_CAPABILITIES,
          }
        }
        if (command === 'browser_window_list') {
          return attachCalls.length > 0 ? [existing, newlyAttached] : [existing]
        }
        if (command === 'browser_folder_list') return []
        if (command === 'browser_operation_list') return []
        if (command === 'browser_profile_discover') {
          return [
            {
              id: 'remote-1',
              name: 'Shop Alpha',
              kernelVersion: '134',
              createdAt: 10,
              providerConfig: {},
            },
            {
              id: 'remote-2',
              name: 'Shop Beta',
              kernelVersion: '135',
              createdAt: 11,
              providerConfig: {},
            },
          ]
        }
        if (command === 'browser_window_attach') {
          attachCalls.push(args)
          return [newlyAttached]
        }
        throw new Error(`unexpected command ${command}`)
      }),
    }

    await workspace.initialize('conn-bitbrowser')
    useAttachProfiles.getState().show()

    await act(async () => {
      root.render(<NativeAttachProfileDialog />)
    })
    await flush()

    expect(document.body.textContent).toContain('Shop Alpha')
    expect(document.body.textContent).toContain('Shop Beta')

    const checkboxes = [
      ...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ]
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0]?.disabled).toBe(true)
    expect(checkboxes[0]?.checked).toBe(true)
    expect(checkboxes[1]?.disabled).toBe(false)
    expect(checkboxes[1]?.checked).toBe(false)

    await act(async () => {
      checkboxes[1]!.click()
    })

    const submitButtons = [
      ...document.body.querySelectorAll<HTMLButtonElement>('button'),
    ].filter((btn) => btn.textContent?.includes('1'))
    expect(submitButtons.length).toBeGreaterThan(0)
    await act(async () => {
      submitButtons[submitButtons.length - 1]!.click()
    })
    await flush()

    expect(attachCalls).toEqual([
      {
        connectionId: 'conn-bitbrowser',
        profileIds: ['remote-2'],
      },
    ])
    expect(useAttachProfiles.getState().open).toBe(false)
  })

  it('allows profile.attachExisting through native command policy and renders empty-state attach button', async () => {
    runtimeMock.native = true
    workspace.api = {
      call: vi.fn(async (commandName: string) => {
        if (commandName === 'browser_connection_list') return [BIT_CONNECTION]
        if (commandName === 'browser_connection_probe') {
          return {
            connected: true,
            message: '已连接',
            scopeId: 'bit-scope-1',
            capabilities: BIT_CAPABILITIES,
          }
        }
        if (commandName === 'browser_window_list') return []
        if (commandName === 'browser_folder_list') return []
        if (commandName === 'browser_operation_list') return []
        throw new Error(`unexpected command ${commandName}`)
      }),
    }

    await workspace.initialize('conn-bitbrowser')
    const attachCmd = command('profile.attachExisting')
    expect(reasonOf(attachCmd, { ids: [] })).toBeNull()

    await act(async () => {
      root.render(<ImportProfilesButton />)
    })
    await flush()

    const btn = container.querySelector<HTMLButtonElement>('button')
    expect(btn).not.toBeNull()
    expect(btn?.disabled).toBe(false)

    await act(async () => {
      btn!.click()
    })
    await flush()

    expect(useAttachProfiles.getState().open).toBe(true)
  })
})
