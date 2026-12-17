import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NativeWorkspace,
  normalizeLoopbackEndpoint,
  type NativeApi,
} from './controller.ts'
import { isValidGeoCustomUrl, isValidStunServer } from './probe-endpoints.ts'
import {
  BrowserProxyChangeIpResultSchema,
  type BrowserConnection,
  type BrowserWindow,
} from '@nexus/contracts/browser'

const capabilities = {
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
const connection = (
  id = 'builtin-shardbrowser',
  providerId: BrowserConnection['providerId'] = 'shardbrowser',
): BrowserConnection => ({
  id,
  providerId,
  name: id,
  endpoint: '',
  apiKey: null,
  defaultGroupId: null,
  scopeLabel: '',
  scopeId: id,
  scopeConfirmed: true,
  enabled: true,
  revision: 1,
  capabilities,
})
const record = (
  connectionId = 'builtin-shardbrowser',
  state: BrowserWindow['state'] = 'stopped',
): BrowserWindow => ({
  id: 'profile-1',
  name: 'Profile 1',
  protected: false,
  temporary: false,
  providerId: 'shardbrowser',
  connectionId,
  providerProfileId: 'profile-1',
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
  sortOrder: 1,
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
})
function setup(overrides: Partial<NativeApi> = {}) {
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const api: NativeApi = {
    async call(command, args) {
      calls.push({ command, args })
      const values: Record<string, unknown> = {
        browser_connection_list: [connection()],
        browser_connection_probe: {
          connected: true,
          message: '内核已就绪',
          scopeId: 'builtin-shardbrowser',
          capabilities,
        },
        browser_window_list: [record()],
        browser_folder_list: [],
        browser_operation_list: [],
        browser_workspace_poll: {
          profiles: [record()],
          operations: [],
          probe: {
            connected: true,
            message: '内核已就绪',
            scopeId: 'builtin-shardbrowser',
            capabilities,
          },
        },
        shardbrowser_kernel_status: {
          platform: 'supported',
          installed: [{ version: '152.0.0.1', binaryPath: '/engine' }],
          downloading: false,
        },
      }
      return values[command]
    },
    ...overrides,
  }
  return { workspace: new NativeWorkspace(api), calls }
}

test("loads configured connections and reads the selected connection's records", async () => {
  const { workspace, calls } = setup()
  await workspace.initialize()
  await workspace.loadKernels('shardbrowser')
  assert.equal(workspace.state.connectionId, 'builtin-shardbrowser')
  assert.equal(workspace.state.profiles.length, 1)
  assert.equal(workspace.createBlockReason(), null)
  assert.deepEqual(calls.find((c) => c.command === 'browser_window_list')?.args, {
    connectionId: 'builtin-shardbrowser',
  })
})

test('does not publish a refresh when the workspace snapshot is unchanged', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  const previousProfiles = workspace.state.profiles
  let notifications = 0
  const unsubscribe = workspace.subscribe(() => {
    notifications += 1
  })

  await workspace.refresh()
  assert.equal(notifications, 0)
  assert.strictEqual(workspace.state.profiles, previousProfiles)

  unsubscribe()
})

test('publishes a refresh when an observed Profile changes', async () => {
  const base = setup()
  let state: BrowserWindow['state'] = 'stopped'
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_window_list')
        return [record(args?.connectionId as string, state)]
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()
  const previousProfiles = workspace.state.profiles
  let notifications = 0
  const unsubscribe = workspace.subscribe(() => {
    notifications += 1
  })

  state = 'running'
  await workspace.refresh()
  assert.equal(notifications, 1)
  assert.notStrictEqual(workspace.state.profiles, previousProfiles)
  assert.equal(workspace.state.profiles[0]?.state, 'running')

  unsubscribe()
})

test('a fresh workspace selects the always-on BitBrowser instead of an opt-in provider', async () => {
  const { workspace } = setup({
    call: async (command) => {
      if (command === 'browser_connection_list')
        return [
          connection('builtin-bitbrowser', 'bitbrowser'),
          connection('builtin-shardbrowser', 'shardbrowser'),
          connection('builtin-cloakbrowser', 'cloakbrowser'),
        ]
      if (command === 'browser_window_list') return []
      if (command === 'browser_connection_probe')
        return {
          connected: false,
          message: '未检测到比特浏览器本地 API，请先启动比特浏览器',
          scopeId: null,
          capabilities,
        }
      return []
    },
  })
  await workspace.initialize()
  assert.equal(workspace.state.connectionId, 'builtin-bitbrowser')
  assert.match(workspace.createBlockReason() ?? '', /启动比特浏览器/)
})

