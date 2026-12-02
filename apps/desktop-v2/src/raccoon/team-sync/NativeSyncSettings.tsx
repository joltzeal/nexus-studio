import { useState } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  DialogModal,
  Input,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import { SettingRow, SettingsGroup } from '../../pages/settings/SettingRow'
import { useT } from '../../shared/i18n'
import { copySecret } from '../../shared/lib/clipboard'
import { confirmModal } from '../../shared/lib/confirm'
import { useNav } from '../../shared/model/navigation'
import { toast } from '../../shared/model/toast'
import { SelectField } from '../../shared/ui/SelectField'
import { usePluginCatalog } from '../plugins/catalog'
import { teamSyncApi } from './api'
import { syncStatusLabel } from './labels'
import { serverHostOf, teamDisplayLabel } from './rbac'
import { NativeSyncActivity } from './NativeSyncActivity'
import { activeJoinedTeam, useRaccoonSpace } from './store'
import type { SyncKindsConfig, SyncRuntimeState, TeamView } from './types'

function statusBadgeColor(
  state: SyncRuntimeState,
): 'success' | 'primary' | 'warning' | 'error' | 'gray' {
  switch (state) {
    case 'idle':
      return 'success'
    case 'syncing':
      return 'primary'
    case 'offline':
      return 'warning'
    case 'error':
    case 'revoked':
    case 'needs_invite':
      return 'error'
    case 'disconnected':
      return 'gray'
  }
}

