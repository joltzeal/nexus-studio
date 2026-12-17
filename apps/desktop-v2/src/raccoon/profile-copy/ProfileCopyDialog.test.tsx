import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserConnection, BrowserWindow } from '@nexus/contracts/browser'
import { loadLang, useLang } from '../../shared/i18n'
import { nativeCommandReason } from '../command-policy'
import { workspace } from '../store'
import { PROFILE_COPY_COMMAND } from './command'
import { useProfileCopy } from './store'
import { NativeProfileCopyDialog } from './ProfileCopyDialog'

const runtimeMock = vi.hoisted(() => ({ native: false }))

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>()
  return {
    ...actual,
    isNativeRaccoon: () => runtimeMock.native,
  }
})

const SHARD_ID = '11111111-1111-4111-8111-111111111111'
const CLOAK_ID = '44444444-4444-4444-8444-444444444444'
const SOURCE_ID = '22222222-2222-4222-8222-222222222222'
const PLAN_ID = '33333333-3333-4333-8333-333333333333'

const CAPABILITIES = {
  create: true,
  update: true,
  deleteEnvironment: true,
  attach: false,
  manualProxy: true,
  proxyPlugin: true,
  geoip: true,
  fingerprintSeed: true,
  kernelSelection: true,
  transfer: false,
  bookmarks: true,
  extensions: true,
}

const SHARD_CONNECTION: BrowserConnection = {
  id: SHARD_ID,
  providerId: 'shardbrowser',
  name: 'ShardBrowser',
  endpoint: '',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: 'local',
  scopeId: SHARD_ID,
  scopeConfirmed: true,
  enabled: true,
  revision: 1,
  capabilities: CAPABILITIES,
}

const CLOAK_CONNECTION: BrowserConnection = {
  id: CLOAK_ID,
  providerId: 'cloakbrowser',
  name: 'CloakBrowser',
  endpoint: '',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: 'local',
  scopeId: CLOAK_ID,
  scopeConfirmed: true,
  enabled: true,
  revision: 1,
  capabilities: { ...CAPABILITIES, transfer: true },
}

const SHARD_PROFILE: BrowserWindow = {
  id: SOURCE_ID,
  name: 'Shard Source',
  protected: false,
  temporary: false,
  providerId: 'shardbrowser',
  connectionId: SHARD_ID,
  providerProfileId: SOURCE_ID,
  origin: 'created',
  state: 'stopped',
  version: '141.0.0.1',
  kernelVersion: '141.0.0.1',
  proxy: null,
  proxyPlugin: null,
  proxyEndpoint: null,
  proxyMode: 'direct',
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

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>()
  return {
    ...actual,
    nativeApi: {
      call: vi.fn(),
    },
  }
})

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
  })
}

