import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserCapabilities,
  BrowserConnection,
  BrowserConnectionProbe,
  BrowserOperation,
  BrowserProviderId,
} from '@nexus/contracts/browser'
import {
  peekForm,
  useFolderMeta,
  useProfile,
  useProfileUi,
  useViews,
} from '../entities/profile'
import { clearFormCache } from '../entities/profile/lib/formCache'
import { proxyChangeIp } from '../entities/proxy'
import { useProxy } from '../entities/proxy/lib/useProxy'
import { useTags } from '../entities/tag'
import type { Tag } from '../entities/tag/model/types'
import { useTrash, type TrashEntry } from '../entities/trash'
import { usePasswordAsk } from '../shared/model/passwordAsk'
import { useDirectStart } from '../shared/model/directStart'
import { nativeApi, type NativeFolder, type WorkspacePollResult } from './api'
import { NativeWorkspace, type NativeApi } from './controller'
import { connectProfileTable } from './profile-adapter'
import { connectTrash, moveNativeProfilesToTrash } from './trash-adapter'
import {
  loadNativeProfileForm,
  loadNativeProfileFormUnlocked,
  saveNativeFormFields,
} from './profile-form-adapter'
import {
  nativeCommandReason,
  nativeCommandVisible,
  runNativeCommand,
} from './command-policy'
import { useSidebarPrefs } from '../widgets/Sidebar/prefs'
import '../features/commands/profileCommands'
import { command } from '../features/commands'
import {
  nativeProfileProtect,
  nativeProfileSeal,
  nativeProfileUnlock,
} from './profile-lock-api'
import type {
  RaccoonCreateWindowInput,
  RaccoonUpdateWindowInput,
  RaccoonWindow,
} from './profile-metadata'
import { activateNativeRaccoon, setNativePreferenceConnection } from './runtime'
import { workspace } from './store'

const { invokeHandler, memoryStorage } = vi.hoisted(() => {
  const store = new Map<string, string>()
  const storage: Storage = {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
  const matchMedia = (query: string) => ({
    matches: false,
    media: String(query),
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      documentElement: {
        dataset: {} as Record<string, string>,
        style: {
          setProperty: () => {},
          removeProperty: () => {},
        },
      },
    }),
  )
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      localStorage: storage,
      location: { search: '' },
      devicePixelRatio: 1,
      matchMedia,
    }),
  )
  return {
    memoryStorage: store,
    invokeHandler: {
      current: null as
        ((command: string, args?: Record<string, unknown>) => Promise<unknown>) | null,
    },
  }
})

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => false,
  invoke: (command: string, args?: Record<string, unknown>) => {
    if (!invokeHandler.current) {
      throw new Error(`Unexpected Tauri invoke without backend: ${command}`)
    }
    return invokeHandler.current(command, args)
  },
}))

const SHARDBROWSER_RETENTION_SECONDS = 7 * 24 * 60 * 60

function capabilitiesFor(providerId: BrowserProviderId): BrowserCapabilities {
  const managed =
    providerId === 'cloakbrowser' ||
    providerId === 'aliasmode' ||
    providerId === 'shardbrowser'
  return {
    create: true,
    update: providerId !== 'adspower',
    deleteEnvironment: true,
    attach: !managed,
    manualProxy: true,
    proxyPlugin: providerId !== 'adspower',
    geoip: true,
    fingerprintSeed: managed,
    kernelSelection: managed || providerId === 'bitbrowser',
    transfer: providerId === 'cloakbrowser',
    bookmarks: managed,
    extensions: managed,
  }
}

function browserError(code: string, message: string, retryable = false) {
  return { code, message, retryable }
}

type ShardBrowserJson = NonNullable<RaccoonWindow['settings']['shardbrowser']>

type StoredVaultEntry = {
  password: string
  shardbrowserConfig: ShardBrowserJson
  settings: RaccoonWindow['settings']
}

type StoredTrashRecord = {
  connectionId: string
  providerId: BrowserProviderId
  deletedAt: number
}

class SimulatedRaccoonBackend implements NativeApi {
  readonly calls: { command: string; args?: Record<string, unknown> }[] = []
  readonly connections: BrowserConnection[]
  readonly profiles = new Map<string, RaccoonWindow>()
  readonly folders = new Map<string, NativeFolder>()
  readonly operations = new Map<string, BrowserOperation>()
  readonly trashed = new Map<string, StoredTrashRecord>()
  readonly tagsByConnection = new Map<string, Tag[]>()
  readonly knownManualProxies = new Set<string>(['proxy-healthy-1'])
  readonly healthyPluginEndpoints = new Set<number>([101])
  readonly shardConfigs = new Map<string, ShardBrowserJson>()
  private readonly vault = new Map<string, StoredVaultEntry>()
  private readonly unlockedIds = new Set<string>()
  private readonly startedAtMs = new Map<string, number>()
  private clockSec = 1_760_000_000
  private sortCounter = 0

  constructor() {
    const defs: {
      id: string
      providerId: BrowserProviderId
      name: string
      endpoint: string
    }[] = [
      {
        id: 'builtin-bitbrowser',
        providerId: 'bitbrowser',
        name: '比特浏览器',
        endpoint: 'http://127.0.0.1:54345',
      },
      {
        id: 'conn-adspower-main',
        providerId: 'adspower',
        name: 'AdsPower 主账号',
        endpoint: 'http://127.0.0.1:50325',
      },
      {
        id: 'builtin-shardbrowser',
        providerId: 'shardbrowser',
        name: 'ShardBrowser',
        endpoint: '',
      },
      {
        id: 'builtin-cloakbrowser',
        providerId: 'cloakbrowser',
        name: 'CloakBrowser',
        endpoint: '',
      },
      {
        id: 'builtin-aliasmode-chromium',
        providerId: 'aliasmode',
        name: 'AliasMode Chromium',
        endpoint: '',
      },
    ]
    this.connections = defs.map((def) => ({
      id: def.id,
      providerId: def.providerId,
      name: def.name,
      endpoint: def.endpoint,
      apiKey: null,
      defaultGroupId: null,
      scopeLabel: '本机',
      scopeId: def.id,
      scopeConfirmed: true,
      enabled: true,
      revision: 1,
      capabilities: capabilitiesFor(def.providerId),
    }))
    for (const conn of this.connections) {
      this.tagsByConnection.set(conn.id, [
        { id: `tag-${conn.providerId}-1`, name: `${conn.providerId}-vip`, color: 'blue' },
        {
          id: `tag-${conn.providerId}-2`,
          name: `${conn.providerId}-ops`,
          color: 'green',
        },
      ])
    }
  }

  advanceSeconds(seconds: number) {
    this.clockSec += seconds
  }

  simulateProcessRestart() {
    // Unlocked vault keys live only in Rust process memory and clear on restart.
    this.unlockedIds.clear()
  }

  async call(command: string, args?: Record<string, unknown>): Promise<unknown> {
    return nativeApi.call(command, args)
  }

  private requireConnection(id: unknown): BrowserConnection {
    const conn = this.connections.find((row) => row.id === id)
    if (!conn) throw browserError('connection_missing', 'Workspace 接入不存在')
    return conn
  }

  private visibleProfile(profile: RaccoonWindow): RaccoonWindow {
    if (profile.protected && !this.unlockedIds.has(profile.id)) {
      return structuredClone({
        ...profile,
        settings: {
          ...profile.settings,
          note: '',
          startUrl: '',
          extraLaunchArgs: '',
          shardbrowser: null,
        },
      })
    }
    return structuredClone(profile)
  }

  private activeProfilesFor(connectionId: string): RaccoonWindow[] {
    this.requireConnection(connectionId)
    return [...this.profiles.values()]
      .filter((row) => row.connectionId === connectionId && !this.trashed.has(row.id))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((row) => this.visibleProfile(row))
  }

