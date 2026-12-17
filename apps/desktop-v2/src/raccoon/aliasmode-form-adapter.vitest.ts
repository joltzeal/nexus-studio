import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserConnection } from '@nexus/contracts/browser'
import { useExtensions } from '../entities/extension'
import { useProxy } from '../entities/proxy'
import { useTags } from '../entities/tag'
import {
  closeProfileForm,
  formTabs,
  patchAlias,
  patchForm,
  useProfileForm,
} from '../features/profile-form/model/useProfileForm'
import { openNativeProfileForm } from './profile-form-adapter'
import { saveAliasModeProfileForm, useAliasModeForm } from './aliasmode-form-adapter'
import { nativeApi } from './api'
import { nativeCommandReason, nativeCommandVisible } from './command-policy'
import { command } from '../features/commands'
import type { RaccoonWindow } from './profile-metadata'
import { activateNativeRaccoon } from './runtime'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'

activateNativeRaccoon()

vi.hoisted(() => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      location: { search: '' },
      __TAURI_INTERNALS__: {},
    }),
  )
})

const connectionId = 'builtin-aliasmode-chromium'
const initialWorkspace = workspace.state
const initialProxy = useProxy.getState()
const initialTags = useTags.getState()

const connection: BrowserConnection = {
  id: connectionId,
  providerId: 'aliasmode',
  name: 'AliasMode',
  endpoint: '',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: '',
  scopeId: connectionId,
  scopeConfirmed: true,
  enabled: true,
  revision: 1,
  capabilities: {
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
  },
}

const chromiumProfile: RaccoonWindow = {
  id: 'alias-chrome-1',
  name: 'Alias Chrome',
  protected: false,
  temporary: false,
  providerId: 'aliasmode',
  connectionId,
  providerProfileId: 'alias-chrome-1',
  origin: 'created',
  state: 'stopped',
  version: '159.0.7812.0-aliasmode.1',
  kernelVersion: '159.0.7812.0-aliasmode.1',
  proxy: null,
  proxyPlugin: null,
  proxyEndpoint: null,
  proxyMode: 'direct',
  groupId: null,
  createdAt: 1,
  lastOpenedAt: null,
  sortOrder: 0,
  settings: {
    platform: '其他',
    note: '',
    geoip: true,
    timezone: '',
    locale: '',
    viewport: 'default',
    fingerprintSeed: 123456,
    aliasEngine: 'chromium',
    operatingSystem: 'windows',
    cpuCores: 8,
    startUrl: 'https://example.com',
    extraLaunchArgs: '--disable-http2',
    aliasmode: {
      gpuMode: 'anchor',
      gpuAnchor: 'windows-d3d11-nvidia-0947761dfbe9',
      windowLabel: 'Shop-1',
    },
  },
}

const firefoxProfile: RaccoonWindow = {
  ...chromiumProfile,
  id: 'alias-ff-1',
  name: 'Alias Firefox',
  providerProfileId: 'alias-ff-1',
  version: 'aliasmode-runtime-156.0.1-beta.36-r4',
  kernelVersion: 'aliasmode-runtime-156.0.1-beta.36-r4',
  settings: {
    ...chromiumProfile.settings,
    aliasEngine: 'firefox',
    extraLaunchArgs: '',
    aliasmode: {
      webglVendor: 'NVIDIA Corporation',
      webglRenderer: 'NVIDIA GeForce RTX 3060/PCIe/SSE2',
      webrtc: 'block',
      doNotTrack: true,
      blockMedia: true,
    },
  },
}

beforeEach(() => {
  workspace.state = {
    ...initialWorkspace,
    connections: [connection],
    connectionId,
    profiles: [chromiumProfile, firefoxProfile],
    aliasChromiumKernels: null,
    aliasFirefoxKernels: null,
  }
  useProxy.setState({ proxies: [], reload: async () => {} })
  useTags.setState({ tags: [], byProfile: {}, reload: async () => {} })
  vi.spyOn(nativeTagApi, 'list').mockResolvedValue({ tags: [], by_profile: {} })
  vi.spyOn(workspace, 'createBlockReason').mockReturnValue(null)
})