describe('NativeProfileCopyDialog & PROFILE_COPY_COMMAND', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await loadLang('zh')
    useLang.getState().setLang('zh')
    useProfileCopy.getState().close()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    workspace.state = {
      ...workspace.state,
      connections: [SHARD_CONNECTION],
      connectionId: SHARD_ID,
      profiles: [SHARD_PROFILE],
      folders: [],
      operations: [],
      loading: false,
      error: null,
      busy: new Set(),
    }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    runtimeMock.native = false
    useProfileCopy.getState().close()
    vi.restoreAllMocks()
  })

  it('enables includeCookies checkbox and forwards includeCookies: true to prepare', async () => {
    const { nativeApi } = await import('../api')
    const mockedCall = vi.mocked(nativeApi.call)
    mockedCall.mockImplementation(async (command: string) => {
      if (command === 'browser_folder_list') return []
      if (command === 'shardbrowser_kernel_status') {
        return {
          platform: 'darwin-arm64',
          installed: [{ version: '141.0.0.1', binaryPath: '/bin/shard' }],
          downloading: false,
          download: {
            phase: 'idle',
            label: null,
            receivedBytes: 0,
            totalBytes: null,
            percent: null,
            error: null,
          },
        }
      }
      if (command === 'browser_connection_probe') {
        return {
          connected: true,
          message: 'ok',
          scopeId: SHARD_ID,
          capabilities: CAPABILITIES,
        }
      }
      if (command === 'browser_window_copy_prepare') {
        return {
          planId: PLAN_ID,
          expiresAt: 9999999999,
          source: {
            id: SOURCE_ID,
            name: 'Shard Source',
            providerId: 'shardbrowser',
            connectionId: SHARD_ID,
            connectionName: 'ShardBrowser',
            state: 'stopped',
            kernelVersion: '141.0.0.1',
          },
          target: {
            connectionId: SHARD_ID,
            providerId: 'shardbrowser',
            connectionName: 'ShardBrowser',
            kernelVersion: '141.0.0.1',
            fingerprintId: 'preset-1',
            fingerprintLabel: '源 ShardBrowser 指纹',
            fingerprintPlatform: 'MacIntel',
            fingerprintGpu: 'Apple M3',
          },
          name: 'Shard Source 副本',
          notes: '',
          folder: { mode: 'root' },
          tags: [],
          proxy: { mode: 'direct', label: '直连' },
          includeCookies: true,
          fields: [
            {
              key: 'cookies',
              label: 'Cookie',
              disposition: 'direct',
              detail: '离线复制源 Profile Cookie（当前检测到 3 条）',
            },
          ],
          deferred: [],
          warnings: [],
        }
      }
      throw new Error(`unexpected ${command}`)
    })

    useProfileCopy.getState().open(SOURCE_ID)
    await act(async () => {
      root.render(<NativeProfileCopyDialog />)
    })
    await flush()

    const cookieCheckbox = document.body.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    expect(cookieCheckbox).not.toBeNull()
    expect(cookieCheckbox!.disabled).toBe(false)
    expect(cookieCheckbox!.checked).toBe(false)

    await act(async () => {
      cookieCheckbox!.click()
    })
    expect(cookieCheckbox!.checked).toBe(true)

    const buttons = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    const prepareBtn = buttons[buttons.length - 1]!
    expect(prepareBtn.disabled).toBe(false)

    await act(async () => {
      prepareBtn.click()
    })
    await flush()

    expect(mockedCall).toHaveBeenCalledWith('browser_window_copy_prepare', {
      input: expect.objectContaining({
        sourceId: SOURCE_ID,
        targetConnectionId: SHARD_ID,
        options: expect.objectContaining({
          includeCookies: true,
        }),
      }),
    })
  })

  it('rejects protected ShardBrowser profiles in PROFILE_COPY_COMMAND.when and allows stopped unsealed ShardBrowser profiles in nativeCommandReason', () => {
    runtimeMock.native = true
    expect(nativeCommandReason(PROFILE_COPY_COMMAND, { ids: [SOURCE_ID] })).toBeNull()

    workspace.state = {
      ...workspace.state,
      profiles: [{ ...SHARD_PROFILE, proxyMode: 'provider' }],
    }
    expect(nativeCommandReason(PROFILE_COPY_COMMAND, { ids: [SOURCE_ID] })).toContain(
      '代理',
    )

    workspace.state = {
      ...workspace.state,
      profiles: [{ ...SHARD_PROFILE, protected: true }],
    }
    expect(PROFILE_COPY_COMMAND.when?.({ ids: [SOURCE_ID] })).toBe(false)
    expect(nativeCommandReason(PROFILE_COPY_COMMAND, { ids: [SOURCE_ID] })).toContain(
      '密码',
    )
  })

  it('defaults to CloakBrowser target when copying from ShardBrowser and queries kernel_status', async () => {
    const { nativeApi } = await import('../api')
    const mockedCall = vi.mocked(nativeApi.call)
    workspace.state = {
      ...workspace.state,
      connections: [SHARD_CONNECTION, CLOAK_CONNECTION],
      connectionId: SHARD_ID,
      profiles: [SHARD_PROFILE],
    }

    mockedCall.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'browser_folder_list') {
        expect(args).toEqual({ connectionId: CLOAK_ID })
        return []
      }
      if (command === 'kernel_status') {
        return {
          cacheDir: '/tmp/cloak',
          platform: 'darwin-arm64',
          installed: [
            { version: '158.0.8127.36.1', binaryPath: '/tmp/cloak/chromium' },
          ],
          activationConfigured: true,
          download: {
            phase: 'idle',
            percent: null,
            downloadedMb: null,
            totalMb: null,
            attempt: null,
            version: null,
            requestedVersion: null,
            error: null,
          },
        }
      }
      if (command === 'browser_connection_probe') {
        expect(args).toEqual({ id: CLOAK_ID })
        return {
          connected: true,
          message: 'ok',
          scopeId: CLOAK_ID,
          capabilities: { ...CAPABILITIES, transfer: true },
        }
      }
      if (command === 'browser_window_copy_prepare') {
        return {
          planId: PLAN_ID,
          expiresAt: 9999999999,
          source: {
            id: SOURCE_ID,
            name: 'Shard Source',
            providerId: 'shardbrowser',
            connectionId: SHARD_ID,
            connectionName: 'ShardBrowser',
            state: 'stopped',
            kernelVersion: '141.0.0.1',
          },
          target: {
            connectionId: CLOAK_ID,
            providerId: 'cloakbrowser',
            connectionName: 'CloakBrowser',
            kernelVersion: '158.0.8127.36.1',
            fingerprintId: 'cloak-seed-regenerated',
            fingerprintLabel: 'CloakBrowser 种子指纹',
            fingerprintPlatform: 'macos',
            fingerprintGpu: '',
          },
          name: 'Shard Source 副本',
          notes: '',
          folder: { mode: 'root' },
          tags: [],
          proxy: { mode: 'direct', label: '直连' },
          includeCookies: true,
          fields: [],
          deferred: [],
          warnings: [],
        }
      }
      throw new Error(`unexpected ${command}`)
    })

    useProfileCopy.getState().open(SOURCE_ID)
    await act(async () => {
      root.render(<NativeProfileCopyDialog />)
    })
    await flush()

    const cookieCheckbox = document.body.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    await act(async () => {
      cookieCheckbox!.click()
    })

    const buttons = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    const prepareBtn = buttons[buttons.length - 1]!
    expect(prepareBtn.disabled).toBe(false)

    await act(async () => {
      prepareBtn.click()
    })
    await flush()

    expect(mockedCall).toHaveBeenCalledWith('browser_window_copy_prepare', {
      input: expect.objectContaining({
        sourceId: SOURCE_ID,
        targetConnectionId: CLOAK_ID,
        options: expect.objectContaining({
          includeCookies: true,
          kernelVersion: '158.0.8127.36.1',
        }),
      }),
    })
  })
})
