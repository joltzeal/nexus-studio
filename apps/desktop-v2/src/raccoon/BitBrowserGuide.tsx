import { useEffect, useState } from 'react'
import { Button, EmptyState, Input } from '@proxyshard/shardx-ui-kit'
import type { BrowserConnection, BrowserConnectionProbe } from '@nexus/contracts/browser'
import { nativeApi, nativeError } from './api'
import { useWorkspace, workspace } from './store'
import { t, useT } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { NavBrowsersIcon, PlayIcon } from '../shared/icons'

export function useBitBrowserLauncher() {
  const [launching, setLaunching] = useState(false)
  const launch = async () => {
    if (launching) return false
    setLaunching(true)
    try {
      await nativeApi.call('browser_bitbrowser_launch')
      await workspace.reloadConnections().catch(() => {})
      return true
    } catch (error) {
      await workspace.refresh().catch(() => {})
      toast.fail({ title: t('raccoon.bitGuide.startFailed'), detail: nativeError(error) })
      return false
    } finally {
      setLaunching(false)
    }
  }
  return { launching, launch }
}

export function useBitBrowserEndpointEditor() {
  const state = useWorkspace()
  const bitConnection = state.connections.find((row) => row.providerId === 'bitbrowser')
  const savedEndpoint = bitConnection?.endpoint ?? 'http://127.0.0.1:54345'
  const [draft, setDraft] = useState(savedEndpoint)
  const [saving, setSaving] = useState(false)
  const [detecting, setDetecting] = useState(false)

  useEffect(() => {
    setDraft(savedEndpoint)
  }, [savedEndpoint])

  const dirty = draft.trim().length > 0 && draft.trim() !== savedEndpoint
  const busy = saving || detecting

  const save = async () => {
    if (busy || !draft.trim()) return false
    setSaving(true)
    try {
      const saved = await workspace.saveBitBrowserEndpoint(draft)
      setDraft(saved.endpoint)
      toast.saved(t('raccoon.bitGuide.portSaved', { endpoint: saved.endpoint }))
      return true
    } catch (error) {
      toast.fail({
        title: t('raccoon.bitGuide.portSaveFailed'),
        detail: nativeError(error),
      })
      return false
    } finally {
      setSaving(false)
    }
  }

  const detect = async () => {
    if (busy) return false
    setDetecting(true)
    try {
      const result = await workspace.detectBitBrowserEndpoint()
      setDraft(result.endpoint)
      if (result.probe.connected) {
        toast.saved(t('raccoon.bitGuide.detectConnected', { endpoint: result.endpoint }))
        return true
      }
      if (result.changed) {
        toast.ok(t('raccoon.bitGuide.detectConfigured', { endpoint: result.endpoint }))
        return true
      }
      toast.err(t('raccoon.bitGuide.detectNotFound'))
      return false
    } catch (error) {
      toast.fail({
        title: t('raccoon.bitGuide.detectFailed'),
        detail: nativeError(error),
      })
      return false
    } finally {
      setDetecting(false)
    }
  }

  return {
    savedEndpoint,
    draft,
    setDraft,
    dirty,
    saving,
    detecting,
    busy,
    save,
    detect,
  }
}

export function bitBrowserOffline(
  connection: BrowserConnection | undefined,
  probe: BrowserConnectionProbe | null,
  loading: boolean,
) {
  return connection?.providerId === 'bitbrowser' && !loading && !probe?.connected
}

export function BitBrowserGuide({
  variant = 'empty',
}: {
  variant?: 'empty' | 'settings'
}) {
  const t = useT()
  const { launching, launch } = useBitBrowserLauncher()
  const endpoint = useBitBrowserEndpointEditor()
  const retry = () => {
    void workspace.refresh().catch(() => {})
  }
  const primaryButtons = (
    <>
      <Button
        variant="primary"
        mode="filled"
        size="xsmall"
        leftIcon={<PlayIcon className="size-3.5" />}
        isLoading={launching}
        disabled={endpoint.busy}
        onClick={() => void launch()}
      >
        {t('raccoon.bitGuide.openBitBrowser')}
      </Button>
      <Button
        size="xsmall"
        mode="stroke"
        variant="neutral"
        isLoading={endpoint.detecting}
        disabled={launching || endpoint.saving}
        onClick={() => void endpoint.detect()}
      >
        {t('raccoon.bitGuide.autoDetect')}
      </Button>
      <Button
        size="xsmall"
        mode="stroke"
        variant="neutral"
        disabled={launching || endpoint.busy}
        onClick={retry}
      >
        {t('raccoon.shell.recheck')}
      </Button>
    </>
  )
  if (variant === 'settings') {
    return (
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <div className="grid size-[32px] shrink-0 place-items-center rounded-control bg-bg-weak-50">
          <NavBrowsersIcon className="size-[16px] text-primary-base" />
        </div>
        <div className="min-w-[180px] flex-1">
          <div className="text-ui text-text-strong-950">
            {t('raccoon.bitGuide.offlineTitle')}
          </div>
          <p className="m-0 mt-0.5 text-help text-text-sub-600">
            {t('raccoon.bitGuide.offlineHint')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">{primaryButtons}</div>
      </div>
    )
  }
  return (
    <div role="status">
      <EmptyState
        icon={<NavBrowsersIcon className="size-[21px] text-primary-base" />}
        title={t('raccoon.bitGuide.offlineTitle')}
        hint={t('raccoon.bitGuide.offlineHint')}
        actions={
          <div className="flex flex-col items-center gap-3">
            <div className="flex flex-wrap items-center justify-center gap-2">
              {primaryButtons}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <div className="w-[220px]">
                <Input
                  value={endpoint.draft}
                  aria-label={t('raccoon.settings.bitEndpointTitle')}
                  placeholder={t('raccoon.settings.bitEndpointPlaceholder')}
                  disabled={endpoint.busy || launching}
                  onChange={(event) => endpoint.setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void endpoint.save()
                  }}
                />
              </div>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                isLoading={endpoint.saving}
                disabled={!endpoint.dirty || endpoint.detecting || launching}
                onClick={() => void endpoint.save()}
              >
                {t('profileForm.save')}
              </Button>
            </div>
          </div>
        }
      />
    </div>
  )
}
