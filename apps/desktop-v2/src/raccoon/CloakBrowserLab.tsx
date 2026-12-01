import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Button,
  DialogModal,
  Input,
  ProgressBar,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import type { BrowserConnection, BrowserConnectionProbe } from '@nexus/contracts/browser'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { SelectField } from '../shared/ui/SelectField'
import { nativeError, type CloakKernelPhase, type CloakKernelStatus } from './api'
import {
  cloakKernelApi,
  cloakLicenseApi,
  type CloakFontDiagnostics,
  type CloakLicenseStatus,
  type CloakReleaseChannel,
} from './cloakbrowser-api'
import { showCloakSessionDiagnostics } from './cloakbrowser-diagnostics'
import { openExternalUrl } from './external-url'
import { workspace } from './store'
import { useT, type T } from '../shared/i18n'
import { confirmModal } from '../shared/lib/confirm'
import { toast } from '../shared/model/toast'
import { kernelUpdates, useKernelUpdate } from './kernel-updates'

function phaseLabel(phase: CloakKernelPhase, t: T): string {
  switch (phase) {
    case 'idle':
      return t('raccoon.cloakLab.phaseIdle')
    case 'preparing':
      return t('raccoon.settings.phasePreparing')
    case 'downloading':
      return t('raccoon.settings.phaseDownloading')
    case 'verifying':
      return t('raccoon.settings.phaseVerifying')
    case 'extracting':
      return t('raccoon.settings.phaseExtracting')
    case 'retrying':
      return t('raccoon.cloakLab.phaseRetrying')
    case 'ready':
      return t('raccoon.cloakLab.phaseReady')
    case 'failed':
      return t('raccoon.settings.phaseFailed')
  }
}
const active = (phase: CloakKernelPhase | undefined) =>
  phase === 'preparing' ||
  phase === 'downloading' ||
  phase === 'verifying' ||
  phase === 'extracting' ||
  phase === 'retrying'

