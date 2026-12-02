import { useEffect, useState } from 'react'
import {
  Checkbox,
  CopyButton,
  DialogModal,
  Input,
  SegmentControl,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import {
  binaryCommand,
  dockerCommand,
  dockerLogsCommand,
} from '../../features/create-team/lib/commands'
import { useT } from '../../shared/i18n'
import { clip } from '../../shared/lib/clipboard'
import { toast } from '../../shared/model/toast'
import { SelectField } from '../../shared/ui/SelectField'
import { useWorkspace } from '../store'
import { teamSyncApi } from './api'
import { mayPublishTo, teamDisplayLabel } from './rbac'
import { useRaccoonSpace } from './store'
import type { PublishPreviewItem, TeamView } from './types'

const EMPTY_TEAMS: readonly TeamView[] = []

export function NativeJoinTeamModal() {
  const t = useT()
  const open = useRaccoonSpace((s) => s.joinModalOpen)
  const prefill = useRaccoonSpace((s) => s.joinPrefillInvite)
  const setOpen = useRaccoonSpace((s) => s.setJoinModal)
  const [invite, setInvite] = useState('')
  const [switchNow, setSwitchNow] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setInvite(prefill)
      setSwitchNow(true)
      setError(null)
    }
  }, [open, prefill])

  const close = () => {
    if (busy) return
    setOpen(false)
  }

  const submit = async () => {
    const trimmed = invite.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      const joined = await teamSyncApi.teamJoin({
        serverOrInvite: trimmed,
        switchNow,
      })
      await useRaccoonSpace.getState().load()
      setOpen(false)
      toast.ok(t('raccoon.teamSync.joinedToast', { name: joined.name }))
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      setError(detail)
      toast.fail({ title: t('raccoon.teamSync.joinFailed'), detail: err })
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      onClose={close}
      onCancel={close}
      title={t('raccoon.teamSync.joinModalTitle')}
      subtitle={t('raccoon.teamSync.joinModalSubtitle')}
      confirmLabel={
        switchNow
          ? t('raccoon.teamSync.joinAndEnterConfirm')
          : t('raccoon.teamSync.joinOnlyConfirm')
      }
      cancelLabel={t('confirm.cancel')}
      isLoading={busy}
      isDisabled={!invite.trim()}
      onConfirm={() => void submit()}
      footerNote={
        error ? (
          <span role="alert" className="text-error-text">
            {error}
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3 py-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-text-strong-950">
            {t('raccoon.teamSync.inviteLabel')}
          </span>
          <Input
            value={invite}
            placeholder={t('raccoon.teamSync.invitePlaceholder')}
            disabled={busy}
            onChange={(event) => {
              setInvite(event.target.value)
              setError(null)
            }}
          />
          <span className="text-help text-text-sub-600">
            {t('raccoon.teamSync.joinVaultIsolationHint')}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-tile border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ui text-text-strong-950">
              {t('raccoon.teamSync.switchAfterJoinLabel')}
            </span>
            <span className="text-help text-text-sub-600">
              {t('raccoon.teamSync.switchAfterJoinHelp')}
            </span>
          </div>
          <Switch
            aria-label={t('raccoon.teamSync.switchAfterJoinLabel')}
            checked={switchNow}
            disabled={busy}
            onChange={setSwitchNow}
          />
        </div>
      </div>
    </DialogModal>
  )
}

export function NativeSelfHostGuideModal() {
  const t = useT()
  const open = useRaccoonSpace((s) => s.guideModalOpen)
  const setOpen = useRaccoonSpace((s) => s.setGuideModal)
  const [serverName, setServerName] = useState('')
  const [mode, setMode] = useState<'docker' | 'unix' | 'windows'>('docker')
  const [adminInvite, setAdminInvite] = useState('')
  const [connectAs, setConnectAs] = useState<'personal' | 'team'>('personal')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setError(null)
      setAdminInvite('')
    }
  }, [open])

  const cmd =
    mode === 'docker'
      ? dockerCommand(serverName)
      : binaryCommand(serverName, mode)
  const logsCmd = dockerLogsCommand()

  const close = () => {
    if (busy) return
    setOpen(false)
  }

  const connectPrintedInvite = async () => {
    const trimmed = adminInvite.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      if (connectAs === 'personal') {
        await teamSyncApi.syncConnect({ serverOrInvite: trimmed })
        await useRaccoonSpace.getState().load()
        setOpen(false)
        toast.ok(t('raccoon.teamSync.personalConnectedToast'))
      } else {
        const joined = await teamSyncApi.teamJoin({
          serverOrInvite: trimmed,
          switchNow: true,
        })
        await useRaccoonSpace.getState().load()
        setOpen(false)
        toast.ok(t('raccoon.teamSync.joinedToast', { name: joined.name }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      toast.fail({ title: t('raccoon.teamSync.connectFailed'), detail: err })
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      onClose={close}
      onCancel={close}
      size="lg"
      title={t('raccoon.teamSync.guideModalTitle')}
      subtitle={t('raccoon.teamSync.guideModalSubtitle')}
      confirmLabel={
        adminInvite.trim()
          ? connectAs === 'personal'
            ? t('raccoon.teamSync.connectPersonalConfirm')
            : t('raccoon.teamSync.joinAndEnterConfirm')
          : t('common.close')
      }
      cancelLabel={t('confirm.cancel')}
      hideCancel={!adminInvite.trim()}
      isLoading={busy}
      onConfirm={() => {
        if (adminInvite.trim()) {
          void connectPrintedInvite()
        } else {
          close()
        }
      }}
      footerNote={
        error ? (
          <span role="alert" className="text-error-text">
            {error}
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3.5 py-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-[200px] flex-1 flex-col gap-1">
            <span className="text-ui font-medium text-text-strong-950">
              {t('raccoon.teamSync.guideServerNameLabel')}
            </span>
            <Input
              value={serverName}
              placeholder={t('raccoon.teamSync.guideServerNamePlaceholder')}
              onChange={(event) => setServerName(event.target.value)}
            />
          </div>
          <SegmentControl
            fit
            size="xsmall"
            value={mode}
            onChange={(value) => setMode(value as typeof mode)}
            items={[
              {
                value: 'docker',
                label: t('raccoon.teamSync.guideModeDocker'),
              },
              { value: 'unix', label: t('raccoon.teamSync.guideModeUnix') },
              { value: 'windows', label: 'Windows' },
            ]}
          />
        </div>

        <div className="flex flex-col gap-1.5 rounded-tile border border-stroke-soft-200 bg-bg-weak-50 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-help font-medium text-text-strong-950">
              {t('raccoon.teamSync.guideStep1')}
            </span>
            <CopyButton
              size="3xsmall"
              label={t('raccoon.teamSync.copyCommand')}
              onCopy={async () => {
                await clip.write(cmd)
              }}
            />
          </div>
          <code
            data-selectable
            className="block overflow-x-auto font-mono text-help break-all text-text-sub-600"
          >
            {cmd}
          </code>
          {mode === 'docker' && (
            <div className="mt-1 flex items-center justify-between gap-2 border-t border-stroke-soft-200 pt-2">
              <code
                data-selectable
                className="font-mono text-help text-text-sub-600"
              >
                {logsCmd}
              </code>
              <CopyButton
                size="3xsmall"
                label={t('raccoon.teamSync.copyLogsCommand')}
                onCopy={async () => {
                  await clip.write(logsCmd)
                }}
              />
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-ui font-medium text-text-strong-950">
              {t('raccoon.teamSync.guideStep2')}
            </span>
            <SegmentControl
              fit
              size="xsmall"
              value={connectAs}
              onChange={(value) => setConnectAs(value as typeof connectAs)}
              items={[
                {
                  value: 'personal',
                  label: t('raccoon.teamSync.guideUsePersonal'),
                },
                { value: 'team', label: t('raccoon.teamSync.guideUseTeam') },
              ]}
            />
          </div>
          <Input
            value={adminInvite}
            placeholder={t('raccoon.teamSync.invitePlaceholder')}
            disabled={busy}
            onChange={(event) => {
              setAdminInvite(event.target.value)
              setError(null)
            }}
          />
        </div>
      </div>
    </DialogModal>
  )
}

export function NativePublishToTeamModal() {
  const t = useT()
  const open = useRaccoonSpace((s) => s.publishModalOpen)
  const prefillIds = useRaccoonSpace((s) => s.publishPrefillIds)
  const setOpen = useRaccoonSpace((s) => s.setPublishModal)
  const teams = useRaccoonSpace((s) => s.state?.teams ?? EMPTY_TEAMS)
  const usableTeams = teams.filter((team) => !team.revoked && !team.needsInvite)
  const ws = useWorkspace()
  const [teamId, setTeamId] = useState('')
  const [publishAll, setPublishAll] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<PublishPreviewItem[]>([])
  const [overwrite, setOverwrite] = useState(false)

  useEffect(() => {
    if (open) {
      setTeamId(usableTeams[0]?.id ?? '')
      setPublishAll(false)
      setSelectedIds(prefillIds)
      setError(null)
      setOverwrite(false)
    }
  }, [open, usableTeams.length, prefillIds])

  // What publishing would do to each picked profile in the chosen team.
  const selectionKey = selectedIds.join(',')
  useEffect(() => {
    setPreview([])
    setOverwrite(false)
    if (!open || !teamId || publishAll || selectedIds.length === 0) return
    let live = true
    const timer = setTimeout(() => {
      teamSyncApi
        .teamPublishPreview(teamId, selectedIds)
        .then((items) => {
          if (live) setPreview(items)
        })
        .catch(() => {})
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, teamId, publishAll, selectionKey])

  const team = usableTeams.find((item) => item.id === teamId)
  const permitted = !team || mayPublishTo(team, ws.connectionId ?? null)
  const teamChanged = preview.filter((item) => item.state === 'team_changed')
  const count = (state: PublishPreviewItem['state']) =>
    preview.filter((item) => item.state === state).length

  const close = () => {
    if (busy) return
    setOpen(false)
  }

  const toggleProfile = (id: string, checked: boolean) => {
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((item) => item !== id),
    )
  }

  const submit = async () => {
    if (!teamId) return
    setBusy(true)
    setError(null)
    try {
      const published = await teamSyncApi.teamPublishFromPersonal(
        teamId,
        publishAll ? [] : selectedIds,
        overwrite,
      )
      setOpen(false)
      toast.ok(t('raccoon.teamSync.publishedCountToast', { n: published }))
      void useRaccoonSpace.getState().refreshTeamMembership()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      toast.fail({ title: t('raccoon.teamSync.publishFailed'), detail: err })
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      onClose={close}
      onCancel={close}
      title={t('raccoon.teamSync.publishModalTitle')}
      subtitle={t('raccoon.teamSync.publishModalSubtitle')}
      confirmLabel={t('raccoon.teamSync.publishConfirm')}
      cancelLabel={t('confirm.cancel')}
      isLoading={busy}
      isDisabled={
        !teamId ||
        !permitted ||
        (!publishAll && selectedIds.length === 0) ||
        (teamChanged.length > 0 && !overwrite)
      }
      onConfirm={() => void submit()}
      footerNote={
        error ? (
          <span role="alert" className="text-error-text">
            {error}
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3 py-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-text-strong-950">
            {t('raccoon.teamSync.targetTeamLabel')}
          </span>
          <SelectField
            aria-label={t('raccoon.teamSync.targetTeamLabel')}
            value={teamId}
            options={usableTeams.map((team) => ({
              value: team.id,
              label: teamDisplayLabel(team, usableTeams),
            }))}
            onChange={setTeamId}
          />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-tile border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5">
          <span className="text-ui text-text-strong-950">
            {t('raccoon.teamSync.publishAllLabel')}
          </span>
          <Switch
            aria-label={t('raccoon.teamSync.publishAllLabel')}
            checked={publishAll}
            disabled={busy}
            onChange={setPublishAll}
          />
        </div>
        {!publishAll && (
          <div className="flex max-h-[220px] flex-col gap-1.5 overflow-y-auto rounded-tile border border-stroke-soft-200 p-2.5">
            {ws.profiles.length === 0 ? (
              <span className="text-help text-text-sub-600">
                {t('raccoon.teamSync.noProfilesToPublish')}
              </span>
            ) : (
              ws.profiles.map((profile) => (
                <Checkbox
                  key={profile.id}
                  hitArea={false}
                  checked={selectedIds.includes(profile.id)}
                  onCheckedChange={(checked) => toggleProfile(profile.id, checked)}
                  label={
                    <span className="truncate text-ui text-text-strong-950">
                      {profile.name}
                    </span>
                  }
                />
              ))
            )}
          </div>
        )}
        {!permitted && (
          <span role="alert" className="text-help text-error-text">
            {t('raccoon.teamSync.publishNoPermission')}
          </span>
        )}
        {!publishAll && preview.length > 0 && (
          <span className="text-help text-text-sub-600">
            {t('raccoon.teamSync.publishPreviewSummary', {
              fresh: count('new'),
              update: count('update') + count('team_changed'),
              same: count('same'),
            })}
          </span>
        )}
        {teamChanged.length > 0 && (
          <div className="flex flex-col gap-2 rounded-tile border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5">
            <span role="alert" className="text-ui text-text-strong-950">
              {t('raccoon.teamSync.publishTeamChanged', {
                names: teamChanged.map((item) => item.name).join('、'),
              })}
            </span>
            <Checkbox
              hitArea={false}
              checked={overwrite}
              onCheckedChange={setOverwrite}
              label={
                <span className="text-ui text-text-strong-950">
                  {t('raccoon.teamSync.publishOverwriteLabel')}
                </span>
              }
            />
          </div>
        )}
      </div>
    </DialogModal>
  )
}