  private foldersFor(connectionId: string): NativeFolder[] {
    this.requireConnection(connectionId)
    const active = [...this.profiles.values()].filter(
      (row) => row.connectionId === connectionId && !this.trashed.has(row.id),
    )
    return [...this.folders.values()]
      .filter((folder) => folder.connectionId === connectionId)
      .map((folder) => ({
        ...structuredClone(folder),
        windowCount: active.filter((row) => row.groupId === folder.id).length,
      }))
  }

  private probeFor(connectionId: string): BrowserConnectionProbe {
    const conn = this.requireConnection(connectionId)
    return {
      connected: true,
      message: 'ok',
      scopeId: conn.scopeId,
      capabilities: structuredClone(conn.capabilities),
    }
  }

  private pendingOperationsFor(connectionId: string): BrowserOperation[] {
    this.requireConnection(connectionId)
    return [...this.operations.values()]
      .filter(
        (op) =>
          op.connectionId === connectionId &&
          !['committed', 'cancelled', 'failed'].includes(op.phase),
      )
      .map((op) => structuredClone(op))
  }

  private verifyRequiredProxy(profile: RaccoonWindow) {
    if (profile.proxyMode === 'direct' || profile.proxyMode === 'provider') return
    if (profile.proxyMode === 'manual') {
      if (profile.proxyId) {
        if (!this.knownManualProxies.has(profile.proxyId)) {
          throw browserError(
            'proxy_missing',
            `必需代理 ${profile.proxyId} 不存在或不可用，已阻断启动`,
          )
        }
        return
      }
      if (!profile.proxy) {
        throw browserError('invalid_config', '必需手动代理缺失，已阻断启动')
      }
      return
    }
    if (profile.proxyMode === 'plugin') {
      if (
        profile.proxyPlugin !== 'studio.proxy-pool' ||
        profile.proxyEndpoint === null ||
        !this.healthyPluginEndpoints.has(profile.proxyEndpoint)
      ) {
        throw browserError(
          'invalid_config',
          '必需插件代理不可用，已阻断启动（禁止回退直连）',
        )
      }
    }
  }

