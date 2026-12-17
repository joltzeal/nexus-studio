import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserConnection } from '@nexus/contracts/browser'
import { useFingerprint, type FingerprintEntry } from '../entities/fingerprint'
import { useProfile } from '../entities/profile'
import { useProxy } from '../entities/proxy'
import { useTags } from '../entities/tag'
import { useGpuCompat } from '../shared/model/gpuCompat'
import { command } from '../features/commands'
import {
  closeProfileForm,
  patchAlias,
  patchBit,
  patchCamoufox,
  patchCloak,
  setBatchCount,
  setBatchPrefix,
  useProfileForm,
} from '../features/profile-form/model/useProfileForm'
import { saveAliasModeProfileForm } from './aliasmode-form-adapter'
import { nativeApi } from './api'
import { saveBitProfileForm } from './bit-form-adapter'
import { saveCamoufoxProfileForm } from './camoufox-form-adapter'
import { saveCloakProfileForm } from './cloak-form-adapter'
import { nativeCommandReason } from './command-policy'
import { nativeFingerprintApi } from './fingerprint-api'
import { saveOtherProfileForm } from './other-provider-form-adapter'
import { openNativeProfileForm, saveNativeProfileForm } from './profile-form-adapter'
import type { RaccoonCreateWindowInput, RaccoonWindow } from './profile-metadata'
import { nativeProfileTemplateApi } from './profile-template-api'
import { activateNativeRaccoon } from './runtime'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'

vi.hoisted(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
})

const initialWorkspace = workspace.state
const initialFingerprint = useFingerprint.getState()
const initialGpuCompat = useGpuCompat.getState()
const initialProfile = useProfile.getState()
const initialProxy = useProxy.getState()
const initialTags = useTags.getState()

