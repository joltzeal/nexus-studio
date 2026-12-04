import type {
  BrowserConnection,
  BrowserConnectionProbe,
  BrowserOperation,
  RemoteProfile,
} from '@nexus/contracts/browser'
import type { BrowserProviderId } from '@nexus/contracts/browser'
import type {
  BitBrowserDetectResult,
  CloakKernelStatus,
  KernelStatus,
  NativeFolder,
  WorkspacePollResult,
} from './api.ts'
import type {
  RaccoonCreateWindowInput,
  RaccoonUpdateWindowInput,
  RaccoonWindow,
} from './profile-metadata.ts'
import type { FolderMeta } from '../entities/profile/lib/folderMeta'

export type NativeApi = {
  call(command: string, args?: Record<string, unknown>): Promise<unknown>
}
export type ManagedProvider = 'cloakbrowser' | 'shardbrowser' | 'camoufox' | 'aliasmode'
export type WorkspaceState = {
  connections: BrowserConnection[]
  connectionId: string | null
  profiles: RaccoonWindow[]
  folders: NativeFolder[]
  operations: BrowserOperation[]
  probe: BrowserConnectionProbe | null
  kernels: KernelStatus | null
  cloakKernels: CloakKernelStatus | null
  camoufoxKernels: KernelStatus | null
  aliasChromiumKernels: KernelStatus | null
  aliasFirefoxKernels: KernelStatus | null
  loading: boolean
  error: string | null
  pendingCreateId: string | null
  busy: ReadonlySet<string>
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left instanceof Set && right instanceof Set) {
    if (left.size !== right.size) return false
    for (const value of left) if (!right.has(value)) return false
    return true
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => sameValue(value, right[index]))
    )
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object')
    return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        sameValue(leftRecord[key], rightRecord[key]),
    )
  )
}

type ProfileScalars = RaccoonWindow & {
  binaryPath?: unknown
  activity?: {
    launches?: number
    totalRuntimeMs?: number
    runningSince?: unknown
  }
}

function sameProfileScalars(left: ProfileScalars, right: ProfileScalars): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.state === right.state &&
    left.proxyMode === right.proxyMode &&
    left.proxyId === right.proxyId &&
    left.proxy === right.proxy &&
    left.proxyEndpoint === right.proxyEndpoint &&
    left.groupId === right.groupId &&
    left.color === right.color &&
    left.pinned === right.pinned &&
    left.protected === right.protected &&
    left.lastOpenedAt === right.lastOpenedAt &&
    left.createdAt === right.createdAt &&
    left.kernelVersion === right.kernelVersion &&
    left.binaryPath === right.binaryPath &&
    left.activity?.launches === right.activity?.launches &&
    left.activity?.totalRuntimeMs === right.activity?.totalRuntimeMs &&
    left.activity?.runningSince === right.activity?.runningSince
  )
}

function reconcileProfiles(
  previous: RaccoonWindow[],
  incoming: RaccoonWindow[],
): RaccoonWindow[] {
  if (previous.length === 0) return incoming.length === 0 ? previous : incoming
  let byId: Map<string, RaccoonWindow> | null = null
  const reconciled = incoming.map((nextRow, index) => {
    const indexed = previous[index]
    const prevRow =
      indexed?.id === nextRow.id
        ? indexed
        : (byId ??= new Map(previous.map((row) => [row.id, row]))).get(nextRow.id)
    if (prevRow && sameProfileScalars(prevRow, nextRow) && sameValue(prevRow, nextRow)) {
      return prevRow
    }
    return nextRow
  })
  if (
    reconciled.length === previous.length &&
    reconciled.every((row, index) => row === previous[index])
  ) {
    return previous
  }
  return reconciled
}

function sameGroupCounts(left: RaccoonWindow[], right: RaccoonWindow[]): boolean {
  if (left === right) return true
  if (
    left.length === right.length &&
    left.every((row, index) => row.groupId === right[index]?.groupId)
  ) {
    return true
  }
  const counts = new Map<string, number>()
  for (const row of left) {
    if (row.groupId) counts.set(row.groupId, (counts.get(row.groupId) ?? 0) + 1)
  }
  for (const row of right) {
    if (row.groupId) counts.set(row.groupId, (counts.get(row.groupId) ?? 0) - 1)
  }
  for (const delta of counts.values()) {
    if (delta !== 0) return false
  }
  return true
}