  async handleInvoke(command: string, args?: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ command, args: args ? structuredClone(args) : undefined })
    switch (command) {
      case 'browser_connection_list':
        return structuredClone(this.connections)

      case 'browser_connection_probe':
        return this.probeFor(String(args?.id ?? ''))

      case 'browser_window_list':
        return this.activeProfilesFor(String(args?.connectionId ?? ''))

      case 'browser_workspace_poll': {
        const connectionId = String(args?.connectionId ?? '')
        const poll: WorkspacePollResult = {
          profiles: this.activeProfilesFor(connectionId),
          operations: this.pendingOperationsFor(connectionId),
          probe: this.probeFor(connectionId),
        }
        return poll
      }

      case 'browser_folder_list':
        return this.foldersFor(String(args?.connectionId ?? ''))

      case 'browser_folder_create': {
        const connectionId = String(args?.connectionId ?? '')
        this.requireConnection(connectionId)
        const name = String(args?.name ?? '').trim()
        if (!name) throw browserError('invalid_config', 'Folder 名称不能为空')
        const duplicate = [...this.folders.values()].some(
          (row) => row.connectionId === connectionId && row.name === name,
        )
        if (duplicate)
          throw browserError('invalid_config', '同一 Workspace 内已存在同名 Folder')
        const created: NativeFolder = {
          id: crypto.randomUUID(),
          connectionId,
          name,
          note: String(args?.note ?? ''),
          windowCount: 0,
          color: (args?.color as NativeFolder['color']) ?? null,
          icon: (args?.icon as NativeFolder['icon']) ?? 'folder',
        }
        this.folders.set(created.id, created)
        return structuredClone(created)
      }

      case 'browser_folder_update': {
        const connectionId = String(args?.connectionId ?? '')
        const id = String(args?.id ?? '')
        const existing = this.folders.get(id)
        if (!existing || existing.connectionId !== connectionId) {
          throw browserError('scope_mismatch', 'Folder 不属于当前 Workspace')
        }
        const updated: NativeFolder = {
          ...existing,
          name: String(args?.name ?? existing.name).trim(),
          note: String(args?.note ?? existing.note),
          color: (args?.color as NativeFolder['color']) ?? existing.color ?? null,
          icon: (args?.icon as NativeFolder['icon']) ?? existing.icon ?? 'folder',
        }
        this.folders.set(id, updated)
        return this.foldersFor(connectionId).find((row) => row.id === id)
      }

      case 'browser_folder_delete': {
        const connectionId = String(args?.connectionId ?? '')
        const id = String(args?.id ?? '')
        const existing = this.folders.get(id)
        if (!existing || existing.connectionId !== connectionId) {
          throw browserError('scope_mismatch', 'Folder 不属于当前 Workspace')
        }
        this.folders.delete(id)
        for (const profile of this.profiles.values()) {
          if (profile.connectionId === connectionId && profile.groupId === id) {
            profile.groupId = null
          }
        }
        return null
      }

      case 'browser_window_move_group': {
        const input = args?.input as {
          connectionId: string
          ids: string[]
          groupId: string | null
        }
        this.requireConnection(input.connectionId)
        if (input.groupId !== null) {
          const targetFolder = this.folders.get(input.groupId)
          if (!targetFolder || targetFolder.connectionId !== input.connectionId) {
            throw browserError('invalid_config', '目标 Folder 不属于当前 Workspace')
          }
        }
        for (const id of input.ids) {
          const row = this.profiles.get(id)
          if (!row || this.trashed.has(id)) {
            throw browserError('profile_missing', 'Profile 不存在')
          }
          if (row.connectionId !== input.connectionId) {
            throw browserError('scope_mismatch', '所选窗口不属于当前浏览器接入')
          }
        }
        for (const id of input.ids) {
          const row = this.profiles.get(id)!
          row.groupId = input.groupId
        }
        return structuredClone(input)
      }

      case 'browser_operation_list':
        return this.pendingOperationsFor(String(args?.connectionId ?? ''))

      case 'browser_operation_get': {
        const op = this.operations.get(String(args?.operationId ?? ''))
        return op ? structuredClone(op) : null
      }

      case 'browser_window_create': {
        const input = args?.input as RaccoonCreateWindowInput
        const conn = this.requireConnection(input.connectionId)
        if (input.groupId !== null) {
          const folder = this.folders.get(input.groupId)
          if (!folder || folder.connectionId !== conn.id) {
            throw browserError('invalid_config', 'Folder 不属于当前 Workspace')
          }
        }
        const id = crypto.randomUUID()
        const now = ++this.clockSec
        const managed =
          conn.providerId === 'shardbrowser' ||
          conn.providerId === 'cloakbrowser' ||
          conn.providerId === 'aliasmode'
        const providerProfileId = managed
          ? id
          : `${conn.providerId}-vendor-${this.sortCounter + 1}`
        const normalizedColor = input.color ? input.color.trim().toLowerCase() : null
        const normalizedTags = input.tagIds ? [...new Set(input.tagIds)] : []
        const shardConfig: ShardBrowserJson | null =
          conn.providerId === 'shardbrowser'
            ? (input.settings.shardbrowser ?? {
                name: input.name,
                notes: input.settings.note,
                navigator: {
                  user_agent:
                    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36',
                  platform: 'MacIntel',
                },
                _meta: {
                  id,
                  rev: 1,
                  color: normalizedColor ?? '',
                  pinned: input.pinned ?? false,
                },
              })
            : null
        if (shardConfig) {
          this.shardConfigs.set(id, structuredClone(shardConfig))
        }
        const created: RaccoonWindow = {
          id,
          name: input.name.trim(),
          protected: false,
          temporary: false,
          providerId: conn.providerId,
          connectionId: conn.id,
          providerProfileId,
          origin: 'created',
          state: 'stopped',
          version: input.kernelVersion ?? '141.0.7390.55',
          kernelVersion: input.kernelVersion,
          proxyMode: input.proxyMode,
          proxy: input.proxy,
          proxyId: input.proxyId ?? null,
          proxyPlugin: input.proxyPlugin,
          proxyEndpoint: input.proxyEndpoint,
          settings: {
            ...structuredClone(input.settings),
            fingerprintSeed: input.settings.fingerprintSeed ?? (managed ? 42_123 : null),
            shardbrowser: shardConfig,
          },
          groupId: input.groupId,
          color: normalizedColor,
          pinned: input.pinned ?? false,
          tagIds: normalizedTags,
          createdAt: now,
          lastOpenedAt: null,
          sortOrder: this.sortCounter++,
          activity: {
            launches: 0,
            totalRuntimeMs: 0,
          },
        }
        this.profiles.set(id, created)
        this.operations.set(input.operationId, {
          id: input.operationId,
          windowId: id,
          connectionId: conn.id,
          kind: 'create',
          phase: 'committed',
          message: null,
          createdAt: now,
          updatedAt: now,
        })
        return this.visibleProfile(created)
      }

      case 'browser_window_update': {
        const input = args?.input as RaccoonUpdateWindowInput
        const existing = this.profiles.get(input.id)
        if (!existing || this.trashed.has(input.id)) {
          throw browserError('profile_missing', 'Profile 不存在')
        }
        const canEditRunning =
          existing.providerId === 'shardbrowser' && existing.state === 'running'
        if (existing.state !== 'stopped' && !canEditRunning) {
          throw browserError('profile_busy', '请先确认 Profile 已停止')
        }
        if (existing.protected && !this.unlockedIds.has(input.id)) {
          throw browserError('password_required', '请先输入密码解锁 Profile')
        }
        if (input.groupId !== null) {
          const folder = this.folders.get(input.groupId)
          if (!folder || folder.connectionId !== existing.connectionId) {
            throw browserError('invalid_config', 'Folder 不属于当前 Workspace')
          }
        }
        const existingShard = existing.protected
          ? (this.vault.get(input.id)?.shardbrowserConfig ?? null)
          : (existing.settings.shardbrowser ?? null)
        const nextShard =
          existing.providerId === 'shardbrowser'
            ? (input.settings.shardbrowser ?? existingShard)
            : null
        if (nextShard) {
          this.shardConfigs.set(input.id, structuredClone(nextShard))
        }
        const nextSettings = {
          ...structuredClone(input.settings),
          shardbrowser: nextShard,
        }
        if (existing.protected) {
          const vaultEntry = this.vault.get(input.id)
          if (vaultEntry) {
            vaultEntry.shardbrowserConfig = structuredClone(nextShard ?? {})
            vaultEntry.settings = structuredClone(nextSettings)
          }
        }
        const updated: RaccoonWindow = {
          ...existing,
          name: input.name.trim(),
          proxyMode: input.proxyMode,
          proxy: input.proxy,
          proxyId: input.proxyId ?? null,
          proxyPlugin: input.proxyPlugin,
          proxyEndpoint: input.proxyEndpoint,
          groupId: input.groupId,
          color:
            input.color !== undefined
              ? input.color
                ? input.color.trim().toLowerCase()
                : null
              : existing.color,
          pinned: input.pinned ?? existing.pinned,
          tagIds: input.tagIds ? [...new Set(input.tagIds)] : existing.tagIds,
          settings: nextSettings,
        }
        this.profiles.set(updated.id, updated)
        return null
      }

      case 'browser_window_set_pin': {
        const connectionId = String(args?.connectionId ?? '')
        const id = String(args?.id ?? '')
        const pinned = Boolean(args?.pinned)
        const existing = this.profiles.get(id)
        if (!existing || existing.connectionId !== connectionId) {
          throw browserError('scope_mismatch', 'Profile 不属于当前 Workspace')
        }
        existing.pinned = pinned
        return pinned
      }

      case 'browser_window_start': {
        const id = String(args?.id ?? '')
        const password = typeof args?.password === 'string' ? args.password : undefined
        const confirmDirect = Boolean(args?.confirmDirect)
        const existing = this.profiles.get(id)
        if (!existing || this.trashed.has(id)) {
          throw browserError('profile_missing', 'Profile 不存在')
        }
        if (existing.state !== 'stopped') {
          throw browserError('profile_busy', 'Profile 未处于已停止状态')
        }
        if (existing.protected && !this.unlockedIds.has(id)) {
          const entry = this.vault.get(id)
          if (!password) {
            throw browserError('password_required', '请输入此 Profile 的密码')
          }
          if (!entry || entry.password !== password) {
            throw browserError('invalid_password', 'Profile 密码不正确')
          }
          this.unlockedIds.add(id)
        }
        if (
          existing.providerId === 'shardbrowser' &&
          existing.proxyMode === 'direct' &&
          !confirmDirect
        ) {
          throw browserError('direct_confirm_required', '直连启动需要显式确认')
        }
        this.verifyRequiredProxy(existing)
        const now = ++this.clockSec
        existing.state = 'running'
        existing.lastOpenedAt = now
        existing.activity = {
          launches: (existing.activity?.launches ?? 0) + 1,
          totalRuntimeMs: existing.activity?.totalRuntimeMs ?? 0,
        }
        this.startedAtMs.set(id, now * 1000)
        return null
      }

      case 'browser_window_stop': {
        const id = String(args?.id ?? '')
        const password = typeof args?.password === 'string' ? args.password : undefined
        const existing = this.profiles.get(id)
        if (!existing || this.trashed.has(id)) {
          throw browserError('profile_missing', 'Profile 不存在')
        }
        if (existing.protected) {
          const entry = this.vault.get(id)
          if (!password) {
            throw browserError('password_required', '停止加密 Profile 需输入密码重新密封')
          }
          if (!entry || entry.password !== password) {
            throw browserError('invalid_password', 'Profile 密码不正确')
          }
        }
        const now = ++this.clockSec
        const startedMs = this.startedAtMs.get(id) ?? now * 1000 - 5_000
        const elapsedMs = Math.max(1_000, now * 1000 - startedMs)
        existing.state = 'stopped'
        existing.activity = {
          launches: existing.activity?.launches ?? 1,
          totalRuntimeMs: (existing.activity?.totalRuntimeMs ?? 0) + elapsedMs,
        }
        this.startedAtMs.delete(id)
        if (existing.protected) {
          this.unlockedIds.delete(id)
        }
        return null
      }

      case 'browser_window_delete': {
        const id = String(args?.id ?? '')
        const existing = this.profiles.get(id)
        if (!existing) throw browserError('profile_missing', 'Profile 不存在')
        if (existing.state !== 'stopped') {
          throw browserError('profile_busy', '请先停止 Profile 再删除')
        }
        this.profiles.delete(id)
        this.trashed.delete(id)
        this.vault.delete(id)
        this.unlockedIds.delete(id)
        this.shardConfigs.delete(id)
        return null
      }

      case 'browser_profile_trash': {
        const connectionId = String(args?.connectionId ?? '')
        const ids = (args?.ids as string[]) ?? []
        this.requireConnection(connectionId)
        for (const id of ids) {
          const row = this.profiles.get(id)
          if (!row || row.connectionId !== connectionId) {
            throw browserError('scope_mismatch', 'Profile 不存在或不属于当前 Workspace')
          }
          if (row.state !== 'stopped') {
            throw browserError('profile_busy', '运行中的 Profile 不能移入回收站')
          }
        }
        const deletedAt = ++this.clockSec
        for (const id of ids) {
          const row = this.profiles.get(id)!
          this.trashed.set(id, {
            connectionId,
            providerId: row.providerId,
            deletedAt,
          })
        }
        return [...ids]
      }

      case 'browser_trash_list': {
        const connectionId = String(args?.connectionId ?? '')
        this.requireConnection(connectionId)
        const entries: TrashEntry[] = []
        for (const [id, record] of this.trashed.entries()) {
          if (record.connectionId !== connectionId) continue
          const profile = this.profiles.get(id)
          if (!profile) continue
          const folderName = profile.groupId
            ? (this.folders.get(profile.groupId)?.name ?? '')
            : ''
          entries.push({
            id,
            name: profile.name,
            folder: folderName,
            deleted_at: record.deletedAt,
            expires_at:
              record.providerId === 'shardbrowser'
                ? record.deletedAt + SHARDBROWSER_RETENTION_SECONDS
                : null,
            size_bytes: null,
          })
        }
        return entries
      }

      case 'browser_trash_restore': {
        const connectionId = String(args?.connectionId ?? '')
        const id = String(args?.id ?? '')
        const record = this.trashed.get(id)
        const profile = this.profiles.get(id)
        if (!record || !profile || record.connectionId !== connectionId) {
          throw browserError('trash_missing', 'Profile 不在当前 Workspace 回收站中')
        }
        this.trashed.delete(id)
        return { id, name: profile.name }
      }

      case 'browser_trash_purge': {
        const connectionId = String(args?.connectionId ?? '')
        const id = String(args?.id ?? '')
        const record = this.trashed.get(id)
        if (!record || record.connectionId !== connectionId) {
          throw browserError('trash_missing', 'Profile 不在当前 Workspace 回收站中')
        }
        this.trashed.delete(id)
        this.profiles.delete(id)
        this.vault.delete(id)
        this.unlockedIds.delete(id)
        this.shardConfigs.delete(id)
        return null
      }

      case 'browser_profile_protect': {
        const id = String(args?.id ?? '')
        const password = String(args?.password ?? '')
        const profile = this.profiles.get(id)
        if (!profile || profile.providerId !== 'shardbrowser') {
          throw browserError('unsupported', '仅 ShardBrowser Profile 支持本地密码密封')
        }
        if (profile.state !== 'stopped') {
          throw browserError('profile_busy', '请先停止 Profile 再启用密码保护')
        }
        const shardConfig = this.shardConfigs.get(id) ?? {}
        this.vault.set(id, {
          password,
          shardbrowserConfig: structuredClone(shardConfig),
          settings: structuredClone(profile.settings),
        })
        profile.protected = true
        this.unlockedIds.delete(id)
        return this.visibleProfile(profile)
      }

      case 'browser_profile_unlock': {
        const id = String(args?.id ?? '')
        const password = String(args?.password ?? '')
        const profile = this.profiles.get(id)
        const vaultEntry = this.vault.get(id)
        if (!profile || !profile.protected || !vaultEntry) {
          throw browserError('invalid_config', '此 Profile 未启用密码保护')
        }
        if (vaultEntry.password !== password) {
          throw browserError('invalid_password', 'Profile 密码不正确')
        }
        this.unlockedIds.add(id)
        return this.visibleProfile(profile)
      }

      case 'browser_profile_seal': {
        const id = String(args?.id ?? '')
        const profile = this.profiles.get(id)
        if (!profile || !profile.protected) {
          throw browserError('invalid_config', '此 Profile 未启用密码保护')
        }
        if (profile.state === 'running') {
          return this.visibleProfile(profile)
        }
        if (profile.state !== 'stopped') {
          throw browserError('profile_busy', '请先停止 Profile 再密封')
        }
        this.unlockedIds.delete(id)
        return this.visibleProfile(profile)
      }

      case 'shardbrowser_profile_config': {
        const connectionId = String(args?.connectionId ?? '')
        const id = String(args?.id ?? '')
        const profile = this.profiles.get(id)
        if (
          !profile ||
          profile.connectionId !== connectionId ||
          profile.providerId !== 'shardbrowser'
        ) {
          throw browserError(
            'scope_mismatch',
            'Profile 不属于当前 ShardBrowser Workspace',
          )
        }
        if (profile.protected && !this.unlockedIds.has(id)) {
          throw browserError('password_required', '请先输入密码解锁 Profile')
        }
        const config =
          this.vault.get(id)?.shardbrowserConfig ?? this.shardConfigs.get(id) ?? {}
        return structuredClone(config)
      }

      case 'browser_tag_list': {
        const connectionId = String(args?.connectionId ?? '')
        this.requireConnection(connectionId)
        const tags = this.tagsByConnection.get(connectionId) ?? []
        const by_profile: Record<string, string[]> = {}
        for (const row of this.profiles.values()) {
          if (
            row.connectionId === connectionId &&
            !this.trashed.has(row.id) &&
            row.tagIds &&
            row.tagIds.length > 0
          ) {
            by_profile[row.id] = [...row.tagIds]
          }
        }
        return { tags: structuredClone(tags), by_profile }
      }

      case 'browser_proxy_change_ip': {
        const id = String(args?.id ?? '')
        if (!this.knownManualProxies.has(id)) {
          throw browserError('proxy_missing', '代理不存在')
        }
        return {
          before: '203.0.113.10',
          ip: '198.51.100.42',
          country: 'FR',
          city: 'Paris',
          changed: true,
        }
      }

      default:
        throw browserError('unsupported', `Unhandled command in test backend: ${command}`)
    }
  }
}

