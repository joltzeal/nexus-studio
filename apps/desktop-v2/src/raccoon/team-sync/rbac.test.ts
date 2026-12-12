import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CORE_COLLECTIONS,
  decideGrant,
  decideProfileRights,
  expandGroupedRules,
  groupGrantsByScope,
  isValidSemver,
  resolvePluginGate,
  teamDisplayLabel,
} from './rbac.ts'
import type { SyncGrant, TeamView } from './types.ts'

test('teamDisplayLabel keeps unique names plain and disambiguates duplicates with host without middle dot', () => {
  const a: TeamView = {
    id: 'aaaa',
    serverId: 's1',
    name: 'Studio Ops',
    server: 'http://10.0.0.1:8787',
    memberId: 'm1',
    memberName: 'Alice',
    admin: true,
    revoked: false,
    needsInvite: false,
    joinedAt: 1,
  }
  const b: TeamView = {
    ...a,
    id: 'bbbb',
    serverId: 's2',
    server: 'http://10.0.0.2:8787',
  }
  assert.equal(teamDisplayLabel(a, [a]), 'Studio Ops')
  assert.equal(teamDisplayLabel(a, [a, b]), 'Studio Ops (10.0.0.1:8787)')
  assert.equal(teamDisplayLabel(b, [a, b]), 'Studio Ops (10.0.0.2:8787)')
  assert.equal(teamDisplayLabel(a, [a, b]).includes('\u00B7'), false)
})

test('6-tier RBAC enforces folder override over workspace/team and deny over allow at equal specificity', () => {
  const grants: SyncGrant[] = [
    { scope: { kind: 'team' }, action: 'see', allow: true },
    { scope: { kind: 'team' }, action: 'start', allow: true },
    {
      scope: { kind: 'workspace', workspace_id: 'ws-1' },
      action: 'delete',
      allow: true,
    },
    {
      scope: { kind: 'folder', workspace_id: 'ws-1', folder_id: 'f-locked' },
      action: 'start',
      allow: false,
    },
    {
      scope: { kind: 'folder', workspace_id: 'ws-1', folder_id: 'f-locked' },
      action: 'start',
      allow: true,
    },
    {
      scope: {
        kind: 'record',
        namespace: 'core',
        collection: 'profiles',
        id: 'p-special',
      },
      action: 'start',
      allow: true,
    },
  ]

  const lockedRights = decideProfileRights(grants, {
    id: 'p-normal',
    workspaceId: 'ws-1',
    folderId: 'f-locked',
  })
  assert.equal(lockedRights.see, true)
  assert.equal(lockedRights.start, false)
  assert.equal(lockedRights.delete, true)

  const recordOverride = decideProfileRights(grants, {
    id: 'p-special',
    workspaceId: 'ws-1',
    folderId: 'f-locked',
  })
  assert.equal(recordOverride.start, true)

  assert.equal(
    decideGrant(grants, 'see', { namespace: 'plugin:studio.products' }),
    true,
  )
})

test('groupGrantsByScope and expandGroupedRules round-trip cleanly', () => {
  const grants: SyncGrant[] = [
    { scope: { kind: 'team' }, action: 'see', allow: true },
    { scope: { kind: 'team' }, action: 'read', allow: true },
    {
      scope: { kind: 'namespace', namespace: 'plugin:studio.email' },
      action: 'delete',
      allow: false,
    },
  ]
  const grouped = groupGrantsByScope(grants)
  assert.equal(grouped.length, 2)
  assert.deepEqual(expandGroupedRules(grouped), grants)
})

test('resolvePluginGate and isValidSemver handle team permission and version locks', () => {
  const gates = [
    {
      pluginId: 'studio.products',
      visible: true,
      usable: false,
      reason: 'outdated' as const,
      installedVersion: '1.0.0',
      minPluginVersion: '1.2.0',
    },
  ]
  assert.equal(resolvePluginGate('studio.products', gates, true).usable, false)
  assert.equal(resolvePluginGate('studio.unknown', gates, true).visible, false)
  assert.equal(resolvePluginGate('studio.unknown', gates, false).usable, true)
  assert.equal(isValidSemver('1.2.3'), true)
  assert.equal(isValidSemver('01.2.3'), false)
})

test('CORE_COLLECTIONS includes templates, fingerprints, and script_packs for scoped RBAC', () => {
  assert.equal(CORE_COLLECTIONS.includes('templates'), true)
  assert.equal(CORE_COLLECTIONS.includes('fingerprints'), true)
  assert.equal(CORE_COLLECTIONS.includes('script_packs'), true)

  const grants: SyncGrant[] = [
    {
      scope: { kind: 'collection', namespace: 'core', collection: 'script_packs' },
      action: 'read',
      allow: true,
    },
    {
      scope: { kind: 'collection', namespace: 'core', collection: 'fingerprints' },
      action: 'see',
      allow: true,
    },
  ]
  assert.equal(
    decideGrant(grants, 'read', {
      namespace: 'core',
      collection: 'script_packs',
      id: 'warmup-pack',
    }),
    true,
  )
  assert.equal(
    decideGrant(grants, 'edit', {
      namespace: 'core',
      collection: 'script_packs',
      id: 'warmup-pack',
    }),
    false,
  )
  assert.equal(
    decideGrant(grants, 'see', {
      namespace: 'core',
      collection: 'fingerprints',
      id: 'custom-fp-1',
    }),
    true,
  )
})
