import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserConnection } from '@nexus/contracts/browser'
import { useProfile } from '../entities/profile'
import { useExtensions } from '../entities/extension'
import { useProxy } from '../entities/proxy'
import { useTags } from '../entities/tag'
import {
  closeProfileForm,
  patchForm,
  useProfileForm,
} from '../features/profile-form/model/useProfileForm'
import { loadNativeProfileForm, openNativeProfileForm } from './profile-form-adapter'
import { saveCloakProfileForm } from './cloak-form-adapter'
import { saveBitProfileForm } from './bit-form-adapter'
import { saveOtherProfileForm } from './other-provider-form-adapter'
import { saveAliasModeProfileForm } from './aliasmode-form-adapter'
import { nativeApi } from './api'
import { nativeCommandReason } from './command-policy'
import { command } from '../features/commands'
import type { RaccoonWindow } from './profile-metadata'
import { workspace } from './store'
import { poolProxyChoice } from './profile-proxy'
import { nativeTagApi } from './tag-api'

vi.hoisted(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
})

const connectionId = 'builtin-cloakbrowser'
const initialWorkspace = workspace.state
const initialProfile = useProfile.getState()
const initialProxy = useProxy.getState()
const initialTags = useTags.getState()
const connection: BrowserConnection = {
  id: connectionId,
  providerId: 'cloakbrowser',
  name: 'CloakBrowser',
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
const profile: RaccoonWindow = {
  id: 'cloak-profile',
  name: 'Cloak profile',
  protected: false,
  temporary: false,
  providerId: 'cloakbrowser',
  connectionId,
  providerProfileId: 'cloak-profile',
  origin: 'created',
  state: 'stopped',
  version: '156.0.8078.47.1',
  kernelVersion: '156.0.8078.47.1',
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
    geoip: false,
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
}

beforeEach(() => {
  workspace.state = {
    ...initialWorkspace,
    connections: [connection],
    connectionId,
    profiles: [profile],
  }
  useProfile.setState({ fingerprints: [] })
  useProxy.setState({ proxies: [], reload: async () => {} })
  useTags.setState({ tags: [], byProfile: {}, reload: async () => {} })
})

afterEach(() => {
  closeProfileForm()
  workspace.state = initialWorkspace
  useProfile.setState(initialProfile)
  useProxy.setState(initialProxy)
  useTags.setState(initialTags)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

it('opens a CloakBrowser creation draft without consulting the fingerprint library', async () => {
  vi.spyOn(workspace, 'loadKernels').mockResolvedValue(undefined)
  const errors: string[] = []
  const unsubscribe = useProfileForm.subscribe(({ error }) => {
    if (error) errors.push(error)
  })
  try {
    await openNativeProfileForm({ mode: 'create' })
    expect(useProfileForm.getState()).toMatchObject({
      provider: 'cloakbrowser',
      status: 'idle',
      draft: { cloak: { kernel: '__latest' } },
    })
    expect(errors).toEqual([])
  } finally {
    unsubscribe()
  }
})

it('edits the saved CloakBrowser record without reaching ShardBrowser or refreshing kernels', async () => {
  const loadForm = vi.fn(loadNativeProfileForm)
  useProfile.setState({ loadForm })
  const loadKernels = vi
    .spyOn(workspace, 'loadKernels')
    .mockRejectedValue(new Error('内核列表不可用'))

  await openNativeProfileForm({ mode: 'edit', id: profile.id })
  expect(useProfileForm.getState()).toMatchObject({
    status: 'idle',
    error: null,
    draft: { form: { id: profile.id }, cloak: { kernel: profile.kernelVersion } },
  })
  expect(loadForm).not.toHaveBeenCalled()
  expect(loadKernels).not.toHaveBeenCalled()
})

it('reopens the stored plugin proxy as its concrete picker selection', async () => {
  const bound: RaccoonWindow = {
    ...profile,
    proxyMode: 'plugin',
    proxyPlugin: 'studio.proxy-pool',
    proxyEndpoint: 42,
  }
  workspace.state = { ...workspace.state, profiles: [bound] }
  await openNativeProfileForm({ mode: 'edit', id: profile.id })
  expect(useProfileForm.getState().draft?.form.proxy_id).toBe(poolProxyChoice(42))
})

it('saves the selected endpoint and top-level metadata without fake shardbrowser settings', async () => {
  const colored: RaccoonWindow = {
    ...profile,
    color: '#535efd',
    pinned: true,
    tagIds: ['tag-1'],
  }
  workspace.state = { ...workspace.state, profiles: [colored] }
  useTags.setState({
    tags: [{ id: 'tag-1', name: 'VIP', color: 'blue' }],
    byProfile: { [colored.id]: ['tag-1'] },
    reload: async () => {},
  })
  await openNativeProfileForm({ mode: 'edit', id: colored.id })
  expect(useProfileForm.getState().draft?.form.color).toBe('#535efd')
  expect(useProfileForm.getState().draft?.tagIds).toEqual(['tag-1'])
  const draft = useProfileForm.getState().draft!
  useProfileForm.setState({
    draft: {
      ...draft,
      form: { ...draft.form, color: '#149948', proxy_id: poolProxyChoice(42) },
    },
  })
  vi.spyOn(nativeTagApi, 'list').mockResolvedValue({
    tags: [{ id: 'tag-1', name: 'VIP', color: 'blue' }],
    by_profile: { [colored.id]: ['tag-1'] },
  })
  const update = vi.spyOn(workspace, 'update').mockResolvedValue(undefined)
  expect(await saveCloakProfileForm()).toBe(true)
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      id: profile.id,
      color: '#149948',
      pinned: true,
      tagIds: ['tag-1'],
      proxyMode: 'plugin',
      proxyId: null,
      proxy: null,
      proxyPlugin: 'studio.proxy-pool',
      proxyEndpoint: 42,
      settings: expect.objectContaining({
        shardbrowser: null,
      }),
    }),
  )
})