test('a remembered provider wins over the BitBrowser default', async () => {
  const { workspace } = setup({
    call: async (command) => {
      if (command === 'browser_connection_list')
        return [
          connection('builtin-bitbrowser', 'bitbrowser'),
          connection('builtin-shardbrowser', 'shardbrowser'),
        ]
      if (command === 'browser_connection_probe')
        return {
          connected: true,
          message: 'ok',
          scopeId: 'builtin-shardbrowser',
          capabilities,
        }
      return []
    },
  })
  await workspace.initialize('builtin-shardbrowser')
  assert.equal(workspace.state.connectionId, 'builtin-shardbrowser')
})

test('a late read from the previous connection never populates the next workspace', async () => {
  let resolveOld!: (value: unknown) => void
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_connection_list') return [connection('a'), connection('b')]
      if (command === 'browser_window_list' && args?.connectionId === 'a')
        return new Promise((resolve) => {
          resolveOld = resolve
        })
      if (command === 'browser_window_list') return [record('b')]
      if (command === 'browser_connection_probe')
        return { connected: true, message: 'ok', scopeId: 'b', capabilities }
      if (command === 'shardbrowser_kernel_status')
        return { platform: 'supported', installed: [], downloading: false }
      return []
    },
  })
  const first = workspace.initialize()
  while (!resolveOld) await Promise.resolve()
  await workspace.select('b')
  resolveOld([record('a')])
  await first
  assert.equal(workspace.state.connectionId, 'b')
  assert.equal(workspace.state.profiles[0].connectionId, 'b')
})

test('an observation failure preserves records and marks their runtime unknown', async () => {
  let fail = false
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) => {
      if (fail && command === 'browser_window_list') throw new Error('offline')
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()
  fail = true
  await assert.rejects(workspace.refresh(), /offline/)
  assert.equal(workspace.state.profiles.length, 1)
  assert.equal(workspace.state.profiles[0].state, 'unknown')
  assert.match(workspace.state.error ?? '', /offline/)
})

test('create errors retain the operation ID and never retry a submitted create automatically', async () => {
  const { workspace, calls } = setup()
  await workspace.initialize()
  await workspace.loadKernels('shardbrowser')
  const original = workspace.api.call.bind(workspace.api)
  workspace.api.call = async (command, args) => {
    if (command === 'browser_window_create') {
      calls.push({ command, args })
      throw new Error('unknown result')
    }
    return original(command, args)
  }
  const input = { ...record(), operationId: '00000000-0000-4000-8000-000000000001' }
  await assert.rejects(workspace.create(input), /unknown result/)
  assert.equal(calls.filter((c) => c.command === 'browser_window_create').length, 1)
  assert.equal(workspace.state.pendingCreateId, input.operationId)
})

test('unknown and missing profiles cannot be launched or deleted', async () => {
  const { workspace, calls } = setup()
  await workspace.initialize()
  workspace.state.profiles = [record(undefined, 'unknown')]
  await assert.rejects(workspace.start('profile-1'), /状态/)
  await assert.rejects(workspace.remove('profile-1'), /停止/)
  assert.equal(
    calls.some(
      (c) =>
        c.command === 'browser_window_start' || c.command === 'browser_window_delete',
    ),
    false,
  )
})

test('only a CloakBrowser Profile with an unresolved local state can request cleanup', async () => {
  const { workspace, calls } = setup()
  await workspace.initialize()
  workspace.state.profiles = [record(undefined, 'unknown')]
  await assert.rejects(workspace.cleanupCloakSession('profile-1'), /无需核对/)
  const cloak = connection('builtin-cloakbrowser', 'cloakbrowser')
  workspace.state.connections = [cloak]
  workspace.state.connectionId = cloak.id
  const profile = { ...record(cloak.id, 'running'), providerId: cloak.providerId }
  const call = workspace.api.call.bind(workspace.api)
  workspace.api.call = (command, args) =>
    command === 'browser_window_list'
      ? Promise.resolve([{ ...profile, state: 'stopped' }])
      : call(command, args)
  workspace.state.profiles = [profile]
  await assert.rejects(workspace.cleanupCloakSession('profile-1'), /无需核对/)
  workspace.state.profiles = [{ ...profile, state: 'unknown' }]
  await workspace.cleanupCloakSession('profile-1')
  assert.deepEqual(
    calls.filter((call) => call.command === 'browser_cloakbrowser_cleanup'),
    [{ command: 'browser_cloakbrowser_cleanup', args: { id: 'profile-1' } }],
  )
  assert.equal(workspace.state.busy.size, 0)
  assert.equal(workspace.state.profiles[0]?.state, 'stopped')
})

