import { invoke } from '@tauri-apps/api/core'
import type {
  ActiveSpace,
  ArchiveSummary,
  CreatedInviteView,
  ProfileSyncBadge,
  PublishPreviewItem,
  SpaceStateView,
  SyncGrant,
  SyncActivityEntry,
  SyncKindsConfig,
  TeamMemberWire,
  TeamOverviewView,
  TeamView,
} from './types'

export const teamSyncApi = {
  spaceState: () => invoke<SpaceStateView>('raccoon_space_state'),

  setDeviceName: (name: string) =>
    invoke<SpaceStateView>('raccoon_space_set_device_name', { name }),

  switchSpace: (space: ActiveSpace) =>
    invoke<SpaceStateView>('raccoon_space_switch', { space }),

  syncConnect: (args: {
    serverOrInvite: string
    token?: string | null
    teamId?: string | null
  }) =>
    invoke<SpaceStateView>('raccoon_sync_connect', {
      serverOrInvite: args.serverOrInvite,
      token: args.token ?? null,
      teamId: args.teamId ?? null,
    }),

  syncDisconnect: (removeFromServer: boolean) =>
    invoke<SpaceStateView>('raccoon_sync_disconnect', { removeFromServer }),

  syncSetKinds: (kinds: SyncKindsConfig) =>
    invoke<SpaceStateView>('raccoon_sync_set_kinds', { kinds }),

  syncNow: () => invoke<SpaceStateView>('raccoon_sync_now'),

  syncInvite: () => invoke<string>('raccoon_sync_invite'),

  profileSyncStates: () =>
    invoke<Record<string, ProfileSyncBadge>>('raccoon_profile_sync_states'),

  profileSyncSet: (ids: string[], enabled: boolean) =>
    invoke<Record<string, ProfileSyncBadge>>('raccoon_profile_sync_set', {
      ids,
      enabled,
    }),

  profileLeaseTakeover: (profileId: string) =>
    invoke<void>('raccoon_profile_lease_takeover', { profileId }),

  teamJoin: (args: {
    serverOrInvite: string
    token?: string | null
    switchNow: boolean
  }) =>
    invoke<TeamView>('raccoon_team_join', {
      serverOrInvite: args.serverOrInvite,
      token: args.token ?? null,
      switchNow: args.switchNow,
    }),

  teamEnterPersonalServer: () =>
    invoke<TeamView>('raccoon_team_enter_personal_server'),

  teamLeave: (teamId: string) =>
    invoke<SpaceStateView>('raccoon_team_leave', { teamId }),

  teamOverview: () => invoke<TeamOverviewView>('raccoon_team_overview'),

  teamRename: (name: string) => invoke<string>('raccoon_team_rename', { name }),

  teamMemberCreate: (name: string, grants: SyncGrant[]) =>
    invoke<CreatedInviteView>('raccoon_team_member_create', { name, grants }),

  teamMemberSetActive: (memberId: string, active: boolean) =>
    invoke<TeamMemberWire>('raccoon_team_member_set_active', {
      memberId,
      active,
    }),

  teamMemberDelete: (memberId: string) =>
    invoke<void>('raccoon_team_member_delete', { memberId }),

  teamMemberReissue: (memberId: string) =>
    invoke<CreatedInviteView>('raccoon_team_member_reissue', { memberId }),

  teamMemberSetGrants: (memberId: string, grants: SyncGrant[]) =>
    invoke<number>('raccoon_team_member_set_grants', { memberId, grants }),

  teamTrashRestore: (namespace: string, collection: string, id: string) =>
    invoke<void>('raccoon_team_trash_restore', { namespace, collection, id }),

  teamTrashPurge: (namespace: string, collection: string, id: string) =>
    invoke<void>('raccoon_team_trash_purge', { namespace, collection, id }),

  teamPublishFromPersonal: (
    teamId: string,
    profileIds: string[],
    overwriteTeamChanges = false,
  ) =>
    invoke<number>('raccoon_team_publish_from_personal', {
      teamId,
      profileIds,
      overwriteTeamChanges,
    }),

  teamPublishPreview: (teamId: string, profileIds: string[]) =>
    invoke<PublishPreviewItem[]>('raccoon_team_publish_preview', {
      teamId,
      profileIds,
    }),

  /** Stops syncing and deletes the copy on the personal sync server; local profiles stay. */
  profileSyncRemoveRemote: (ids: string[]) =>
    invoke<Record<string, ProfileSyncBadge>>('raccoon_profile_sync_remove_remote', { ids }),

  syncActivity: (limit = 100) =>
    invoke<SyncActivityEntry[]>('raccoon_sync_activity', { limit }),

  /** Personal profile id → ids of the joined teams that currently hold it. */
  teamProfileMembership: () =>
    invoke<Record<string, string[]>>('raccoon_team_profile_membership'),

  /** Removes the team copies only; answers the ids removed. */
  teamUnpublishProfiles: (teamId: string, profileIds: string[]) =>
    invoke<string[]>('raccoon_team_unpublish_profiles', { teamId, profileIds }),

  teamArchiveToPersonal: () =>
    invoke<ArchiveSummary>('raccoon_team_archive_to_personal'),
}
