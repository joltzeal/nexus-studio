import { describe, expect, it } from 'vitest'
import {
  BrowserConnectionSchema,
  BrowserErrorSchema,
  BrowserPluginProxyUsageSchema,
  BrowserProfileTemplateSettingsSchema,
  BrowserWindowSchema,
  CopyPlanSchema,
  CreateBrowserWindowInputSchema,
  MoveBrowserWindowsGroupInputSchema,
  PrepareCopyProfileInputSchema,
  RemoteProfileSchema,
  ResolveBrowserOperationInputSchema,
  UpdateBrowserWindowInputSchema,
} from './browser.js'

const settings = {
  platform: 'Vinted',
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
}
const window = {
  id: 'window-1',
  name: 'attached',
  protected: false,
  temporary: false,
  providerId: 'adspower',
  connectionId: 'ads-1',
  providerProfileId: 'remote-1',
  origin: 'attached',
  state: 'unknown',
  version: '',
  kernelVersion: null,
  proxy: null,
  proxyPlugin: null,
  proxyEndpoint: null,
  proxyMode: 'provider',
  settings,
  groupId: null,
  createdAt: 1,
  lastOpenedAt: null,
  sortOrder: 2,
}
const input = {
  operationId: '15b41684-b179-46c9-a1b8-e1b66812dc33',
  connectionId: 'ads-1',
  name: 'new',
  proxyMode: 'provider',
  proxy: null,
  proxyPlugin: null,
  proxyEndpoint: null,
  settings,
  groupId: null,
  kernelVersion: null,
}