test('known create rejection releases the draft while an unreadable operation retains it', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  await workspace.loadKernels('shardbrowser')
  const original = workspace.api.call.bind(workspace.api)
  workspace.api.call = async (command, args) => {
    if (command === 'browser_window_create') throw new Error('rejected')
    if (command === 'browser_operation_get') return null
    return original(command, args)
  }
  await assert.rejects(
    workspace.create({
      ...record(),
      operationId: '00000000-0000-4000-8000-000000000001',
    }),
  )
  assert.equal(workspace.state.pendingCreateId, null)
  assert.equal(workspace.createBlockReason(), null)
})

test('pending creates loaded after restart block another create', async () => {
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) =>
      command === 'browser_operation_list'
        ? [
            {
              id: 'operation',
              kind: 'create',
              phase: 'uncertain',
              connectionId: 'builtin-shardbrowser',
            },
          ]
        : base.workspace.api.call(command, args),
  })
  await workspace.initialize()
  assert.match(workspace.createBlockReason() ?? '', /核对/)
})

test('cross-connection records are rejected without accepting them into the store', async () => {
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) =>
      command === 'browser_window_list'
        ? [record('different-connection')]
        : base.workspace.api.call(command, args),
  })
  await assert.rejects(workspace.initialize(), /其他 Workspace/)
  assert.deepEqual(workspace.state.profiles, [])
})

test('failed update preserves the record and reports failure', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  const original = workspace.api.call.bind(workspace.api)
  workspace.api.call = async (command, args) => {
    if (command === 'browser_window_update') throw new Error('storage failed')
    return original(command, args)
  }
  await assert.rejects(workspace.update(record()), /storage failed/)
  assert.equal(workspace.state.profiles[0].name, 'Profile 1')
  assert.equal(workspace.state.busy.size, 0)
})