export function CloakBrowserLab({
  connection,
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
  const api = useRef(cloakKernelApi())
  const license = useRef(cloakLicenseApi())
  const update = useKernelUpdate('cloakbrowser')
  const [status, setStatus] = useState<CloakKernelStatus | null>(null)
  const [licenseStatus, setLicenseStatus] = useState<CloakLicenseStatus | null>(null)
  const [fonts, setFonts] = useState<CloakFontDiagnostics | null>(null)
  const [channel, setChannel] = useState<CloakReleaseChannel>('stable')
  const [key, setKey] = useState('')
  const [loading, setLoading] = useState(false)
  const [action, setAction] = useState<
    'delete' | 'license' | 'remove' | 'channel' | 'claim' | null
  >(null)
  const [error, setError] = useState<string | null>(null)
  const [licenseError, setLicenseError] = useState<string | null>(null)
  const [claimMessage, setClaimMessage] = useState<string | null>(null)
  const [deleteVersion, setDeleteVersion] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const lock = useRef(false)
  const keyDirty = useRef(false)
  const download = status?.download
  const downloading = active(download?.phase)
  const activation = licenseStatus?.configured ?? status?.activationConfigured ?? false
  const busy = loading || lock.current || downloading
  const jobError = download?.phase === 'failed' ? (download.error?.message ?? null) : null
  const currentError = error ?? jobError
  const upToDateVersion = update.installedVersion ?? update.latestVersion ?? ''
  const updateStatus =
    update.phase === 'checking'
      ? t('raccoon.cloakLab.checkingOfficialLatest')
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
            : update.phase === 'activation_required'
              ? t('raccoon.cloakLab.activationRequiredUpdate')
              : update.phase === 'cancelled'
                ? t('raccoon.settings.bgDownloadCanceled')
                : update.phase === 'failed'
                  ? t('raccoon.cloakLab.autoUpdateIncomplete')
                  : t('raccoon.settings.waitingBgCheck')

  useEffect(() => {
    onBlockChange(action === 'delete')
    return () => onBlockChange(false)
  }, [action, onBlockChange])

  useEffect(() => {
    keyDirty.current = false
  }, [enabled, connection?.id])

  useEffect(() => {
    if (!enabled) {
      setStatus(null)
      setLicenseStatus(null)
      setFonts(null)
      return
    }
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    setLoading(true)
    const read = async () => {
      try {
        const [kernels, saved, fontInfo] = await Promise.all([
          api.current.status(),
          license.current.get(),
          api.current.fontDiagnostics().catch(() => null),
        ])
        if (!live) return
        setStatus(kernels)
        setLicenseStatus(saved)
        if (fontInfo) setFonts(fontInfo)
        if (!keyDirty.current) setKey(saved.key ?? '')
        setError(null)
        if (active(kernels.download.phase)) timer = setTimeout(read, 900)
      } catch (cause) {
        if (live) setError(nativeError(cause).message)
      } finally {
        if (live) setLoading(false)
      }
    }
    void read()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [enabled, connection?.id, update.phase])

  const run = async (kind: NonNullable<typeof action>, body: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setAction(kind)
    if (kind !== 'license' && kind !== 'remove' && kind !== 'claim') setError(null)
    try {
      await body()
    } catch (cause) {
      if (kind !== 'claim') setError(nativeError(cause).message)
    } finally {
      try {
        setStatus(await api.current.status())
      } catch (cause) {
        setError(nativeError(cause).message)
      }
      lock.current = false
      setAction(null)
    }
  }

  const saveLicense = async (event: FormEvent) => {
    event.preventDefault()
    const value = key.trim()
    if (!value) {
      setLicenseError(t('raccoon.cloakLab.enterKeyError'))
      return
    }
    setLicenseError(null)
    setClaimMessage(null)
    await run('license', async () => {
      try {
        const next = await license.current.save(value)
        keyDirty.current = false
        setLicenseStatus(next)
        setKey(next.key ?? value)
        void workspace.refresh().catch(() => {})
      } catch (cause) {
        setLicenseError(nativeError(cause).message)
        throw cause
      }
    })
    void kernelUpdates.checkNow('cloakbrowser').catch(() => {})
  }

  const startFreeClaim = async () => {
    setLicenseError(null)
    setClaimMessage(null)
    await run('claim', async () => {
      try {
        const { url } = await license.current.claimStart()
        await openExternalUrl(url)
      } catch (cause) {
        setLicenseError(nativeError(cause).message)
        throw cause
      }
    })
  }

  const checkFreeClaim = async () => {
    setLicenseError(null)
    setClaimMessage(null)
    await run('claim', async () => {
      try {
        const result = await license.current.claimPoll()
        if (result.status === 'activated' && result.license) {
          keyDirty.current = false
          setLicenseStatus(result.license)
          setKey(result.license.key ?? '')
          setClaimMessage(t('raccoon.cloakLab.claimActivated'))
          toast.ok(t('raccoon.cloakLab.claimActivated'))
          void workspace.refresh().catch(() => {})
          void kernelUpdates.checkNow('cloakbrowser').catch(() => {})
        } else if (result.status === 'already_held') {
          setClaimMessage(t('raccoon.cloakLab.claimAlreadyHeld'))
        } else {
          setClaimMessage(t('raccoon.cloakLab.claimPending'))
        }
      } catch (cause) {
        setLicenseError(nativeError(cause).message)
        throw cause
      }
    })
  }

  const downloadChannelRelease = async () => {
    await run('channel', async () => {
      await api.current.download(null, channel)
      void workspace.loadKernels('cloakbrowser').catch(() => {})
      void workspace.refresh().catch(() => {})
    })
  }

  const removeLicense = async () => {
    if (
      !(await confirmModal({
        title: t('raccoon.cloakLab.removeLicenseTitle'),
        message: t('raccoon.cloakLab.removeLicenseBody'),
        confirmLabel: t('kit.remove'),
        danger: true,
      }))
    )
      return
    await run('remove', async () => {
      try {
        await license.current.remove()
        keyDirty.current = false
        setLicenseStatus({ configured: false, key: null, plan: null, expires: null })
        setKey('')
        void workspace.refresh().catch(() => {})
      } catch (cause) {
        setLicenseError(nativeError(cause).message)
        throw cause
      }
    })
    void kernelUpdates.checkNow('cloakbrowser').catch(() => {})
  }

  const removeKernel = () => {
    if (!deleteVersion) return
    setDeleteError(null)
    void run('delete', async () => {
      try {
        await api.current.remove(deleteVersion)
        setDeleteVersion(null)
      } catch (cause) {
        setDeleteError(nativeError(cause).message)
        throw cause
      }
    })
  }

  const phase = jobError
    ? t('raccoon.settings.phaseFailed')
    : downloading
      ? phaseLabel(download?.phase ?? 'preparing', t)
      : null

  const channelOptions = [
    { value: 'stable' as const, label: t('raccoon.cloakLab.channelStable') },
    { value: 'preview' as const, label: t('raccoon.cloakLab.channelPreview') },
  ]

  const missingFonts = fonts
    ? fonts.hostOs === 'macos'
      ? fonts.windowsMissing
      : fonts.hostOs === 'windows'
        ? fonts.macosMissing
        : [...fonts.windowsMissing, ...fonts.macosMissing]
    : []

  return (
    <>
      <SettingsGroup title="CloakBrowser">
        <SettingRow
          id="native-cloakbrowser-enable"
          title={t('raccoon.cloakLab.enableTitle')}
          help={t('raccoon.cloakLab.enableHelp')}
          control={({ labelId, helpId }) => (
            <Switch
              aria-labelledby={labelId}
              aria-describedby={helpId}
              checked={enabled}
              disabled={saving}
              onChange={(value) => {
                onToggle(value)
                setError(null)
              }}
            />
          )}
        />
        <SettingRow
          id="native-cloakbrowser-status"
          title={t('raccoon.lab.savedConnectionStatus')}
          help={
            !connection
              ? t('raccoon.cloakLab.connectionNotCreated')
              : savedEnabled
                ? t('raccoon.lab.enabled')
                : t('raccoon.lab.disabled')
          }
          below={
            enabled && probe ? (
              <p
                role="status"
                className={
                  probe.connected
                    ? 'm-0 text-help text-text-sub-600'
                    : 'm-0 text-help text-error-text'
                }
              >
                {probe.connected
                  ? t('raccoon.cloakLab.runtimeAndKeyReady')
                  : probe.message || t('raccoon.cloakLab.connectionUnavailable')}
              </p>
            ) : undefined
          }
        />
      </SettingsGroup>

      {enabled && (
        <>
          <SettingsGroup title={t('raccoon.cloakLab.licenseGroupTitle')}>
            <SettingRow
              id="native-cloakbrowser-license"
              title={
                licenseStatus?.configured
                  ? t('raccoon.cloakLab.keySavedTitle')
                  : t('raccoon.cloakLab.keyMissingTitle')
              }
              help={
                licenseStatus?.configured
                  ? `${
                      licenseStatus.plan
                        ? t('raccoon.cloakLab.planLabel', { plan: licenseStatus.plan })
                        : t('raccoon.cloakLab.savedShort')
                    }${
                      licenseStatus.expires
                        ? ` / ${t('raccoon.cloakLab.expiresLabel', { expires: licenseStatus.expires })}`
                        : ''
                    }`
                  : t('raccoon.cloakLab.keyPlaintextHelp')
              }
              below={
                <form
                  onSubmit={(event) => void saveLicense(event)}
                  className="flex max-w-xl gap-2"
                >
                  <Input
                    aria-label={t('raccoon.cloakLab.licenseKeyLabel')}
                    inputSize="xsmall"
                    wrapperClassName="min-w-0 flex-1"
                    technical
                    value={key}
                    autoComplete="off"
                    disabled={busy || saving}
                    onChange={(event) => {
                      keyDirty.current = true
                      setKey(event.target.value)
                      setLicenseError(null)
                    }}
                  />
                  <Button
                    type="submit"
                    size="xsmall"
                    isLoading={action === 'license'}
                    disabled={busy || saving || !key.trim()}
                  >
                    {t('raccoon.cloakLab.verifyAndSave')}
                  </Button>
                  {licenseStatus?.configured && (
                    <Button
                      type="button"
                      size="xsmall"
                      mode="stroke"
                      variant="neutral"
                      isLoading={action === 'remove'}
                      disabled={busy || saving}
                      onClick={() => void removeLicense()}
                    >
                      {t('kit.remove')}
                    </Button>
                  )}
                </form>
              }
            />
            {!licenseStatus?.configured && (
              <SettingRow
                id="native-cloakbrowser-free-claim"
                title={t('raccoon.cloakLab.claimRowTitle')}
                help={t('raccoon.cloakLab.claimHelp')}
                control={() => (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="xsmall"
                      variant="neutral"
                      mode="stroke"
                      isLoading={action === 'claim'}
                      disabled={busy || saving}
                      onClick={() => void startFreeClaim()}
                    >
                      {t('raccoon.cloakLab.claimOpenButton')}
                    </Button>
                    <Button
                      type="button"
                      size="xsmall"
                      variant="neutral"
                      mode="stroke"
                      isLoading={action === 'claim'}
                      disabled={busy || saving}
                      onClick={() => void checkFreeClaim()}
                    >
                      {t('raccoon.cloakLab.claimCheckButton')}
                    </Button>
                  </div>
                )}
                below={
                  claimMessage ? (
                    <p role="status" className="m-0 text-help text-text-sub-600">
                      {claimMessage}
                    </p>
                  ) : undefined
                }
              />
            )}
            {licenseError && (
              <p role="alert" className="m-0 px-padding text-help text-error-text">
                {licenseError}
              </p>
            )}
            <SettingRow
              id="native-cloakbrowser-seats"
              title={t('raccoon.cloakLab.seatsRowTitle')}
              control={() => (
                <Button
                  size="xsmall"
                  variant="neutral"
                  mode="stroke"
                  disabled={!activation}
                  onClick={() => void showCloakSessionDiagnostics()}
                >
                  {t('raccoon.cloakDiag.checkSeats')}
                </Button>
              )}
            />
          </SettingsGroup>

          <SettingsGroup
            title={t('raccoon.lab.localEngineTitle')}
            help={t('raccoon.cloakLab.localEngineHelp')}
          >
            <SettingRow
              id="native-cloakbrowser-channel"
              title={t('raccoon.cloakLab.channelTitle')}
              help={t('raccoon.cloakLab.channelHelp')}
              control={() => (
                <div className="flex items-center gap-2">
                  <div className="w-[160px]">
                    <SelectField
                      aria-label={t('raccoon.cloakLab.channelTitle')}
                      value={channel}
                      options={channelOptions}
                      disabled={busy || saving}
                      onChange={(next) => setChannel(next)}
                    />
                  </div>
                  <Button
                    type="button"
                    size="xsmall"
                    variant="neutral"
                    mode="stroke"
                    isLoading={action === 'channel'}
                    disabled={!activation || busy || saving}
                    onClick={() => void downloadChannelRelease()}
                  >
                    {t('raccoon.cloakLab.channelFetch')}
                  </Button>
                </div>
              )}
            />
            <SettingRow
              id="native-cloakbrowser-update"
              title={t('raccoon.lab.autoUpdateTitle')}
              help={loading ? t('raccoon.lab.readingManifest') : updateStatus}
              below={
                <div className="flex flex-col gap-2" aria-live="polite">
                  {(downloading || update.phase === 'downloading') && (
                    <>
                      <p role="status" className="m-0 text-help text-text-sub-600">
                        {downloading
                          ? (phase ?? t('raccoon.cloakLab.preparingEngine'))
                          : t('raccoon.lab.preparingBgDownload')}
                      </p>
                      {download?.phase === 'downloading' && download.percent !== null ? (
                        <ProgressBar
                          aria-label={t('raccoon.cloakLab.downloadProgressLabel')}
                          value={download.percent}
                          showValue
                        />
                      ) : (
                        <progress
                          aria-label={t('raccoon.cloakLab.prepareProgressLabel')}
                          className="h-[6px] w-full accent-primary-base"
                        />
                      )}
                      {download?.phase === 'downloading' && (
                        <p className="m-0 text-help tabular-nums text-text-sub-600">
                          {download.downloadedMb === null
                            ? t('raccoon.cloakLab.receivedBytesFallback')
                            : `${download.downloadedMb.toFixed(1)} MB`}
                          {download.totalMb !== null
                            ? ` / ${download.totalMb.toFixed(1)} MB`
                            : ` / ${t('raccoon.lab.unknownTotalSize')}`}
                          {download.attempt !== null
                            ? ` / ${t('raccoon.cloakLab.attemptNumber', { n: download.attempt })}`
                            : ''}
                        </p>
                      )}
                    </>
                  )}
                  {update.error && (
                    <p role="alert" className="m-0 text-help text-error-text">
                      {update.error}
                    </p>
                  )}
                  {!update.error && currentError && (
                    <p role="alert" className="m-0 text-help text-error-text">
                      {currentError}
                    </p>
                  )}
                  {status && (
                    <p className="m-0 text-help text-text-sub-600">
                      {status.installed.length === 1
                        ? t('raccoon.cloakLab.platformAndCountOne', {
                            platform: status.platform,
                          })
                        : t('raccoon.cloakLab.platformAndCountMany', {
                            platform: status.platform,
                            n: status.installed.length,
                          })}
                    </p>
                  )}
                </div>
              }
            />
            {status?.installed.map((kernel) => (
              <SettingRow
                key={kernel.version}
                id={`native-cloak-kernel-${kernel.version}`}
                title={kernel.version}
                help={t('raccoon.lab.installed')}
                control={() => (
                  <Button
                    size="xsmall"
                    variant="error"
                    mode="ghost"
                    disabled={busy || saving}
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
            {status && status.installed.length === 0 && (
              <SettingRow
                id="native-cloak-kernels-empty"
                title={t('raccoon.lab.noEngineInstalledTitle')}
                help={t('raccoon.cloakLab.noEngineHelp')}
              />
            )}
            {fonts && (
              <SettingRow
                id="native-cloak-font-diagnostics"
                title={t('raccoon.cloakLab.fontsGroupTitle')}
                help={t('raccoon.cloakLab.fontsSummary', {
                  winInstalled: fonts.windowsInstalled,
                  winTotal: fonts.windowsTotal,
                  macInstalled: fonts.macosInstalled,
                  macTotal: fonts.macosTotal,
                })}
                below={
                  missingFonts.length > 0 ? (
                    <p className="m-0 text-help text-warning-text">
                      {t('raccoon.cloakLab.fontsMissingList', {
                        fonts: missingFonts.slice(0, 8).join(', '),
                      })}
                    </p>
                  ) : undefined
                }
              />
            )}
          </SettingsGroup>
        </>
      )}

      <DialogModal
        open={deleteVersion !== null}
        onClose={() => {
          if (!lock.current) {
            setDeleteVersion(null)
            setDeleteError(null)
          }
        }}
        title={t('raccoon.cloakLab.deleteEngineTitle')}
        subtitle={t('raccoon.cloakLab.deleteEngineSubtitle', {
          version: deleteVersion ?? '',
        })}
        confirmLabel={t('raccoon.cloakLab.deleteEngineConfirm')}
        confirmVariant="error"
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setDeleteVersion(null)}
        isLoading={action === 'delete'}
        isDisabled={busy || saving}
        onConfirm={removeKernel}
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
