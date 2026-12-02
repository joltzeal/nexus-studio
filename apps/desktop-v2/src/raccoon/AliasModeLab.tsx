import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  Button,
  ProgressBar,
  SegmentControl,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import { nativeApi, nativeError } from './api'
import { useWorkspace } from './store'
import { useT } from '../shared/i18n'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'

type Engine = 'chromium' | 'firefox'
type KernelStatus = {
  platform: string
  installed: { version: string; binaryPath: string }[]
  download: { phase: string; percent: number | null; error: string | null }
}
type KernelRelease = { version: string; platform: string; checkedAt: string }

function parseStatus(value: unknown): KernelStatus {
  if (!value || typeof value !== 'object')
    throw new Error('AliasMode 内核状态返回格式无效')
  const row = value as Record<string, unknown>
  const download = row.download
  if (
    typeof row.platform !== 'string' ||
    !Array.isArray(row.installed) ||
    !download ||
    typeof download !== 'object'
  )
    throw new Error('AliasMode 内核状态返回格式无效')
  const job = download as Record<string, unknown>
  if (
    typeof job.phase !== 'string' ||
    (job.percent !== null &&
      (typeof job.percent !== 'number' || job.percent < 0 || job.percent > 100)) ||
    (job.error !== null && typeof job.error !== 'string')
  )
    throw new Error('AliasMode 下载状态返回格式无效')
  const installed = row.installed.map((entry) => {
    if (!entry || typeof entry !== 'object')
      throw new Error('AliasMode 内核清单返回格式无效')
    const item = entry as Record<string, unknown>
    if (typeof item.version !== 'string' || typeof item.binaryPath !== 'string') {
      throw new Error('AliasMode 内核清单返回格式无效')
    }
    return { version: item.version, binaryPath: item.binaryPath }
  })
  return {
    platform: row.platform,
    installed,
    download: {
      phase: job.phase,
      percent: job.percent as number | null,
      error: job.error as string | null,
    },
  }
}

function parseRelease(value: unknown): KernelRelease {
  if (!value || typeof value !== 'object')
    throw new Error('AliasMode 版本信息返回格式无效')
  const row = value as Record<string, unknown>
  if (
    typeof row.version !== 'string' ||
    typeof row.platform !== 'string' ||
    typeof row.checkedAt !== 'string'
  ) {
    throw new Error('AliasMode 版本信息返回格式无效')
  }
  return { version: row.version, platform: row.platform, checkedAt: row.checkedAt }
}

