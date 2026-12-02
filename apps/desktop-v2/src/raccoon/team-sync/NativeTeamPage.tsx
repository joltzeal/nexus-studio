import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  Button,
  CopyButton,
  DialogModal,
  EmptyState,
  Input,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import { SettingRow, SettingsGroup } from '../../pages/settings/SettingRow'
import { AddIcon, SpaceTeamIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { clip, copySecret } from '../../shared/lib/clipboard'
import { confirmModal } from '../../shared/lib/confirm'
import { useNav } from '../../shared/model/navigation'
import { toast } from '../../shared/model/toast'
import { SelectField } from '../../shared/ui/SelectField'
import { PageBody, PageHeader } from '../../widgets/PageHeader'
import { usePluginCatalog } from '../plugins/catalog'
import { NativeRightsDialog } from './NativeRightsDialog'
import { teamSyncApi } from './api'
import { pluginGateLabel, rolePresetLabel } from './labels'
import {
  ROLE_PRESET_ACTIONS,
  groupGrantsByScope,
  resolvePluginGate,
  serverHostOf,
  teamDisplayLabel,
  type RolePreset,
} from './rbac'
import { activeJoinedTeam, useRaccoonSpace } from './store'
import { upgradeRequiredPlugin } from './upgrade-plugin'
import type {
  CreatedInviteView,
  TeamMemberWire,
  TeamOverviewView,
  TrashEntryWire,
} from './types'

export function NativeTeamPage() {
  const t = useT()
  const spaceState = useRaccoonSpace((s) => s.state)
  const activeTeam = activeJoinedTeam(spaceState)

  if (!spaceState) {
    return (
      <>
        <PageHeader title={t('raccoon.teamSync.teamPageTitle')} />
        <PageBody>
          <EmptyState
            icon={<SpaceTeamIcon />}
            title={t('raccoon.teamSync.loadingTitle')}
          />
        </PageBody>
      </>
    )
  }

  if (!activeTeam) {
    const firstUsable = spaceState.teams.find(
      (team) => !team.revoked && !team.needsInvite,
    )
    const personalAdminServer =
      !firstUsable && spaceState.personalSync?.admin
        ? spaceState.personalSync
        : null
    return (
      <>
        <PageHeader title={t('raccoon.teamSync.teamPageTitle')} />
        <PageBody>
          <EmptyState
            icon={<SpaceTeamIcon />}
            title={t('raccoon.teamSync.notInTeamTitle')}
            hint={
              firstUsable
                ? t('raccoon.teamSync.notInTeamSwitchHint', {
                    name: teamDisplayLabel(firstUsable, spaceState.teams),
                  })
                : personalAdminServer
                  ? t('raccoon.teamSync.notInTeamSwitchHint', {
                      name: personalAdminServer.serverName,
                    })
                  : t('raccoon.teamSync.notInTeamEmptyHint')
            }
            actions={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {firstUsable && (
                  <Button
                    size="xsmall"
                    onClick={() => {
                      void useRaccoonSpace
                        .getState()
                        .switchSpace({ kind: 'team', id: firstUsable.id })
                        .catch((err) =>
                          toast.fail({
                            title: t('raccoon.teamSync.switchSpaceFailed'),
                            detail: err,
                          }),
                        )
                    }}
                  >
                    {t('raccoon.teamSync.enterNamedTeamButton', {
                      name: teamDisplayLabel(firstUsable, spaceState.teams),
                    })}
                  </Button>
                )}
                {personalAdminServer && (
                  <Button
                    size="xsmall"
                    onClick={() => {
                      void teamSyncApi
                        .teamEnterPersonalServer()
                        .catch((err) =>
                          toast.fail({
                            title: t('raccoon.teamSync.switchSpaceFailed'),
                            detail: err,
                          }),
                        )
                    }}
                  >
                    {t('raccoon.teamSync.enterNamedTeamButton', {
                      name: personalAdminServer.serverName,
                    })}
                  </Button>
                )}
                <Button
                  size="xsmall"
                  variant={
                    firstUsable || personalAdminServer ? 'neutral' : 'primary'
                  }
                  mode={firstUsable || personalAdminServer ? 'stroke' : 'filled'}
                  onClick={() => useRaccoonSpace.getState().setJoinModal(true)}
                >
                  {t('raccoon.teamSync.joinTeamButton')}
                </Button>
                <Button
                  size="xsmall"
                  variant="neutral"
                  mode="stroke"
                  onClick={() => useRaccoonSpace.getState().setGuideModal(true)}
                >
                  {t('raccoon.teamSync.selfHostGuideButton')}
                </Button>
              </div>
            }
          />
        </PageBody>
      </>
    )
  }

  return <ActiveTeamManagement key={activeTeam.id} />
}

function ActiveTeamManagement() {
  const t = useT()
  const spaceState = useRaccoonSpace((s) => s.state)!
  const activeTeam = activeJoinedTeam(spaceState)!
  const plugins = usePluginCatalog((s) => s.plugins)

  const [overview, setOverview] = useState<TeamOverviewView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [archiving, setArchiving] = useState(false)

  const [addMemberOpen, setAddMemberOpen] = useState(false)
  const [newMemberName, setNewMemberName] = useState('')
  const [newMemberPreset, setNewMemberPreset] = useState<RolePreset>('run')
  const [addingMember, setAddingMember] = useState(false)

  const [issuedInvite, setIssuedInvite] = useState<CreatedInviteView | null>(
    null,
  )
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState(activeTeam.name)
  const [renaming, setRenaming] = useState(false)

  const [rightsMember, setRightsMember] = useState<TeamMemberWire | null>(null)
  const [upgradingPluginId, setUpgradingPluginId] = useState<string | null>(
    null,
  )

  const reload = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const res = await teamSyncApi.teamOverview()
      setOverview(res)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const handleSyncNow = async () => {
    setSyncing(true)
    try {
      await useRaccoonSpace.getState().syncNow()
      await reload()
      toast.ok(t('raccoon.teamSync.syncedNowToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.syncNowFailed'), detail: err })
    } finally {
      setSyncing(false)
    }
  }

  const handleArchiveToPersonal = async () => {
    const ok = await confirmModal({
      title: t('raccoon.teamSync.archiveModalTitle'),
      message: t('raccoon.teamSync.archiveModalMessage'),
      confirmLabel: t('raccoon.teamSync.archiveConfirm'),
    })
    if (!ok) return
    setArchiving(true)
    try {
      const summary = await teamSyncApi.teamArchiveToPersonal()
      toast.ok(
        t('raccoon.teamSync.archivedToast', {
          profiles: summary.profilesCopied,
          folders: summary.foldersCopied,
        }),
      )
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.archiveFailed'), detail: err })
    } finally {
      setArchiving(false)
    }
  }

  const handleLeaveTeam = async () => {
    const ok = await confirmModal({
      title: t('raccoon.teamSync.leaveTeamTitle', { name: activeTeam.name }),
      message: t('raccoon.teamSync.leaveTeamMessage'),
      confirmLabel: t('raccoon.teamSync.leaveTeamConfirm'),
      danger: true,
    })
    if (!ok) return
    try {
      await teamSyncApi.teamLeave(activeTeam.id)
      toast.ok(t('raccoon.teamSync.leftTeamToast', { name: activeTeam.name }))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.leaveTeamFailed'), detail: err })
    }
  }

  const handleCreateMember = async () => {
    const trimmed = newMemberName.trim()
    if (!trimmed) return
    setAddingMember(true)
    try {
      const grants = ROLE_PRESET_ACTIONS[newMemberPreset].map((action) => ({
        scope: { kind: 'team' as const },
        action,
        allow: true,
      }))
      const created = await teamSyncApi.teamMemberCreate(trimmed, grants)
      setAddMemberOpen(false)
      setNewMemberName('')
      setIssuedInvite(created)
      await reload()
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.createMemberFailed'), detail: err })
    } finally {
      setAddingMember(false)
    }
  }

  const handleReissueMember = async (member: TeamMemberWire) => {
    const ok = await confirmModal({
      title: t('raccoon.teamSync.reissueModalTitle', { name: member.name }),
      message: t('raccoon.teamSync.reissueModalMessage'),
      confirmLabel: t('raccoon.teamSync.reissueConfirm'),
    })
    if (!ok) return
    try {
      const created = await teamSyncApi.teamMemberReissue(member.id)
      setIssuedInvite(created)
      await reload()
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.reissueFailed'), detail: err })
    }
  }

  const handleToggleMemberActive = async (
    member: TeamMemberWire,
    active: boolean,
  ) => {
    try {
      await teamSyncApi.teamMemberSetActive(member.id, active)
      await reload()
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.updateMemberFailed'), detail: err })
    }
  }

  const handleDeleteMember = async (member: TeamMemberWire) => {
    const ok = await confirmModal({
      title: t('raccoon.teamSync.removeMemberTitle', { name: member.name }),
      message: t('raccoon.teamSync.removeMemberMessage'),
      confirmLabel: t('commands.delete'),
      danger: true,
    })
    if (!ok) return
    try {
      await teamSyncApi.teamMemberDelete(member.id)
      await reload()
      toast.ok(t('raccoon.teamSync.memberRemovedToast', { name: member.name }))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.removeMemberFailed'), detail: err })
    }
  }

  const handleRenameTeam = async () => {
    const trimmed = renameDraft.trim()
    if (!trimmed) return
    setRenaming(true)
    try {
      await teamSyncApi.teamRename(trimmed)
      await useRaccoonSpace.getState().load()
      await reload()
      setRenameOpen(false)
      toast.ok(t('raccoon.teamSync.teamRenamedToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.renameTeamFailed'), detail: err })
    } finally {
      setRenaming(false)
    }
  }

  const handleUpgradePlugin = async (pluginId: string) => {
    setUpgradingPluginId(pluginId)
    try {
      const res = await upgradeRequiredPlugin(pluginId)
      if (res.kind === 'upgraded') {
        await reload()
        toast.ok(
          t('raccoon.teamSync.pluginUpgradedToast', { version: res.version }),
        )
      } else {
        void useNav.getState().setSection('plugins')
      }
    } catch (err) {
      toast.fail({
        title: t('raccoon.teamSync.pluginUpgradeFailed'),
        detail: err,
      })
    } finally {
      setUpgradingPluginId(null)
    }
  }

  const handleRestoreTrash = async (item: TrashEntryWire) => {
    try {
      await teamSyncApi.teamTrashRestore(item.namespace, item.collection, item.id)
      await reload()
      toast.ok(
        t('raccoon.teamSync.trashRestoredToast', {
          name: item.name || item.id,
        }),
      )
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.trashRestoreFailed'), detail: err })
    }
  }

  const handlePurgeTrash = async (item: TrashEntryWire) => {
    const ok = await confirmModal({
      title: t('raccoon.teamSync.trashPurgeTitle', {
        name: item.name || item.id,
      }),
      message: t('raccoon.teamSync.trashPurgeMessage'),
      confirmLabel: t('commands.delete'),
      danger: true,
    })
    if (!ok) return
    try {
      await teamSyncApi.teamTrashPurge(item.namespace, item.collection, item.id)
      await reload()
      toast.ok(
        t('raccoon.teamSync.trashPurgedToast', { name: item.name || item.id }),
      )
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.trashPurgeFailed'), detail: err })
    }
  }

  const allPluginIds = Array.from(
    new Set([
      ...plugins.map((p) => p.id),
      ...(overview?.pluginRequirements.map((r) => r.plugin_id) ?? []),
    ]),
  )

  return (
    <>
      <PageHeader
        title={teamDisplayLabel(
          overview?.team ?? activeTeam,
          spaceState.teams,
        )}
        after={
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              data-selectable
              className="truncate font-mono text-help text-text-soft-400"
            >
              {serverHostOf(activeTeam.server)}
            </span>
            <CopyButton
              size="3xsmall"
              label={t('raccoon.teamSync.copyServerUrl')}
              onCopy={async () => {
                await clip.write(activeTeam.server)
              }}
            />
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xsmall"
              variant="neutral"
              mode="stroke"
              isLoading={syncing}
              onClick={() => void handleSyncNow()}
            >
              {t('raccoon.teamSync.syncNowButton')}
            </Button>
            {(activeTeam.admin || overview?.canTakeOut) && (
              <Button
                size="xsmall"
                variant="neutral"
                mode="stroke"
                isLoading={archiving}
                onClick={() => void handleArchiveToPersonal()}
              >
                {t('raccoon.teamSync.archiveToPersonalButton')}
              </Button>
            )}
            {activeTeam.admin && (
              <>
                <Button
                  size="xsmall"
                  variant="neutral"
                  mode="stroke"
                  onClick={() => {
                    setRenameDraft(overview?.team.name ?? activeTeam.name)
                    setRenameOpen(true)
                  }}
                >
                  {t('raccoon.teamSync.renameTeamButton')}
                </Button>
                <Button
                  size="xsmall"
                  leftIcon={<AddIcon className="size-3.5" />}
                  onClick={() => setAddMemberOpen(true)}
                >
                  {t('raccoon.teamSync.addMemberButton')}
                </Button>
              </>
            )}
            <Button
              size="xsmall"
              variant="error"
              mode="ghost"
              onClick={() => void handleLeaveTeam()}
            >
              {t('raccoon.teamSync.leaveTeamButton')}
            </Button>
          </div>
        }
      />

      <PageBody scrollKey={`raccoon-team:${activeTeam.id}`}>
        {loadError ? (
          <EmptyState
            title={t('raccoon.teamSync.overviewLoadFailed')}
            hint={loadError}
            actions={
              <Button size="xsmall" onClick={() => void reload()}>
                {t('raccoon.shell.recheck')}
              </Button>
            }
          />
        ) : loading || !overview ? (
          <div className="py-6 text-help text-text-sub-600">
            {t('raccoon.teamSync.loadingHelp')}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {activeTeam.admin ? (
              <>
                <SettingsGroup
                  title={t('raccoon.teamSync.membersGroupTitle')}
                  help={t('raccoon.teamSync.membersGroupHelp')}
                >
                  {overview.members.length === 0 ? (
                    <SettingRow
                      id="raccoon-team-members-empty"
                      title={t('raccoon.teamSync.noMembersTitle')}
                      help={t('raccoon.teamSync.noMembersHelp')}
                    />
                  ) : (
                    overview.members.map((member) => {
                      const grouped = groupGrantsByScope(member.grants)
                      return (
                        <SettingRow
                          key={member.id}
                          id={`raccoon-member-${member.id}`}
                          title={
                            <span className="inline-flex flex-wrap items-center gap-2">
                              <span>{member.name}</span>
                              <Badge
                                size="small"
                                shape="pill"
                                color={
                                  !member.active
                                    ? 'gray'
                                    : member.last_seen_at
                                      ? 'success'
                                      : 'primary'
                                }
                              >
                                {!member.active
                                  ? t('raccoon.teamSync.memberPaused')
                                  : member.last_seen_at
                                    ? t('raccoon.teamSync.memberActive')
                                    : t('raccoon.teamSync.memberInvited')}
                              </Badge>
                            </span>
                          }
                          help={t('raccoon.teamSync.memberRulesCountHelp', {
                            n: grouped.length,
                          })}
                          control={() => (
                            <div className="flex flex-wrap items-center gap-2">
                              <Switch
                                aria-label={t(
                                  'raccoon.teamSync.toggleMemberActiveAria',
                                  { name: member.name },
                                )}
                                checked={member.active}
                                onChange={(active) =>
                                  void handleToggleMemberActive(member, active)
                                }
                              />
                              <Button
                                size="xsmall"
                                variant="neutral"
                                mode="stroke"
                                onClick={() => setRightsMember(member)}
                              >
                                {t('raccoon.teamSync.editRightsButton')}
                              </Button>
                              <Button
                                size="xsmall"
                                variant="neutral"
                                mode="stroke"
                                onClick={() => void handleReissueMember(member)}
                              >
                                {t('raccoon.teamSync.reissueButton')}
                              </Button>
                              <Button
                                size="xsmall"
                                variant="error"
                                mode="ghost"
                                onClick={() => void handleDeleteMember(member)}
                              >
                                {t('commands.delete')}
                              </Button>
                            </div>
                          )}
                        />
                      )
                    })
                  )}
                </SettingsGroup>
              </>
            ) : (
              <SettingsGroup
                title={t('raccoon.teamSync.myAccessTitle')}
                help={t('raccoon.teamSync.myAccessHelp')}
              >
                <SettingRow
                  id="raccoon-my-member-info"
                  title={`${activeTeam.memberName}`}
                  help={t('raccoon.teamSync.memberRulesCountHelp', {
                    n: groupGrantsByScope(overview.myGrants).length,
                  })}
                  control={() => (
                    <Badge size="small" shape="pill" color="gray">
                      {t('raccoon.teamSync.roleMember')}
                    </Badge>
                  )}
                />
                {allPluginIds.map((pid) => {
                  const gate = resolvePluginGate(
                    pid,
                    spaceState.pluginGates,
                    true,
                  )
                  if (!gate.visible) return null
                  const installed = plugins.find((p) => p.id === pid)
                  const canQuickUpgrade =
                    gate.reason === 'outdated' ||
                    gate.reason === 'not_installed'
                  return (
                    <SettingRow
                      key={pid}
                      id={`raccoon-member-plugin-gate-${pid}`}
                      title={
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <span>{installed?.name ?? pid}</span>
                          <Badge
                            size="small"
                            shape="pill"
                            color={gate.usable ? 'success' : 'warning'}
                          >
                            {pluginGateLabel(t, gate.reason)}
                          </Badge>
                        </span>
                      }
                      help={
                        gate.minPluginVersion &&
                        gate.minPluginVersion !== '0.0.0'
                          ? t('raccoon.teamSync.requiredPluginVerHelp', {
                              version: gate.minPluginVersion,
                            })
                          : pid
                      }
                      control={() =>
                        !gate.usable ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {canQuickUpgrade && (
                              <Button
                                size="xsmall"
                                isLoading={upgradingPluginId === pid}
                                onClick={() => void handleUpgradePlugin(pid)}
                              >
                                {gate.reason === 'outdated'
                                  ? t('raccoon.teamSync.upgradePluginNowButton')
                                  : t('raccoon.teamSync.installPluginNowButton')}
                              </Button>
                            )}
                            <Button
                              size="xsmall"
                              variant={canQuickUpgrade ? 'neutral' : 'primary'}
                              mode={canQuickUpgrade ? 'stroke' : 'filled'}
                              onClick={() => {
                                void useNav.getState().setSection('plugins')
                              }}
                            >
                              {t('raccoon.teamSync.openPluginStoreButton')}
                            </Button>
                          </div>
                        ) : null
                      }
                    />
                  )
                })}
              </SettingsGroup>
            )}

            <SettingsGroup
              title={t('raccoon.teamSync.teamTrashTitle')}
              help={t('raccoon.teamSync.teamTrashHelp')}
            >
              {overview.trash.length === 0 ? (
                <SettingRow
                  id="raccoon-team-trash-empty"
                  title={t('raccoon.teamSync.teamTrashEmptyTitle')}
                  help={t('raccoon.teamSync.teamTrashEmptyHelp')}
                />
              ) : (
                overview.trash.map((item) => (
                  <SettingRow
                    key={`${item.namespace}:${item.collection}:${item.id}`}
                    id={`raccoon-trash-${item.id}`}
                    title={item.name || item.id}
                    help={`${item.namespace} / ${item.collection}`}
                    control={() => (
                      <div className="flex items-center gap-2">
                        <Button
                          size="xsmall"
                          variant="neutral"
                          mode="stroke"
                          onClick={() => void handleRestoreTrash(item)}
                        >
                          {t('raccoon.teamSync.restoreButton')}
                        </Button>
                        {activeTeam.admin && (
                          <Button
                            size="xsmall"
                            variant="error"
                            mode="ghost"
                            onClick={() => void handlePurgeTrash(item)}
                          >
                            {t('commands.delete')}
                          </Button>
                        )}
                      </div>
                    )}
                  />
                ))
              )}
            </SettingsGroup>
          </div>
        )}
      </PageBody>

      <DialogModal
        open={addMemberOpen}
        onClose={addingMember ? () => {} : () => setAddMemberOpen(false)}
        onCancel={addingMember ? () => {} : () => setAddMemberOpen(false)}
        title={t('raccoon.teamSync.addMemberModalTitle')}
        subtitle={t('raccoon.teamSync.addMemberModalSubtitle')}
        confirmLabel={t('raccoon.teamSync.createInviteConfirm')}
        cancelLabel={t('confirm.cancel')}
        isLoading={addingMember}
        isDisabled={!newMemberName.trim()}
        onConfirm={() => void handleCreateMember()}
      >
        <div className="flex flex-col gap-3 py-2">
          <div className="flex flex-col gap-1.5">
            <span className="text-ui font-medium text-text-strong-950">
              {t('raccoon.teamSync.memberNameLabel')}
            </span>
            <Input
              value={newMemberName}
              placeholder={t('raccoon.teamSync.memberNamePlaceholder')}
              onChange={(e) => setNewMemberName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-ui font-medium text-text-strong-950">
              {t('raccoon.teamSync.initialPresetLabel')}
            </span>
            <SelectField
              aria-label={t('raccoon.teamSync.initialPresetLabel')}
              value={newMemberPreset}
              options={(['view', 'run', 'edit', 'full'] as const).map(
                (preset) => ({
                  value: preset,
                  label: rolePresetLabel(t, preset),
                }),
              )}
              onChange={setNewMemberPreset}
            />
          </div>
        </div>
      </DialogModal>

      <DialogModal
        open={issuedInvite !== null}
        onClose={() => setIssuedInvite(null)}
        onCancel={() => setIssuedInvite(null)}
        hideCancel
        title={t('raccoon.teamSync.issuedInviteTitle', {
          name: issuedInvite?.member.name ?? '',
        })}
        subtitle={t('raccoon.teamSync.issuedInviteSubtitle')}
        confirmLabel={t('common.close')}
        onConfirm={() => setIssuedInvite(null)}
      >
        {issuedInvite && (
          <div className="flex items-center justify-between gap-2 rounded-tile border border-stroke-soft-200 bg-bg-weak-50 p-3">
            <code
              data-selectable
              className="min-w-0 flex-1 font-mono text-help break-all text-text-strong-950"
            >
              {issuedInvite.invite}
            </code>
            <CopyButton
              size="3xsmall"
              label={t('raccoon.teamSync.copyDeviceInviteButton')}
              onCopy={async () => {
                await copySecret(issuedInvite.invite)
                toast.ok(t('raccoon.teamSync.inviteCopiedToast'))
              }}
            />
          </div>
        )}
      </DialogModal>

      <DialogModal
        open={renameOpen}
        onClose={renaming ? () => {} : () => setRenameOpen(false)}
        onCancel={renaming ? () => {} : () => setRenameOpen(false)}
        title={t('raccoon.teamSync.renameTeamButton')}
        confirmLabel={t('profileForm.save')}
        cancelLabel={t('confirm.cancel')}
        isLoading={renaming}
        isDisabled={!renameDraft.trim()}
        onConfirm={() => void handleRenameTeam()}
      >
        <div className="py-2">
          <Input
            aria-label={t('raccoon.teamSync.renameTeamButton')}
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
          />
        </div>
      </DialogModal>

      {rightsMember && overview && (
        <NativeRightsDialog
          open
          member={rightsMember}
          workspaces={overview.workspaces}
          folders={overview.folders}
          onClose={() => setRightsMember(null)}
          onSaved={() => void reload()}
        />
      )}
    </>
  )
}