test('running ShardBrowser profile allows update while non-ShardBrowser or transient states reject', async () => {
  const base = setup()
  let shardLiveName = 'Shard Live'
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const { workspace } = setup({
    call: async (command, args) => {
      calls.push({ command, args })
      if (command === 'browser_window_update') {
        const input = args?.input as { name: string }
        shardLiveName = input.name
        return null
      }
      if (command === 'browser_window_list') {
        return [
          {
            ...record('builtin-shardbrowser', 'running'),
            id: 'shard-live',
            name: shardLiveName,
          },
          {
            ...record('builtin-shardbrowser', 'starting'),
            id: 'shard-starting',
            providerProfileId: 'shard-starting',
          },
        ]
      }
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()

  await workspace.update({
    ...record('builtin-shardbrowser', 'running'),
    id: 'shard-live',
    name: 'Edited While Running',
  })
  assert.equal(
    calls.some((entry) => entry.command === 'browser_window_update'),
    true,
  )
  assert.equal(
    workspace.state.profiles.find((row) => row.id === 'shard-live')?.name,
    'Edited While Running',
  )

  await assert.rejects(
    workspace.update({
      ...record('builtin-shardbrowser', 'starting'),
      id: 'shard-starting',
      name: 'Blocked Starting',
    }),
    /已停止/,
  )

  const bitBase = setup()
  const bitSetup = setup({
    call: async (command, args) => {
      if (command === 'browser_connection_list') {
        return [connection('builtin-bitbrowser', 'bitbrowser')]
      }
      if (command === 'browser_connection_probe') {
        return {
          connected: true,
          message: 'ok',
          scopeId: 'builtin-bitbrowser',
          capabilities,
        }
      }
      if (command === 'browser_window_list') {
        return [
          {
            ...record('builtin-bitbrowser', 'running'),
            id: 'bit-live',
            providerId: 'bitbrowser',
          },
        ]
      }
      return bitBase.workspace.api.call(command, args)
    },
  })
  await bitSetup.workspace.initialize()
  await assert.rejects(
    bitSetup.workspace.update({
      ...record('builtin-bitbrowser', 'running'),
      id: 'bit-live',
      name: 'Blocked Bit Running',
    }),
    /已停止/,
  )
})

test('a committed create stays successful when the subsequent list refresh fails', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  await workspace.loadKernels('shardbrowser')
  const original = workspace.api.call.bind(workspace.api)
  let created = false
  workspace.api.call = async (command, args) => {
    if (command === 'browser_window_create') {
      created = true
      return record()
    }
    if (created && command === 'browser_window_list') throw new Error('readback offline')
    return original(command, args)
  }
  const result = await workspace.create({
    ...record(),
    operationId: '00000000-0000-4000-8000-000000000001',
  })
  assert.equal(result.id, 'profile-1')
  assert.equal(workspace.state.pendingCreateId, null)
  assert.match(workspace.state.error ?? '', /readback offline/)
})

test('a lost committed create response recovers the existing Profile instead of enabling another create', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  await workspace.loadKernels('shardbrowser')
  const original = workspace.api.call.bind(workspace.api)
  workspace.api.call = async (command, args) => {
    if (command === 'browser_window_create') throw new Error('response lost')
    if (command === 'browser_operation_get')
      return { id: 'operation', phase: 'committed', windowId: 'profile-1' }
    return original(command, args)
  }
  const result = await workspace.create({
    ...record(),
    operationId: '00000000-0000-4000-8000-000000000001',
  })
  assert.equal(result.id, 'profile-1')
  assert.equal(workspace.state.pendingCreateId, null)
})

test('selects an enabled CloakBrowser workspace and reads only its kernel status', async () => {
  const base = setup()
  const cloak = connection('builtin-cloakbrowser', 'cloakbrowser')
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_connection_list') return [cloak]
      if (
        command === 'browser_window_list' ||
        command === 'browser_folder_list' ||
        command === 'browser_operation_list'
      )
        return []
      if (command === 'browser_connection_probe')
        return { connected: true, message: 'ok', scopeId: cloak.id, capabilities }
      if (command === 'kernel_status')
        return {
          cacheDir: '/synthetic/cache',
          platform: 'darwin-arm64',
          activationConfigured: true,
          installed: [],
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
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()
  assert.equal(workspace.state.connectionId, cloak.id)
  await workspace.loadKernels()
  assert.equal(workspace.state.cloakKernels?.platform, 'darwin-arm64')
  assert.equal(
    base.calls.some((call) => call.command.startsWith('shardbrowser_')),
    false,
  )
})

test('CloakBrowser creation needs activation but is not blocked by kernel state', async () => {
  const base = setup()
  const cloak = connection('builtin-cloakbrowser', 'cloakbrowser')
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_connection_list') return [cloak]
      if (
        command === 'browser_window_list' ||
        command === 'browser_folder_list' ||
        command === 'browser_operation_list'
      )
        return []
      if (command === 'browser_connection_probe')
        return {
          connected: false,
          message: '请先在应用设置中保存并验证激活码',
          scopeId: cloak.id,
          capabilities,
        }
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()
  assert.match(workspace.createBlockReason() ?? '', /激活码/)
  workspace.state.probe = {
    connected: true,
    message: 'ok',
    scopeId: cloak.id,
    capabilities,
  }
  workspace.state.kernels = {
    platform: 'supported',
    installed: [],
    downloading: true,
    download: {
      phase: 'downloading',
      label: 'ShardX browser (macOS arm64)',
      receivedBytes: 1,
      totalBytes: 2,
      percent: 50,
      error: null,
    },
  }
  assert.equal(workspace.createBlockReason(), null)
})

test('ShardBrowser kernel state does not block profile creation', async () => {
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'shardbrowser_kernel_status')
        return {
          platform: 'supported',
          installed: [],
          downloading: true,
          download: {
            phase: 'downloading',
            label: 'ShardX browser (macOS arm64)',
            receivedBytes: 1,
            totalBytes: 2,
            percent: 50,
            error: null,
          },
        }
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()
  await workspace.loadKernels('shardbrowser')
  assert.equal(workspace.createBlockReason(), null)
})

test('an unloaded kernel snapshot does not block an otherwise ready ShardBrowser', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  assert.equal(workspace.state.kernels, null)
  assert.equal(workspace.createBlockReason(), null)
})

