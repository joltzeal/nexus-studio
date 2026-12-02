export type ActiveSpace = { kind: 'personal' } | { kind: 'team'; id: string }

export type SyncAction =
  | 'see'
  | 'read'
  | 'start'
  | 'edit'
  | 'create'
  | 'delete'
  | 'session'
  | 'take_out'

export const ALL_SYNC_ACTIONS: readonly SyncAction[] = [
  'see',
  'read',
  'start',
  'edit',
  'create',
  'delete',
  'session',
  'take_out',
] as const

export type SyncScope =
  | { kind: 'team' }
  | { kind: 'namespace'; namespace: string }
  | { kind: 'collection'; namespace: string; collection: string }
  | { kind: 'workspace'; workspace_id: string }
  | { kind: 'folder'; workspace_id: string; folder_id: string }
  | { kind: 'record'; namespace: string; collection: string; id: string }

export type SyncGrant = {
  scope: SyncScope
  action: SyncAction
  allow: boolean
}

export type PluginSyncToggle = {
  data: boolean
  blobs: boolean
}

export type SyncKindsConfig = {
  profiles: 'all' | 'selected'
  proxies: 'all' | 'bound'
  foldersTags: boolean
  bookmarks: boolean
  extensions: boolean
  automation: boolean
  plugins: Record<string, PluginSyncToggle>
}

export type PersonalSyncView = {
  server: string
  serverId: string
  serverName: string
  memberId: string
  admin: boolean
  publicKey: string
}

export type TeamView = {
  id: string
  serverId: string
  name: string
  server: string
  memberId: string
  memberName: string
  admin: boolean
  revoked: boolean
  needsInvite: boolean
  joinedAt: number
  /** Last verified grants: the UI pre-checks writes with them; the server still decides. */
  grants?: SyncGrant[]
}

export type SyncRuntimeState =
  | 'disconnected'
  | 'idle'
  | 'syncing'
  | 'offline'
  | 'error'
  | 'revoked'
  | 'needs_invite'

export type SyncRuntimeStatus = {
  state: SyncRuntimeState
  lastSyncAt?: number
  error?: string
  headSeq: number
}

export type PluginGateReason =
  | 'ok'
  | 'no_permission'
  | 'not_installed'
  | 'unlicensed'
  | 'outdated'

export type PluginGateView = {
  pluginId: string
  visible: boolean
  usable: boolean
  reason: PluginGateReason
  installedVersion?: string
  minPluginVersion?: string
  minSchemaVersion?: number
}

export type SpaceStateView = {
  activeSpace: ActiveSpace
  deviceName: string
  kinds: SyncKindsConfig
  personalSync?: PersonalSyncView
  teams: TeamView[]
  status: SyncRuntimeStatus
  pluginGates: PluginGateView[]
  myGrants: SyncGrant[]
}

export type ProfileSyncBadge = {
  on: boolean
  openOn?: string
  seenAt?: number
  conflict?: boolean
  trashed?: boolean
  /** A copy exists on the personal sync server, whether or not it still syncs. */
  remote?: boolean
}

export type PublishPreviewState = "new" | "same" | "update" | "team_changed"

export type PublishPreviewItem = {
  id: string
  name: string
  state: PublishPreviewState
}

export type SyncActivityEntry = {
  at: number
  direction: "push" | "pull" | "delete" | "publish" | "unpublish" | "remove_remote"
  namespace: string
  collection: string
  recordId: string
  name: string
  reason: "manual" | "auto_all" | "adopted" | "dependency" | "remote" | "team" | "plugin"
  target: string
}

export type PluginRequirement = {
  plugin_id: string
  min_plugin_version: string
  min_schema_version: number
  updated_at: number
  updated_by: string
}

export type TeamMemberWire = {
  id: string
  name: string
  active: boolean
  created_at: number
  epoch: number
  last_seen_at?: number
  grants: SyncGrant[]
}

export type CreatedInviteView = {
  member: TeamMemberWire
  invite: string
}

export type TrashEntryWire = {
  namespace: string
  collection: string
  id: string
  name: string
  revision: number
  updated_at: number
  updated_by: string
  deleted_at: number
  deleted_by: string
}

export type WorkspaceFolderRef = {
  workspaceId: string
  workspaceName: string
  folderId: string
  folderName: string
}

export type WorkspaceSimpleRef = {
  id: string
  name: string
  providerId: string
}

export type TeamOverviewView = {
  team: TeamView
  members: TeamMemberWire[]
  workspaces: WorkspaceSimpleRef[]
  folders: WorkspaceFolderRef[]
  pluginRequirements: PluginRequirement[]
  trash: TrashEntryWire[]
  myGrants: SyncGrant[]
  canTakeOut: boolean
}

export type ArchiveSummary = {
  profilesCopied: number
  foldersCopied: number
  proxiesCopied: number
  pluginRecordsStaged: number
}