afterEach(() => {
  closeProfileForm()
  useAliasModeForm.setState({
    connectionId: null,
    operationId: '',
    loading: false,
    kernelPreparing: false,
    error: null,
    fontPackStatus: null,
  })
  workspace.state = initialWorkspace
  useProxy.setState(initialProxy)
  useTags.setState(initialTags)
  vi.restoreAllMocks()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('AliasMode form adapter and command policy', () => {
  it('defaults create mode to Chromium and prepares the latest engine when none is installed', async () => {
    vi.spyOn(workspace, 'loadKernels').mockResolvedValue(undefined)
    const apiCall = vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd, args) => {
      if (cmd === 'aliasmode_font_pack_status') {
        return { hostOs: 'macos', packs: [] }
      }
      if (cmd === 'aliasmode_kernel_ensure') {
        expect(args).toEqual({ engine: 'chromium', version: null })
        return '159.0.7812.0-aliasmode.1'
      }
      return undefined
    })
    const create = vi.spyOn(workspace, 'create').mockImplementation(async (input) => ({
      ...chromiumProfile,
      ...input,
      id: 'created-chrome',
    }))

    await openNativeProfileForm({ mode: 'create' })
    expect(useProfileForm.getState()).toMatchObject({
      provider: 'aliasmode',
      status: 'idle',
      draft: {
        alias: {
          aliasEngine: 'chromium',
          kernel: '__latest',
        },
      },
    })

    patchForm({ name: 'New Chrome' })
    patchAlias({
      windowLabel: 'EU-01',
      closedLoopbackPorts: '9222,9333-9340',
      extraLaunchArgs: '--disable-http2',
    })

    expect(await saveAliasModeProfileForm()).toBe(true)
    expect(apiCall).toHaveBeenCalledWith('aliasmode_kernel_ensure', {
      engine: 'chromium',
      version: null,
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId,
        kernelVersion: '159.0.7812.0-aliasmode.1',
        settings: expect.objectContaining({
          aliasEngine: 'chromium',
          extraLaunchArgs: '--disable-http2',
          shardbrowser: null,
          aliasmode: expect.objectContaining({
            windowLabel: 'EU-01',
            closedLoopbackPorts: '9222,9333-9340',
          }),
        }),
      }),
    )
  })

  it('creates Firefox profiles with Firefox-only settings and clears extraLaunchArgs', async () => {
    vi.spyOn(workspace, 'loadKernels').mockResolvedValue(undefined)
    vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd) => {
      if (cmd === 'aliasmode_font_pack_status') return { hostOs: 'macos', packs: [] }
      if (cmd === 'aliasmode_kernel_ensure') {
        return 'aliasmode-runtime-156.0.1-beta.36-r4'
      }
      return undefined
    })
    const create = vi.spyOn(workspace, 'create').mockImplementation(async (input) => ({
      ...firefoxProfile,
      ...input,
      id: 'created-ff',
    }))

    await openNativeProfileForm({ mode: 'create' })
    patchForm({ name: 'New Firefox' })
    patchAlias({
      aliasEngine: 'firefox',
      kernel: '__latest',
      operatingSystem: 'windows',
      webglVendor: 'NVIDIA Corporation',
      webglRenderer: 'NVIDIA GeForce RTX 3060/PCIe/SSE2',
      webrtc: 'block',
      doNotTrack: true,
      blockMedia: true,
      extraLaunchArgs: '--should-be-dropped',
    })

    expect(await saveAliasModeProfileForm()).toBe(true)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        kernelVersion: 'aliasmode-runtime-156.0.1-beta.36-r4',
        settings: expect.objectContaining({
          aliasEngine: 'firefox',
          extraLaunchArgs: '',
          aliasmode: {
            webglVendor: 'NVIDIA Corporation',
            webglRenderer: 'NVIDIA GeForce RTX 3060/PCIe/SSE2',
            webrtc: 'block',
            doNotTrack: true,
            blockMedia: true,
          },
        }),
      }),
    )
  })

  it('preserves immutable engine, OS, seed, CPU cores, and GPU anchor during edit', async () => {
    vi.spyOn(nativeApi, 'call').mockResolvedValue({ hostOs: 'macos', packs: [] })
    const update = vi.spyOn(workspace, 'update').mockResolvedValue(undefined)

    await openNativeProfileForm({ mode: 'edit', id: chromiumProfile.id })
    patchAlias({
      aliasEngine: 'firefox',
      operatingSystem: 'linux',
      seed: '999999',
      cpuCores: '16',
      gpuMode: 'host',
      gpuAnchor: '',
      windowLabel: 'Updated-Label',
    })

    expect(await saveAliasModeProfileForm()).toBe(true)
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: chromiumProfile.id,
        settings: expect.objectContaining({
          aliasEngine: 'chromium',
          operatingSystem: 'windows',
          fingerprintSeed: 123456,
          cpuCores: 8,
          aliasmode: expect.objectContaining({
            gpuMode: 'anchor',
            gpuAnchor: 'windows-d3d11-nvidia-0947761dfbe9',
            windowLabel: 'Updated-Label',
          }),
        }),
      }),
    )
  })

  it('allows headless and CDP commands for AliasMode Chromium and blocks them for AliasMode Firefox', () => {
    expect(nativeCommandVisible(command('profile.startHeadless'))).toBe(true)
    for (const id of [
      'profile.copyCdp',
      'profile.showWindow',
      'profile.startHeadless',
    ] as const) {
      expect(
        nativeCommandReason(command(id), { ids: [chromiumProfile.id] }),
        `chromium ${id}`,
      ).toBeNull()
      expect(
        nativeCommandReason(command(id), { ids: [firefoxProfile.id] }),
        `firefox ${id}`,
      ).toBeTruthy()
    }
  })

  it('supports Chrome extensions on AliasMode Chromium and excludes them on AliasMode Firefox', async () => {
    const prevExtensions = useExtensions.getState()
    useExtensions.setState({
      status: 'ready',
      error: null,
      items: [
        {
          id: 'ext-shared',
          name: 'Shared Ext',
          version: '1.0.0',
          description: '',
          icon: '',
          path: '/ext/shared',
          size_bytes: 256,
          added_at: '@1',
          auto_add: true,
          folder_ids: [],
        },
      ],
    })
    try {
      vi.spyOn(workspace, 'loadKernels').mockResolvedValue(undefined)
      vi.spyOn(useExtensions.getState(), 'init').mockResolvedValue(undefined)
      vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd) => {
        if (cmd === 'aliasmode_font_pack_status') return { hostOs: 'macos', packs: [] }
        if (cmd === 'aliasmode_kernel_ensure') return '159.0.7812.0-aliasmode.1'
        return undefined
      })
      const create = vi.spyOn(workspace, 'create').mockResolvedValue(chromiumProfile)

      expect(formTabs('aliasmode', 'chromium')).toContain('extensions')
      expect(formTabs('aliasmode', 'firefox')).not.toContain('extensions')

      await openNativeProfileForm({ mode: 'create' })
      expect(useProfileForm.getState().draft?.form.extensions).toEqual(['ext-shared'])
      patchForm({ name: 'Alias Chrome Exts' })
      expect(await saveAliasModeProfileForm()).toBe(true)
      expect(create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          extensionIds: ['ext-shared'],
        }),
      )

      // Opening a Firefox profile directly on the extensions tab falls back to basics and loads no extensions.
      await openNativeProfileForm({
        mode: 'edit',
        id: firefoxProfile.id,
        tab: 'extensions',
      })
      expect(useProfileForm.getState().tab).toBe('basics')
      expect(useProfileForm.getState().draft?.form.extensions).toEqual([])
    } finally {
      useExtensions.setState(prevExtensions)
    }
  })
})