test('enabling CloakBrowser preserves an active enabled workspace and selects it when none is active', async () => {
  const cloak = connection('builtin-cloakbrowser', 'cloakbrowser')
  let shardEnabled = true
  let cloakEnabled = false
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_managed_cloakbrowser_set') {
        cloakEnabled = args?.enabled === true
        return { ...cloak, enabled: cloakEnabled }
      }
      if (command === 'browser_connection_list')
        return [
          { ...connection(), enabled: shardEnabled },
          { ...cloak, enabled: cloakEnabled },
        ]
      if (
        command === 'browser_window_list' ||
        command === 'browser_folder_list' ||
        command === 'browser_operation_list'
      ) {
        return args?.connectionId === cloak.id
          ? []
          : base.workspace.api.call(command, args)
      }
      if (command === 'browser_connection_probe')
        return {
          connected: true,
          message: 'ok',
          scopeId: String(args?.connectionId ?? cloak.id),
          capabilities,
        }
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.initialize()
  assert.equal(workspace.state.connectionId, 'builtin-shardbrowser')

  await workspace.enable('cloakbrowser', true)
  assert.equal(workspace.state.connectionId, 'builtin-shardbrowser')

  shardEnabled = false
  await workspace.reloadConnections()
  assert.equal(workspace.state.connectionId, cloak.id)
})

test('AdsPower and AliasMode connections allow create when probe capabilities allow it', async () => {
  for (const providerId of ['adspower', 'aliasmode'] as const) {
    const conn = connection(`conn-${providerId}`, providerId)
    const { workspace } = setup()
    workspace.state.loading = false
    workspace.state.connections = [conn]
    workspace.state.connectionId = conn.id
    workspace.state.probe = {
      connected: true,
      message: 'ok',
      scopeId: conn.id,
      capabilities: { ...capabilities, update: providerId === 'aliasmode' },
    }
    assert.equal(workspace.createBlockReason(), null)
  }
})

test('poll fetches workspace state in one browser_workspace_poll call and preserves unchanged references', async () => {
  const folderRow = {
    id: 'folder-1',
    connectionId: 'builtin-shardbrowser',
    name: 'Folder 1',
    note: '',
    windowCount: 1,
  }
  const firstProfile = { ...record(), id: 'profile-1', groupId: 'folder-1' }
  const secondProfile = { ...record(), id: 'profile-2', name: 'Profile 2', groupId: null }
  let secondState: BrowserWindow['state'] = 'stopped'
  const base = setup()
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const { workspace } = setup({
    call: async (command, args) => {
      calls.push({ command, args })
      if (command === 'browser_folder_list') return [{ ...folderRow }]
      if (command === 'browser_window_list')
        return [{ ...firstProfile }, { ...secondProfile, state: secondState }]
      if (command === 'browser_workspace_poll')
        return {
          profiles: [{ ...firstProfile }, { ...secondProfile, state: secondState }],
          operations: [],
          probe: {
            connected: true,
            message: '内核已就绪',
            scopeId: 'builtin-shardbrowser',
            capabilities,
          },
        }
      return base.workspace.api.call(command, args)
    },
  })

  await workspace.initialize()
  const initialProfiles = workspace.state.profiles
  const initialFirstRow = workspace.state.profiles[0]
  const initialFolders = workspace.state.folders
  calls.length = 0

  let notifications = 0
  const unsubscribe = workspace.subscribe(() => {
    notifications += 1
  })

  await workspace.poll()
  assert.deepEqual(
    calls.map((c) => c.command),
    ['browser_workspace_poll'],
  )
  assert.equal(notifications, 0)
  assert.strictEqual(workspace.state.profiles, initialProfiles)
  assert.strictEqual(workspace.state.profiles[0], initialFirstRow)
  assert.strictEqual(workspace.state.folders, initialFolders)

  secondState = 'running'
  await workspace.poll()
  assert.equal(notifications, 1)
  assert.notStrictEqual(workspace.state.profiles, initialProfiles)
  assert.strictEqual(workspace.state.profiles[0], initialFirstRow)
  assert.equal(workspace.state.profiles[1]?.state, 'running')
  assert.strictEqual(workspace.state.folders, initialFolders)

  unsubscribe()
})

test('poll updates folder windowCount when profile groupId membership changes', async () => {
  const folderRow = {
    id: 'folder-1',
    connectionId: 'builtin-shardbrowser',
    name: 'Folder 1',
    note: '',
    windowCount: 0,
  }
  let groupId: string | null = null
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_folder_list') return [{ ...folderRow }]
      if (command === 'browser_window_list') return [{ ...record(), groupId }]
      if (command === 'browser_workspace_poll')
        return {
          profiles: [{ ...record(), groupId }],
          operations: [],
          probe: {
            connected: true,
            message: '内核已就绪',
            scopeId: 'builtin-shardbrowser',
            capabilities,
          },
        }
      return base.workspace.api.call(command, args)
    },
  })

  await workspace.initialize()
  assert.equal(workspace.state.folders[0]?.windowCount, 0)

  groupId = 'folder-1'
  await workspace.poll()
  assert.equal(workspace.state.folders[0]?.windowCount, 1)
})