function reconcileFolderCounts(
  folders: NativeFolder[],
  previousProfiles: RaccoonWindow[],
  nextProfiles: RaccoonWindow[],
): NativeFolder[] {
  if (folders.length === 0 || sameGroupCounts(previousProfiles, nextProfiles)) {
    return folders
  }
  const counts = new Map<string, number>()
  for (const row of nextProfiles) {
    if (row.groupId) counts.set(row.groupId, (counts.get(row.groupId) ?? 0) + 1)
  }
  let changed = false
  const nextFolders = folders.map((folder) => {
    const windowCount = counts.get(folder.id) ?? 0
    if (folder.windowCount === windowCount) return folder
    changed = true
    return { ...folder, windowCount }
  })
  return changed ? nextFolders : folders
}

function reconcileFolders(
  previous: NativeFolder[],
  incoming: NativeFolder[],
): NativeFolder[] {
  if (previous.length === 0 && incoming.length === 0) return previous
  const byId = new Map(previous.map((folder) => [folder.id, folder]))
  const reconciled = incoming.map((next) => {
    const prev = byId.get(next.id)
    return prev && sameValue(prev, next) ? prev : next
  })
  if (
    reconciled.length === previous.length &&
    reconciled.every((folder, index) => folder === previous[index])
  ) {
    return previous
  }
  return reconciled
}

export function normalizeLoopbackEndpoint(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('请输入有效的本机端口或 API 地址')
  if (/^\d{1,5}$/.test(trimmed)) {
    const port = Number(trimmed)
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw new Error('端口号需在 1 到 65535 之间')
    return `http://127.0.0.1:${port}`
  }
  if (/^:\d{1,5}$/.test(trimmed)) {
    const port = Number(trimmed.slice(1))
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw new Error('端口号需在 1 到 65535 之间')
    return `http://127.0.0.1:${port}`
  }
  const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error('本机 API 地址格式无效')
  }
  const host = parsed.hostname.toLowerCase()
  const isLoopback =
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host === '[::1]' ||
    host === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  const port = Number(parsed.port)
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !isLoopback ||
    !parsed.port ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535 ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    (parsed.pathname !== '' && parsed.pathname !== '/')
  ) {
    throw new Error('请填写本机回环地址与端口（如 127.0.0.1:54346）')
  }
  return `${parsed.protocol}//${parsed.host}`
}

export class NativeWorkspace {
  api: NativeApi
  state: WorkspaceState = {
    connections: [],
    connectionId: null,
    profiles: [],
    folders: [],
    operations: [],
    probe: null,
    kernels: null,
    cloakKernels: null,
    camoufoxKernels: null,
    aliasChromiumKernels: null,
    aliasFirefoxKernels: null,
    loading: true,
    error: null,
    pendingCreateId: null,
    busy: new Set(),
  }
  private generation = 0
  private initialization: Promise<void> | null = null
  private reads = 0
  private listeners = new Set<() => void>()