function makeConnection(
  providerId: BrowserConnection['providerId'],
  id = `builtin-${providerId}`,
): BrowserConnection {
  return {
    id,
    providerId,
    name: providerId,
    endpoint: providerId === 'bitbrowser' ? 'http://127.0.0.1:54345' : '',
    apiKey: null,
    defaultGroupId: null,
    scopeLabel: '',
    scopeId: id,
    scopeConfirmed: true,
    enabled: true,
    revision: 1,
    capabilities: {
      create: true,
      update: providerId !== 'adspower',
      deleteEnvironment: true,
      attach: providerId === 'bitbrowser' || providerId === 'adspower',
      manualProxy: true,
      proxyPlugin: providerId !== 'adspower',
      geoip: true,
      fingerprintSeed: providerId !== 'bitbrowser' && providerId !== 'adspower',
      kernelSelection: providerId !== 'adspower',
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

function makeWindow(
  overrides: Partial<RaccoonWindow> & {
    id: string
    name: string
    providerId: BrowserConnection['providerId']
    connectionId: string
  },
): RaccoonWindow {
  return {
    protected: false,
    temporary: false,
    providerProfileId: overrides.id,
    origin: 'created',
    state: 'stopped',
    version: '140.0.0.1',
    kernelVersion: '140.0.0.1',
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
      fingerprintSeed: null,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      extraLaunchArgs: '',
      ...overrides.settings,
    },
    ...overrides,
  }
}

function makeShardFingerprint(id: string, platform = 'MacIntel'): FingerprintEntry {
  return {
    id,
    label: `GPU ${id}`,
    platform,
    chrome: '140',
    gpu: `Apple ${id}`,
    tag_color: '#1783dc',
    builtin: true,
    payload: {
      navigator: {
        user_agent: `Mozilla/5.0 (${id}) Chrome/140.0.0.0 Safari/537.36`,
        platform,
        hardware_concurrency: 8,
        device_memory: 16,
      },
      screen: { width: 1440, height: 900, avail_width: 1440, avail_height: 875, refresh_rate: 60 },
      webgl: { renderer: `ANGLE (${id})` },
    },
  }
}

async function waitForDraft() {
  for (let i = 0; i < 40; i++) {
    if (useProfileForm.getState().draft) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for profile form draft')
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(useProxy.getState(), 'reload').mockResolvedValue()
  vi.spyOn(useTags.getState(), 'reload').mockResolvedValue()
  vi.spyOn(nativeTagApi, 'list').mockResolvedValue({ tags: [], by_profile: {} })
  vi.spyOn(workspace, 'loadKernels').mockResolvedValue()
  vi.spyOn(workspace, 'refresh').mockResolvedValue()
})

afterEach(() => {
  closeProfileForm()
  workspace.state = initialWorkspace
  useFingerprint.setState(initialFingerprint)
  useGpuCompat.setState(initialGpuCompat)
  useProfile.setState(initialProfile)
  useProxy.setState(initialProxy)
  useTags.setState(initialTags)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

it('ShardBrowser batch create assigns distinct non-repeating fingerprints, seeds, names, and operationIds', async () => {
  const conn = makeConnection('shardbrowser')
  const existing = makeWindow({
    id: 'existing-1',
    name: 'Batch-01',
    providerId: 'shardbrowser',
    connectionId: conn.id,
    settings: {
      platform: '其他',
      note: '',
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: 12345,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      extraLaunchArgs: '',
      shardbrowser: { _meta: { gpu_preset_id: 'fp-1' } },
    },
  })
  const library = [
    makeShardFingerprint('fp-1', 'MacIntel'),
    makeShardFingerprint('fp-2', 'MacIntel'),
    makeShardFingerprint('fp-3', 'MacIntel'),
    makeShardFingerprint('fp-4', 'MacIntel'),
  ]
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [existing],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    kernels: {
      platform: 'macos-arm64',
      installed: [{ version: '140.0.0.1', binaryPath: '/bin/shard' }],
      downloading: false,
      download: {
        phase: 'idle',
        label: null,
        receivedBytes: 0,
        totalBytes: null,
        percent: null,
        error: null,
      },
    },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  vi.spyOn(nativeFingerprintApi, 'list').mockResolvedValue(library)
  let enrichSeq = 0
  vi.spyOn(nativeFingerprintApi, 'enrich').mockImplementation(async () => ({
    hardware_concurrency: [4, 8, 12, 16][enrichSeq++ % 4],
    device_memory: [8, 16][enrichSeq % 2],
    platform_version: `14.${enrichSeq}.0`,
  }))
  vi.spyOn(nativeProfileTemplateApi, 'list').mockResolvedValue([])
  vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd) => {
    if (cmd === 'shardbrowser_kernel_ensure') return '140.0.0.1'
    if (cmd === 'workbench_settings_get') {
      return {
        language: 'zh',
        singleKeyShortcuts: true,
        startMinimized: false,
        closeBehavior: 'hide',
        profileDefaults: {
          timezone: 'auto',
          language: 'auto',
          webrtc: 'auto',
          doNotTrack: false,
          maximized: false,
        },
        geoCustomUrl: '',
        stunServer: '',
        shardbrowserLaunchArgAllowlist: '',
      }
    }
    return null
  })
  const createdInputs: RaccoonCreateWindowInput[] = []
  vi.spyOn(workspace, 'create').mockImplementation(async (input) => {
    createdInputs.push(input)
    return makeWindow({
      id: `created-${createdInputs.length}`,
      name: input.name,
      providerId: 'shardbrowser',
      connectionId: conn.id,
      kernelVersion: input.kernelVersion,
      settings: input.settings,
    })
  })

  await openNativeProfileForm({ mode: 'create', batch: true })
  await waitForDraft()
  expect(useProfileForm.getState().batch).toBe(true)
  setBatchCount('3')
  setBatchPrefix('Batch')

  const ok = await saveNativeProfileForm()
  expect(ok).toBe(true)
  expect(createdInputs).toHaveLength(3)

  // Names avoid collision with existing "Batch-01" and stay unique.
  expect(createdInputs.map((c) => c.name)).toEqual(['Batch-01-2', 'Batch-02', 'Batch-03'])

  // Distinct operationIds, distinct seeds avoiding existing 12345, distinct gpu_preset_id preferring unused fp-2..fp-4.
  expect(new Set(createdInputs.map((c) => c.operationId)).size).toBe(3)
  const seeds = createdInputs.map((c) => c.settings.fingerprintSeed)
  expect(new Set(seeds).size).toBe(3)
  expect(seeds).not.toContain(12345)
  const presetIds = createdInputs.map(
    (c) => (c.settings.shardbrowser as { _meta: { gpu_preset_id: string } })._meta.gpu_preset_id,
  )
  expect(new Set(presetIds).size).toBe(3)
  expect(presetIds).not.toContain('fp-1')
})

it('CloakBrowser batch create strips pinned seed/nativeFingerprint, allocates unique seeds, and pins first kernel version', async () => {
  const conn = makeConnection('cloakbrowser')
  const existing = makeWindow({
    id: 'cloak-existing',
    name: 'Existing',
    providerId: 'cloakbrowser',
    connectionId: conn.id,
    settings: {
      platform: '其他',
      note: '',
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: 42069,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      extraLaunchArgs: '',
    },
  })
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [existing],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  const createdInputs: RaccoonCreateWindowInput[] = []
  vi.spyOn(workspace, 'create').mockImplementation(async (input) => {
    createdInputs.push(input)
    return makeWindow({
      id: `cloak-${createdInputs.length}`,
      name: input.name,
      providerId: 'cloakbrowser',
      connectionId: conn.id,
      kernelVersion: '156.0.8078.47.1',
      settings: input.settings,
    })
  })

  await openNativeProfileForm({ mode: 'create', batch: true })
  await waitForDraft()
  patchCloak({ seed: '42069', nativeFingerprint: true, timezone: 'Europe/London' })
  setBatchCount('4')
  setBatchPrefix('Cloak')

  const ok = await saveCloakProfileForm()
  expect(ok).toBe(true)
  expect(createdInputs).toHaveLength(4)

  const seeds = createdInputs.map((c) => c.settings.fingerprintSeed)
  expect(new Set(seeds).size).toBe(4)
  for (const seed of seeds) {
    expect(seed).toBeGreaterThanOrEqual(10_000)
    expect(seed).toBeLessThanOrEqual(99_999)
    expect(seed).not.toBe(42069)
  }
  // nativeFingerprint must not leak into batch configs.
  for (const input of createdInputs) {
    expect(input.settings.cloakbrowser?.nativeFingerprint).toBeUndefined()
    expect(input.settings.timezone).toBe('Europe/London')
  }
  // First item requests latest (null), subsequent items pin the resolved version.
  expect(createdInputs[0]!.kernelVersion).toBeNull()
  expect(createdInputs.slice(1).map((c) => c.kernelVersion)).toEqual([
    '156.0.8078.47.1',
    '156.0.8078.47.1',
    '156.0.8078.47.1',
  ])
})

it('BitBrowser batch create strips fixed per-device identity fields and handles partial failure honestly', async () => {
  const conn = makeConnection('bitbrowser')
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  const createdInputs: RaccoonCreateWindowInput[] = []
  vi.spyOn(workspace, 'create').mockImplementation(async (input) => {
    if (createdInputs.length === 2) {
      throw new Error('BitBrowser rate limit')
    }
    createdInputs.push(input)
    return makeWindow({
      id: `bit-${createdInputs.length}`,
      name: input.name,
      providerId: 'bitbrowser',
      connectionId: conn.id,
      kernelVersion: input.kernelVersion,
      settings: input.settings,
    })
  })

  await openNativeProfileForm({ mode: 'create', batch: true })
  await waitForDraft()
  patchBit({
    userAgent: 'Fixed UA',
    gpuVendor: 'Fixed Vendor',
    gpuRenderer: 'Fixed Renderer',
    computerName: 'FIXED-PC',
    macAddr: '00:11:22:33:44:55',
    hostIp: '10.0.0.2',
    timezone: 'Europe/Paris',
  })
  setBatchCount('5')
  setBatchPrefix('Bit')

  const ok = await saveBitProfileForm()
  expect(ok).toBe(false)
  expect(createdInputs).toHaveLength(2)

  // Fixed per-device identity fields were stripped so BitBrowser randomizes every profile.
  for (const input of createdInputs) {
    expect(input.settings.bitbrowser?.userAgent).toBeUndefined()
    expect(input.settings.bitbrowser?.webglManufacturer).toBeUndefined()
    expect(input.settings.bitbrowser?.webglRender).toBeUndefined()
    expect(input.settings.bitbrowser?.computerName).toBeUndefined()
    expect(input.settings.bitbrowser?.macAddr).toBeUndefined()
    expect(input.settings.bitbrowser?.hostIP).toBeUndefined()
    expect(input.settings.timezone).toBe('Europe/Paris')
  }

  // Partial failure keeps dialog open with remaining count updated to 3 and clear error.
  const state = useProfileForm.getState()
  expect(state.open).toBe(true)
  expect(state.status).toBe('error')
  expect(state.batchCount).toBe('3')
  expect(state.error).toContain('2')
  expect(state.error).toContain('5')
  expect(state.error).toContain('BitBrowser rate limit')
})

it('AliasMode batch create allocates unique 31-bit seeds and strips fixed GPU/WebGL/native overrides', async () => {
  const conn = makeConnection('aliasmode')
  const existing = makeWindow({
    id: 'alias-existing',
    name: 'Alias Existing',
    providerId: 'aliasmode',
    connectionId: conn.id,
    settings: {
      platform: '其他',
      note: '',
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: 987654,
      aliasEngine: 'chromium',
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      extraLaunchArgs: '',
    },
  })
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [existing],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd) => {
    if (cmd === 'aliasmode_font_pack_status') return { hostOs: 'macos', packs: [] }
    if (cmd === 'aliasmode_kernel_ensure') return '136.0.0.1'
    return null
  })
  const createdInputs: RaccoonCreateWindowInput[] = []
  vi.spyOn(workspace, 'create').mockImplementation(async (input) => {
    createdInputs.push(input)
    return makeWindow({
      id: `alias-${createdInputs.length}`,
      name: input.name,
      providerId: 'aliasmode',
      connectionId: conn.id,
      kernelVersion: '136.0.0.1',
      settings: input.settings,
    })
  })

  await openNativeProfileForm({ mode: 'create', batch: true })
  await waitForDraft()
  patchAlias({
    seed: '987654',
    nativeFingerprint: true,
    gpuVendor: 'NVIDIA',
    gpuRenderer: 'RTX 4090',
    webglVendor: 'NVIDIA',
    webglRenderer: 'RTX 4090',
    timezone: 'America/New_York',
  })
  setBatchCount('3')
  setBatchPrefix('Alias')

  const ok = await saveAliasModeProfileForm()
  expect(ok).toBe(true)
  expect(createdInputs).toHaveLength(3)

  const seeds = createdInputs.map((c) => c.settings.fingerprintSeed)
  expect(new Set(seeds).size).toBe(3)
  expect(seeds).not.toContain(987654)
  for (const input of createdInputs) {
    expect(input.settings.aliasmode?.nativeFingerprint).toBeUndefined()
    expect(input.settings.aliasmode?.gpuVendor).toBeUndefined()
    expect(input.settings.aliasmode?.gpuRenderer).toBeUndefined()
    expect(input.settings.aliasmode?.webglVendor).toBeUndefined()
    expect(input.settings.aliasmode?.webglRenderer).toBeUndefined()
    expect(input.settings.timezone).toBe('America/New_York')
  }
})