function createInput(
  connectionId: string,
  overrides: Partial<RaccoonCreateWindowInput> = {},
): RaccoonCreateWindowInput {
  return {
    operationId: crypto.randomUUID(),
    connectionId,
    name: 'Test Profile',
    proxyMode: 'direct',
    proxy: null,
    proxyId: null,
    proxyPlugin: null,
    proxyEndpoint: null,
    groupId: null,
    kernelVersion: null,
    color: null,
    pinned: false,
    tagIds: [],
    ...overrides,
    settings: {
      platform: 'Vinted',
      note: 'Acceptance note',
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      fingerprintSeed: null,
      aliasEngine: null,
      operatingSystem: 'host',
      cpuCores: null,
      startUrl: 'https://www.vinted.fr',
      extraLaunchArgs: '',
      shardbrowser: null,
      ...(overrides.settings ?? {}),
    },
  }
}

async function answerNextPasswordPrompt(password: string) {
  for (let tick = 0; tick < 20 && !usePasswordAsk.getState().req; tick++) {
    await Promise.resolve()
  }
  const req = usePasswordAsk.getState().req
  expect(req).not.toBeNull()
  await req!.attempt({ password, newPassword: '' })
  req!.done({ value: true })
}

const initialWorkspaceState = workspace.state
const initialProfileState = useProfile.getState()
const initialProfileUiState = useProfileUi.getState()
const initialViewsState = useViews.getState()
const initialProxyState = useProxy.getState()
const initialTagsState = useTags.getState()
const initialTrashState = useTrash.getState()
const initialDirectStart = useDirectStart.getState()