  constructor(api: NativeApi) {
    this.api = api
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  snapshot = () => this.state
  private publish(patch: Partial<WorkspaceState>) {
    const changed = Object.entries(patch).some(
      ([key, value]) => !sameValue(this.state[key as keyof WorkspaceState], value),
    )
    if (!changed) return
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  initialize(preferred?: string | null): Promise<void> {
    if (this.initialization) return this.initialization
    this.initialization = this.initializeWorkspace(preferred).finally(() => {
      this.initialization = null
    })
    return this.initialization
  }

  private async initializeWorkspace(preferred?: string | null) {
    try {
      const connections = (await this.api.call(
        'browser_connection_list',
      )) as BrowserConnection[]
      this.publish({ connections })
      const target = preferred ?? this.state.connectionId
      const selected =
        (target
          ? connections.find((row) => row.enabled && row.id === target)
          : undefined) ??
        connections.find((row) => row.enabled && row.providerId === 'bitbrowser') ??
        connections.find((row) => row.enabled && row.providerId === 'shardbrowser') ??
        connections.find((row) => row.enabled && row.providerId === 'cloakbrowser') ??
        connections.find((row) => row.enabled)
      await this.select(selected?.id ?? null)
    } catch (error) {
      this.publish({ loading: false, error: String(error) })
      throw error
    }
  }

  async reloadConnections(fallbackId?: string | null) {
    const connections = (await this.api.call(
      'browser_connection_list',
    )) as BrowserConnection[]
    this.publish({ connections })
    const current = this.state.connectionId
      ? connections.find((row) => row.enabled && row.id === this.state.connectionId)
      : undefined
    if (current) {
      await this.refresh()
      return
    }
    const next =
      (fallbackId
        ? connections.find((row) => row.enabled && row.id === fallbackId)
        : undefined) ??
      connections.find((row) => row.enabled && row.providerId === 'bitbrowser') ??
      connections.find((row) => row.enabled && row.providerId === 'shardbrowser') ??
      connections.find((row) => row.enabled && row.providerId === 'cloakbrowser') ??
      connections.find((row) => row.enabled)
    await this.select(next?.id ?? null)
  }

  async select(connectionId: string | null) {
    this.generation++
    if (connectionId) {
      try {
        if (
          typeof localStorage !== 'undefined' &&
          typeof localStorage.setItem === 'function'
        ) {
          localStorage.setItem('raccoon.v2.activeConnection', connectionId)
        }
      } catch {
        // Storage preferences are best effort.
      }
    }
    this.publish({
      connectionId,
      profiles: [],
      folders: [],
      operations: [],
      probe: null,
      loading: !!connectionId,
      error: null,
      pendingCreateId: null,
    })
    if (connectionId) await this.refresh()
  }

  async refresh() {
    const { connectionId } = this.state
    if (!connectionId) {
      this.publish({ loading: false })
      return
    }
    const generation = this.generation
    const read = ++this.reads
    try {
      const [profiles, folders, operations, probe] = await Promise.all([
        this.api.call('browser_window_list', { connectionId }),
        this.api.call('browser_folder_list', { connectionId }),
        this.api.call('browser_operation_list', { connectionId }),
        this.api.call('browser_connection_probe', { id: connectionId }),
      ])
      if (generation !== this.generation || read !== this.reads) return
      const rows = profiles as RaccoonWindow[]
      if (rows.some((row) => row.connectionId !== connectionId))
        throw new Error('Profile 返回了其他 Workspace 的数据')
      const reconciledProfiles = reconcileProfiles(this.state.profiles, rows)
      const scopedFolders = folders as NativeFolder[]
      if (scopedFolders.some((row) => row.connectionId !== connectionId))
        throw new Error('Folder 返回了其他 Workspace 的数据')
      const scopedOperations = operations as BrowserOperation[]
      const pendingCreateId =
        this.state.pendingCreateId &&
        scopedOperations.some(
          (operation) =>
            operation.id === this.state.pendingCreateId &&
            ['committed', 'cancelled', 'failed'].includes(operation.phase),
        )
          ? null
          : this.state.pendingCreateId
      this.publish({
        profiles: reconciledProfiles,
        folders: scopedFolders,
        operations: scopedOperations,
        probe: probe as BrowserConnectionProbe,
        loading: false,
        error: null,
        pendingCreateId,
      })
    } catch (error) {
      if (generation === this.generation && read === this.reads)
        this.publish({
          loading: false,
          error: String(error),
          probe: null,
          profiles: this.state.profiles.map((row) => ({ ...row, state: 'unknown' })),
        })
      throw error
    }
  }

  async poll() {
    const { connectionId } = this.state
    if (!connectionId) return
    const generation = this.generation
    const read = ++this.reads
    try {
      let result: WorkspacePollResult
      try {
        result = (await this.api.call('browser_workspace_poll', {
          connectionId,
        })) as WorkspacePollResult
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        if (!/unknown.*command/i.test(message)) throw cause
        const [profiles, operations, probe] = await Promise.all([
          this.api.call('browser_window_list', { connectionId }),
          this.api.call('browser_operation_list', { connectionId }),
          this.api.call('browser_connection_probe', { id: connectionId }),
        ])
        result = {
          profiles: profiles as RaccoonWindow[],
          operations: operations as BrowserOperation[],
          probe: probe as BrowserConnectionProbe,
        }
      }
      if (generation !== this.generation || read !== this.reads) return
      const rows = result.profiles
      if (rows.some((row) => row.connectionId !== connectionId))
        throw new Error('Profile 返回了其他 Workspace 的数据')
      const reconciledProfiles = reconcileProfiles(this.state.profiles, rows)
      let nextFolders: NativeFolder[]
      if (result.folders !== undefined) {
        if (result.folders.some((row) => row.connectionId !== connectionId))
          throw new Error('Folder 返回了其他 Workspace 的数据')
        nextFolders = reconcileFolders(this.state.folders, result.folders)
      } else {
        nextFolders = reconcileFolderCounts(
          this.state.folders,
          this.state.profiles,
          reconciledProfiles,
        )
      }
      const scopedOperations = result.operations
      const pendingCreateId =
        this.state.pendingCreateId &&
        scopedOperations.some(
          (operation) =>
            operation.id === this.state.pendingCreateId &&
            ['committed', 'cancelled', 'failed'].includes(operation.phase),
        )
          ? null
          : this.state.pendingCreateId
      this.publish({
        profiles: reconciledProfiles,
        folders: nextFolders,
        operations: scopedOperations,
        probe: result.probe,
        loading: false,
        error: null,
        pendingCreateId,
      })
    } catch (error) {
      if (generation === this.generation && read === this.reads)
        this.publish({
          loading: false,
          error: String(error),
          probe: null,
          profiles: this.state.profiles.map((row) => ({ ...row, state: 'unknown' })),
        })
      throw error
    }
  }

  private provider(id = this.state.connectionId): BrowserProviderId | null {
    return this.state.connections.find((row) => row.id === id)?.providerId ?? null
  }

  async loadKernels(
    provider: ManagedProvider | null = this.provider() as ManagedProvider | null,
  ) {
    if (provider === 'cloakbrowser') {
      const cloakKernels = (await this.api.call('kernel_status', {
        refresh: false,
      })) as CloakKernelStatus
      this.publish({ cloakKernels })
      return
    }
    if (provider === 'camoufox') {
      const camoufoxKernels = (await this.api.call(
        'camoufox_kernel_status',
      )) as KernelStatus
      this.publish({ camoufoxKernels })
      return
    }
    if (provider === 'aliasmode') {
      const [aliasChromiumKernels, aliasFirefoxKernels] = (await Promise.all([
        this.api.call('aliasmode_kernel_status', { engine: 'chromium' }),
        this.api.call('aliasmode_kernel_status', { engine: 'firefox' }),
      ])) as [KernelStatus, KernelStatus]
      this.publish({ aliasChromiumKernels, aliasFirefoxKernels })
      return
    }
    const kernels = (await this.api.call('shardbrowser_kernel_status')) as KernelStatus
    this.publish({ kernels })
  }

  createBlockReason() {
    const connection = this.state.connections.find(
      (row) => row.id === this.state.connectionId,
    )
    if (!connection) return '请先选择 Workspace'
    if (!connection.enabled) return `请在实验室启用 ${connection.name}`
    if (
      ![
        'shardbrowser',
        'cloakbrowser',
        'bitbrowser',
        'adspower',
        'aliasmode',
        'camoufox',
      ].includes(connection.providerId)
    )
      return '此接入尚未接入当前工作台'
    if (this.state.loading) return '正在检查浏览器接入'
    if (!this.state.probe?.connected)
      return (
        this.state.probe?.message ??
        (connection.providerId === 'bitbrowser'
          ? '请先启动比特浏览器'
          : '请检查浏览器接入状态')
      )
    if (!this.state.probe.capabilities.create) return '此接入不支持创建 Profile'
    if (this.state.pendingCreateId) return '上次创建结果待核对，请先核对操作'
    if (
      this.state.operations.some(
        (operation) =>
          operation.kind === 'create' &&
          !['committed', 'cancelled', 'failed'].includes(operation.phase),
      )
    )
      return '上次创建结果待核对，请先核对操作'
    return null
  }

  attachBlockReason() {
    const connection = this.state.connections.find(
      (row) => row.id === this.state.connectionId,
    )
    if (!connection) return '请先选择 Workspace'
    if (!connection.enabled) return `请在设置中启用 ${connection.name}`
    if (!connection.capabilities.attach) return '此接入不支持导入已有 Profile'
    if (this.state.loading) return '正在检查浏览器接入'
    if (!this.state.probe?.connected)
      return (
        this.state.probe?.message ??
        (connection.providerId === 'bitbrowser'
          ? '请先启动比特浏览器'
          : '请检查浏览器接入状态')
      )
    if (!connection.scopeConfirmed) return '请先在设置中确认此浏览器接入的作用域'
    if (
      (connection.providerId !== 'bitbrowser' && !this.state.probe.scopeId) ||
      (this.state.probe.scopeId !== null &&
        connection.scopeId !== null &&
        this.state.probe.scopeId !== connection.scopeId)
    )
      return '浏览器接入作用域已变化，请先在设置中重新确认'
    if (!this.state.probe.capabilities.attach) return '此接入不支持导入已有 Profile'
    if (this.state.pendingCreateId) return '上次创建结果待核对，请先核对操作'
    if (
      this.state.operations.some(
        (operation) =>
          operation.kind === 'create' &&
          !['committed', 'cancelled', 'failed'].includes(operation.phase),
      )
    )
      return '上次创建结果待核对，请先核对操作'
    return null
  }

  async discover(connectionId = this.state.connectionId): Promise<RemoteProfile[]> {
    if (!connectionId) throw new Error('请先选择 Workspace')
    const connection = this.state.connections.find((row) => row.id === connectionId)
    if (!connection?.capabilities.attach) throw new Error('此接入不支持导入已有 Profile')
    return (await this.api.call('browser_profile_discover', {
      connectionId,
    })) as RemoteProfile[]
  }

  async attach(
    profileIds: string[],
    connectionId = this.state.connectionId,
  ): Promise<RaccoonWindow[]> {
    const unique = [
      ...new Set(profileIds.map((id) => id.trim()).filter((id) => id.length > 0)),
    ]
    if (unique.length === 0) throw new Error('请至少选择一个 Profile')
    if (!connectionId || connectionId !== this.state.connectionId)
      throw new Error('Workspace 已切换，请重新打开接入弹窗')
    const blocked = this.attachBlockReason()
    if (blocked) throw new Error(blocked)
    const generation = this.generation
    this.reads++
    const attached = (await this.api.call('browser_window_attach', {
      connectionId,
      profileIds: unique,
    })) as RaccoonWindow[]
    if (generation === this.generation) {
      const attachedIds = new Set(attached.map((row) => row.id))
      this.publish({
        profiles: [
          ...this.state.profiles.filter((row) => !attachedIds.has(row.id)),
          ...attached,
        ],
      })
      await this.refresh().catch(() => {})
    }
    return attached
  }

  async syncAllVendorProfiles(
    connectionId = this.state.connectionId,
  ): Promise<RaccoonWindow[]> {
    if (!connectionId) throw new Error('请先选择 Workspace')
    const sameWorkspace = connectionId === this.state.connectionId
    if (sameWorkspace) {
      const blocked = this.attachBlockReason()
      if (blocked) throw new Error(blocked)
    }
    const generation = this.generation
    this.reads++
    const attached = (await this.api.call('browser_window_sync_all', {
      connectionId,
    })) as RaccoonWindow[]
    if (sameWorkspace && generation === this.generation) {
      if (attached.length > 0) {
        const attachedIds = new Set(attached.map((row) => row.id))
        this.publish({
          profiles: [
            ...this.state.profiles.filter((row) => !attachedIds.has(row.id)),
            ...attached,
          ],
        })
      }
      await this.refresh().catch(() => {})
    }
    return attached
  }

  async saveBitBrowserEndpoint(rawEndpoint: string): Promise<BrowserConnection> {
    const bitConnection = this.state.connections.find(
      (row) => row.providerId === 'bitbrowser',
    )
    if (!bitConnection) throw new Error('比特浏览器接入不存在')
    const endpoint = normalizeLoopbackEndpoint(rawEndpoint)
    const saved = (await this.api.call('browser_connection_save', {
      input: {
        id: bitConnection.id,
        providerId: 'bitbrowser',
        name: bitConnection.name,
        endpoint,
        apiKey: bitConnection.apiKey,
        defaultGroupId: bitConnection.defaultGroupId,
        scopeLabel: bitConnection.scopeLabel || '本机',
      },
    })) as BrowserConnection
    await this.reloadConnections(saved.id)
    return saved
  }

  async detectBitBrowserEndpoint(): Promise<BitBrowserDetectResult> {
    const result = (await this.api.call(
      'browser_bitbrowser_detect_endpoint',
    )) as BitBrowserDetectResult
    const nextConnections = this.state.connections.some(
      (row) => row.id === result.connection.id,
    )
      ? this.state.connections.map((row) =>
          row.id === result.connection.id ? result.connection : row,
        )
      : [...this.state.connections, result.connection]
    this.publish({ connections: nextConnections })
    if (this.state.connectionId === result.connection.id) {
      await this.refresh().catch(() => {})
    }
    return result
  }

  async create(input: RaccoonCreateWindowInput) {
    const blocked = this.createBlockReason()
    if (blocked) throw new Error(blocked)
    if (input.connectionId !== this.state.connectionId)
      throw new Error('Workspace 已切换，请重新打开创建弹窗')
    const generation = this.generation
    this.reads++
    this.publish({ pendingCreateId: input.operationId })
    try {
      const profile = (await this.api.call('browser_window_create', {
        input,
      })) as RaccoonWindow
      if (generation === this.generation) {
        this.publish({
          pendingCreateId: null,
          profiles: [
            ...this.state.profiles.filter((row) => row.id !== profile.id),
            profile,
          ],
        })
        await this.refresh().catch(() => {})
      }
      return profile
    } catch (error) {
      if (generation === this.generation) await this.refresh().catch(() => {})
      const operation = (await this.api
        .call('browser_operation_get', { operationId: input.operationId })
        .catch(() => undefined)) as BrowserOperation | null | undefined
      if (operation?.phase === 'committed') {
        const profile = this.state.profiles.find(
          (row) =>
            row.id === operation.windowId && row.connectionId === input.connectionId,
        )
        if (generation === this.generation && profile) {
          this.publish({ pendingCreateId: null })
          return profile
        }
      }
      if (
        generation === this.generation &&
        (operation === null ||
          (operation && ['failed', 'cancelled'].includes(operation.phase)))
      )
        this.publish({ pendingCreateId: null })
      const code =
        error && typeof error === 'object' && 'code' in error ? error.code : null
      if (
        generation === this.generation &&
        [
          'invalid_config',
          'unsupported',
          'scope_mismatch',
          'connection_missing',
          'scope_unconfirmed',
        ].includes(String(code))
      )
        this.publish({ pendingCreateId: null })
      throw error
    }
  }

  private profile(id: string) {
    const profile = this.state.profiles.find(
      (row) => row.id === id && row.connectionId === this.state.connectionId,
    )
    if (!profile) throw new Error('Profile 不属于当前 Workspace')
    return profile
  }

  private async mutation(id: string, command: string, args: Record<string, unknown>) {
    if (this.state.busy.has(id)) throw new Error('Profile 操作正在进行')
    this.reads++
    this.publish({ busy: new Set([...this.state.busy, id]) })
    try {
      await this.api.call(command, args)
    } finally {
      this.publish({ busy: new Set([...this.state.busy].filter((key) => key !== id)) })
      await this.refresh().catch(() => {})
    }
  }

  async start(
    id: string,
    password?: string,
    confirmDirect = false,
    headless = false,
  ) {
    if (this.profile(id).state !== 'stopped') throw new Error('请先核对 Profile 状态')
    await this.mutation(id, 'browser_window_start', {
      id,
      confirmDirect,
      ...(password === undefined ? {} : { password }),
      ...(headless ? { headless: true } : {}),
    })
  }
  async stop(id: string, password?: string) {
    if (this.profile(id).state !== 'running') throw new Error('请先核对 Profile 状态')
    await this.mutation(
      id,
      'browser_window_stop',
      password === undefined ? { id } : { id, password },
    )
  }
  async cleanupCloakSession(id: string) {
    const profile = this.profile(id)
    if (
      profile.providerId !== 'cloakbrowser' ||
      !['unknown', 'stopping'].includes(profile.state)
    )
      throw new Error('当前 Profile 无需核对残留会话')
    await this.mutation(id, 'browser_cloakbrowser_cleanup', { id })
  }
  async remove(id: string) {
    if (this.profile(id).state !== 'stopped') throw new Error('请先确认 Profile 已停止')
    await this.mutation(id, 'browser_window_delete', { id, deleteEnvironment: true })
  }
  async update(input: RaccoonUpdateWindowInput) {
    const current = this.profile(input.id)
    const canEditRunning =
      current.providerId === 'shardbrowser' && current.state === 'running'
    if (current.state !== 'stopped' && !canEditRunning)
      throw new Error('请先确认 Profile 已停止')
    await this.mutation(input.id, 'browser_window_update', { input })
  }
  async move(ids: string[], groupId: string | null) {
    for (const id of ids) this.profile(id)
    this.reads++
    await this.api.call('browser_window_move_group', {
      input: { connectionId: this.state.connectionId, ids, groupId },
    })
    await this.refresh()
  }
  async saveFolder(name: string, id?: string, meta?: FolderMeta) {
    const connectionId = this.state.connectionId
    const generation = this.generation
    if (!connectionId) throw new Error('请先选择 Workspace')
    const previous = id ? this.state.folders.find((row) => row.id === id) : undefined
    if (id && !previous) throw new Error('Folder 不存在')
    this.reads++
    const appearance = meta ?? {
      color: previous?.color ?? null,
      icon: previous?.icon ?? 'folder',
    }
    const result = await this.api.call(
      id ? 'browser_folder_update' : 'browser_folder_create',
      {
        connectionId,
        ...(id ? { id } : {}),
        name,
        note: previous?.note ?? '',
        ...appearance,
      },
    )
    const folder: NativeFolder = {
      ...(previous ?? (result as NativeFolder)),
      name,
      ...appearance,
    }
    if (this.state.connectionId !== connectionId || this.generation !== generation)
      throw new Error('Folder 已保存，Workspace 已切换')
    this.reads++
    this.publish({
      folders: [...this.state.folders.filter((row) => row.id !== folder.id), folder],
    })
    await this.refresh().catch(() => {})
    return folder
  }
  async deleteFolder(id: string) {
    this.reads++
    await this.api.call('browser_folder_delete', {
      connectionId: this.state.connectionId,
      id,
    })
    await this.refresh()
  }
  async reconcile(operationId: string) {
    this.reads++
    await this.api.call('browser_operation_reconcile', { operationId })
    const operation = (await this.api.call('browser_operation_get', {
      operationId,
    })) as BrowserOperation | null
    if (
      operation &&
      ['committed', 'cancelled', 'failed'].includes(operation.phase) &&
      this.state.pendingCreateId === operationId
    )
      this.publish({ pendingCreateId: null })
    await this.refresh()
  }
  async endOperation(id: string) {
    this.reads++
    await this.api.call('browser_operation_resolve', {
      input: { action: 'abandon', id, confirmed: true },
    })
    await this.refresh()
  }
  async enable(provider: ManagedProvider, enabled: boolean) {
    const command =
      provider === 'cloakbrowser'
        ? 'browser_managed_cloakbrowser_set'
        : provider === 'camoufox'
          ? 'browser_managed_camoufox_set'
          : provider === 'aliasmode'
            ? 'browser_managed_aliasmode_set'
            : 'browser_managed_shardbrowser_set'
    const connection = (await this.api.call(command, {
      enabled,
    })) as BrowserConnection
    await this.reloadConnections(enabled ? connection.id : null)
  }
}