it('Camoufox batch create allocates unique 31-bit seeds and strips fixed WebGL vendor/renderer', async () => {
  const conn = makeConnection('camoufox')
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd) => {
    if (cmd === 'camoufox_kernel_ensure') return '135.0.1-beta.24'
    return null
  })
  const createdInputs: RaccoonCreateWindowInput[] = []
  vi.spyOn(workspace, 'create').mockImplementation(async (input) => {
    createdInputs.push(input)
    return makeWindow({
      id: `camoufox-${createdInputs.length}`,
      name: input.name,
      providerId: 'camoufox',
      connectionId: conn.id,
      kernelVersion: '135.0.1-beta.24',
      settings: input.settings,
    })
  })

  await openNativeProfileForm({ mode: 'create', batch: true })
  await waitForDraft()
  patchCamoufox({
    seed: '7777',
    webglVendor: 'AMD',
    webglRenderer: 'Radeon RX',
    locale: 'fr-FR',
  })
  setBatchCount('3')
  setBatchPrefix('Fox')

  const ok = await saveCamoufoxProfileForm()
  expect(ok).toBe(true)
  expect(createdInputs).toHaveLength(3)

  const seeds = createdInputs.map((c) => c.settings.fingerprintSeed)
  expect(new Set(seeds).size).toBe(3)
  for (const input of createdInputs) {
    expect(input.settings.camoufox?.webglVendor).toBeUndefined()
    expect(input.settings.camoufox?.webglRenderer).toBeUndefined()
    expect(input.settings.locale).toBe('fr-FR')
  }
})

