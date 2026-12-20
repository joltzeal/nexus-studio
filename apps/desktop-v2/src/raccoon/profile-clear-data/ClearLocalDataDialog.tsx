import { useState } from 'react'
import { Button, Checkbox, DialogModal, useLatched } from '@proxyshard/shardx-ui-kit'
import type { BrowserWindow } from '@nexus/contracts/browser'
import { useT, type T } from '../../shared/i18n'
import { useDialogLife } from '../../shared/lib/useDialogLife'
import { toast } from '../../shared/model/toast'
import {
  nativeShardBrowserClearLocalData,
  type ClearLocalDataOptions,
} from '../profile-cookies-api'
import { useWorkspace, workspace } from '../store'
import { useProfileClearData } from './store'

const DEFAULT_OPTIONS: ClearLocalDataOptions = {
  cookies: true,
  cache: true,
  siteData: true,
  history: false,
}

function profileProblem(t: T, profile: BrowserWindow | undefined): string | null {
  if (!profile) return t('raccoon.commandPolicy.profileMissing')
  if (profile.providerId !== 'shardbrowser') {
    return t('raccoon.clearLocalData.shardOnly')
  }
  if (profile.protected) return t('raccoon.presets.removePasswordFirst')
  if (profile.state !== 'stopped') return t('raccoon.commandPolicy.stopProfileFirst')
  if (workspace.state.busy.has(profile.id)) return t('raccoon.rowActions.busy')
  return null
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function NativeClearLocalDataDialog() {
  const profileId = useProfileClearData((s) => s.profileId)
  const life = useDialogLife(profileId != null)
  const shown = useLatched(profileId)
  if (!life.mounted || !shown) return null
  return (
    <ClearLocalDataDialogBody
      key={life.session}
      profileId={shown}
      open={profileId != null}
    />
  )
}

function ClearLocalDataDialogBody({
  profileId,
  open,
}: {
  profileId: string
  open: boolean
}) {
  const t = useT()
  const close = useProfileClearData((s) => s.close)
  const state = useWorkspace()
  const profile = state.profiles.find((row) => row.id === profileId)
  const [options, setOptions] = useState<ClearLocalDataOptions>(DEFAULT_OPTIONS)
  const [busy, setBusy] = useState(false)

  const problem = profileProblem(t, profile)
  const hasSelection =
    options.cookies || options.cache || options.siteData || options.history

  const toggle = (key: keyof ClearLocalDataOptions) => {
    setOptions((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  async function submit() {
    if (!profile || problem || !hasSelection || busy) return
    setBusy(true)
    try {
      const result = await nativeShardBrowserClearLocalData(profile.id, options)
      close()
      toast.ok(
        t('raccoon.clearLocalData.cleared', {
          name: profile.name,
          count: result.removedEntries,
          size: formatBytes(result.freedBytes),
        }),
      )
    } catch (error) {
      toast.fail({ title: t('raccoon.clearLocalData.failed'), detail: error })
    } finally {
      setBusy(false)
    }
  }

  const footer = (
    <>
      <p className="mr-auto m-0 text-help text-text-sub-600">
        {hasSelection
          ? t('raccoon.clearLocalData.preserveHint')
          : t('raccoon.clearLocalData.selectAtLeastOne')}
      </p>
      <Button
        size="xsmall"
        mode="stroke"
        variant="neutral"
        disabled={busy}
        onClick={close}
      >
        {t('raccoon.clearLocalData.cancel')}
      </Button>
      <Button
        size="xsmall"
        variant="error"
        mode="filled"
        isLoading={busy}
        disabled={!!problem || !hasSelection}
        onClick={() => void submit()}
      >
        {t('raccoon.clearLocalData.confirm')}
      </Button>
    </>
  )

  return (
    <DialogModal
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close()
      }}
      title={t('raccoon.clearLocalData.title')}
      subtitle={
        profile
          ? t('raccoon.clearLocalData.description', { name: profile.name })
          : t('raccoon.commandPolicy.profileMissing')
      }
      showClose={!busy}
      footer={footer}
    >
      <div className="flex flex-col gap-3 py-4">
        <div className="flex flex-col gap-1">
          <Checkbox
            label={t('raccoon.clearLocalData.cookiesLabel')}
            checked={options.cookies}
            disabled={busy}
            onChange={() => toggle('cookies')}
          />
          <p className="m-0 pl-6 text-help text-text-sub-600">
            {t('raccoon.clearLocalData.cookiesHelp')}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Checkbox
            label={t('raccoon.clearLocalData.cacheLabel')}
            checked={options.cache}
            disabled={busy}
            onChange={() => toggle('cache')}
          />
          <p className="m-0 pl-6 text-help text-text-sub-600">
            {t('raccoon.clearLocalData.cacheHelp')}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Checkbox
            label={t('raccoon.clearLocalData.siteDataLabel')}
            checked={options.siteData}
            disabled={busy}
            onChange={() => toggle('siteData')}
          />
          <p className="m-0 pl-6 text-help text-text-sub-600">
            {t('raccoon.clearLocalData.siteDataHelp')}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Checkbox
            label={t('raccoon.clearLocalData.historyLabel')}
            checked={options.history}
            disabled={busy}
            onChange={() => toggle('history')}
          />
          <p className="m-0 pl-6 text-help text-text-sub-600">
            {t('raccoon.clearLocalData.historyHelp')}
          </p>
        </div>
        {problem ? (
          <p role="alert" className="m-0 text-help text-error-text">
            {problem}
          </p>
        ) : null}
      </div>
    </DialogModal>
  )
}
