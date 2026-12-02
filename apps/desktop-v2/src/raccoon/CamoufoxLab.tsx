import { useEffect, useRef, useState } from 'react'
import {
  Badge,
  Button,
  DialogModal,
  ProgressBar,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import type { BrowserConnection, BrowserConnectionProbe } from '@nexus/contracts/browser'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { nativeApi, nativeError } from './api'
import { workspace, useWorkspace } from './store'
import { useT } from '../shared/i18n'
import { kernelUpdates, useKernelUpdate } from './kernel-updates'

type ActionKind = 'check' | 'download' | 'cancel' | 'delete'

export function CamoufoxLab({
  savedEnabled,
  enabled,
  saving,
  probe,
  onToggle,
  onBlockChange,
}: {
  connection: BrowserConnection | undefined
  savedEnabled: boolean
  enabled: boolean
  saving: boolean
  probe: BrowserConnectionProbe | null
  onToggle: (value: boolean) => void
  onBlockChange: (blocked: boolean) => void
}) {
  const t = useT()
  const state = useWorkspace()
  const update = useKernelUpdate('camoufox')
  const [loadingKernels, setLoadingKernels] = useState(true)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [kernelError, setKernelError] = useState<string | null>(null)
  const [action, setAction] = useState<ActionKind | null>(null)
  const [deleteVersion, setDeleteVersion] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const lock = useRef(false)

  const kernels = state.camoufoxKernels
  const download = kernels?.download
  const downloading = kernels?.downloading === true
  const updateDownloading = update.phase === 'downloading'
  const cancelling = action === 'cancel' || download?.phase === 'cancelling'
  const unsupportedPlatform = kernels?.platform === 'unsupported'
  const kernelBusy = loadingKernels || action !== null || downloading

  const phaseLabels = {
    idle: t('raccoon.settings.phaseIdle'),
    preparing: t('raccoon.settings.phasePreparing'),
    downloading: t('raccoon.settings.phaseDownloading'),
    extracting: t('raccoon.settings.phaseExtracting'),
    verifying: t('raccoon.settings.phaseVerifying'),
    cancelling: t('raccoon.settings.phaseCancelling'),
    cancelled: t('raccoon.settings.phaseCanceled'),
    ready: t('raccoon.settings.phaseReady'),
    failed: t('raccoon.settings.phaseFailed'),
  }

  const upToDateVersion = update.installedVersion ?? update.latestVersion ?? ''
  const updateStatus = loadingKernels
    ? t('raccoon.lab.readingManifest')
    : unsupportedPlatform
      ? t('raccoon.camoufoxLab.unsupportedPlatform')
      : update.phase === 'checking'
        ? t('raccoon.settings.updateCheckingBg')
        : update.phase === 'update_available'
          ? update.latestVersion
            ? t('raccoon.settings.updateAvailableVersion', {
                version: update.latestVersion,
              })
            : t('raccoon.settings.updateAvailable')
          : update.phase === 'downloading'
            ? update.latestVersion
              ? t('raccoon.settings.downloadingBgVersion', {
                  version: update.latestVersion,
                })
              : t('raccoon.settings.downloadingBg')
            : update.phase === 'up_to_date'
              ? upToDateVersion
                ? t('raccoon.settings.upToDateVersion', { version: upToDateVersion })
                : t('raccoon.settings.upToDate')
              : update.phase === 'cancelled'
                ? t('raccoon.settings.bgDownloadCanceled')
                : update.phase === 'failed'
                  ? t('raccoon.settings.autoUpdateFailed')
                  : kernels
                    ? t('raccoon.lab.platformLabel', { platform: kernels.platform })
                    : t('raccoon.settings.waitingBgCheck')

  useEffect(() => {
    onBlockChange(action !== null || downloading)
    return () => onBlockChange(false)
  }, [action, downloading, onBlockChange])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        await workspace.loadKernels('camoufox')
        if (active) setStatusError(null)
      } catch (cause) {
        if (active) setStatusError(nativeError(cause).message)
      } finally {
        if (active) {
          setLoadingKernels(false)
          if (workspace.state.camoufoxKernels?.downloading || updateDownloading) {
            timer = setTimeout(() => void read(), 1000)
          }
        }
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [downloading, updateDownloading])

  const refreshStatus = async () => {
    const results = await Promise.allSettled([
      workspace.loadKernels('camoufox'),
      workspace.refresh(),
    ])
    const errors = results.flatMap((item) =>
      item.status === 'rejected' ? [nativeError(item.reason).message] : [],
    )
    if (errors.length > 0) throw new Error(errors.join('；'))
  }

  const runAction = async (kind: ActionKind) => {
    if (lock.current || saving || loadingKernels) return
    if (kind === 'delete' && (downloading || !deleteVersion)) return
    if (kind === 'cancel' && !downloading) return
    lock.current = true
    setAction(kind)
    setKernelError(null)
    setDeleteError(null)
    try {
      if (kind === 'check') {
        await kernelUpdates.checkNow('camoufox')
      } else if (kind === 'download') {
        await nativeApi.call('camoufox_kernel_download', { priority: 'foreground' })
      } else if (kind === 'cancel') {
        await nativeApi.call('camoufox_kernel_cancel')
      } else if (kind === 'delete' && deleteVersion) {
        await nativeApi.call('camoufox_kernel_delete', { version: deleteVersion })
        setDeleteVersion(null)
      }
    } catch (cause) {
      const message = nativeError(cause).message
      if (kind === 'delete') setDeleteError(message)
      else setKernelError(message)
    } finally {
      try {
        await refreshStatus()
        setStatusError(null)
      } catch (cause) {
        setStatusError(
          t('raccoon.settings.statusRefreshFailed', {
            detail: nativeError(cause).message,
          }),
        )
      }
      lock.current = false
      setAction(null)
    }
  }

  const closeDelete = () => {
    if (lock.current) return
    setDeleteVersion(null)
    setDeleteError(null)
  }

  const activeError =
    statusError ?? kernelError ?? update.error ?? download?.error ?? null
  const showProgressArea =
    downloading ||
    updateDownloading ||
    download?.phase === 'cancelled' ||
    Boolean(activeError)

  return (
    <>
      <SettingsGroup>
        <SettingRow
          id="native-camoufox-enable"
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>Camoufox</span>
              <Badge size="small" color="gray">
                Firefox
              </Badge>
              <Badge size="small" color="gray">
                {t('raccoon.aliasLab.firefoxNoCdpBadge')}
              </Badge>
              <Badge
                size="small"
                shape="pill"
                color={savedEnabled ? 'success' : 'gray'}
                dot={savedEnabled}
              >
                {savedEnabled ? t('raccoon.lab.enabled') : t('raccoon.lab.disabled')}
              </Badge>
              {enabled !== savedEnabled && (
                <Badge size="small" shape="pill" color="warning">
                  {t('raccoon.lab.pendingSave')}
                </Badge>
              )}
              {savedEnabled && probe && (
                <Badge
                  size="small"
                  shape="pill"
                  color={probe.connected ? 'information' : 'error'}
                >
                  {probe.connected
                    ? t('raccoon.lab.probeReachable')
                    : t('raccoon.lab.probeUnreachable')}
                </Badge>
              )}
            </span>
          }
          help={t('raccoon.camoufoxLab.enableHelp')}
          control={({ labelId, helpId }) => (
            <Switch
              aria-labelledby={labelId}
              aria-describedby={helpId}
              checked={enabled}
              disabled={saving || action !== null || state.loading}
              onChange={(value) => {
                onToggle(value)
                setKernelError(null)
              }}
            />
          )}
          below={
            state.error || (savedEnabled && probe && !probe.connected && probe.message) ? (
              <p role="status" className="m-0 text-help text-error-text">
                {state.error ?? probe?.message}
              </p>
            ) : undefined
          }
        />
      </SettingsGroup>

      <SettingsGroup title={t('raccoon.lab.localEngineTitle')}>
        <SettingRow
          id="native-camoufox-kernel-status"
          title={t('raccoon.lab.autoUpdateTitle')}
          help={updateStatus}
          control={() =>
            downloading || updateDownloading ? (
              <Button
                size="xsmall"
                variant="error"
                mode="stroke"
                disabled={saving || statusError !== null || cancelling}
                isLoading={action === 'cancel'}
                onClick={() => void runAction('cancel')}
              >
                {cancelling
                  ? t('raccoon.settings.phaseCancelling')
                  : t('raccoon.settings.cancelDownload')}
              </Button>
            ) : (
              <div className="flex items-center gap-1.5">
                <Button
                  size="xsmall"
                  variant="neutral"
                  mode="stroke"
                  disabled={saving || kernelBusy || unsupportedPlatform}
                  isLoading={action === 'check' || update.phase === 'checking'}
                  onClick={() => void runAction('check')}
                >
                  {t('raccoon.camoufoxLab.checkLatest')}
                </Button>
                <Button
                  size="xsmall"
                  disabled={saving || kernelBusy || unsupportedPlatform}
                  isLoading={action === 'download'}
                  onClick={() => void runAction('download')}
                >
                  {t('raccoon.camoufoxLab.downloadLatest')}
                </Button>
              </div>
            )
          }
          below={
            showProgressArea ? (
              <div className="flex flex-col gap-1.5" aria-live="polite">
                {downloading || updateDownloading ? (
                  <>
                    <p role="status" className="m-0 text-help text-text-sub-600">
                      {download && downloading
                        ? download.queued
                          ? t('raccoon.settings.foregroundQueueSwitch')
                          : phaseLabels[download.phase]
                        : t('raccoon.lab.preparingBgDownload')}
                      {download?.label && downloading ? ` / ${download.label}` : ''}
                    </p>
                    {download?.phase === 'downloading' && download.percent !== null ? (
                      <ProgressBar
                        aria-label={t('raccoon.settings.engineDownloadProgressLabel')}
                        value={download.percent}
                        showValue
                      />
                    ) : (
                      <progress
                        aria-label={t('raccoon.settings.enginePrepareProgressLabel')}
                        className="h-[6px] w-full accent-primary-base"
                      />
                    )}
                    {download?.phase === 'downloading' && (
                      <p className="m-0 text-help tabular-nums text-text-sub-600">
                        {(download.receivedBytes / 1024 / 1024).toFixed(1)} MiB
                        {download.totalBytes !== null
                          ? ` / ${(download.totalBytes / 1024 / 1024).toFixed(1)} MiB`
                          : ` / ${t('raccoon.lab.unknownTotalSize')}`}
                      </p>
                    )}
                  </>
                ) : download?.phase === 'cancelled' ? (
                  <p role="status" className="m-0 text-help text-text-sub-600">
                    {t('raccoon.settings.downloadCanceledNote')}
                  </p>
                ) : null}
                {activeError && (
                  <p role="alert" className="m-0 text-help text-error-text">
                    {activeError}
                  </p>
                )}
              </div>
            ) : undefined
          }
        />
        {kernels?.installed.map((kernel) => (
          <SettingRow
            key={kernel.version}
            id={`native-camoufox-kernel-${kernel.version}`}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="font-mono text-ui text-text-strong-950">
                  {kernel.version}
                </span>
                <Badge size="small" shape="pill" color="success">
                  {t('raccoon.lab.installed')}
                </Badge>
                <Badge size="small" color="gray">
                  {kernels.platform}
                </Badge>
              </span>
            }
            control={() => (
              <Button
                size="xsmall"
                variant="error"
                mode="ghost"
                aria-label={t('raccoon.settings.deleteEngineAria', {
                  version: kernel.version,
                })}
                disabled={kernelBusy || saving || statusError !== null}
                onClick={() => {
                  setDeleteError(null)
                  setDeleteVersion(kernel.version)
                }}
              >
                {t('commands.delete')}
              </Button>
            )}
          />
        ))}
        {kernels?.installed.length === 0 && (
          <SettingRow
            id="native-camoufox-kernels-empty"
            title={t('raccoon.lab.noEngineInstalledTitle')}
            help={t('raccoon.camoufoxLab.noEngineHelp')}
          />
        )}
      </SettingsGroup>

      <DialogModal
        open={deleteVersion !== null}
        onClose={closeDelete}
        title={t('raccoon.settings.deleteEngineTitle')}
        subtitle={t('raccoon.cloakLab.deleteEngineSubtitle', {
          version: deleteVersion ?? '',
        })}
        confirmLabel={t('raccoon.cloakLab.deleteEngineConfirm')}
        confirmVariant="error"
        cancelLabel={t('confirm.cancel')}
        onCancel={closeDelete}
        isLoading={action === 'delete'}
        isDisabled={action !== null || saving || downloading}
        onConfirm={() => void runAction('delete')}
        footerNote={
          deleteError ? (
            <span role="alert" className="text-error-text">
              {deleteError}
            </span>
          ) : undefined
        }
      />
    </>
  )
}