it('AdsPower batch create sends distinct operationIds and names without forcing fixed seeds', async () => {
  const conn = makeConnection('adspower')
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  const createdInputs: RaccoonCreateWindowInput[] = []
  vi.spyOn(workspace, 'create').mockImplementation(async (input) => {
    createdInputs.push(input)
    return makeWindow({
      id: `ads-${createdInputs.length}`,
      name: input.name,
      providerId: 'adspower',
      connectionId: conn.id,
      kernelVersion: null,
      settings: input.settings,
    })
  })

  await openNativeProfileForm({ mode: 'create', batch: true })
  await waitForDraft()
  setBatchCount('3')
  setBatchPrefix('')

  const ok = await saveOtherProfileForm()
  expect(ok).toBe(true)
  expect(createdInputs).toHaveLength(3)
  expect(new Set(createdInputs.map((c) => c.operationId)).size).toBe(3)
  expect(new Set(createdInputs.map((c) => c.name)).size).toBe(3)
  for (const input of createdInputs) {
    expect(input.settings.fingerprintSeed).toBeNull()
  }
})

it('ShardBrowser create form reuses warm fingerprints, kernels, and proxies without blocking on background refreshes', async () => {
  const conn = makeConnection('shardbrowser')
  const library = [
    makeShardFingerprint('fp-warm-1', 'MacIntel'),
    makeShardFingerprint('fp-warm-2', 'MacIntel'),
  ]
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    profiles: [],
    folders: [],
    operations: [],
    probe: { connected: true, scopeId: conn.id, message: '', capabilities: conn.capabilities },
    kernels: {
      platform: 'macos-arm64',
      installed: [{ version: '158.0.8127.88', binaryPath: '/bin/shard' }],
      downloading: false,
      download: {
        phase: 'idle',
        label: null,
        receivedBytes: 0,
        totalBytes: null,
        percent: null,
        error: null,
      },
    },
    loading: false,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  useFingerprint.setState({ items: library, status: 'ready', error: null })
  useProfile.setState({ fingerprints: library })
  useProxy.setState({ status: 'ready', proxies: [] })
  useGpuCompat.setState({ loaded: true, loading: false, byId: {}, caps: null })

  // Simulate slow background refreshes that never settle during form open.
  const never = () => new Promise<never>(() => {})
  const listSpy = vi.spyOn(nativeFingerprintApi, 'list').mockImplementation(never)
  const kernelsSpy = vi.spyOn(workspace, 'loadKernels').mockImplementation(never)
  const proxySpy = vi.spyOn(useProxy.getState(), 'reload').mockImplementation(never)
  vi.spyOn(nativeFingerprintApi, 'enrich').mockResolvedValue({
    hardware_concurrency: 8,
    device_memory: 16,
    platform_version: '15.0.0',
  })
  vi.spyOn(nativeProfileTemplateApi, 'list').mockResolvedValue([])
  vi.spyOn(nativeApi, 'call').mockImplementation(async (cmd) => {
    if (cmd === 'workbench_settings_get') {
      return {
        language: 'zh',
        startMinimized: false,
        closeBehavior: 'exit',
        changeIpHotkey: null,
        screenResolutionMode: 'fingerprint',
        profilePasswords: false,
        extraLaunchArgs: '',
        shardbrowserLaunchArgAllowlist: '',
        showProfileName: false,
        cameraEnabled: false,
        profileDefaults: {
          timezone: 'auto',
          language: 'auto',
          webrtc: 'auto',
          doNotTrack: false,
          maximized: false,
        },
      }
    }
    return null
  })

  await openNativeProfileForm({ mode: 'create' })
  await waitForDraft()

  expect(useProfileForm.getState().draft).not.toBeNull()
  expect(useProfileForm.getState().status).toBe('idle')
  // Background refreshes were kicked off without blocking dialog readiness.
  expect(listSpy).toHaveBeenCalledTimes(1)
  expect(kernelsSpy).toHaveBeenCalledTimes(1)
  expect(proxySpy).toHaveBeenCalledTimes(1)
})

it('profile.batchNew obeys workspace createBlockReason identically to profile.new', () => {
  activateNativeRaccoon()
  const conn = makeConnection('bitbrowser')
  workspace.state = {
    ...initialWorkspace,
    connections: [conn],
    connectionId: conn.id,
    probe: { connected: false, scopeId: null, message: '请先启动比特浏览器', capabilities: conn.capabilities },
    loading: false,
  }
  const newReason = nativeCommandReason(command('profile.new'), { ids: [] })
  const batchReason = nativeCommandReason(command('profile.batchNew'), { ids: [] })
  expect(batchReason).toBe(newReason)
  expect(batchReason).toBe('请先启动比特浏览器')
})