export function NativeSyncSettings() {
  const t = useT()
  const spaceState = useRaccoonSpace((s) => s.state)
  const loading = useRaccoonSpace((s) => s.loading)
  const plugins = usePluginCatalog((s) => s.plugins)
  const installedPlugins = plugins.filter(
    (p) => p.enabled && p.state !== 'available',
  )

  const [inviteDraft, setInviteDraft] = useState('')
  const [selectedTeamServer, setSelectedTeamServer] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [syncingNow, setSyncingNow] = useState(false)
  const [deviceDraft, setDeviceDraft] = useState<string | null>(null)
  const [savingDevice, setSavingDevice] = useState(false)
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [removeFromServer, setRemoveFromServer] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  if (!spaceState) {
    return (
      <SettingsGroup>
        <SettingRow
          id="raccoon-sync-loading"
          title={t('raccoon.teamSync.loadingTitle')}
          help={
            loading
              ? t('raccoon.teamSync.loadingHelp')
              : t('raccoon.teamSync.unavailableHelp')
          }
        />
      </SettingsGroup>
    )
  }

  const activeTeam = activeJoinedTeam(spaceState)
  const usableTeams = spaceState.teams.filter(
    (team) => !team.revoked && !team.needsInvite,
  )
  const personal = spaceState.personalSync ?? null
  const currentDeviceName = deviceDraft ?? spaceState.deviceName

  const handleSyncNow = async () => {
    setSyncingNow(true)
    try {
      await useRaccoonSpace.getState().syncNow()
      toast.ok(t('raccoon.teamSync.syncedNowToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.syncNowFailed'), detail: err })
    } finally {
      setSyncingNow(false)
    }
  }

  const handleSaveDeviceName = async () => {
    const trimmed = currentDeviceName.trim()
    if (!trimmed || trimmed === spaceState.deviceName) return
    setSavingDevice(true)
    try {
      await teamSyncApi.setDeviceName(trimmed)
      await useRaccoonSpace.getState().load()
      setDeviceDraft(null)
      toast.ok(t('raccoon.teamSync.deviceNameSavedToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.deviceNameFailed'), detail: err })
    } finally {
      setSavingDevice(false)
    }
  }

  const handleConnectPersonal = async (fromTeamId?: string) => {
    setConnecting(true)
    try {
      await teamSyncApi.syncConnect({
        serverOrInvite: fromTeamId ? '' : inviteDraft.trim(),
        teamId: fromTeamId ?? null,
      })
      setInviteDraft('')
      await useRaccoonSpace.getState().load()
      toast.ok(t('raccoon.teamSync.personalConnectedToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.connectFailed'), detail: err })
    } finally {
      setConnecting(false)
    }
  }

  const handleCopyPersonalInvite = async () => {
    try {
      const invite = await teamSyncApi.syncInvite()
      await copySecret(invite)
      toast.ok(t('raccoon.teamSync.inviteCopiedToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.copyInviteFailed'), detail: err })
    }
  }

  const handleDisconnectPersonal = async () => {
    setDisconnecting(true)
    try {
      await teamSyncApi.syncDisconnect(removeFromServer)
      await useRaccoonSpace.getState().load()
      setDisconnectOpen(false)
      setRemoveFromServer(false)
      toast.ok(t('raccoon.teamSync.personalDisconnectedToast'))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.disconnectFailed'), detail: err })
    } finally {
      setDisconnecting(false)
    }
  }

  const handleKindsChange = async (next: SyncKindsConfig) => {
    try {
      await useRaccoonSpace.getState().setKinds(next)
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.kindsSaveFailed'), detail: err })
    }
  }

  /** Turning on automatic sync of every profile uploads all of them: it asks first. */
  const handleAutoSyncProfiles = async (on: boolean) => {
    if (on) {
      const ok = await confirmModal({
        title: t('raccoon.teamSync.autoSyncConfirmTitle'),
        message: t('raccoon.teamSync.autoSyncConfirmMessage'),
        confirmLabel: t('raccoon.teamSync.autoSyncConfirm'),
      })
      if (!ok) return
    }
    await handleKindsChange({
      ...spaceState.kinds,
      profiles: on ? 'all' : 'selected',
    })
  }

  const handleSwitchSpace = async (
    target: { kind: 'personal' } | { kind: 'team'; id: string },
  ) => {
    try {
      await useRaccoonSpace.getState().switchSpace(target)
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.switchSpaceFailed'), detail: err })
    }
  }

  const handleLeaveTeam = async (team: TeamView) => {
    const ok = await confirmModal({
      title: t('raccoon.teamSync.leaveTeamTitle', { name: team.name }),
      message: t('raccoon.teamSync.leaveTeamMessage'),
      confirmLabel: t('raccoon.teamSync.leaveTeamConfirm'),
      danger: true,
    })
    if (!ok) return
    try {
      await teamSyncApi.teamLeave(team.id)
      await useRaccoonSpace.getState().load()
      toast.ok(t('raccoon.teamSync.leftTeamToast', { name: team.name }))
    } catch (err) {
      toast.fail({ title: t('raccoon.teamSync.leaveTeamFailed'), detail: err })
    }
  }

  if (spaceState.activeSpace.kind === 'team' && activeTeam) {
    const host = serverHostOf(activeTeam.server)
    return (
      <div className="flex flex-col gap-6">
        <SettingsGroup
          title={t('raccoon.teamSync.activeTeamGroupTitle')}
          help={t('raccoon.teamSync.activeTeamGroupHelp')}
        >
          <SettingRow
            id="raccoon-team-space-active"
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>{teamDisplayLabel(activeTeam, spaceState.teams)}</span>
                <Badge
                  size="small"
                  shape="pill"
                  color={statusBadgeColor(spaceState.status.state)}
                >
                  {syncStatusLabel(t, spaceState.status.state)}
                </Badge>
                <Badge
                  size="small"
                  shape="pill"
                  color={activeTeam.admin ? 'primary' : 'gray'}
                >
                  {activeTeam.admin
                    ? t('raccoon.teamSync.roleAdmin')
                    : t('raccoon.teamSync.roleMember')}
                </Badge>
              </span>
            }
            help={t('raccoon.teamSync.activeTeamServerHelp', { host })}
            control={() => (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xsmall"
                  variant="neutral"
                  mode="stroke"
                  isLoading={syncingNow}
                  onClick={() => void handleSyncNow()}
                >
                  {t('raccoon.teamSync.syncNowButton')}
                </Button>
                <Button
                  size="xsmall"
                  onClick={() => {
                    void useNav.getState().setSection('team')
                  }}
                >
                  {t('raccoon.teamSync.openTeamPageButton')}
                </Button>
              </div>
            )}
          />
          <SettingRow
            id="raccoon-team-return-personal"
            title={t('raccoon.teamSync.personalVaultTitle')}
            help={t('raccoon.teamSync.personalVaultIsolatedHelp')}
            control={() => (
              <Button
                size="xsmall"
                variant="neutral"
                mode="stroke"
                onClick={() => void handleSwitchSpace({ kind: 'personal' })}
              >
                {t('raccoon.teamSync.switchToPersonalButton')}
              </Button>
            )}
          />
        </SettingsGroup>
        <NativeSyncActivity />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup
        title={t('raccoon.teamSync.personalSyncTitle')}
        help={t('raccoon.teamSync.personalSyncHelp')}
      >
        {personal ? (
          <>
            <SettingRow
              id="raccoon-personal-sync-status"
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>{serverHostOf(personal.server)}</span>
                  <Badge
                    size="small"
                    shape="pill"
                    color={statusBadgeColor(spaceState.status.state)}
                  >
                    {syncStatusLabel(t, spaceState.status.state)}
                  </Badge>
                </span>
              }
              help={
                spaceState.status.error ??
                t('raccoon.teamSync.personalServerConnectedHelp', {
                  name: personal.serverName,
                })
              }
              control={() => (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xsmall"
                    variant="neutral"
                    mode="stroke"
                    isLoading={syncingNow}
                    disabled={spaceState.status.state === 'syncing'}
                    onClick={() => void handleSyncNow()}
                  >
                    {t('raccoon.teamSync.syncNowButton')}
                  </Button>
                  <Button
                    size="xsmall"
                    variant="neutral"
                    mode="stroke"
                    onClick={() => void handleCopyPersonalInvite()}
                  >
                    {t('raccoon.teamSync.copyDeviceInviteButton')}
                  </Button>
                  <Button
                    size="xsmall"
                    variant="error"
                    mode="ghost"
                    onClick={() => setDisconnectOpen(true)}
                  >
                    {t('raccoon.teamSync.disconnectButton')}
                  </Button>
                </div>
              )}
            />
          </>
        ) : (
          <>
            <SettingRow
              id="raccoon-personal-sync-connect"
              title={t('raccoon.teamSync.connectInviteTitle')}
              help={t('raccoon.teamSync.connectInviteHelp')}
              control={({ labelId }) => (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-[240px]">
                    <Input
                      aria-labelledby={labelId}
                      value={inviteDraft}
                      placeholder={t('raccoon.teamSync.invitePlaceholder')}
                      disabled={connecting}
                      onChange={(event) => setInviteDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && inviteDraft.trim()) {
                          void handleConnectPersonal()
                        }
                      }}
                    />
                  </div>
                  <Button
                    size="xsmall"
                    isLoading={connecting}
                    disabled={!inviteDraft.trim()}
                    onClick={() => void handleConnectPersonal()}
                  >
                    {t('raccoon.teamSync.connectButton')}
                  </Button>
                </div>
              )}
            />
            {usableTeams.length > 0 && (
              <SettingRow
                id="raccoon-personal-sync-reuse-team"
                title={t('raccoon.teamSync.reuseTeamServerTitle')}
                help={t('raccoon.teamSync.reuseTeamServerHelp')}
                control={({ labelId }) => (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-[200px]">
                      <SelectField
                        aria-labelledby={labelId}
                        value={selectedTeamServer || usableTeams[0].id}
                        options={usableTeams.map((team) => ({
                          value: team.id,
                          label: teamDisplayLabel(team, usableTeams),
                        }))}
                        onChange={setSelectedTeamServer}
                      />
                    </div>
                    <Button
                      size="xsmall"
                      variant="neutral"
                      mode="stroke"
                      isLoading={connecting}
                      onClick={() =>
                        void handleConnectPersonal(
                          selectedTeamServer || usableTeams[0].id,
                        )
                      }
                    >
                      {t('raccoon.teamSync.connectButton')}
                    </Button>
                  </div>
                )}
              />
            )}
            <SettingRow
              id="raccoon-personal-sync-selfhost"
              title={t('raccoon.teamSync.selfHostRowTitle')}
              help={t('raccoon.teamSync.selfHostRowHelp')}
              control={() => (
                <Button
                  size="xsmall"
                  variant="neutral"
                  mode="stroke"
                  onClick={() => useRaccoonSpace.getState().setGuideModal(true)}
                >
                  {t('raccoon.teamSync.selfHostGuideButton')}
                </Button>
              )}
            />
          </>
        )}

        <SettingRow
          id="raccoon-device-name"
          title={t('raccoon.teamSync.deviceNameTitle')}
          help={t('raccoon.teamSync.deviceNameHelp')}
          control={({ labelId }) => (
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-[200px]">
                <Input
                  aria-labelledby={labelId}
                  value={currentDeviceName}
                  disabled={savingDevice}
                  onChange={(event) => setDeviceDraft(event.target.value)}
                />
              </div>
              <Button
                size="xsmall"
                variant="neutral"
                mode="stroke"
                isLoading={savingDevice}
                disabled={
                  !currentDeviceName.trim() ||
                  currentDeviceName.trim() === spaceState.deviceName
                }
                onClick={() => void handleSaveDeviceName()}
              >
                {t('profileForm.save')}
              </Button>
            </div>
          )}
        />

        {usableTeams.length > 0 && (
          <SettingRow
            id="raccoon-publish-personal"
            title={t('raccoon.teamSync.publishRowTitle')}
            help={t('raccoon.teamSync.publishRowHelp')}
            control={() => (
              <Button
                size="xsmall"
                variant="neutral"
                mode="stroke"
                onClick={() => useRaccoonSpace.getState().setPublishModal(true)}
              >
                {t('raccoon.teamSync.publishRowButton')}
              </Button>
            )}
          />
        )}
      </SettingsGroup>

      {personal && (
        <SettingsGroup
          title={t('raccoon.teamSync.syncKindsTitle')}
          help={t('raccoon.teamSync.syncKindsHelp')}
        >
          <SettingRow
            id="raccoon-kind-profiles"
            title={t('raccoon.teamSync.kindProfilesTitle')}
            help={t('raccoon.teamSync.kindProfilesHelp')}
            control={({ labelId }) => (
              <Switch
                aria-labelledby={labelId}
                checked={spaceState.kinds.profiles === 'all'}
                onChange={(on) => void handleAutoSyncProfiles(on)}
              />
            )}
          />
          <SettingRow
            id="raccoon-kind-proxies"
            title={t('raccoon.teamSync.kindProxiesTitle')}
            help={t('raccoon.teamSync.kindProxiesHelp')}
            control={({ labelId }) => (
              <Switch
                aria-labelledby={labelId}
                checked={spaceState.kinds.proxies === 'all'}
                onChange={(on) =>
                  void handleKindsChange({
                    ...spaceState.kinds,
                    proxies: on ? 'all' : 'bound',
                  })
                }
              />
            )}
          />
          <SettingRow
            id="raccoon-kind-folders"
            title={t('raccoon.teamSync.kindFoldersTitle')}
            help={t('raccoon.teamSync.kindFoldersHelp')}
            control={({ labelId }) => (
              <Switch
                aria-labelledby={labelId}
                checked={spaceState.kinds.foldersTags}
                onChange={(on) =>
                  void handleKindsChange({ ...spaceState.kinds, foldersTags: on })
                }
              />
            )}
          />
          <SettingRow
            id="raccoon-kind-bookmarks"
            title={t('raccoon.teamSync.kindBookmarksTitle')}
            help={t('raccoon.teamSync.kindBookmarksHelp')}
            control={({ labelId }) => (
              <Switch
                aria-labelledby={labelId}
                checked={spaceState.kinds.bookmarks}
                onChange={(on) =>
                  void handleKindsChange({ ...spaceState.kinds, bookmarks: on })
                }
              />
            )}
          />
          <SettingRow
            id="raccoon-kind-extensions"
            title={t('raccoon.teamSync.kindExtensionsTitle')}
            help={t('raccoon.teamSync.kindExtensionsHelp')}
            control={({ labelId }) => (
              <Switch
                aria-labelledby={labelId}
                checked={spaceState.kinds.extensions}
                onChange={(on) =>
                  void handleKindsChange({ ...spaceState.kinds, extensions: on })
                }
              />
            )}
          />
          <SettingRow
            id="raccoon-kind-automation"
            title={t('raccoon.teamSync.kindAutomationTitle')}
            help={t('raccoon.teamSync.kindAutomationHelp')}
            control={({ labelId }) => (
              <Switch
                aria-labelledby={labelId}
                checked={spaceState.kinds.automation}
                onChange={(on) =>
                  void handleKindsChange({ ...spaceState.kinds, automation: on })
                }
              />
            )}
          />
          {installedPlugins.map((plugin) => {
            const toggle = spaceState.kinds.plugins[plugin.id] ?? {
              data: true,
              blobs: true,
            }
            return (
              <SettingRow
                key={plugin.id}
                id={`raccoon-kind-plugin-${plugin.id}`}
                title={plugin.name}
                help={t('raccoon.teamSync.kindPluginHelp', { id: plugin.id })}
                control={({ labelId }) => (
                  <div className="flex items-center gap-3">
                    <Checkbox
                      hitArea={false}
                      checked={toggle.blobs}
                      disabled={!toggle.data}
                      onCheckedChange={(blobs) =>
                        void handleKindsChange({
                          ...spaceState.kinds,
                          plugins: {
                            ...spaceState.kinds.plugins,
                            [plugin.id]: { ...toggle, blobs },
                          },
                        })
                      }
                      label={
                        <span className="text-help text-text-sub-600">
                          {t('raccoon.teamSync.pluginBlobsToggle')}
                        </span>
                      }
                    />
                    <Switch
                      aria-labelledby={labelId}
                      checked={toggle.data}
                      onChange={(data) =>
                        void handleKindsChange({
                          ...spaceState.kinds,
                          plugins: {
                            ...spaceState.kinds.plugins,
                            [plugin.id]: { ...toggle, data },
                          },
                        })
                      }
                    />
                  </div>
                )}
              />
            )
          })}
        </SettingsGroup>
      )}

      <SettingsGroup
        title={t('raccoon.teamSync.joinedTeamsTitle')}
        help={t('raccoon.teamSync.joinedTeamsHelp')}
      >
        <SettingRow
          id="raccoon-join-team-actions"
          title={t('raccoon.teamSync.multiTeamRowTitle')}
          help={t('raccoon.teamSync.multiTeamRowHelp')}
          control={() => (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xsmall"
                variant="neutral"
                mode="stroke"
                onClick={() => useRaccoonSpace.getState().setGuideModal(true)}
              >
                {t('raccoon.teamSync.selfHostGuideButton')}
              </Button>
              <Button
                size="xsmall"
                onClick={() => useRaccoonSpace.getState().setJoinModal(true)}
              >
                {t('raccoon.teamSync.joinTeamButton')}
              </Button>
            </div>
          )}
        />
        {spaceState.teams.map((team) => (
          <SettingRow
            key={team.id}
            id={`raccoon-team-row-${team.id}`}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>{teamDisplayLabel(team, spaceState.teams)}</span>
                <Badge
                  size="small"
                  shape="pill"
                  color={
                    team.revoked
                      ? 'error'
                      : team.needsInvite
                        ? 'warning'
                        : team.admin
                          ? 'primary'
                          : 'gray'
                  }
                >
                  {team.revoked
                    ? t('raccoon.teamSync.statusRevoked')
                    : team.needsInvite
                      ? t('raccoon.teamSync.statusNeedsInvite')
                      : team.admin
                        ? t('raccoon.teamSync.roleAdmin')
                        : t('raccoon.teamSync.roleMember')}
                </Badge>
              </span>
            }
            help={`${serverHostOf(team.server)} (${team.memberName})`}
            control={() => (
              <div className="flex flex-wrap items-center gap-2">
                {team.needsInvite ? (
                  <Button
                    size="xsmall"
                    variant="primary"
                    onClick={() =>
                      useRaccoonSpace
                        .getState()
                        .setJoinModal(true, `${team.server}#`)
                    }
                  >
                    {t('raccoon.teamSync.updateInviteButton')}
                  </Button>
                ) : !team.revoked ? (
                  <Button
                    size="xsmall"
                    variant="neutral"
                    mode="stroke"
                    onClick={() =>
                      void handleSwitchSpace({ kind: 'team', id: team.id })
                    }
                  >
                    {t('raccoon.teamSync.enterTeamButton')}
                  </Button>
                ) : null}
                <Button
                  size="xsmall"
                  variant="error"
                  mode="ghost"
                  onClick={() => void handleLeaveTeam(team)}
                >
                  {t('raccoon.teamSync.leaveTeamButton')}
                </Button>
              </div>
            )}
          />
        ))}
      </SettingsGroup>

      <DialogModal
        open={disconnectOpen}
        onClose={disconnecting ? () => {} : () => setDisconnectOpen(false)}
        onCancel={disconnecting ? () => {} : () => setDisconnectOpen(false)}
        title={t('raccoon.teamSync.disconnectModalTitle')}
        subtitle={t('raccoon.teamSync.disconnectModalSubtitle')}
        confirmLabel={t('raccoon.teamSync.disconnectButton')}
        confirmVariant="error"
        cancelLabel={t('confirm.cancel')}
        isLoading={disconnecting}
        onConfirm={() => void handleDisconnectPersonal()}
      >
        <div className="py-2">
          <Checkbox
            checked={removeFromServer}
            onCheckedChange={setRemoveFromServer}
            label={
              <span className="text-ui text-text-strong-950">
                {t('raccoon.teamSync.removeServerCopyCheckbox')}
              </span>
            }
          />
        </div>
      </DialogModal>
      <NativeSyncActivity />
    </div>
  )
}