test('poll ignores stale responses from a previous Workspace generation', async () => {
  let resolvePollA!: (value: unknown) => void
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_connection_list') return [connection('a'), connection('b')]
      if (command === 'browser_workspace_poll' && args?.connectionId === 'a') {
        return new Promise((resolve) => {
          resolvePollA = resolve
        })
      }
      if (command === 'browser_window_list') {
        return [record(String(args?.connectionId ?? 'a'))]
      }
      if (command === 'browser_connection_probe') {
        return {
          connected: true,
          message: 'ok',
          scopeId: String(args?.id ?? 'a'),
          capabilities,
        }
      }
      return []
    },
  })

  await workspace.initialize()
  assert.equal(workspace.state.connectionId, 'a')

  const stalePoll = workspace.poll()
  while (!resolvePollA) await Promise.resolve()
  await workspace.select('b')
  resolvePollA({
    profiles: [record('a', 'running')],
    operations: [],
    probe: { connected: true, message: 'ok', scopeId: 'a', capabilities },
  })
  await stalePoll

  assert.equal(workspace.state.connectionId, 'b')
  assert.equal(workspace.state.profiles.length, 1)
  assert.equal(workspace.state.profiles[0]?.connectionId, 'b')
  assert.equal(workspace.state.profiles[0]?.state, 'stopped')
})

test('poll falls back to individual commands when browser_workspace_poll fails with unknown command', async () => {
  const base = setup()
  const calls: string[] = []
  const { workspace } = setup({
    call: async (command, args) => {
      calls.push(command)
      if (command === 'browser_workspace_poll') {
        throw new Error('unknown command browser_workspace_poll')
      }
      if (command === 'browser_window_list') {
        return [record('builtin-shardbrowser', 'running')]
      }
      return base.workspace.api.call(command, args)
    },
  })

  await workspace.initialize()
  workspace.state.profiles = [record('builtin-shardbrowser', 'stopped')]
  calls.length = 0

  await workspace.poll()
  assert.deepEqual(calls, [
    'browser_workspace_poll',
    'browser_window_list',
    'browser_operation_list',
    'browser_connection_probe',
  ])
  assert.equal(workspace.state.profiles[0]?.state, 'running')
})

test('discover and attach bind external vendor profiles into the active Workspace', async () => {
  const attachCapabilities = { ...capabilities, attach: true }
  const bitConn = {
    ...connection('conn-bit', 'bitbrowser'),
    capabilities: attachCapabilities,
    scopeId: 'bit-user-1',
  }
  const attachedWindow: BrowserWindow = {
    ...record('conn-bit', 'unknown'),
    id: 'raccoon-uuid-bit-1',
    providerId: 'bitbrowser',
    providerProfileId: 'bit-env-1',
    origin: 'attached',
    name: 'Bit Env 1',
  }
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  let attached = false
  const workspace = new NativeWorkspace({
    async call(command, args) {
      calls.push({ command, args })
      if (command === 'browser_connection_list') return [bitConn]
      if (command === 'browser_connection_probe') {
        return {
          connected: true,
          message: '已连接',
          scopeId: 'bit-user-1',
          capabilities: attachCapabilities,
        }
      }
      if (command === 'browser_window_list') {
        return attached ? [attachedWindow] : []
      }
      if (command === 'browser_folder_list') return []
      if (command === 'browser_operation_list') return []
      if (command === 'browser_profile_discover') {
        return [
          {
            id: 'bit-env-1',
            name: 'Bit Env 1',
            kernelVersion: '134',
            createdAt: 100,
            providerConfig: {},
          },
        ]
      }
      if (command === 'browser_window_attach') {
        attached = true
        return [attachedWindow]
      }
      throw new Error(`unexpected ${command}`)
    },
  })

  await workspace.initialize('conn-bit')
  assert.equal(workspace.attachBlockReason(), null)

  const remote = await workspace.discover()
  assert.equal(remote.length, 1)
  assert.equal(remote[0]?.id, 'bit-env-1')

  const result = await workspace.attach(['bit-env-1', 'bit-env-1'])
  assert.equal(result.length, 1)
  assert.deepEqual(
    calls.find((entry) => entry.command === 'browser_window_attach')?.args,
    {
      connectionId: 'conn-bit',
      profileIds: ['bit-env-1'],
    },
  )
  assert.equal(workspace.state.profiles[0]?.id, 'raccoon-uuid-bit-1')
  assert.equal(workspace.state.profiles[0]?.origin, 'attached')
})

