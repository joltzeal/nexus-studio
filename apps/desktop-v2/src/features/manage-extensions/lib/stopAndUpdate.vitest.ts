import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserConnection } from '@nexus/contracts/browser'
import { confirmModal } from '../../../shared/model/confirm'
import { useProfile } from '../../../entities/profile'
import {
  useExtensionUpdates,
  type ExtensionEntry,
  type ExtensionUpdate,
} from '../../../entities/extension'
import { activateNativeRaccoon } from '../../../raccoon/runtime'
import { nativeApi } from '../../../raccoon/api'
import { workspace } from '../../../raccoon/store'
import type { RaccoonWindow } from '../../../raccoon/profile-metadata'
import { stopAndUpdate } from './stopAndUpdate'

vi.mock('../../../shared/model/confirm', () => ({
  confirmModal: vi.fn(),
}))

const initialWorkspace = workspace.state
const initialProfile = useProfile.getState()
const initialExtensionUpdates = useExtensionUpdates.getState()

const shardConn: BrowserConnection = {
  id: 'builtin-shardbrowser',
  providerId: 'shardbrowser',
  name: 'ShardBrowser',
  endpoint: '',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: '',
  scopeId: 'builtin-shardbrowser',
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

function makeWindow(id: string, state: RaccoonWindow['state']): RaccoonWindow {
  return {
    id,
    name: `Profile ${id}`,
    protected: false,
    temporary: false,
    providerId: 'shardbrowser',
    connectionId: shardConn.id,
    providerProfileId: id,
    origin: 'created',
    state,
    version: '152.0.0.1',
    kernelVersion: '152.0.0.1',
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
      fingerprintSeed: 1,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: '',
      extraLaunchArgs: '',
    },
  }
}

const extensionEntry: ExtensionEntry = {
  id: 'ext-1',
  name: 'MetaMask',
  version: '12.0.0',
  description: '',
  icon: '',
  path: '/ext/ext-1',
  size_bytes: 1024,
  added_at: '2026-11-29T00:00:00Z',
  source: { kind: 'webstore', id: 'nkbihfbeogaeaoehlefnkodbefgpgknn' },
}

const waitingUpdate: ExtensionUpdate = {
  id: 'ext-1',
  state: 'waiting',
  installed: '12.0.0',
  latest: '12.1.0',
  size: 2048,
  first_seen: 1,
  ready_since: 2,
  waiting_on: [
    { id: 'profile-known', name: 'Known Profile' },
    { id: 'profile-untracked', name: 'Untracked Profile' },
  ],
  progress: null,
  error: null,
  checked_at: 3,
  flags: [],
  allowlisted: true,
  skipped: null,
  needs_engine: null,
}

beforeEach(() => {
  activateNativeRaccoon()
  vi.mocked(confirmModal).mockResolvedValue(true)
  workspace.state = {
    ...initialWorkspace,
    connections: [shardConn],
    connectionId: shardConn.id,
    profiles: [makeWindow('profile-known', 'running')],
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  workspace.state = initialWorkspace
  useProfile.setState(initialProfile)
  useExtensionUpdates.setState(initialExtensionUpdates)
})

it('stops known and untracked waiting profiles via native Raccoon IPC and applies the staged update', async () => {
  const stopMany = vi.fn(async (ids: string[]) => {
    workspace.state = {
      ...workspace.state,
      profiles: workspace.state.profiles.map((row) =>
        ids.includes(row.id) ? { ...row, state: 'stopped' } : row,
      ),
    }
    return []
  })
  useProfile.setState({
    profiles: [
      {
        id: 'profile-known',
        name: 'Known Profile',
        notes: '',
        proxy_id: null,
        folder: '',
        created_at: '2026-11-29T00:00:00Z',
        last_launched_at: null,
        pinned: false,
        total_runtime_ms: 0,
        color: '',
        extensions: [],
        mobile: false,
      },
    ],
    running: {},
    stopMany,
  })
  const callSpy = vi.spyOn(nativeApi, 'call').mockResolvedValue(undefined)
  const refreshSpy = vi.spyOn(workspace, 'refresh').mockResolvedValue(undefined)
  const updateSpy = vi.fn(async () => {})
  const loadSpy = vi.fn(async () => {})
  useExtensionUpdates.setState({ update: updateSpy, load: loadSpy })

  await stopAndUpdate(extensionEntry, waitingUpdate)

  expect(stopMany).toHaveBeenCalledWith(['profile-known'])
  expect(callSpy).toHaveBeenCalledWith('browser_window_stop', {
    id: 'profile-untracked',
  })
  expect(refreshSpy).toHaveBeenCalledTimes(1)
  expect(updateSpy).toHaveBeenCalledWith(extensionEntry)
  expect(loadSpy).not.toHaveBeenCalled()
})

it('reloads extension update holders without applying when a profile stays open', async () => {
  const stopMany = vi.fn(async () => [])
  useProfile.setState({
    profiles: [
      {
        id: 'profile-known',
        name: 'Known Profile',
        notes: '',
        proxy_id: null,
        folder: '',
        created_at: '2026-11-29T00:00:00Z',
        last_launched_at: null,
        pinned: false,
        total_runtime_ms: 0,
        color: '',
        extensions: [],
        mobile: false,
      },
    ],
    running: { 'profile-known': 1 },
    stopMany,
  })
  const updateSpy = vi.fn(async () => {})
  const loadSpy = vi.fn(async () => {})
  useExtensionUpdates.setState({ update: updateSpy, load: loadSpy })

  await stopAndUpdate(extensionEntry, {
    ...waitingUpdate,
    waiting_on: [{ id: 'profile-known', name: 'Known Profile' }],
  })

  expect(stopMany).toHaveBeenCalledWith(['profile-known'])
  expect(updateSpy).not.toHaveBeenCalled()
  expect(loadSpy).toHaveBeenCalledTimes(1)
})