describe('browser boundary contracts', () => {
  const copyPlan = {
    planId: '7a9f2f18-4c78-4c4a-9f80-8d3a1a0a2d11',
    expiresAt: 1_800_000_000,
    source: {
      id: 'source-profile',
      name: 'Source profile',
      providerId: 'cloakbrowser',
      connectionId: 'builtin-cloakbrowser',
      connectionName: 'CloakBrowser',
      state: 'stopped',
    },
    target: {
      connectionId: 'builtin-shardbrowser',
      providerId: 'shardbrowser',
      connectionName: 'ShardBrowser',
      kernelVersion: '141.0.0.0',
      fingerprintId: 'win-nvidia',
      fingerprintLabel: 'Windows NVIDIA',
      fingerprintPlatform: 'Windows',
      fingerprintGpu: 'NVIDIA RTX 3060',
    },
    name: 'Source profile 副本',
    notes: '',
    folder: { mode: 'recreate', sourceName: 'Shop' },
    tags: [{ id: 'tag-1', name: 'Priority', color: 'blue' }],
    proxy: { mode: 'manual', label: '代理库 · Exit 1' },
    includeCookies: false,
    fields: [
      {
        key: 'userAgent',
        label: 'UA / Client Hints',
        disposition: 'regenerated',
        detail: '由目标模板与已安装内核重新生成',
      },
    ],
    deferred: [{ key: 'cookies', label: 'Cookie', reason: '接口尚未接入' }],
    warnings: ['噪声种子将按新 Profile 重新生成。'],
  }

  it('round-trips a cross-workspace copy plan', () => {
    expect(CopyPlanSchema.parse(copyPlan)).toEqual(copyPlan)
    expect(
      PrepareCopyProfileInputSchema.parse({
        sourceId: 'source-profile',
        targetConnectionId: 'builtin-shardbrowser',
        options: {
          name: null,
          folderId: null,
          recreateFolder: true,
          includeCookies: false,
          kernelVersion: '141.0.0.0',
        },
      }).options.recreateFolder,
    ).toBe(true)
  })

  it('rejects an unknown or malformed copy plan field', () => {
    expect(CopyPlanSchema.safeParse({ ...copyPlan, extra: true }).success).toBe(false)
    expect(
      CopyPlanSchema.safeParse({
        ...copyPlan,
        fields: [{ ...copyPlan.fields[0], disposition: 'copied' }],
      }).success,
    ).toBe(false)
    expect(CopyPlanSchema.safeParse({ ...copyPlan, includeCookies: 'no' }).success).toBe(
      false,
    )
  })

  it('accepts bounded CloakBrowser fingerprint overrides and rejects foreign keys', () => {
    const cloak = {
      platform: 'macos',
      gpuVendor: 'nvidia',
      screenWidth: 2560,
      screenHeight: 1440,
      webrtcIp: 'auto',
      noise: false,
      humanize: true,
      humanPreset: 'careful',
      licenseRoute: 'auto',
      colorScheme: 'dark',
      extensionPaths: ['/opt/extensions/ublock'],
    }
    expect(
      BrowserWindowSchema.parse({
        ...window,
        settings: { ...settings, cloakbrowser: cloak },
      }).settings.cloakbrowser,
    ).toEqual(cloak)
    expect(
      BrowserWindowSchema.parse({
        ...window,
        providerId: 'shardbrowser',
        connectionId: 'builtin-shardbrowser',
        settings: { ...settings, shardbrowserCamera: 'obs' },
      }).settings.shardbrowserCamera,
    ).toBe('obs')
    expect(
      BrowserProfileTemplateSettingsSchema.parse({ shardbrowserCamera: 'obs' })
        .shardbrowserCamera,
    ).toBe('obs')
    expect(
      BrowserWindowSchema.safeParse({
        ...window,
        settings: { ...settings, cloakbrowser: { ...cloak, brand: 'Acme' } },
      }).success,
    ).toBe(false)
    expect(
      BrowserWindowSchema.safeParse({
        ...window,
        settings: { ...settings, cloakbrowser: { ...cloak, screenWidth: 799 } },
      }).success,
    ).toBe(false)
    expect(
      BrowserWindowSchema.safeParse({
        ...window,
        settings: {
          ...settings,
          cloakbrowser: { platform: 'windows', screenWidth: 1920 },
        },
      }).success,
    ).toBe(false)
  })

  it('accepts bounded BitBrowser fingerprint overrides and rejects invalid values', () => {
    const bitbrowser = {
      os: 'Win32',
      osVersion: '11,10',
      webglRender: 'ANGLE (NVIDIA)',
      hardwareConcurrency: 16,
      deviceMemory: 8,
      resolutionWidth: 2560,
      resolutionHeight: 1440,
      devicePixelRatio: '1.5',
      canvas: '0',
      webGL: '0',
      webGLMeta: '0',
      timezoneOffset: 480,
      randomFingerprint: true,
    }
    expect(
      BrowserWindowSchema.parse({
        ...window,
        settings: { ...settings, bitbrowser },
      }).settings.bitbrowser,
    ).toEqual(bitbrowser)
    expect(
      BrowserWindowSchema.safeParse({
        ...window,
        settings: { ...settings, bitbrowser: { ...bitbrowser, deviceMemory: 12 } },
      }).success,
    ).toBe(false)
    expect(
      BrowserWindowSchema.safeParse({
        ...window,
        settings: {
          ...settings,
          bitbrowser: { ...bitbrowser, devicePixelRatio: '1.25' },
        },
      }).success,
    ).toBe(false)
  })

  it('accepts bounded Camoufox fingerprint settings and enforces paired overrides', () => {
    const camoufox = {
      webglVendor: 'NVIDIA Corporation',
      webglRenderer: 'NVIDIA GeForce RTX 3060/PCIe/SSE2',
      screenWidth: 1920,
      screenHeight: 1080,
      devicePixelRatio: '2',
      webrtc: 'auto',
      canvasNoise: 'auto',
      fontSpacingSeed: true,
      doNotTrack: true,
      globalPrivacyControl: false,
      latitude: '48.8566',
      longitude: '2.3522',
      accuracy: 25,
      ublockOrigin: false,
    }
    expect(
      BrowserWindowSchema.parse({
        ...window,
        providerId: 'camoufox',
        connectionId: 'builtin-camoufox',
        settings: { ...settings, operatingSystem: 'windows', cpuCores: 8, camoufox },
      }).settings.camoufox,
    ).toEqual(camoufox)
    for (const invalid of [
      { ...camoufox, extraKey: true },
      { ...camoufox, webglRenderer: undefined },
      { ...camoufox, screenHeight: undefined },
      { ...camoufox, longitude: undefined },
      { ...camoufox, latitude: '91.5', longitude: '2.3522' },
      { ...camoufox, devicePixelRatio: '1.25' },
      { ...camoufox, webrtc: 'tcp_only' },
    ]) {
      expect(
        BrowserWindowSchema.safeParse({
          ...window,
          providerId: 'camoufox',
          connectionId: 'builtin-camoufox',
          settings: { ...settings, camoufox: invalid },
        }).success,
      ).toBe(false)
    }
  })

  it('accepts bounded AliasMode Chromium and Firefox fingerprint overrides and rejects invalid combinations', () => {
    const aliasChromium = {
      screenWidth: 1920,
      screenHeight: 1080,
      latitude: '48.8566',
      longitude: '2.3522',
      accuracy: 40,
      windowLabel: 'Shop FR 01',
      gpuMode: 'anchor',
      gpuAnchor: 'windows-d3d11-nvidia-0947761dfbe9',
      gpuVendor: 'Google Inc. (NVIDIA)',
      gpuRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)',
      deviceMemory: 8,
      noise: false,
      webrtcIp: 'auto',
      webrtcUdp: 'block',
      closedLoopbackPorts: '9222,9333-9340',
      extensionPaths: ['/opt/extensions/ublock'],
    }
    expect(
      BrowserWindowSchema.parse({
        ...window,
        providerId: 'aliasmode',
        connectionId: 'builtin-aliasmode-chromium',
        settings: {
          ...settings,
          aliasEngine: 'chromium',
          operatingSystem: 'windows',
          cpuCores: 8,
          aliasmode: aliasChromium,
        },
      }).settings.aliasmode,
    ).toEqual(aliasChromium)

    const aliasFirefox = {
      screenWidth: 1440,
      screenHeight: 900,
      webglVendor: 'NVIDIA Corporation',
      webglRenderer: 'NVIDIA GeForce RTX 3060/PCIe/SSE2',
      devicePixelRatio: '2',
      webrtc: 'block',
      doNotTrack: true,
      blockMedia: true,
    }
    expect(
      BrowserWindowSchema.parse({
        ...window,
        providerId: 'aliasmode',
        connectionId: 'builtin-aliasmode-chromium',
        settings: {
          ...settings,
          aliasEngine: 'firefox',
          operatingSystem: 'linux',
          aliasmode: aliasFirefox,
        },
      }).settings.aliasmode,
    ).toEqual(aliasFirefox)

    for (const invalid of [
      { ...aliasChromium, extraKey: true },
      { ...aliasChromium, screenHeight: undefined },
      { ...aliasChromium, longitude: undefined },
      { ...aliasChromium, nativeFingerprint: true, gpuMode: 'anchor' },
      {
        ...aliasChromium,
        nativeFingerprint: true,
        gpuAnchor: 'windows-d3d11-nvidia-0947761dfbe9',
      },
      { ...aliasChromium, nativeFingerprint: true, deviceMemory: 8 },
      { ...aliasChromium, gpuAnchor: 'unknown-anchor' },
      { ...aliasChromium, closedLoopbackPorts: '9222,70000' },
      { ...aliasChromium, closedLoopbackPorts: '9340-9333' },
      { ...aliasFirefox, webglRenderer: undefined },
      { ...aliasFirefox, devicePixelRatio: '1.25' },
      { ...aliasFirefox, webrtc: 'direct' },
    ]) {
      expect(
        BrowserWindowSchema.safeParse({
          ...window,
          providerId: 'aliasmode',
          connectionId: 'builtin-aliasmode-chromium',
          settings: { ...settings, aliasEngine: 'chromium', aliasmode: invalid },
        }).success,
      ).toBe(false)
    }
  })

  it('requires a scoped, nonempty and unique batch of window UUIDs for moving groups', () => {
    const move = {
      connectionId: 'ads-1',
      ids: [input.operationId],
      groupId: 'ddaa515f-1af3-4a5b-9405-73a18f54ac8d',
    }
    expect(MoveBrowserWindowsGroupInputSchema).toBeDefined()
    expect(MoveBrowserWindowsGroupInputSchema.parse(move)).toEqual(move)
    expect(
      MoveBrowserWindowsGroupInputSchema.parse({ ...move, groupId: null }).groupId,
    ).toBeNull()
    for (const invalid of [
      { ...move, connectionId: '' },
      { ...move, ids: [] },
      { ...move, ids: [input.operationId, input.operationId] },
      { ...move, ids: ['vendor-profile'] },
      { ...move, groupId: 'ungrouped' },
      { ...move, groupId: undefined },
      { ...move, settings },
    ]) {
      expect(MoveBrowserWindowsGroupInputSchema.safeParse(invalid).success).toBe(false)
    }
  })

  it('accepts only explicitly confirmed association and abandonment resolutions', () => {
    expect(ResolveBrowserOperationInputSchema).toBeDefined()
    const associate = {
      id: input.operationId,
      action: 'associate',
      providerProfileId: 'official-1',
      confirmed: true,
    }
    const abandon = { id: input.operationId, action: 'abandon', confirmed: true }
    expect(ResolveBrowserOperationInputSchema.parse(associate)).toEqual(associate)
    expect(ResolveBrowserOperationInputSchema.parse(abandon)).toEqual(abandon)
    for (const invalid of [
      { ...associate, id: 'name-seed' },
      { ...associate, providerProfileId: '' },
      { ...associate, providerProfileId: undefined },
      { ...associate, confirmed: false },
      { ...associate, confirmed: undefined },
      { ...associate, windowId: 'other' },
      { ...associate, operationId: input.operationId },
      { ...abandon, providerProfileId: 'official-1' },
      { ...abandon, confirmed: 'true' },
      { ...abandon, action: 'retry' },
      { action: 'abandon', confirmed: true },
    ]) {
      expect(ResolveBrowserOperationInputSchema.safeParse(invalid).success).toBe(false)
    }
  })

  it('accepts explicit unknown state, unknown version and provider-owned proxy', () => {
    expect(BrowserWindowSchema.parse(window)).toEqual(window)
  })

  it('rejects legacy, missing and extra window fields without defaults', () => {
    for (const key of Object.keys(window)) {
      const missing = { ...window } as Record<string, unknown>
      delete missing[key]
      expect(BrowserWindowSchema.safeParse(missing).success, key).toBe(false)
    }
    for (const value of [
      { ...window, running: false },
      { ...window, state: 'ready' },
      { ...window, settings: { ...settings, extra: true } },
      { ...window, sortOrder: 1.5 },
    ]) {
      expect(BrowserWindowSchema.safeParse(value).success).toBe(false)
    }
  })

  it('requires an operation UUID for creation and forbids rebinding on edit', () => {
    expect(CreateBrowserWindowInputSchema.parse(input)).toEqual(input)
    expect(
      CreateBrowserWindowInputSchema.safeParse({ ...input, operationId: 'name-seed' })
        .success,
    ).toBe(false)
    const { operationId, connectionId, kernelVersion, ...fields } = input
    expect(operationId).toBe('15b41684-b179-46c9-a1b8-e1b66812dc33')
    expect(connectionId).toBe('ads-1')
    expect(kernelVersion).toBeNull()
    const edit = { id: 'window-1', ...fields }
    expect(UpdateBrowserWindowInputSchema.parse(edit)).toEqual(edit)
    expect(
      UpdateBrowserWindowInputSchema.safeParse({ ...edit, connectionId: 'other' })
        .success,
    ).toBe(false)
    expect(
      UpdateBrowserWindowInputSchema.safeParse({ ...edit, kernelVersion: null }).success,
    ).toBe(false)
  })

  it('requires complete connection capabilities and nullable fields', () => {
    const capabilities = {
      create: true,
      update: false,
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
    const connection = {
      id: 'ads-1',
      providerId: 'adspower',
      name: 'AdsPower',
      endpoint: 'http://localhost:50325',
      apiKey: null,
      defaultGroupId: null,
      scopeLabel: 'workspace',
      scopeId: null,
      scopeConfirmed: false,
      enabled: false,
      revision: 1,
      capabilities,
    }
    expect(BrowserConnectionSchema.parse(connection)).toEqual(connection)
    expect(
      BrowserConnectionSchema.safeParse({
        ...connection,
        capabilities: { ...capabilities, extra: true },
      }).success,
    ).toBe(false)
    expect(
      BrowserConnectionSchema.safeParse({ ...connection, apiKey: undefined }).success,
    ).toBe(false)
  })

  it('defaults bookmarks and extensions capabilities to false and accepts extensionIds on windows', () => {
    const legacyCaps = {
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
    }
    const parsedConn = BrowserConnectionSchema.parse({
      id: 'builtin-cloakbrowser',
      providerId: 'cloakbrowser',
      name: 'CloakBrowser',
      endpoint: '',
      apiKey: null,
      defaultGroupId: null,
      scopeLabel: '',
      scopeId: 'builtin-cloakbrowser',
      scopeConfirmed: true,
      enabled: true,
      revision: 1,
      capabilities: legacyCaps,
    })
    expect(parsedConn.capabilities.bookmarks).toBe(false)
    expect(parsedConn.capabilities.extensions).toBe(false)

    const withExts = BrowserWindowSchema.parse({
      ...window,
      providerId: 'cloakbrowser',
      connectionId: 'builtin-cloakbrowser',
      extensionIds: ['raccoon-companion', 'ext_1'],
    })
    expect(withExts.extensionIds).toEqual(['raccoon-companion', 'ext_1'])
    expect(
      CreateBrowserWindowInputSchema.parse({
        ...input,
        extensionIds: ['raccoon-companion'],
      }).extensionIds,
    ).toEqual(['raccoon-companion'])
    expect(
      UpdateBrowserWindowInputSchema.parse({
        id: 'window-1',
        name: 'edited',
        proxyMode: 'direct',
        proxy: null,
        proxyPlugin: null,
        proxyEndpoint: null,
        settings,
        groupId: null,
        extensionIds: ['ext-1'],
      }).extensionIds,
    ).toEqual(['ext-1'])
    expect(
      CreateBrowserWindowInputSchema.safeParse({
        ...input,
        extensionIds: ['bad\nid'],
      }).success,
    ).toBe(false)
  })

  it('preserves opaque remote provider snapshots but rejects a non-object config', () => {
    const remote = {
      id: 'official-1',
      name: 'existing',
      kernelVersion: null,
      createdAt: null,
      providerConfig: { fingerprint: { vendorField: true } },
    }
    expect(RemoteProfileSchema.parse(remote)).toEqual(remote)
    expect(RemoteProfileSchema.safeParse({ ...remote, providerConfig: [] }).success).toBe(
      false,
    )
  })

  it('validates structured desktop errors', () => {
    expect(
      BrowserErrorSchema.parse({
        code: 'operation_uncertain',
        message: 'Check the operation before retrying',
        retryable: false,
      }),
    ).toEqual({
      code: 'operation_uncertain',
      message: 'Check the operation before retrying',
      retryable: false,
    })
    expect(
      BrowserErrorSchema.safeParse({ code: 'unavailable', message: 'offline' }).success,
    ).toBe(false)
  })

  it('accepts printable plugin proxy IDs in template settings and rejects control characters', () => {
    for (const proxyId of [
      'plugin:studio.proxy-pool:default',
      'plugin:studio.proxy-pool:exit-node-1',
    ]) {
      expect(BrowserProfileTemplateSettingsSchema.parse({ proxyId }).proxyId).toBe(
        proxyId,
      )
    }
    for (const proxyId of [
      'plugin:studio.proxy-pool:bad\n',
      'plugin:studio.proxy-pool:\u0000',
      'plugin:studio.proxy-pool:\u001f',
      'plugin:studio.proxy-pool:\u007f',
      'x'.repeat(129),
    ]) {
      expect(BrowserProfileTemplateSettingsSchema.safeParse({ proxyId }).success).toBe(
        false,
      )
    }
  })

  it('validates optional first-class color, pinned, and tagIds across window schemas', () => {
    const edit = {
      id: 'window-1',
      name: input.name,
      proxyMode: input.proxyMode,
      proxy: input.proxy,
      proxyPlugin: input.proxyPlugin,
      proxyEndpoint: input.proxyEndpoint,
      settings: input.settings,
      groupId: input.groupId,
    }

    for (const color of ['#abc', '#A1b2C3', null]) {
      expect(BrowserWindowSchema.parse({ ...window, color }).color).toBe(color)
      expect(CreateBrowserWindowInputSchema.parse({ ...input, color }).color).toBe(color)
      expect(UpdateBrowserWindowInputSchema.parse({ ...edit, color }).color).toBe(color)
    }
    for (const badColor of ['', '#12', '#1234', '#12345', '#1234567', '#ggg', 'red']) {
      expect(BrowserWindowSchema.safeParse({ ...window, color: badColor }).success).toBe(
        false,
      )
      expect(
        CreateBrowserWindowInputSchema.safeParse({ ...input, color: badColor }).success,
      ).toBe(false)
      expect(
        UpdateBrowserWindowInputSchema.safeParse({ ...edit, color: badColor }).success,
      ).toBe(false)
    }

    for (const pinned of [true, false]) {
      expect(BrowserWindowSchema.parse({ ...window, pinned }).pinned).toBe(pinned)
      expect(CreateBrowserWindowInputSchema.parse({ ...input, pinned }).pinned).toBe(
        pinned,
      )
      expect(UpdateBrowserWindowInputSchema.parse({ ...edit, pinned }).pinned).toBe(
        pinned,
      )
    }
    expect(BrowserWindowSchema.safeParse({ ...window, pinned: 'yes' }).success).toBe(
      false,
    )

    const validTags = ['tag-1', 'Priority_2', 'x'.repeat(128)]
    expect(BrowserWindowSchema.parse({ ...window, tagIds: validTags }).tagIds).toEqual(
      validTags,
    )
    expect(CreateBrowserWindowInputSchema.parse({ ...input, tagIds: [] }).tagIds).toEqual(
      [],
    )
    expect(
      UpdateBrowserWindowInputSchema.parse({ ...edit, tagIds: validTags }).tagIds,
    ).toEqual(validTags)

    for (const badTagIds of [
      [''],
      ['x'.repeat(129)],
      ['bad\ntag'],
      ['bad\u0000tag'],
      ['bad\u001ftag'],
      ['bad\u007ftag'],
      Array.from({ length: 65 }, (_, index) => `tag-${index}`),
    ]) {
      expect(
        BrowserWindowSchema.safeParse({ ...window, tagIds: badTagIds }).success,
      ).toBe(false)
      expect(
        CreateBrowserWindowInputSchema.safeParse({ ...input, tagIds: badTagIds }).success,
      ).toBe(false)
      expect(
        UpdateBrowserWindowInputSchema.safeParse({ ...edit, tagIds: badTagIds }).success,
      ).toBe(false)
    }
  })

  it('validates plugin proxy usage entries', () => {
    const explicitEndpoint = {
      id: 'window-1',
      name: 'Shop 1',
      connectionId: 'ads-1',
      endpoint: 7,
      followsDefault: false,
    }
    const defaultEndpoint = {
      id: 'window-2',
      name: 'Shop 2',
      connectionId: 'ads-1',
      endpoint: null,
      followsDefault: true,
    }
    expect(BrowserPluginProxyUsageSchema.parse(explicitEndpoint)).toEqual(
      explicitEndpoint,
    )
    expect(BrowserPluginProxyUsageSchema.parse(defaultEndpoint)).toEqual(defaultEndpoint)
    for (const invalid of [
      { ...explicitEndpoint, id: '' },
      { ...explicitEndpoint, connectionId: '' },
      { ...explicitEndpoint, endpoint: 0 },
      { ...explicitEndpoint, endpoint: -1 },
      { ...explicitEndpoint, endpoint: 1.5 },
      { ...explicitEndpoint, followsDefault: 'false' },
      { ...explicitEndpoint, extra: true },
    ]) {
      expect(BrowserPluginProxyUsageSchema.safeParse(invalid).success).toBe(false)
    }
  })
})