test('attachBlockReason blocks managed providers and unconfirmed scopes', async () => {
  const { workspace } = setup()
  await workspace.initialize()
  assert.equal(workspace.attachBlockReason(), '此接入不支持导入已有 Profile')
})

test('proxy probe endpoint validators match Rust workbench_settings rules', () => {
  assert.equal(isValidGeoCustomUrl(''), true)
  assert.equal(isValidGeoCustomUrl('   '), true)
  assert.equal(isValidGeoCustomUrl('https://geo.example.com/json'), true)
  assert.equal(isValidGeoCustomUrl('http://127.0.0.1:8080/ip'), true)
  assert.equal(isValidGeoCustomUrl('ftp://geo.example.com/json'), false)
  assert.equal(isValidGeoCustomUrl('https://user:pass@geo.example.com/json'), false)
  assert.equal(isValidGeoCustomUrl('not-a-url'), false)

  assert.equal(isValidStunServer(''), true)
  assert.equal(isValidStunServer('  '), true)
  assert.equal(isValidStunServer('stun.cloudflare.com'), true)
  assert.equal(isValidStunServer('stun.cloudflare.com:3478'), true)
  assert.equal(isValidStunServer('stun://stun.l.google.com:19302/'), true)
  assert.equal(isValidStunServer('stun.cloudflare.com:0'), false)
  assert.equal(isValidStunServer('stun.cloudflare.com:70000'), false)
  assert.equal(isValidStunServer('stun.cloudflare.com/path'), false)
  assert.equal(isValidStunServer('-bad.example.com'), false)
})

test('BrowserProxyChangeIpResultSchema validates changed and unchanged exit outcomes', () => {
  const changed = BrowserProxyChangeIpResultSchema.parse({
    before: '203.0.113.10',
    ip: '198.51.100.24',
    country: 'US',
    city: 'Los Angeles',
    changed: true,
  })
  assert.equal(changed.changed, true)
  assert.equal(changed.city, 'Los Angeles')

  const unchanged = BrowserProxyChangeIpResultSchema.parse({
    before: '203.0.113.10',
    ip: '203.0.113.10',
    country: 'US',
    city: '',
    changed: false,
  })
  assert.equal(unchanged.changed, false)
})

test('Camoufox laboratory toggle, kernel status, and on-demand creation work together', async () => {
  const camoufox = connection('builtin-camoufox', 'camoufox')
  let enabled = false
  const base = setup()
  const { workspace } = setup({
    call: async (command, args) => {
      if (command === 'browser_managed_camoufox_set') {
        enabled = args?.enabled === true
        return { ...camoufox, enabled }
      }
      if (command === 'browser_connection_list')
        return [{ ...camoufox, enabled }]
      if (
        command === 'browser_window_list' ||
        command === 'browser_folder_list' ||
        command === 'browser_operation_list'
      )
        return []
      if (command === 'browser_connection_probe')
        return {
          connected: true,
          message: '首次创建时将自动下载内核',
          scopeId: camoufox.id,
          capabilities,
        }
      if (command === 'camoufox_kernel_status')
        return {
          platform: 'supported',
          installed: [{ version: '135.0.1-beta.24', binaryPath: '/engines/camoufox' }],
          downloading: false,
          download: null,
        }
      return base.workspace.api.call(command, args)
    },
  })
  await workspace.enable('camoufox', true)
  assert.equal(workspace.state.connectionId, camoufox.id)
  assert.equal(workspace.createBlockReason(), null)
  await workspace.loadKernels('camoufox')
  assert.equal(workspace.state.camoufoxKernels?.installed[0]?.version, '135.0.1-beta.24')
})

