import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserConnection, BrowserWindow } from '@nexus/contracts/browser'
import { loadLang, useLang } from '../../shared/i18n'
import { nativeCommandReason, nativeCommandVisible } from '../command-policy'
import { workspace } from '../store'
import { PROFILE_CLEAR_LOCAL_DATA_COMMAND } from './command'
import { useProfileClearData } from './store'
import { NativeClearLocalDataDialog } from './ClearLocalDataDialog'

const runtimeMock = vi.hoisted(() => ({ native: false }))
const apiMock = vi.hoisted(() => ({
  call: vi.fn(),
}))
const toastMock = vi.hoisted(() => ({
  ok: vi.fn(),
  fail: vi.fn(),
}))

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>()
  return {
    ...actual,
    isNativeRaccoon: () => runtimeMock.native,
  }
})

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>()
  return {
    ...actual,
    nativeApi: {
      ...actual.nativeApi,
      call: apiMock.call,
    },
  }
})

vi.mock('../../shared/model/toast', () => ({
  toast: toastMock,
}))

const SHARD_ID = '11111111-1111-4111-8111-111111111111'
const BIT_ID = '44444444-4444-4444-8444-444444444444'
const PROFILE_ID = '22222222-2222-4222-8222-222222222222'
const OTHER_PROFILE_ID = '33333333-3333-4333-8333-333333333333'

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

const BIT_CONNECTION: BrowserConnection = {
  id: BIT_ID,
  providerId: 'bitbrowser',
  name: 'BitBrowser',
  endpoint: 'http://127.0.0.1:54345',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: 'local',
  scopeId: BIT_ID,
  scopeConfirmed: true,
  enabled: true,
  revision: 1,
  capabilities: { ...CAPABILITIES, attach: true, bookmarks: false, extensions: false },
}

