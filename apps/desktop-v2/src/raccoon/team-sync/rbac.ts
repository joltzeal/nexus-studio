import type { ProfileRights } from '../../entities/profile/model/types'
import type {
  PluginGateView,
  SyncAction,
  SyncGrant,
  SyncScope,
  TeamView,
} from './types'

export type RbacTarget = {
  namespace: string
  collection?: string
  id?: string
  workspaceId?: string | null
  folderId?: string | null
}

export type RolePreset = 'view' | 'run' | 'edit' | 'full'

export const ROLE_PRESET_ACTIONS: Record<RolePreset, readonly SyncAction[]> = {
  view: ['see', 'read'],
  run: ['see', 'read', 'start', 'session'],
  edit: ['see', 'read', 'start', 'session', 'edit', 'create'],
  full: [
    'see',
    'read',
    'start',
    'session',
    'edit',
    'create',
    'delete',
    'take_out',
  ],
}

export const CORE_COLLECTIONS = [
  'workspaces',
  'folders',
  'profiles',
  'proxies',
  'tags',
  'templates',
  'bookmarks',
  'extensions',
  'fingerprints',
  'automation',
  'script_packs',
] as const

export function serverHostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * Disambiguates duplicate team names across multiple servers without using a middle dot:
 * returns `"Team Name"` when unique, or `"Team Name (host:port)"` when two joined teams share a name.
 */
export function teamDisplayLabel(team: TeamView, allTeams: readonly TeamView[]): string {
  const normalized = team.name.trim().toLowerCase()
  const collides = allTeams.some(
    (other) => other.id !== team.id && other.name.trim().toLowerCase() === normalized,
  )
  if (!collides) return team.name
  return `${team.name} (${serverHostOf(team.server)})`
}

function matchRank(scope: SyncScope, target: RbacTarget): number | null {
  switch (scope.kind) {
    case 'team':
      return 1
    case 'namespace':
      return scope.namespace === target.namespace ? 2 : null
    case 'collection':
      return scope.namespace === target.namespace &&
        target.collection !== undefined &&
        scope.collection === target.collection
        ? 3
        : null
    case 'workspace':
      return target.workspaceId && scope.workspace_id === target.workspaceId ? 4 : null
    case 'folder':
      return target.workspaceId &&
        target.folderId &&
        scope.workspace_id === target.workspaceId &&
        scope.folder_id === target.folderId
        ? 5
        : null
    case 'record':
      return scope.namespace === target.namespace &&
        target.collection !== undefined &&
        scope.collection === target.collection &&
        target.id !== undefined &&
        scope.id === target.id
        ? 6
        : null
  }
}

/**
 * Mirrors `raccoon_sync_model::decide` (6-tier specificity, deny overrides allow at equal specificity).
 */
export function decideGrant(
  grants: readonly SyncGrant[],
  action: SyncAction,
  target: RbacTarget,
): boolean {
  let bestRank = 0
  let allowed = false
  for (const grant of grants) {
    if (grant.action !== action) continue
    const rank = matchRank(grant.scope, target)
    if (rank === null) continue
    if (rank > bestRank) {
      bestRank = rank
      allowed = grant.allow
    } else if (rank === bestRank && !grant.allow) {
      allowed = false
    }
  }
  return bestRank > 0 && allowed
}

/**
 * Pre-check before publishing personal profiles into a team: admins may; members need
 * Create on team profiles (in this workspace). The server still decides; unknown grants pass.
 */
export function mayPublishTo(team: TeamView, workspaceId: string | null): boolean {
  if (team.admin || !team.grants) return true
  return decideGrant(team.grants, 'create', {
    namespace: 'core',
    collection: 'profiles',
    workspaceId,
  })
}

export function decideProfileRights(
  grants: readonly SyncGrant[],
  profile: { id: string; workspaceId: string; folderId: string | null },
): ProfileRights {
  const target: RbacTarget = {
    namespace: 'core',
    collection: 'profiles',
    id: profile.id,
    workspaceId: profile.workspaceId,
    folderId: profile.folderId,
  }
  return {
    see: decideGrant(grants, 'see', target),
    start: decideGrant(grants, 'start', target),
    edit: decideGrant(grants, 'edit', target),
    delete: decideGrant(grants, 'delete', target),
    cookies: decideGrant(grants, 'session', target),
    take_out: decideGrant(grants, 'take_out', target),
  }
}

export function grantScopeKey(scope: SyncScope): string {
  switch (scope.kind) {
    case 'team':
      return 'team'
    case 'namespace':
      return `namespace:${scope.namespace}`
    case 'collection':
      return `collection:${scope.namespace}:${scope.collection}`
    case 'workspace':
      return `workspace:${scope.workspace_id}`
    case 'folder':
      return `folder:${scope.workspace_id}:${scope.folder_id}`
    case 'record':
      return `record:${scope.namespace}:${scope.collection}:${scope.id}`
  }
}

export type GroupedScopeRules = {
  key: string
  scope: SyncScope
  allow: boolean
  actions: SyncAction[]
}

export function groupGrantsByScope(grants: readonly SyncGrant[]): GroupedScopeRules[] {
  const map = new Map<string, GroupedScopeRules>()
  for (const g of grants) {
    const k = `${grantScopeKey(g.scope)}:${g.allow ? 'allow' : 'deny'}`
    const existing = map.get(k)
    if (existing) {
      if (!existing.actions.includes(g.action)) {
        existing.actions.push(g.action)
      }
    } else {
      map.set(k, {
        key: k,
        scope: g.scope,
        allow: g.allow,
        actions: [g.action],
      })
    }
  }
  return [...map.values()]
}

export function expandGroupedRules(groups: readonly GroupedScopeRules[]): SyncGrant[] {
  const out: SyncGrant[] = []
  for (const group of groups) {
    for (const action of group.actions) {
      out.push({
        scope: group.scope,
        action,
        allow: group.allow,
      })
    }
  }
  return out
}

export function resolvePluginGate(
  pluginId: string,
  gates: readonly PluginGateView[],
  inTeam: boolean,
): PluginGateView {
  const found = gates.find((g) => g.pluginId === pluginId)
  if (found) return found
  return {
    pluginId,
    visible: !inTeam,
    usable: !inTeam,
    reason: inTeam ? 'no_permission' : 'ok',
  }
}

export function isValidSemver(version: string): boolean {
  const trimmed = version.trim()
  return /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    trimmed,
  )
}