test('normalizeLoopbackEndpoint accepts bare ports and loopback URLs while rejecting external hosts', () => {
  assert.equal(normalizeLoopbackEndpoint('54346'), 'http://127.0.0.1:54346')
  assert.equal(normalizeLoopbackEndpoint(':54346'), 'http://127.0.0.1:54346')
  assert.equal(normalizeLoopbackEndpoint('127.0.0.1:54346'), 'http://127.0.0.1:54346')
  assert.equal(
    normalizeLoopbackEndpoint('http://localhost:54346/'),
    'http://localhost:54346',
  )
  assert.throws(() => normalizeLoopbackEndpoint('0'))
  assert.throws(() => normalizeLoopbackEndpoint('70000'))
  assert.throws(() => normalizeLoopbackEndpoint('http://192.168.1.10:54346'))
  assert.throws(() => normalizeLoopbackEndpoint('http://user:pass@127.0.0.1:54346'))
})

test('BitBrowser port auto-detect, null-scopeId attach, folder poll sync, and headless start work end-to-end', async () => {
  const attachCapabilities = { ...capabilities, attach: true }
  let bitEndpoint = 'http://127.0.0.1:54345'
  const makeBitConn = () => ({
    ...connection('builtin-bitbrowser', 'bitbrowser'),
    endpoint: bitEndpoint,
    capabilities: attachCapabilities,
    scopeId: 'builtin-bitbrowser',
    scopeConfirmed: true,
  })
  const bitProfile: BrowserWindow = {
    ...record('builtin-bitbrowser', 'stopped'),
    id: 'bit-uuid-1',
    providerId: 'bitbrowser',
    providerProfileId: 'remote-bit-1',
    origin: 'attached',
    groupId: 'folder-us',
  }
  const calls: { command: string; args?: Record<string, unknown> }[] = []
  const workspace = new NativeWorkspace({
    async call(command, args) {
      calls.push({ command, args })
      if (command === 'browser_connection_list') return [makeBitConn()]
      if (command === 'browser_connection_save') {
        const input = args?.input as { endpoint: string }
        bitEndpoint = input.endpoint
        return makeBitConn()
      }
      if (command === 'browser_bitbrowser_detect_endpoint') {
        bitEndpoint = 'http://127.0.0.1:54346'
        return {
          endpoint: bitEndpoint,
          changed: true,
          connection: makeBitConn(),
          probe: {
            connected: true,
            message: 'ok',
            scopeId: null,
            capabilities: attachCapabilities,
          },
        }
      }
      if (command === 'browser_connection_probe') {
        return {
          connected: true,
          message: 'ok',
          scopeId: null,
          capabilities: attachCapabilities,
        }
      }
      if (command === 'browser_window_list') return [bitProfile]
      if (command === 'browser_folder_list') {
        return [
          {
            id: 'folder-us',
            connectionId: 'builtin-bitbrowser',
            name: 'US Group',
            note: '',
            windowCount: 1,
            providerGroupId: 'rg-us',
          },
        ]
      }
      if (command === 'browser_operation_list') return []
      if (command === 'browser_window_sync_all') return [bitProfile]
      if (command === 'browser_workspace_poll') {
        return {
          profiles: [bitProfile],
          operations: [],
          probe: {
            connected: true,
            message: 'ok',
            scopeId: null,
            capabilities: attachCapabilities,
          },
          folders: [
            {
              id: 'folder-us',
              connectionId: 'builtin-bitbrowser',
              name: 'US Group Renamed',
              note: '',
              windowCount: 1,
              providerGroupId: 'rg-us',
            },
          ],
        }
      }
      if (command === 'browser_window_start') return null
      throw new Error(`unexpected ${command}`)
    },
  })

  await workspace.initialize('builtin-bitbrowser')
  // Real BitBrowser probe returns scopeId: null while connection.scopeId is 'builtin-bitbrowser'.
  assert.equal(workspace.attachBlockReason(), null)

  await workspace.saveBitBrowserEndpoint('54346')
  assert.equal(bitEndpoint, 'http://127.0.0.1:54346')

  const detected = await workspace.detectBitBrowserEndpoint()
  assert.equal(detected.endpoint, 'http://127.0.0.1:54346')
  assert.equal(detected.probe.connected, true)

  const synced = await workspace.syncAllVendorProfiles()
  assert.equal(synced.length, 1)

  await workspace.poll()
  assert.equal(workspace.state.folders[0]?.name, 'US Group Renamed')

  await workspace.start('bit-uuid-1', undefined, true, true)
  assert.deepEqual(
    calls.find((entry) => entry.command === 'browser_window_start')?.args,
    {
      id: 'bit-uuid-1',
      confirmDirect: true,
      headless: true,
    },
  )
})