export function AliasModeLab({
  connectionEnabled,
  enabled,
  saving,
  probe,
  onToggle,
}: {
  connectionEnabled: boolean
  enabled: boolean
  saving: boolean
  probe: { connected: boolean; message: string | null } | null
  onToggle: (enabled: boolean) => void
}) {
  const t = useT()
  const workspace = useWorkspace()
  const [engine, setEngine] = useState<Engine>('chromium')
  const [status, setStatus] = useState<KernelStatus | null>(null)
  const [release, setRelease] = useState<KernelRelease | null>(null)
  const [busy, setBusy] = useState<'status' | 'check' | 'download' | string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const readStatus = useCallback(async () => {
    const value = parseStatus(await nativeApi.call('aliasmode_kernel_status', { engine }))
    setStatus(value)
    setError(null)
    return value
  }, [engine])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const value = parseStatus(
          await nativeApi.call('aliasmode_kernel_status', { engine }),
        )
        if (!active) return
        setStatus(value)
        setError(null)
        if (
          ['preparing', 'downloading', 'extracting', 'verifying'].includes(
            value.download.phase,
          )
        ) {
          timer = setTimeout(() => void read(), 1000)
        }
      } catch (cause) {
        if (active) setError(nativeError(cause).message)
      }
    }
    setStatus(null)
    void read()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
  }, [engine, busy])

  const run = async (
    kind: 'check' | 'download' | string,
    action: () => Promise<void>,
  ) => {
    if (busy) return
    setBusy(kind)
    setError(null)
    try {
      await action()
      await readStatus()
    } catch (cause) {
      setError(nativeError(cause).message)
    } finally {
      setBusy(null)
    }
  }

  const downloading =
    !!status &&
    ['preparing', 'downloading', 'extracting', 'verifying'].includes(
      status.download.phase,
    )
  const errorText = error ?? status?.download.error ?? null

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
              disabled={saving || workspace.loading}
              onChange={onToggle}
            />
          )}
          below={
            connectionEnabled && probe && !probe.connected && probe.message ? (
              <p role="status" className="m-0 text-help text-error-text">
                {probe.message}
              </p>
            ) : undefined
          }
        />
      </SettingsGroup>

      <SettingsGroup title={t('raccoon.lab.localEngineTitle')}>
        <SettingRow
          id={`native-aliasmode-latest-${engine}`}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{t('raccoon.aliasLab.engineTabsLabel')}</span>
              {engine === 'firefox' && (
                <Badge size="small" color="gray">
                  {t('raccoon.aliasLab.firefoxNoCdpBadge')}
                </Badge>
              )}
              {release && (
                <Badge size="small" shape="pill" color="primary">
                  {release.version}
                </Badge>
              )}
            </span>
          }
          help={
            release
              ? t('raccoon.aliasLab.checkedAtPlatform', {
                  when: new Date(release.checkedAt).toLocaleTimeString(),
                  platform: release.platform,
                })
              : status
                ? t('raccoon.lab.platformLabel', { platform: status.platform })
                : t('raccoon.lab.readingManifest')
          }
          control={() => (
            <div className="flex flex-wrap items-center gap-1.5">
              <SegmentControl
                semantics="tabs"
                fit
                size="xsmall"
                aria-label={t('raccoon.aliasLab.engineTabsLabel')}
                value={engine}
                onChange={(value) => {
                  setEngine(value as Engine)
                  setRelease(null)
                  setError(null)
                }}
                items={[
                  { value: 'chromium', label: 'Chromium' },
                  { value: 'firefox', label: 'Firefox' },
                ]}
              />
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={busy !== null}
                isLoading={busy === 'check'}
                onClick={() =>
                  void run('check', async () => {
                    setRelease(
                      parseRelease(
                        await nativeApi.call('aliasmode_kernel_check_latest', { engine }),
                      ),
                    )
                  })
                }
              >
                {release ? t('raccoon.shell.recheck') : t('extensions.checkUpdates')}
              </Button>
              {release && (
                <Button
                  size="xsmall"
                  disabled={busy !== null}
                  isLoading={busy === 'download'}
                  onClick={() =>
                    void run('download', async () => {
                      await nativeApi.call('aliasmode_kernel_download', {
                        engine,
                        version: release.version,
                      })
                    })
                  }
                >
                  {t('raccoon.aliasLab.downloadVersion')}
                </Button>
              )}
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                disabled={busy !== null}
                isLoading={busy === 'status'}
                onClick={() =>
                  void run('status', async () => {
                    await readStatus()
                  })
                }
              >
                {t('raccoon.aliasLab.refreshStatus')}
              </Button>
            </div>
          )}
          below={
            downloading || errorText ? (
              <div className="flex flex-col gap-1.5" aria-live="polite">
                {downloading &&
                  (status?.download.percent === null ? (
                    <progress
                      aria-label={t('raccoon.aliasLab.downloadProgressLabel')}
                      className="h-[6px] w-full accent-primary-base"
                    />
                  ) : (
                    <ProgressBar
                      aria-label={t('raccoon.aliasLab.downloadProgressLabel')}
                      value={status!.download.percent!}
                      showValue
                    />
                  ))}
                {errorText && (
                  <p role="alert" className="m-0 text-help text-error-text">
                    {errorText}
                  </p>
                )}
              </div>
            ) : undefined
          }
        />
        {status?.installed.map((kernel) => (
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
                  {status.platform}
                </Badge>
              </span>
            }
            control={() => (
              <Button
                size="xsmall"
                variant="error"
                mode="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void run(kernel.version, async () => {
                    await nativeApi.call('aliasmode_kernel_delete', {
                      engine,
                      version: kernel.version,
                    })
                  })
                }
              >
                {t('commands.delete')}
              </Button>
            )}
          />
        ))}
        {status && status.installed.length === 0 && !downloading && (
          <SettingRow
            id={`native-aliasmode-kernel-empty-${engine}`}
            title={t('raccoon.lab.noEngineInstalledTitle')}
            help={t('raccoon.aliasLab.noEngineInstalledHelp')}
          />
        )}
      </SettingsGroup>
    </>
  )
}
