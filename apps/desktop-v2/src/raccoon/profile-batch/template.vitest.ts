import { describe, expect, it } from 'vitest'
import type { BrowserConnection } from '@nexus/contracts/browser'
import type { FingerprintEntry } from '../../entities/fingerprint/model/types'
import { poolProxyChoice } from '../profile-proxy'
import type { RaccoonWindow } from '../profile-metadata'
import type { ProfileBatchContext } from './api'
import { buildBatchItemTemplates, initialBatchFields } from './template'

function makeConnection(
  providerId: BrowserConnection['providerId'],
): BrowserConnection {
  return {
    id: `conn-${providerId}`,
    providerId,
    name: providerId,
    endpoint: '',
    apiKey: null,
    defaultGroupId: null,
    scopeId: 'scope-1',
    scopeLabel: 'Scope',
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
      fingerprintSeed: providerId !== 'bitbrowser',
      kernelSelection: true,
      transfer: false,
      bookmarks:
        providerId === 'shardbrowser' ||
        providerId === 'cloakbrowser' ||
        providerId === 'aliasmode',
      extensions:
        providerId === 'shardbrowser' ||
        providerId === 'cloakbrowser' ||
        providerId === 'aliasmode',
    },
  }
}

function makeFingerprint(id: string, platform = 'MacIntel'): FingerprintEntry {
  return {
    id,
    label: `Preset ${id}`,
    platform,
    chrome: '140',
    gpu: `GPU ${id}`,
    tag_color: '#1783dc',
    builtin: true,
    payload: {
      navigator: {
        user_agent: `Mozilla/5.0 (${id}) Chrome/140.0.0.0 Safari/537.36`,
        platform,
        hardware_concurrency: 8,
        device_memory: 8,
      },
      screen: {
        width: 1440,
        height: 900,
        avail_width: 1440,
        avail_height: 875,
        refresh_rate: 60,
      },
      webgl: { renderer: `ANGLE (${id})` },
    },
  }
}

function makeContext(
  providerId: BrowserConnection['providerId'],
  overrides: Partial<ProfileBatchContext> = {},
): ProfileBatchContext {
  const connection = makeConnection(providerId)
  return {
    connection,
    probe: {
      connected: true,
      scopeId: 'scope-1',
      message: '',
      capabilities: { ...connection.capabilities },
    },
    profiles: [],
    operations: [],
    folders: [],
    proxies: [
      {
        id: 'lib-1',
        name: 'Lib 1',
        kind: 'socks5',
        host: '127.0.0.1',
        port: 1080,
        username: '',
        password: '',
        country: 'FR',
        notes: '',
      },
    ],
    kernels: ['140.0.0.1'],
    aliasKernels: { chromium: ['140.0.0.1-aliasmode.1'], firefox: [] },
    fingerprints: [
      makeFingerprint('fp-1', 'MacIntel'),
      makeFingerprint('fp-2', 'MacIntel'),
      makeFingerprint('fp-3', 'Win32'),
    ],
    licenseConfigured: true,
    warning: null,
    defaults: {
      timezone: 'auto',
      language: 'auto',
      webrtc: 'auto',
      doNotTrack: false,
      maximized: false,
    },
    ...overrides,
  }
}