describe('Raccoon 0.2 5-Provider End-to-End Acceptance Chain', () => {
  let backend: SimulatedRaccoonBackend
  let detachTable: (() => void) | null = null
  let detachTrash: (() => void) | null = null

  beforeEach(() => {
    memoryStorage.clear()
    clearFormCache()
    activateNativeRaccoon()
    backend = new SimulatedRaccoonBackend()
    invokeHandler.current = (command, args) => backend.handleInvoke(command, args)
    workspace.api = backend
    workspace.state = { ...initialWorkspaceState, busy: new Set() }
    useDirectStart.setState({ ask: false })
    useProxy.setState({
      proxies: [
        {
          id: 'proxy-healthy-1',
          name: 'FR Residential #1',
          kind: 'socks5',
          host: '127.0.0.1',
          port: 1080,
          username: '',
          password: '',
          country: 'FR',
          notes: '',
        },
      ],
      reload: async () => {},
    })
    useTags.setState({ tags: [], byProfile: {}, reload: async () => {} })
    detachTable = connectProfileTable(workspace)
    detachTrash = connectTrash(workspace)
  })

  afterEach(() => {
    detachTrash?.()
    detachTrash = null
    detachTable?.()
    detachTable = null
    invokeHandler.current = null
    clearFormCache()
    memoryStorage.clear()
    setNativePreferenceConnection(null)
    usePasswordAsk.setState({ req: null })
    useDirectStart.setState(initialDirectStart)
    workspace.api = nativeApi
    workspace.state = initialWorkspaceState
    useProfile.setState(initialProfileState)
    useProfileUi.setState(initialProfileUiState)
    useViews.setState(initialViewsState)
    useProxy.setState(initialProxyState)
    useTags.setState(initialTagsState)
    useTrash.setState(initialTrashState)
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('completes multi-workspace creation, metadata projection, folder/UI isolation, and simulated app restart across all 5 providers', async () => {
    await workspace.initialize('builtin-bitbrowser')
    expect(workspace.state.connectionId).toBe('builtin-bitbrowser')

    const providerSpecs: {
      connectionId: string
      providerId: BrowserProviderId
      folderName: string
      folderColor: NativeFolder['color']
      profileName: string
      color: string
      pinned: boolean
      kernelVersion: string | null
    }[] = [
      {
        connectionId: 'builtin-bitbrowser',
        providerId: 'bitbrowser',
        folderName: 'Bit US Stores',
        folderColor: 'blue',
        profileName: 'Bit Store 01',
        color: '#3366ff',
        pinned: true,
        kernelVersion: '130',
      },
      {
        connectionId: 'conn-adspower-main',
        providerId: 'adspower',
        folderName: 'Ads EU Stores',
        folderColor: 'green',
        profileName: 'Ads Store 01',
        color: '#22aa66',
        pinned: false,
        kernelVersion: null,
      },
      {
        connectionId: 'builtin-shardbrowser',
        providerId: 'shardbrowser',
        folderName: 'Shard Lab Stores',
        folderColor: 'violet',
        profileName: 'Shard Store 01',
        color: '#8844ee',
        pinned: true,
        kernelVersion: '141.0.7390.55',
      },
      {
        connectionId: 'builtin-cloakbrowser',
        providerId: 'cloakbrowser',
        folderName: 'Cloak Pro Stores',
        folderColor: 'orange',
        profileName: 'Cloak Store 01',
        color: '#dd7722',
        pinned: false,
        kernelVersion: '156.0.8078.47.1',
      },
      {
        connectionId: 'builtin-aliasmode-chromium',
        providerId: 'aliasmode',
        folderName: 'Alias Chromium Stores',
        folderColor: 'sky',
        profileName: 'Alias Store 01',
        color: '#1199cc',
        pinned: true,
        kernelVersion: '152.0.0.1-aliasmode.1',
      },
    ]

    const createdByProvider = new Map<
      BrowserProviderId,
      { profile: RaccoonWindow; folder: NativeFolder; tagId: string }
    >()

    // 1. Multi-Workspace Creation & Top-Level Metadata across all 5 providers
    for (const spec of providerSpecs) {
      await workspace.select(spec.connectionId)
      expect(workspace.createBlockReason()).toBeNull()

      const folder = await workspace.saveFolder(spec.folderName, undefined, {
        color: spec.folderColor ?? null,
        icon: 'briefcase',
      })
      const tagId = `tag-${spec.providerId}-1`
      const profile = await workspace.create(
        createInput(spec.connectionId, {
          name: spec.profileName,
          groupId: folder.id,
          color: spec.color,
          pinned: spec.pinned,
          tagIds: [tagId],
          kernelVersion: spec.kernelVersion,
          settings:
            spec.providerId === 'shardbrowser'
              ? {
                  platform: 'Vinted',
                  note: `${spec.providerId} note`,
                  geoip: true,
                  timezone: '',
                  locale: '',
                  viewport: 'default',
                  fingerprintSeed: 55_101,
                  aliasEngine: null,
                  operatingSystem: 'host',
                  cpuCores: null,
                  startUrl: 'https://www.vinted.fr',
                  extraLaunchArgs: '',
                  shardbrowser: {
                    name: spec.profileName,
                    notes: `${spec.providerId} note`,
                    navigator: {
                      user_agent:
                        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36',
                      platform: 'MacIntel',
                    },
                    _meta: {
                      id: '',
                      rev: 1,
                      color: spec.color,
                      pinned: spec.pinned,
                      extensions: ['ext-ublock'],
                    },
                  },
                }
              : {
                  platform: 'Vinted',
                  note: `${spec.providerId} note`,
                  geoip: true,
                  timezone: '',
                  locale: '',
                  viewport: 'default',
                  fingerprintSeed:
                    spec.providerId === 'cloakbrowser' || spec.providerId === 'aliasmode'
                      ? 65_432
                      : null,
                  aliasEngine: spec.providerId === 'aliasmode' ? 'chromium' : null,
                  operatingSystem: 'host',
                  cpuCores: null,
                  startUrl: 'https://www.vinted.fr',
                  extraLaunchArgs: '',
                  shardbrowser: null,
                },
        }),
      )

      createdByProvider.set(spec.providerId, { profile, folder, tagId })

      if (spec.providerId !== 'shardbrowser') {
        expect(profile.settings.shardbrowser ?? null).toBeNull()
      } else {
        expect(profile.settings.shardbrowser).not.toBeNull()
      }

      // Verify clean projection into useProfile table rows and folder metadata
      const tableRows = useProfile.getState().profiles
      expect(tableRows).toHaveLength(1)
      expect(tableRows[0]).toMatchObject({
        id: profile.id,
        providerId: spec.providerId,
        name: spec.profileName,
        folder: spec.folderName,
        color: spec.color,
        pinned: spec.pinned,
        nativeState: 'stopped',
      })
      expect(useProfile.getState().folderRegistry).toEqual([spec.folderName])
      expect(useFolderMeta.getState().byName[spec.folderName]).toEqual({
        color: spec.folderColor,
        icon: 'briefcase',
      })
    }

    // Verify togglePin works on an external provider (AdsPower) without fake shardbrowser JSON
    await workspace.select('conn-adspower-main')
    const adsProjected = useProfile.getState().profiles[0]!
    expect(adsProjected.pinned).toBe(false)
    await useProfile.getState().togglePin(adsProjected)
    expect(useProfile.getState().profiles[0]?.pinned).toBe(true)
    expect(workspace.state.profiles[0]?.settings.shardbrowser ?? null).toBeNull()

    // Start & stop BitBrowser profile once so activity is non-zero before restart check
    await workspace.select('builtin-bitbrowser')
    const bitEntry = createdByProvider.get('bitbrowser')!
    await workspace.start(bitEntry.profile.id)
    backend.advanceSeconds(12)
    await workspace.stop(bitEntry.profile.id)
    expect(workspace.state.profiles[0]?.activity?.launches).toBe(1)
    expect(workspace.state.profiles[0]?.activity?.totalRuntimeMs).toBeGreaterThanOrEqual(
      12_000,
    )

    // 2. Folder & Selection Isolation Across Workspaces
    await workspace.select('builtin-bitbrowser')
    const bitCustomView = useViews.getState().save(
      'Bit VIP View',
      {
        folder: 'Bit US Stores',
        filters: {
          status: 'idle',
          country: '',
          proxy: 'all',
          tag: bitEntry.tagId,
          lastRun: 'any',
        },
        sort: 'name-desc',
        columns: useProfileUi.getState().columns,
      },
      true,
    )
    expect(bitCustomView).not.toBeNull()
    useProfileUi.setState({
      selected: new Set([bitEntry.profile.id]),
      peekId: bitEntry.profile.id,
      folderDialog: { mode: 'create' },
      tagPicker: { profileIds: [bitEntry.profile.id], from: 'list' },
      search: 'Bit Store',
      sort: 'name-desc',
    })

    // Switch to AdsPower Workspace: temporary UI state clears, Folders stay isolated
    await workspace.select('conn-adspower-main')
    expect(workspace.state.folders.map((f) => f.name)).toEqual(['Ads EU Stores'])
    expect(useProfile.getState().folderRegistry).toEqual(['Ads EU Stores'])
    expect(useProfileUi.getState().selected.size).toBe(0)
    expect(useProfileUi.getState().peekId).toBeNull()
    expect(useProfileUi.getState().folderDialog).toBeNull()
    expect(useProfileUi.getState().tagPicker).toBeNull()
    expect(useProfileUi.getState().search).toBe('')
    expect(useViews.getState().views.some((view) => view.name === 'Bit VIP View')).toBe(
      false,
    )

    // Cross-Workspace move_group is rejected
    await expect(
      backend.call('browser_window_move_group', {
        input: {
          connectionId: 'conn-adspower-main',
          ids: [bitEntry.profile.id],
          groupId: createdByProvider.get('adspower')!.folder.id,
        },
      }),
    ).rejects.toMatchObject({ code: 'scope_mismatch' })

    useProfileUi.setState({
      sort: 'runtime-desc',
      selected: new Set([createdByProvider.get('adspower')!.profile.id]),
    })

    // Switch to ShardBrowser Workspace: clean slate and ShardBrowser-only Folder
    await workspace.select('builtin-shardbrowser')
    expect(workspace.state.folders.map((f) => f.name)).toEqual(['Shard Lab Stores'])
    expect(useProfileUi.getState().selected.size).toBe(0)

    // Switch back to BitBrowser: custom view & sort='name-desc' restore, selection stays empty
    await workspace.select('builtin-bitbrowser')
    expect(useProfileUi.getState().sort).toBe('name-desc')
    expect(useProfileUi.getState().selected.size).toBe(0)
    expect(useViews.getState().views.some((view) => view.name === 'Bit VIP View')).toBe(
      true,
    )

    // Switch back to AdsPower: sort='runtime-desc' restores
    await workspace.select('conn-adspower-main')
    expect(useProfileUi.getState().sort).toBe('runtime-desc')

    // 3. Simulated App Restart Persistence
    backend.simulateProcessRestart()
    const restartedWorkspace = new NativeWorkspace(backend)
    await restartedWorkspace.initialize('builtin-bitbrowser')

    for (const spec of providerSpecs) {
      await restartedWorkspace.select(spec.connectionId)
      const original = createdByProvider.get(spec.providerId)!
      expect(restartedWorkspace.state.folders).toHaveLength(1)
      expect(restartedWorkspace.state.folders[0]).toMatchObject({
        id: original.folder.id,
        connectionId: spec.connectionId,
        name: spec.folderName,
        windowCount: 1,
      })
      expect(restartedWorkspace.state.profiles).toHaveLength(1)
      const reloaded = restartedWorkspace.state.profiles[0]!
      expect(reloaded).toMatchObject({
        id: original.profile.id,
        providerId: spec.providerId,
        connectionId: spec.connectionId,
        providerProfileId: original.profile.providerProfileId,
        groupId: original.folder.id,
        color: spec.color,
        pinned: spec.providerId === 'adspower' ? true : spec.pinned,
        tagIds: [original.tagId],
      })
      if (spec.providerId === 'bitbrowser') {
        expect(reloaded.activity).toEqual({
          launches: 1,
          totalRuntimeMs: expect.any(Number),
        })
        expect(reloaded.activity!.totalRuntimeMs).toBeGreaterThanOrEqual(12_000)
      }
    }
  })

  it('runs start -> incremental workspace.poll -> stop -> 7-day ShardBrowser Trash vs external Trash/Delete lifecycle', async () => {
    await workspace.initialize('builtin-shardbrowser')
    const folder = await workspace.saveFolder('Lifecycle Folder')
    const first = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Shard Runner A',
        groupId: folder.id,
        kernelVersion: '141.0.7390.55',
      }),
    )
    const second = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Shard Idle B',
        groupId: folder.id,
        kernelVersion: '141.0.7390.55',
      }),
    )

    const idleRefBeforeStart = workspace.state.profiles.find(
      (row) => row.id === second.id,
    )!
    expect(idleRefBeforeStart).toBeDefined()

    // Start first profile
    await workspace.start(first.id, undefined, true)
    expect(useProfile.getState().running[first.id]).toEqual(expect.any(Number))
    const idleRefAfterStart = workspace.state.profiles.find(
      (row) => row.id === second.id,
    )!
    expect(idleRefAfterStart).toBe(idleRefBeforeStart)

    // Incremental poll updates running/activity without re-fetching browser_folder_list
    backend.calls.length = 0
    await workspace.poll()
    expect(backend.calls.map((c) => c.command)).toEqual(['browser_workspace_poll'])
    expect(backend.calls.some((c) => c.command === 'browser_folder_list')).toBe(false)
    // Unchanged row references are preserved across steady-state poll
    expect(workspace.state.profiles.find((row) => row.id === second.id)).toBe(
      idleRefAfterStart,
    )

    // Stop first profile and verify runtime accumulation
    backend.advanceSeconds(9)
    await workspace.stop(first.id)
    expect(useProfile.getState().running[first.id]).toBeUndefined()
    const stoppedFirst = workspace.state.profiles.find((row) => row.id === first.id)!
    expect(stoppedFirst.state).toBe('stopped')
    expect(stoppedFirst.activity?.launches).toBe(1)
    expect(stoppedFirst.activity?.totalRuntimeMs).toBeGreaterThanOrEqual(9_000)

    // ShardBrowser Trash has 7-day retention window and supports restore
    const movedShard = await moveNativeProfilesToTrash([first.id])
    expect(movedShard).toEqual([first.id])
    expect(workspace.state.profiles.map((row) => row.id)).toEqual([second.id])
    expect(useTrash.getState().items).toHaveLength(1)
    const shardTrashItem = useTrash.getState().items[0]!
    expect(shardTrashItem.id).toBe(first.id)
    expect(shardTrashItem.folder).toBe('Lifecycle Folder')
    expect(shardTrashItem.expires_at).toBe(
      shardTrashItem.deleted_at + SHARDBROWSER_RETENTION_SECONDS,
    )

    await useTrash.getState().restore(shardTrashItem)
    expect(useTrash.getState().items).toHaveLength(0)
    expect(workspace.state.profiles.map((row) => row.id)).toEqual([first.id, second.id])

    // External provider (BitBrowser + AdsPower): Trash has expires_at === null, and direct delete removes environment
    await workspace.select('builtin-bitbrowser')
    const bitProfile = await workspace.create(
      createInput('builtin-bitbrowser', {
        name: 'Bit External 1',
        kernelVersion: '130',
      }),
    )
    await moveNativeProfilesToTrash([bitProfile.id])
    expect(workspace.state.profiles).toHaveLength(0)
    expect(useTrash.getState().items).toHaveLength(1)
    expect(useTrash.getState().items[0]?.expires_at).toBeNull()
    await useTrash.getState().restore(useTrash.getState().items[0]!)
    expect(workspace.state.profiles.map((row) => row.id)).toEqual([bitProfile.id])

    await workspace.select('conn-adspower-main')
    const adsProfile = await workspace.create(
      createInput('conn-adspower-main', { name: 'Ads Delete Target' }),
    )
    expect(workspace.state.profiles).toHaveLength(1)
    await workspace.remove(adsProfile.id)
    expect(workspace.state.profiles).toHaveLength(0)
    expect(backend.profiles.has(adsProfile.id)).toBe(false)
  })

  it('enforces ShardBrowser password vault on start/stop/form-unlock without caching plaintext across switches, and blocks missing/broken proxies fail-closed', async () => {
    await workspace.initialize('builtin-shardbrowser')
    const vaulted = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Vaulted Shop',
        color: '#4477dd',
        pinned: true,
        kernelVersion: '141.0.7390.55',
        settings: {
          platform: 'Vinted',
          note: 'Secret vault note',
          geoip: true,
          timezone: '',
          locale: '',
          viewport: 'default',
          fingerprintSeed: 77_777,
          aliasEngine: null,
          operatingSystem: 'host',
          cpuCores: null,
          startUrl: 'https://seller.vinted.fr/secret',
          extraLaunchArgs: '',
          shardbrowser: {
            name: 'Vaulted Shop',
            notes: 'Secret vault note',
            navigator: {
              user_agent:
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36',
              platform: 'MacIntel',
            },
            _meta: { id: '', rev: 1, color: '#4477dd', pinned: true },
          },
        },
      }),
    )

    // Seal profile with password
    await nativeProfileProtect(vaulted.id, 'VaultPass#2026')
    await workspace.refresh()

    const sealedRow = workspace.state.profiles[0]!
    expect(sealedRow.protected).toBe(true)
    expect(sealedRow.color).toBe('#4477dd')
    expect(sealedRow.pinned).toBe(true)
    expect(sealedRow.settings.shardbrowser).toBeNull()
    expect(sealedRow.settings.note).toBe('')

    // Reading form or starting without password fails
    await expect(loadNativeProfileForm(vaulted.id)).rejects.toThrow(/密码/)
    await expect(workspace.start(vaulted.id, undefined, true)).rejects.toMatchObject({
      code: 'password_required',
    })
    await expect(
      workspace.start(vaulted.id, 'wrong-password', true),
    ).rejects.toMatchObject({
      code: 'invalid_password',
    })
    expect(workspace.state.profiles[0]?.state).toBe('stopped')

    // Unlock form via password: never stored in plaintext formCache, and cleared across Workspace switch + seal
    const unlockedForm = await loadNativeProfileFormUnlocked(vaulted.id, 'VaultPass#2026')
    expect(unlockedForm.notes).toBe('Secret vault note')
    expect(peekForm(vaulted.id)).toBeUndefined()

    await workspace.select('builtin-bitbrowser')
    expect(peekForm(vaulted.id)).toBeUndefined()
    await workspace.select('builtin-shardbrowser')
    await nativeProfileSeal(vaulted.id)
    await workspace.refresh()
    await expect(
      backend.call('shardbrowser_profile_config', {
        connectionId: 'builtin-shardbrowser',
        id: vaulted.id,
      }),
    ).rejects.toMatchObject({ code: 'password_required' })

    // Table startStop prompts for password on BOTH start and stop (re-sealing on stop)
    const tableRow = useProfile.getState().profiles[0]!
    const startPromise = useProfile
      .getState()
      .startStop(tableRow, { directChecked: true })
    await answerNextPasswordPrompt('VaultPass#2026')
    expect(await startPromise).toBeNull()
    expect(workspace.state.profiles[0]?.state).toBe('running')

    // Editing a running password-protected ShardBrowser profile works and keeps it running without premature seal error
    expect(
      nativeCommandReason(command('profile.edit')!, { ids: [vaulted.id] }),
    ).toBeNull()
    expect(
      nativeCommandReason(command('profile.saveAsTemplate')!, { ids: [vaulted.id] }),
    ).not.toBeNull()
    expect(
      nativeCommandReason(command('profile.trash')!, { ids: [vaulted.id] }),
    ).not.toBeNull()
    expect(
      nativeCommandReason(command('profile.removePassword')!, { ids: [vaulted.id] }),
    ).not.toBeNull()

    const unlockedWhileRunning = await loadNativeProfileFormUnlocked(
      vaulted.id,
      'VaultPass#2026',
    )
    await saveNativeFormFields({
      ...unlockedWhileRunning,
      name: 'Vaulted Shop Live',
      notes: 'Updated while running',
    })
    expect(workspace.state.profiles[0]?.state).toBe('running')
    expect(workspace.state.profiles[0]?.name).toBe('Vaulted Shop Live')

    const runningTableRow = useProfile.getState().profiles[0]!
    const stopPromise = useProfile.getState().startStop(runningTableRow)
    await answerNextPasswordPrompt('VaultPass#2026')
    expect(await stopPromise).toBeNull()
    expect(workspace.state.profiles[0]?.state).toBe('stopped')
    // Re-sealed after stop: starting again without password must fail
    await expect(workspace.start(vaulted.id, undefined, true)).rejects.toMatchObject({
      code: 'password_required',
    })
    // Unlock explicitly still works with the right password and retains the running edit
    await expect(
      nativeProfileUnlock(vaulted.id, 'VaultPass#2026'),
    ).resolves.toMatchObject({
      id: vaulted.id,
      protected: true,
      name: 'Vaulted Shop Live',
    })
    const reloadedUnlocked = await loadNativeProfileFormUnlocked(
      vaulted.id,
      'VaultPass#2026',
    )
    expect(reloadedUnlocked.notes).toBe('Updated while running')
    await nativeProfileSeal(vaulted.id)

    // Unprotected ShardBrowser profile also supports full edit & rename while running
    const liveEditable = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Shard Live Editable',
        kernelVersion: '141.0.7390.55',
      }),
    )
    await workspace.start(liveEditable.id, undefined, true)
    expect(
      workspace.state.profiles.find((row) => row.id === liveEditable.id)?.state,
    ).toBe('running')
    expect(
      nativeCommandReason(command('profile.edit')!, { ids: [liveEditable.id] }),
    ).toBeNull()
    expect(
      nativeCommandReason(command('profile.rename')!, { ids: [liveEditable.id] }),
    ).toBeNull()
    expect(
      nativeCommandReason(command('profile.proxy')!, { ids: [liveEditable.id] }),
    ).toBeNull()
    expect(
      nativeCommandReason(command('profile.clone')!, { ids: [liveEditable.id] }),
    ).toBeNull()
    expect(nativeCommandVisible(command('profile.saveAsTemplate')!)).toBe(true)
    expect(
      nativeCommandReason(command('profile.saveAsTemplate')!, { ids: [liveEditable.id] }),
    ).toBeNull()
    expect(
      nativeCommandReason(command('profile.importCookies')!, { ids: [liveEditable.id] }),
    ).not.toBeNull()
    expect(
      await useProfile.getState().renameProfile(liveEditable.id, 'Shard Renamed Live'),
    ).toBe(true)
    expect(workspace.state.profiles.find((row) => row.id === liveEditable.id)?.name).toBe(
      'Shard Renamed Live',
    )
    await workspace.stop(liveEditable.id)
    expect(
      nativeCommandReason(command('profile.saveAsTemplate')!, { ids: [liveEditable.id] }),
    ).toBeNull()

    // Non-ShardBrowser Workspaces hide profile.saveAsTemplate; global proxy Change IP maps through native contract
    await workspace.select('builtin-bitbrowser')
    expect(nativeCommandVisible(command('profile.saveAsTemplate')!)).toBe(false)
    await workspace.select('builtin-shardbrowser')
    await expect(proxyChangeIp('proxy-healthy-1')).resolves.toEqual({
      before: '203.0.113.10',
      after: { ip: '198.51.100.42', country_code: 'FR', city: 'Paris' },
      changed: true,
    })

    // Proxy Fail-Closed: missing manual proxyId and unavailable plugin proxy block launch without direct fallback
    const missingManualProxyProfile = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Broken Manual Proxy',
        proxyMode: 'manual',
        proxyId: 'deleted-proxy-999',
        kernelVersion: '141.0.7390.55',
      }),
    )
    await expect(
      workspace.start(missingManualProxyProfile.id, undefined, true),
    ).rejects.toMatchObject({
      code: 'proxy_missing',
    })
    const brokenManualAfter = workspace.state.profiles.find(
      (row) => row.id === missingManualProxyProfile.id,
    )!
    expect(brokenManualAfter.state).toBe('stopped')
    expect(brokenManualAfter.proxyMode).toBe('manual')
    expect(brokenManualAfter.activity?.launches).toBe(0)

    const brokenPluginProxyProfile = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Broken Plugin Proxy',
        proxyMode: 'plugin',
        proxyPlugin: 'studio.proxy-pool',
        proxyEndpoint: 999,
        kernelVersion: '141.0.7390.55',
      }),
    )
    const pluginTableRow = useProfile
      .getState()
      .profiles.find((row) => row.id === brokenPluginProxyProfile.id)!
    const failMessage = await useProfile
      .getState()
      .startStop(pluginTableRow, { directChecked: true })
    expect(failMessage).toContain('必需插件代理不可用')
    expect(useProfile.getState().failReasons[brokenPluginProxyProfile.id]).toContain(
      '必需插件代理不可用',
    )
    const brokenPluginAfter = workspace.state.profiles.find(
      (row) => row.id === brokenPluginProxyProfile.id,
    )!
    expect(brokenPluginAfter.state).toBe('stopped')
    expect(brokenPluginAfter.proxyMode).toBe('plugin')
    expect(brokenPluginAfter.activity?.launches).toBe(0)
  })

  it('supports drag-to-folder, undo, inline rename, clone, and per-workspace sidebar prefs across all Workspaces', async () => {
    await workspace.initialize('builtin-bitbrowser')

    // 1. BitBrowser Workspace: drag-to-folder, drop on All Profiles, Undo restoreFolders, inline rename, and clone
    await workspace.saveFolder('Bit Team Folder', undefined, {
      color: 'blue',
      icon: 'briefcase',
    })
    const bitA = await workspace.create(
      createInput('builtin-bitbrowser', { name: 'Bit Drag A' }),
    )
    const bitB = await workspace.create(
      createInput('builtin-bitbrowser', { name: 'Bit Drag B' }),
    )

    await useProfile.getState().setProfileFolder(bitA.id, 'Bit Team Folder')
    expect(useProfile.getState().profiles.find((row) => row.id === bitA.id)?.folder).toBe(
      'Bit Team Folder',
    )

    await useProfile.getState().moveMany([bitA.id, bitB.id], 'Bit Team Folder')
    expect(useProfile.getState().profiles.find((row) => row.id === bitB.id)?.folder).toBe(
      'Bit Team Folder',
    )

    // Drop bitA back onto "All Profiles"
    await useProfile.getState().setProfileFolder(bitA.id, '')
    expect(useProfile.getState().profiles.find((row) => row.id === bitA.id)?.folder).toBe(
      '',
    )
    expect(useProfile.getState().profiles.find((row) => row.id === bitB.id)?.folder).toBe(
      'Bit Team Folder',
    )

    // Mod+Z Undo restores mixed previous folder assignments
    await useProfile.getState().restoreFolders(
      new Map([
        [bitA.id, 'Bit Team Folder'],
        [bitB.id, ''],
      ]),
    )
    expect(useProfile.getState().profiles.find((row) => row.id === bitA.id)?.folder).toBe(
      'Bit Team Folder',
    )
    expect(useProfile.getState().profiles.find((row) => row.id === bitB.id)?.folder).toBe(
      '',
    )

    // Inline table rename is NOT hijacked by modal editor for unprotected BitBrowser profile
    expect(runNativeCommand(command('profile.rename')!, { ids: [bitA.id] })).toBe(false)
    expect(await useProfile.getState().renameProfile(bitA.id, 'Bit Drag A Renamed')).toBe(
      true,
    )
    expect(workspace.state.profiles.find((row) => row.id === bitA.id)?.name).toBe(
      'Bit Drag A Renamed',
    )

    // Clone in BitBrowser Workspace creates localized copy and stamps arrived animation
    await useProfile.getState().cloneProfile(bitA.id)
    const bitCloned = workspace.state.profiles.find(
      (row) => row.id !== bitA.id && row.id !== bitB.id,
    )
    expect(bitCloned).toBeDefined()
    expect(bitCloned!.groupId).toBe(
      workspace.state.folders.find((f) => f.name === 'Bit Team Folder')?.id ?? null,
    )
    expect(useProfile.getState().arrived[bitCloned!.id]).toEqual(expect.any(Number))

    // 2. AdsPower Workspace: provider fields stay read-only while Raccoon Folder drag/move works cleanly
    await workspace.select('conn-adspower-main')
    await workspace.saveFolder('Ads Folder')
    const adsProfile = await workspace.create(
      createInput('conn-adspower-main', { name: 'Ads Organize' }),
    )
    expect(
      nativeCommandReason(command('profile.edit')!, { ids: [adsProfile.id] }),
    ).not.toBeNull()
    await useProfile.getState().setProfileFolder(adsProfile.id, 'Ads Folder')
    expect(
      useProfile.getState().profiles.find((row) => row.id === adsProfile.id)?.folder,
    ).toBe('Ads Folder')
    await useProfile.getState().setProfileFolder(adsProfile.id, '')
    expect(
      useProfile.getState().profiles.find((row) => row.id === adsProfile.id)?.folder,
    ).toBe('')

    // Sidebar preferences isolate per Workspace connectionId
    useSidebarPrefs.getState().setRail(true)
    useSidebarPrefs.getState().toggleGroup('folders')
    expect(useSidebarPrefs.getState().rail).toBe(true)
    expect(useSidebarPrefs.getState().collapsed.folders).toBe(true)

    await workspace.select('builtin-shardbrowser')
    expect(useSidebarPrefs.getState().rail).toBe(false)
    expect(Boolean(useSidebarPrefs.getState().collapsed.folders)).toBe(false)

    await workspace.select('conn-adspower-main')
    expect(useSidebarPrefs.getState().rail).toBe(true)
    expect(useSidebarPrefs.getState().collapsed.folders).toBe(true)

    // 3. ShardBrowser Workspace: inline rename syncs internal shardbrowser config name; protected profile opens modal
    await workspace.select('builtin-shardbrowser')
    const shardInline = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Shard Inline',
        kernelVersion: '141.0.7390.55',
      }),
    )
    expect(runNativeCommand(command('profile.rename')!, { ids: [shardInline.id] })).toBe(
      false,
    )
    expect(
      await useProfile.getState().renameProfile(shardInline.id, 'Shard Inline Updated'),
    ).toBe(true)
    expect(backend.shardConfigs.get(shardInline.id)?.name).toBe('Shard Inline Updated')

    const shardProtected = await workspace.create(
      createInput('builtin-shardbrowser', {
        name: 'Shard Protected',
        kernelVersion: '141.0.7390.55',
      }),
    )
    await nativeProfileProtect(shardProtected.id, 'VaultPass#123')
    await nativeProfileSeal(shardProtected.id)
    await workspace.refresh()
    expect(
      runNativeCommand(command('profile.rename')!, { ids: [shardProtected.id] }),
    ).toBe(true)
  })
})
