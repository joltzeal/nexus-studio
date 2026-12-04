import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Badge,
  Button,
  DialogModal,
  ProgressBar,
  SegmentControl,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import {
  nativeApi,
  nativeError,
  type AliasFontPackItem,
  type AliasFontPackStatus,
} from './api'
import { workspace, useWorkspace } from './store'
import { useT } from '../shared/i18n'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { kernelUpdates, useKernelUpdate } from './kernel-updates'

type Engine = 'chromium' | 'firefox'
type ActionKind = 'check' | 'download' | 'cancel' | 'delete'
type FontOs = AliasFontPackItem['os']

const OS_LABELS: Record<FontOs, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
}

export function AliasModeLab({
  connectionEnabled,
  enabled,
  saving,
  probe,
  onToggle,
  onBlockChange,
}: {
  connectionEnabled: boolean
  enabled: boolean
  saving: boolean
  probe: { connected: boolean; message: string | null } | null
  onToggle: (enabled: boolean) => void
  onBlockChange: (blocked: boolean) => void
}) {
  const t = useT()
  const state = useWorkspace()
  const [engine, setEngine] = useState<Engine>('chromium')
  const chromiumUpdate = useKernelUpdate('aliasmode:chromium')
  const firefoxUpdate = useKernelUpdate('aliasmode:firefox')
  const update = engine === 'firefox' ? firefoxUpdate : chromiumUpdate
  const providerKey = engine === 'firefox' ? 'aliasmode:firefox' : 'aliasmode:chromium'

  const [loadingKernels, setLoadingKernels] = useState(true)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [kernelError, setKernelError] = useState<string | null>(null)
  const [action, setAction] = useState<ActionKind | null>(null)
  const [deleteVersion, setDeleteVersion] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const lock = useRef(false)

  const [fontStatus, setFontStatus] = useState<AliasFontPackStatus | null>(null)
  const [fontError, setFontError] = useState<string | null>(null)
  const [fontBusyOs, setFontBusyOs] = useState<FontOs | null>(null)

  const kernels =
    engine === 'firefox' ? state.aliasFirefoxKernels : state.aliasChromiumKernels
  const anyKernelDownloading =
    state.aliasChromiumKernels?.downloading === true ||
    state.aliasFirefoxKernels?.downloading === true
  const anyFontDownloading =
    fontStatus?.packs.some((pack) => pack.downloading) === true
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

  useEffect(() => {
    onBlockChange(
      action !== null ||
        fontBusyOs !== null ||
        anyKernelDownloading ||
        anyFontDownloading,
    )
    return () => onBlockChange(false)
  }, [
    action,
    fontBusyOs,
    anyKernelDownloading,
    anyFontDownloading,
    onBlockChange,
  ])

  const loadFontStatus = useCallback(async () => {
    const value = (await nativeApi.call(
      'aliasmode_font_pack_status',
    )) as AliasFontPackStatus
    setFontStatus(value)
    setFontError(null)
    return value
  }, [])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        await workspace.loadKernels('aliasmode')
        if (active) setStatusError(null)
      } catch (cause) {
        if (active) setStatusError(nativeError(cause).message)
      } finally {
        if (active) {
          setLoadingKernels(false)
          if (
            workspace.state.aliasChromiumKernels?.downloading ||
            workspace.state.aliasFirefoxKernels?.downloading ||
            chromiumUpdate.phase === 'downloading' ||
            firefoxUpdate.phase === 'downloading'
          ) {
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
  }, [anyKernelDownloading, chromiumUpdate.phase, firefoxUpdate.phase])

  useEffect(() => {
    if (engine !== 'firefox') return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const next = await loadFontStatus()
        if (active && next.packs.some((pack) => pack.downloading)) {
          timer = setTimeout(() => void read(), 1000)
        }
      } catch (cause) {
        if (active) setFontError(nativeError(cause).message)
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [engine, anyFontDownloading, loadFontStatus])

  const refreshStatus = async () => {
    const results = await Promise.allSettled([
      workspace.loadKernels('aliasmode'),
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
        await kernelUpdates.checkNow(providerKey)
      } else if (kind === 'download') {
        await nativeApi.call('aliasmode_kernel_download', {
          engine,
          priority: 'foreground',
        })
      } else if (kind === 'cancel') {
        await nativeApi.call('aliasmode_kernel_cancel', { engine })
      } else if (kind === 'delete' && deleteVersion) {
        await nativeApi.call('aliasmode_kernel_delete', {
          engine,
          version: deleteVersion,
        })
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

  const runFontAction = async (
    os: FontOs,
    kind: 'download' | 'cancel' | 'delete',
  ) => {
    if (fontBusyOs !== null || saving) return
    setFontBusyOs(os)
    setFontError(null)
    try {
      if (kind === 'download') {
        await nativeApi.call('aliasmode_font_pack_download', { os })
      } else if (kind === 'cancel') {
        await nativeApi.call('aliasmode_font_pack_cancel', { os })
      } else {
        await nativeApi.call('aliasmode_font_pack_delete', { os })
      }
      await loadFontStatus()
    } catch (cause) {
      setFontError(nativeError(cause).message)
    } finally {
      setFontBusyOs(null)
    }
  }

  const closeDelete = () => {
    if (lock.current) return
    setDeleteVersion(null)
    setDeleteError(null)
  }

  const upToDateVersion = update.installedVersion ?? update.latestVersion ?? ''
  const updateStatus = loadingKernels
    ? t('raccoon.lab.readingManifest')
    : unsupportedPlatform
      ? t('raccoon.aliasLab.unsupportedPlatform')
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
          id="native-aliasmode-enable"
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>AliasMode</span>
              <Badge size="small" color="gray">
                Chromium
              </Badge>
              <Badge size="small" color="gray">
                Firefox
              </Badge>
              <Badge
                size="small"
                shape="pill"
                color={connectionEnabled ? 'success' : 'gray'}
                dot={connectionEnabled}
              >
                {connectionEnabled ? t('raccoon.lab.enabled') : t('raccoon.lab.disabled')}
              </Badge>
              {enabled !== connectionEnabled && (
                <Badge size="small" shape="pill" color="warning">
                  {t('raccoon.lab.pendingSave')}
                </Badge>
              )}
              {connectionEnabled && probe && (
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
          help={t('raccoon.aliasLab.enableHelp')}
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
            state.error || (connectionEnabled && probe && !probe.connected && probe.message) ? (
              <p role="status" className="m-0 text-help text-error-text">
                {state.error ?? probe?.message}
              </p>
            ) : undefined
          }
        />
      </SettingsGroup>

      <SettingsGroup title={t('raccoon.lab.localEngineTitle')}>
        <SettingRow
          id="native-aliasmode-engine-switch"
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{t('raccoon.aliasLab.engineTabsLabel')}</span>
              {engine === 'firefox' && (
                <Badge size="small" color="gray">
                  {t('raccoon.aliasLab.firefoxNoCdpBadge')}
                </Badge>
              )}
            </span>
          }
          help={
            engine === 'chromium'
              ? t('raccoon.aliasLab.chromiumEngineHelp')
              : t('raccoon.aliasLab.firefoxEngineHelp')
          }
          control={() => (
            <SegmentControl
              semantics="tabs"
              fit
              size="xsmall"
              aria-label={t('raccoon.aliasLab.engineTabsLabel')}
              value={engine}
              onChange={(value) => {
                setEngine(value as Engine)
                setKernelError(null)
              }}
              items={[
                { value: 'chromium', label: 'Chromium' },
                { value: 'firefox', label: 'Firefox' },
              ]}
            />
          )}
        />
        <SettingRow
          id={`native-aliasmode-kernel-status-${engine}`}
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
                        aria-label={t('raccoon.aliasLab.downloadProgressLabel')}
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
            id={`native-aliasmode-kernel-${engine}-${kernel.version}`}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="font-mono text-ui text-text-strong-950">
                  {kernel.version}
                </span>
                <Badge size="small" shape="pill" color="success">
                  {t('raccoon.lab.installed')}
                </Badge>
                <Badge size="small" color="gray">
                  {engine === 'firefox' ? 'Firefox' : 'Chromium'}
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
            id={`native-aliasmode-kernel-empty-${engine}`}
            title={t('raccoon.lab.noEngineInstalledTitle')}
            help={t('raccoon.aliasLab.noEngineInstalledHelp')}
          />
        )}
      </SettingsGroup>

      {engine === 'firefox' && (
        <SettingsGroup title={t('raccoon.aliasLab.fontPacksTitle')}>
          <SettingRow
            id="native-aliasmode-font-packs-summary"
            title={t('raccoon.aliasLab.fontPacksSubtitle')}
            help={t('raccoon.aliasLab.fontPacksHelp')}
            below={
              fontError ? (
                <p role="alert" className="m-0 text-help text-error-text">
                  {fontError}
                </p>
              ) : undefined
            }
          />
          {fontStatus?.packs.map((pack) => {
            const sizeMb = (pack.sizeBytes / 1024 / 1024).toFixed(0)
            const busyThis = fontBusyOs === pack.os
            const cancellingThis = pack.download.phase === 'cancelling'
            return (
              <SettingRow
                key={pack.os}
                id={`native-aliasmode-font-pack-${pack.os}`}
                title={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>{OS_LABELS[pack.os]}</span>
                    {pack.nativeHost ? (
                      <Badge size="small" shape="pill" color="gray">
                        {t('raccoon.aliasLab.fontPackNativeHost')}
                      </Badge>
                    ) : pack.installed ? (
                      <Badge size="small" shape="pill" color="success">
                        {t('raccoon.lab.installed')}
                      </Badge>
                    ) : null}
                  </span>
                }
                help={t('raccoon.aliasLab.fontPackMeta', {
                  files: pack.fileCount,
                  size: sizeMb,
                })}
                control={() =>
                  pack.nativeHost ? null : pack.downloading ? (
                    <Button
                      size="xsmall"
                      variant="error"
                      mode="stroke"
                      disabled={saving || busyThis || cancellingThis}
                      isLoading={busyThis}
                      onClick={() => void runFontAction(pack.os, 'cancel')}
                    >
                      {cancellingThis
                        ? t('raccoon.settings.phaseCancelling')
                        : t('raccoon.settings.cancelDownload')}
                    </Button>
                  ) : pack.installed ? (
                    <Button
                      size="xsmall"
                      variant="error"
                      mode="ghost"
                      disabled={saving || fontBusyOs !== null}
                      isLoading={busyThis}
                      onClick={() => void runFontAction(pack.os, 'delete')}
                    >
                      {t('commands.delete')}
                    </Button>
                  ) : (
                    <Button
                      size="xsmall"
                      variant="neutral"
                      mode="stroke"
                      disabled={saving || fontBusyOs !== null}
                      isLoading={busyThis}
                      onClick={() => void runFontAction(pack.os, 'download')}
                    >
                      {t('raccoon.aliasLab.fontPackDownload')}
                    </Button>
                  )
                }
                below={
                  pack.downloading || pack.download.error ? (
                    <div className="flex flex-col gap-1.5" aria-live="polite">
                      {pack.downloading && (
                        <>
                          <p role="status" className="m-0 text-help text-text-sub-600">
                            {phaseLabels[pack.download.phase]}
                          </p>
                          {pack.download.phase === 'downloading' &&
                          pack.download.percent !== null ? (
                            <ProgressBar
                              aria-label={t('raccoon.aliasLab.fontPackProgressLabel', {
                                os: OS_LABELS[pack.os],
                              })}
                              value={pack.download.percent}
                              showValue
                            />
                          ) : (
                            <progress
                              aria-label={t('raccoon.aliasLab.fontPackProgressLabel', {
                                os: OS_LABELS[pack.os],
                              })}
                              className="h-[6px] w-full accent-primary-base"
                            />
                          )}
                          {pack.download.phase === 'downloading' && (
                            <p className="m-0 text-help tabular-nums text-text-sub-600">
                              {(pack.download.receivedBytes / 1024 / 1024).toFixed(1)} MiB
                              {pack.download.totalBytes !== null
                                ? ` / ${(pack.download.totalBytes / 1024 / 1024).toFixed(1)} MiB`
                                : ''}
                            </p>
                          )}
                        </>
                      )}
                      {pack.download.error && (
                        <p role="alert" className="m-0 text-help text-error-text">
                          {pack.download.error}
                        </p>
                      )}
                    </div>
                  ) : undefined
                }
              />
            )
          })}
        </SettingsGroup>
      )}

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