describe('batch item templates with random fingerprints and multi-select proxies', () => {
  it('defaults to random fingerprints and assigns distinct ShardBrowser presets plus 1-to-1 proxies', async () => {
    const existingProfile: RaccoonWindow = {
      id: 'existing-1',
      name: 'Used',
      protected: false,
      temporary: false,
      providerId: 'shardbrowser',
      connectionId: 'conn-shardbrowser',
      providerProfileId: 'existing-1',
      origin: 'created',
      state: 'stopped',
      version: '140',
      kernelVersion: '140.0.0.1',
      proxy: null,
      proxyId: null,
      proxyPlugin: null,
      proxyEndpoint: null,
      proxyMode: 'direct',
      groupId: null,
      createdAt: 1,
      lastOpenedAt: null,
      sortOrder: 0,
      settings: {
        platform: 'Vinted',
        note: '',
        geoip: true,
        timezone: '',
        locale: '',
        viewport: 'default',
        fingerprintSeed: 123,
        aliasEngine: null,
        operatingSystem: 'host',
        cpuCores: null,
        startUrl: '',
        extraLaunchArgs: '',
        shardbrowser: { _meta: { gpu_preset_id: 'fp-1' } },
      },
    }
    const ctx = makeContext('shardbrowser', { profiles: [existingProfile] })
    const fields = initialBatchFields(ctx)
    expect(fields.fingerprintId).toBe('__random')
    expect(fields.proxyIds).toEqual([])

    fields.fingerprintId = '__random_all'
    fields.proxyIds = ['lib-1', poolProxyChoice(88)]

    let hwCall = 0
    const { itemTemplates } = await buildBatchItemTemplates(
      ctx,
      fields,
      2,
      { platform: 'Vinted' },
      {
        randomUint32: () => 0,
        enrichShardFingerprint: async () => ({
          hardware_concurrency: ++hwCall === 1 ? 10 : 16,
          device_memory: hwCall === 1 ? 8 : 32,
          platform_version: '14.5.0',
        }),
      },
    )

    expect(itemTemplates).toHaveLength(2)
    expect(itemTemplates[0]!.proxyId).toBe('lib-1')
    expect(itemTemplates[1]!.proxyEndpoint).toBe(88)

    const preset0 = (
      (itemTemplates[0]!.settings.shardbrowser as Record<string, unknown>)._meta as Record<
        string,
        unknown
      >
    ).gpu_preset_id
    const preset1 = (
      (itemTemplates[1]!.settings.shardbrowser as Record<string, unknown>)._meta as Record<
        string,
        unknown
      >
    ).gpu_preset_id
    expect(preset0).not.toBe(preset1)
    expect([preset0, preset1]).not.toContain('fp-1')
  })

  it('strips static fingerprint overrides in random mode while preserving them in __source mode', async () => {
    const sourceProfile: RaccoonWindow = {
      id: 'bit-template',
      name: 'Template',
      protected: false,
      temporary: false,
      providerId: 'bitbrowser',
      connectionId: 'conn-bitbrowser',
      providerProfileId: 'remote-1',
      origin: 'created',
      state: 'stopped',
      version: '130',
      kernelVersion: '130',
      proxy: null,
      proxyId: null,
      proxyPlugin: null,
      proxyEndpoint: null,
      proxyMode: 'direct',
      groupId: null,
      createdAt: 1,
      lastOpenedAt: null,
      sortOrder: 0,
      settings: {
        platform: 'Vinted',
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
        bitbrowser: {
          coreProduct: 'chrome',
          userAgent: 'PinnedUA/1.0',
          computerName: 'FIXED-PC',
          macAddr: 'AA-BB-CC-DD-EE-FF',
        },
      },
    }
    const ctx = makeContext('bitbrowser', { profiles: [sourceProfile], kernels: [] })
    const randomFields = {
      ...initialBatchFields(ctx),
      templateId: 'bit-template',
      fingerprintId: '__random' as const,
    }
    const { itemTemplates: randomized } = await buildBatchItemTemplates(
      ctx,
      randomFields,
      2,
    )
    expect(randomized[0]!.settings.bitbrowser).toEqual({
      coreProduct: 'chrome',
      randomFingerprint: true,
    })

    const sourceFields = {
      ...randomFields,
      fingerprintId: '__source' as const,
    }
    const { itemTemplates: preserved } = await buildBatchItemTemplates(
      ctx,
      sourceFields,
      1,
    )
    expect(preserved[0]!.settings.bitbrowser?.userAgent).toBe('PinnedUA/1.0')
    expect(preserved[0]!.settings.bitbrowser?.computerName).toBe('FIXED-PC')
  })

  it('applies workspace auto-add and folder extensions to CloakBrowser and AliasMode Chromium but not AliasMode Firefox', async () => {
    const extList = [
      {
        id: 'ext-auto',
        name: 'Auto',
        version: '1.0.0',
        description: '',
        icon: '',
        path: '/ext/auto',
        size_bytes: 100,
        added_at: '@1',
        auto_add: true,
        folder_ids: [],
      },
      {
        id: 'ext-folder',
        name: 'Folder',
        version: '1.0.0',
        description: '',
        icon: '',
        path: '/ext/folder',
        size_bytes: 100,
        added_at: '@1',
        auto_add: false,
        folder_ids: ['folder-1'],
      },
    ]

    const cloakCtx = makeContext('cloakbrowser', {
      kernels: ['156.0.8078.47.1'],
      folders: [
        {
          id: 'folder-1',
          connectionId: 'conn-cloakbrowser',
          name: 'Shop',
          note: '',
          windowCount: 0,
        },
      ],
      extensions: extList,
    })
    const { itemTemplates: cloakItems } = await buildBatchItemTemplates(
      cloakCtx,
      { ...initialBatchFields(cloakCtx), groupId: 'folder-1' },
      1,
    )
    expect(cloakItems[0]!.extensionIds).toEqual(['ext-auto', 'ext-folder'])

    const aliasCtx = makeContext('aliasmode', {
      aliasKernels: {
        chromium: ['159.0.7812.0-aliasmode.1'],
        firefox: ['aliasmode-runtime-156.0.1-beta.36-r4'],
      },
      folders: [
        {
          id: 'folder-1',
          connectionId: 'conn-aliasmode',
          name: 'Shop',
          note: '',
          windowCount: 0,
        },
      ],
      extensions: extList,
    })
    const { itemTemplates: aliasChromeItems } = await buildBatchItemTemplates(
      aliasCtx,
      { ...initialBatchFields(aliasCtx), aliasEngine: 'chromium', groupId: 'folder-1' },
      1,
    )
    expect(aliasChromeItems[0]!.extensionIds).toEqual(['ext-auto', 'ext-folder'])

    const { itemTemplates: aliasFirefoxItems } = await buildBatchItemTemplates(
      aliasCtx,
      { ...initialBatchFields(aliasCtx), aliasEngine: 'firefox', groupId: 'folder-1' },
      1,
    )
    expect(aliasFirefoxItems[0]!.extensionIds).toBeUndefined()
  })
})