it('writes top-level color and tagIds with settings.shardbrowser === null for BitBrowser, AdsPower, and AliasMode', async () => {
  vi.spyOn(nativeApi, 'call').mockResolvedValue({
    installed: [{ version: '152.0.0.1-aliasmode.1' }],
  })
  vi.spyOn(nativeTagApi, 'list').mockResolvedValue({
    tags: [{ id: 'tag-1', name: 'Ops', color: 'green' }],
    by_profile: {},
  })
  useTags.setState({
    tags: [{ id: 'tag-1', name: 'Ops', color: 'green' }],
    byProfile: {},
    reload: async () => {},
  })
  const create = vi.spyOn(workspace, 'create').mockImplementation(async (input) => ({
    ...profile,
    ...input,
    id: 'created-id',
  }))
  vi.spyOn(workspace, 'createBlockReason').mockReturnValue(null)

  for (const providerId of ['bitbrowser', 'adspower', 'aliasmode'] as const) {
    const conn: BrowserConnection = {
      ...connection,
      id: `conn-${providerId}`,
      providerId,
    }
    workspace.state = {
      ...workspace.state,
      connections: [conn],
      connectionId: conn.id,
      profiles: [],
    }
    await openNativeProfileForm({ mode: 'create' })
    const draft = useProfileForm.getState().draft!
    useProfileForm.setState({
      draft: {
        ...draft,
        tagIds: ['tag-1'],
        form: { ...draft.form, name: `New ${providerId}`, color: '#abc' },
        ...(draft.alias
          ? { alias: { ...draft.alias, kernel: '152.0.0.1-aliasmode.1' } }
          : {}),
      },
    })
    const ok =
      providerId === 'bitbrowser'
        ? await saveBitProfileForm()
        : providerId === 'aliasmode'
          ? await saveAliasModeProfileForm()
          : await saveOtherProfileForm()
    expect(ok).toBe(true)
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectionId: conn.id,
        color: '#abc',
        pinned: false,
        tagIds: ['tag-1'],
        settings: expect.objectContaining({
          shardbrowser: null,
        }),
      }),
    )
  }
})

it('allows profile.pin and profile.unpin across non-ShardBrowser providers', () => {
  for (const providerId of [
    'cloakbrowser',
    'bitbrowser',
    'adspower',
    'aliasmode',
  ] as const) {
    const conn: BrowserConnection = {
      ...connection,
      id: `conn-${providerId}`,
      providerId,
    }
    workspace.state = {
      ...workspace.state,
      connections: [conn],
      connectionId: conn.id,
      profiles: [{ ...profile, connectionId: conn.id, providerId }],
    }
    expect(
      nativeCommandReason(command('profile.pin'), {
        ids: [profile.id],
      }),
    ).toBeNull()
    expect(
      nativeCommandReason(command('profile.unpin'), {
        ids: [profile.id],
      }),
    ).toBeNull()
  }
})

it('pre-fills auto-add and folder-bound extensions and saves extensionIds for CloakBrowser', async () => {
  const prevExtensions = useExtensions.getState()
  useExtensions.setState({
    status: 'ready',
    error: null,
    items: [
      {
        id: 'ext-auto',
        name: 'Auto Ext',
        version: '1.0.0',
        description: '',
        icon: '',
        path: '/ext/auto',
        size_bytes: 128,
        added_at: '@1',
        auto_add: true,
        folder_ids: [],
      },
      {
        id: 'ext-manual',
        name: 'Manual Ext',
        version: '1.0.0',
        description: '',
        icon: '',
        path: '/ext/manual',
        size_bytes: 128,
        added_at: '@1',
        auto_add: false,
        folder_ids: [],
      },
    ],
  })
  try {
    vi.spyOn(workspace, 'loadKernels').mockResolvedValue(undefined)
    vi.spyOn(nativeTagApi, 'list').mockResolvedValue({ tags: [], by_profile: {} })
    vi.spyOn(useExtensions.getState(), 'init').mockResolvedValue(undefined)
    vi.spyOn(workspace, 'createBlockReason').mockReturnValue(null)
    const create = vi.spyOn(workspace, 'create').mockResolvedValue({
      ...profile,
      id: 'cloak-created',
      extensionIds: ['ext-auto', 'ext-manual'],
    })
    const update = vi.spyOn(workspace, 'update').mockResolvedValue(undefined)

    await openNativeProfileForm({ mode: 'create' })
    expect(useProfileForm.getState().draft?.form.extensions).toEqual(['ext-auto'])
    patchForm({ name: 'Cloak With Exts', extensions: ['ext-auto', 'ext-manual'] })
    expect(await saveCloakProfileForm()).toBe(true)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        extensionIds: ['ext-auto', 'ext-manual'],
      }),
    )

    workspace.state = {
      ...workspace.state,
      profiles: [{ ...profile, extensionIds: ['ext-manual'] }],
    }
    await openNativeProfileForm({ mode: 'edit', id: profile.id, tab: 'extensions' })
    expect(useProfileForm.getState().tab).toBe('extensions')
    expect(useProfileForm.getState().draft?.form.extensions).toEqual(['ext-manual'])
    patchForm({ extensions: [] })
    expect(await saveCloakProfileForm()).toBe(true)
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: profile.id,
        extensionIds: [],
      }),
    )
  } finally {
    useExtensions.setState(prevExtensions)
  }
})