const SHARD_PROFILE: BrowserWindow = {
  id: PROFILE_ID,
  name: 'Shard Demo',
  protected: false,
  temporary: false,
  providerId: 'shardbrowser',
  connectionId: SHARD_ID,
  providerProfileId: PROFILE_ID,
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
    geoip: false,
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

const SECOND_PROFILE: BrowserWindow = {
  ...SHARD_PROFILE,
  id: OTHER_PROFILE_ID,
  name: 'Shard Second',
  providerProfileId: OTHER_PROFILE_ID,
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setWorkspace(overrides: Partial<typeof workspace.state>) {
  workspace.state = {
    ...workspace.state,
    connections: [SHARD_CONNECTION, BIT_CONNECTION],
    connectionId: SHARD_ID,
    profiles: [SHARD_PROFILE, SECOND_PROFILE],
    folders: [],
    operations: [],
    loading: false,
    error: null,
    busy: new Set(),
    probe: null,
    ...overrides,
  }
}

function buttonByText(label: string): HTMLButtonElement {
  const buttons = Array.from(document.body.querySelectorAll('button'))
  const match = buttons.find((btn) => btn.textContent?.trim() === label)
  if (!match) {
    throw new Error(
      `Button "${label}" not found in: ${buttons.map((b) => b.textContent?.trim()).join(', ')}`,
    )
  }
  return match
}

function checkboxByLabel(label: string): HTMLInputElement {
  const labels = Array.from(document.body.querySelectorAll('label'))
  const match = labels.find((el) => el.textContent?.includes(label))
  const input = match?.querySelector('input[type="checkbox"]') as HTMLInputElement | null
  if (!input) {
    throw new Error(`Checkbox "${label}" not found`)
  }
  return input
}

describe('NativeClearLocalDataDialog & PROFILE_CLEAR_LOCAL_DATA_COMMAND', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    runtimeMock.native = true
    apiMock.call.mockReset()
    toastMock.ok.mockReset()
    toastMock.fail.mockReset()
    useProfileClearData.getState().close()
    await loadLang('zh')
    useLang.setState({ lang: 'zh' })
    setWorkspace({})
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    useProfileClearData.getState().close()
  })

  it('shows command only for single ShardBrowser profiles and blocks running/protected/busy', () => {
    expect(nativeCommandVisible(PROFILE_CLEAR_LOCAL_DATA_COMMAND)).toBe(true)
    expect(PROFILE_CLEAR_LOCAL_DATA_COMMAND.when!({ ids: [PROFILE_ID] } as never)).toBe(
      true,
    )
    expect(
      PROFILE_CLEAR_LOCAL_DATA_COMMAND.when!({
        ids: [PROFILE_ID, OTHER_PROFILE_ID],
      } as never),
    ).toBe(false)
    expect(
      nativeCommandReason(PROFILE_CLEAR_LOCAL_DATA_COMMAND, {
        ids: [PROFILE_ID],
      } as never),
    ).toBeNull()

    setWorkspace({
      profiles: [{ ...SHARD_PROFILE, state: 'running' }],
    })
    expect(
      nativeCommandReason(PROFILE_CLEAR_LOCAL_DATA_COMMAND, {
        ids: [PROFILE_ID],
      } as never),
    ).toBeTruthy()

    setWorkspace({
      profiles: [{ ...SHARD_PROFILE, protected: true }],
    })
    expect(
      nativeCommandReason(PROFILE_CLEAR_LOCAL_DATA_COMMAND, {
        ids: [PROFILE_ID],
      } as never),
    ).toBeTruthy()

    setWorkspace({
      busy: new Set([PROFILE_ID]),
    })
    expect(
      nativeCommandReason(PROFILE_CLEAR_LOCAL_DATA_COMMAND, {
        ids: [PROFILE_ID],
      } as never),
    ).toBeTruthy()

    setWorkspace({
      connectionId: BIT_ID,
      profiles: [{ ...SHARD_PROFILE, providerId: 'bitbrowser', connectionId: BIT_ID }],
    })
    expect(nativeCommandVisible(PROFILE_CLEAR_LOCAL_DATA_COMMAND)).toBe(false)
    expect(PROFILE_CLEAR_LOCAL_DATA_COMMAND.when!({ ids: [PROFILE_ID] } as never)).toBe(
      false,
    )
  })

  it('defaults cookies/cache/siteData on, disables submit when empty, and calls IPC cleanly', async () => {
    apiMock.call.mockResolvedValue({
      profileId: PROFILE_ID,
      removedEntries: 4,
      freedBytes: 2048,
      clearedScopes: ['cookies', 'cache', 'siteData'],
    })

    act(() => {
      useProfileClearData.getState().open(PROFILE_ID)
      root.render(<NativeClearLocalDataDialog />)
    })
    await flush()

    const cookies = checkboxByLabel('Cookie 与会话令牌')
    const cache = checkboxByLabel('缓存文件')
    const siteData = checkboxByLabel('站点本地存储')
    const history = checkboxByLabel('历史与会话记录')
    expect(cookies.checked).toBe(true)
    expect(cache.checked).toBe(true)
    expect(siteData.checked).toBe(true)
    expect(history.checked).toBe(false)

    // Uncheck all -> submit disabled
    await act(async () => {
      cookies.click()
    })
    await act(async () => {
      cache.click()
    })
    await act(async () => {
      siteData.click()
    })
    expect(cookies.checked).toBe(false)
    expect(cache.checked).toBe(false)
    expect(siteData.checked).toBe(false)
    expect(buttonByText('确认清理').getAttribute('aria-disabled')).toBe('true')
    expect(buttonByText('确认清理').hasAttribute('data-disabled')).toBe(true)

    // Re-check cookies/cache/siteData and submit
    await act(async () => {
      cookies.click()
    })
    await act(async () => {
      cache.click()
    })
    await act(async () => {
      siteData.click()
    })
    expect(buttonByText('确认清理').getAttribute('aria-disabled')).toBeNull()

    await act(async () => {
      buttonByText('确认清理').click()
    })
    await flush()

    expect(apiMock.call).toHaveBeenCalledWith('shardbrowser_profile_clear_local_data', {
      connectionId: SHARD_ID,
      profileId: PROFILE_ID,
      options: {
        cookies: true,
        cache: true,
        siteData: true,
        history: false,
      },
    })
    expect(toastMock.ok).toHaveBeenCalledTimes(1)
    expect(useProfileClearData.getState().profileId).toBeNull()
  })

  it('keeps dialog open and shows failure toast when IPC fails', async () => {
    apiMock.call.mockRejectedValue(new Error('profile busy'))

    act(() => {
      useProfileClearData.getState().open(PROFILE_ID)
      root.render(<NativeClearLocalDataDialog />)
    })
    await flush()

    await act(async () => {
      buttonByText('确认清理').click()
    })
    await flush()

    expect(toastMock.fail).toHaveBeenCalledWith({
      title: '清理本地数据失败',
      detail: expect.any(Error),
    })
    expect(useProfileClearData.getState().profileId).toBe(PROFILE_ID)
  })
})
