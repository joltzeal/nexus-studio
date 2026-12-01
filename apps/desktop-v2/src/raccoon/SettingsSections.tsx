import { useEffect, useState } from 'react'
import { exit } from '@tauri-apps/plugin-process'
import { Button, Input, ProgressBar, Switch, Textarea } from '@proxyshard/shardx-ui-kit'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { SelectField } from '../shared/ui/SelectField'
import { ColorRadios } from '../shared/ui/ColorRadios'
import { DetailsCard, DetailRow } from '../shared/ui/DetailsCard'
import { LANG_OPTIONS, useLang, useT } from '../shared/i18n'
import { TIMEZONES, LOCALES } from '../shared/constants'
import { confirmModal } from '../shared/lib/confirm'
import { useKeyPrefs } from '../shared/model/keyPrefs'
import { confirmLeave } from '../shared/model/unsaved'
import { toast } from '../shared/model/toast'
import { HOST_OS } from '../shared/lib/utils'
import {
  formatDownloadRate,
  isAppUpdateSupported,
  useAppUpdate,
} from './update'
import {
  useViews,
  viewNameTaken,
  builtinNames,
  type ProfileView,
} from '../entities/profile/lib/views'
import { useProfileUi } from '../entities/profile/lib/useProfileUi'
import { useTags, type Tag } from '../entities/tag'
import { DataRootCard } from '../features/manage-profiles/ui/DataRootCard'
import { nativeError } from './api'
import { useWorkspace } from './store'
import { nativeTagApi } from './tag-api'
import { nativePreferenceKey } from './runtime'
import {
  allowlistProblem,
  launchArgsProblem,
  riskyLaunchArgs,
  type LaunchArgRisk,
} from './launch-args'
import {
  isValidGeoCustomUrl,
  isValidStunServer,
  workbenchSettingsApi,
  type WorkbenchSettings,
  type WorkbenchInfo,
} from './settings-api'

export function NativeGeneral({
  value,
  change,
}: {
  value: WorkbenchSettings
  change: (value: WorkbenchSettings) => void
}) {
  const t = useT()
  const singleKeys = useKeyPrefs((state) => state.singleKeys)
  async function quitApplication() {
    try {
      if (await confirmLeave()) await exit(0)
    } catch (detail) {
      toast.fail({ title: t('raccoon.settings.quitFailed'), detail })
    }
  }
  return (
    <SettingsGroup>
      <SettingRow
        id="native-language"
        title={t('settings.interfaceLanguageLabel')}
        help={t('settings.languageHelp')}
        control={({ labelId }) => (
          <div className="w-[200px]">
            <SelectField
              aria-labelledby={labelId}
              value={value.language}
              options={LANG_OPTIONS}
              onChange={(language) => {
                useLang.getState().previewLang(language)
                change({ ...value, language })
              }}
            />
          </div>
        )}
      />
      <SettingRow
        id="native-single-keys"
        title={t('settings.singleKeysLabel')}
        help={t('settings.singleKeysHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={singleKeys}
            onChange={(on) => useKeyPrefs.getState().setSingleKeys(on)}
          />
        )}
      />
      <SettingRow
        id="native-start-minimized"
        title={t('raccoon.settings.startMinimizedTitle')}
        help={t('raccoon.settings.startMinimizedHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={value.startMinimized}
            onChange={(startMinimized) => change({ ...value, startMinimized })}
          />
        )}
      />
      {HOST_OS === 'Linux' ? (
        <SettingRow
          id="native-close-behavior"
          title={t('raccoon.settings.closeWindowTitle')}
          help={t('raccoon.settings.closeWindowHelp')}
          control={({ labelId }) => (
            <div className="w-[200px]">
              <SelectField
                aria-labelledby={labelId}
                value={value.closeBehavior}
                options={[
                  { value: 'exit', label: t('raccoon.settings.quitApp') },
                  { value: 'minimize', label: t('windowControls.minimize') },
                ]}
                onChange={(closeBehavior) => change({ ...value, closeBehavior })}
              />
            </div>
          )}
        />
      ) : (
        <SettingRow
          id="native-exit-application"
          title={t('raccoon.settings.quitAppRowTitle')}
          help={
            HOST_OS === 'macOS'
              ? t('raccoon.settings.quitAppHelpMac')
              : t('raccoon.settings.quitAppHelpTray')
          }
          control={({ helpId }) => (
            <Button
              size="xsmall"
              variant="neutral"
              mode="stroke"
              aria-describedby={helpId}
              onClick={() => void quitApplication()}
            >
              {t('raccoon.settings.quitApp')}
            </Button>
          )}
        />
      )}
    </SettingsGroup>
  )
}

export function NativeProfileDefaults({
  value,
  change,
}: {
  value: WorkbenchSettings
  change: (value: WorkbenchSettings) => void
}) {
  const t = useT()
  const defaults = value.profileDefaults
  const patch = (fields: Partial<WorkbenchSettings['profileDefaults']>) =>
    change({ ...value, profileDefaults: { ...defaults, ...fields } })
  return (
    <SettingsGroup help={t('raccoon.settings.profileDefaultsGroupHelp')}>
      <SettingRow
        id="native-default-timezone"
        title={t('raccoon.settings.defaultTimezone')}
        control={({ labelId }) => (
          <div className="w-[240px]">
            <SelectField
              aria-labelledby={labelId}
              isSearchable
              value={defaults.timezone}
              options={TIMEZONES.map((value) => ({
                value,
                label: value === 'auto' ? t('raccoon.settings.followProxyRegion') : value,
              }))}
              onChange={(timezone) => patch({ timezone })}
            />
          </div>
        )}
      />
      <SettingRow
        id="native-default-language"
        title={t('raccoon.settings.defaultBrowserLanguage')}
        control={({ labelId }) => (
          <div className="w-[240px]">
            <SelectField
              aria-labelledby={labelId}
              isSearchable
              value={defaults.language}
              options={LOCALES.map((row) => ({
                value: row.code,
                label:
                  row.code === 'auto'
                    ? t('raccoon.settings.followProxyRegion')
                    : row.label,
              }))}
              onChange={(language) => patch({ language })}
            />
          </div>
        )}
      />
      <SettingRow
        id="native-default-webrtc"
        title="WebRTC"
        help={t('raccoon.settings.defaultWebrtcHelp')}
        control={({ labelId }) => (
          <div className="w-[240px]">
            <SelectField
              aria-labelledby={labelId}
              value={defaults.webrtc}
              options={[
                { value: 'auto', label: t('inlineEditor.webrtcAuto') },
                { value: 'tcp_only', label: t('inlineEditor.webrtcTcpOnly') },
                { value: 'block', label: t('inlineEditor.webrtcBlock') },
              ]}
              onChange={(webrtc) => patch({ webrtc })}
            />
          </div>
        )}
      />
      <SettingRow
        id="native-default-dnt"
        title="Do Not Track"
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={defaults.doNotTrack}
            onChange={(doNotTrack) => patch({ doNotTrack })}
          />
        )}
      />
      <SettingRow
        id="native-default-maximized"
        title={t('raccoon.settings.startMaximized')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={defaults.maximized}
            onChange={(maximized) => patch({ maximized })}
          />
        )}
      />
    </SettingsGroup>
  )
}

/** Settings consumed only by the bundled ShardBrowser kernel. They are kept
 *  in the shared settings record for compatibility, but are never shown as
 *  generic Profile defaults for another Provider. */
export function NativeShardBrowserDefaults({
  value,
  change,
}: {
  value: WorkbenchSettings
  change: (value: WorkbenchSettings) => void
}) {
  const t = useT()
  const shortcutOf = (
    event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
  ) => {
    const key =
      /^Key([A-Z])$/.exec(event.code)?.[1] ??
      /^Digit(\d)$/.exec(event.code)?.[1] ??
      /^(F(?:[1-9]|1\d|2[0-4]))$/.exec(event.code)?.[1]
    if (!key) return null
    const modifiers = [
      event.ctrlKey && 'Ctrl',
      event.altKey && 'Alt',
      event.shiftKey && 'Shift',
      event.metaKey && 'Cmd',
    ].filter(Boolean)
    if (modifiers.length === 0 && !key.startsWith('F')) return null
    return [...modifiers, key].join('+')
  }
  return (
    <SettingsGroup
      title={t('raccoon.settings.shardEngineTitle')}
      help={t('raccoon.settings.shardEngineHelp')}
    >
      <SettingRow
        id="native-screen-resolution-mode"
        title={t('inlineEditor.resolutionLabel')}
        help={t('raccoon.settings.screenResolutionHelp')}
        control={({ labelId }) => (
          <div className="w-[240px]">
            <SelectField
              aria-labelledby={labelId}
              value={value.screenResolutionMode}
              options={[
                { value: 'fingerprint', label: t('inlineEditor.resolutionTemplate') },
                { value: 'real', label: t('raccoon.settings.useRealScreen') },
              ]}
              onChange={(screenResolutionMode) =>
                change({
                  ...value,
                  screenResolutionMode: screenResolutionMode as 'fingerprint' | 'real',
                })
              }
            />
          </div>
        )}
      />
      <SettingRow
        id="native-show-profile-name"
        title={t('settings.profileNameLabel')}
        help={t('raccoon.settings.showProfileNameHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={value.showProfileName}
            onChange={(showProfileName) => change({ ...value, showProfileName })}
          />
        )}
      />
      <SettingRow
        id="native-camera-enabled"
        title={t('settings.cameraSwitchLabel')}
        help={t('raccoon.settings.virtualCameraHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={value.cameraEnabled}
            onChange={(cameraEnabled) => change({ ...value, cameraEnabled })}
          />
        )}
      />
      <SettingRow
        id="native-helper-enabled"
        title={t('raccoon.settings.enableHelperTitle')}
        help={t('raccoon.settings.enableHelperHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={value.helperEnabled}
            onChange={(helperEnabled) => change({ ...value, helperEnabled })}
          />
        )}
      />
      <SettingRow
        id="native-profile-passwords"
        title={t('settings.profilePasswordsLabel')}
        help={t('raccoon.settings.profilePasswordsHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={value.profilePasswords}
            onChange={(profilePasswords) => change({ ...value, profilePasswords })}
          />
        )}
      />
      <SettingRow
        id="native-change-ip-hotkey"
        title={t('raccoon.settings.changeIpHotkeyTitle')}
        help={t('raccoon.settings.changeIpHotkeyHelp')}
        control={({ labelId, helpId }) => (
          <div className="w-[240px]">
            <Input
              aria-labelledby={labelId}
              aria-describedby={helpId}
              inputSize="xsmall"
              className="mono"
              readOnly
              value={value.changeIpHotkey ?? ''}
              placeholder={t('raccoon.settings.hotkeyPlaceholder')}
              onKeyDown={(event) => {
                if (event.key === 'Tab') return
                event.preventDefault()
                if (
                  (event.key === 'Backspace' || event.key === 'Delete') &&
                  !event.ctrlKey &&
                  !event.altKey &&
                  !event.metaKey
                ) {
                  change({ ...value, changeIpHotkey: null })
                  return
                }
                const hotkey = shortcutOf(event.nativeEvent)
                if (hotkey) change({ ...value, changeIpHotkey: hotkey })
              }}
            />
          </div>
        )}
      />
      <SettingRow
        id="native-extra-launch-args"
        title={t('settings.extraArgsTitle')}
        help={t('raccoon.settings.extraStartArgsHelp')}
        below={
          <>
            <Textarea
              aria-label={t('settings.extraArgsTitle')}
              rows={4}
              className="mono"
              spellCheck={false}
              value={value.extraLaunchArgs}
              placeholder={
                '--disable-background-timer-throttling\n--force-device-scale-factor=1.25'
              }
              onChange={(event) =>
                change({ ...value, extraLaunchArgs: event.target.value })
              }
            />
            <LaunchArgsNote
              raw={value.extraLaunchArgs}
              allowlist={value.shardbrowserLaunchArgAllowlist}
            />
          </>
        }
      />
      <SettingRow
        id="native-shardbrowser-launch-allowlist"
        title={t('raccoon.settings.startArgAllowlistTitle')}
        help={t('raccoon.settings.startArgAllowlistHelp')}
        below={
          <>
            <Textarea
              aria-label={t('raccoon.settings.startArgAllowlistLabel')}
              rows={4}
              className="mono"
              spellCheck={false}
              value={value.shardbrowserLaunchArgAllowlist}
              placeholder={
                '--disable-background-timer-throttling\n--force-device-scale-factor=1.25\n--disable-features=*'
              }
              onChange={(event) =>
                change({
                  ...value,
                  shardbrowserLaunchArgAllowlist: event.target.value,
                })
              }
            />
            {allowlistProblem(value.shardbrowserLaunchArgAllowlist) && (
              <p role="alert" className="m-0 text-help text-error-text">
                {allowlistProblem(value.shardbrowserLaunchArgAllowlist)}
              </p>
            )}
          </>
        }
      />
    </SettingsGroup>
  )
}

function LaunchArgsNote({ raw, allowlist = '' }: { raw: string; allowlist?: string }) {
  const t = useT()
  const problem = launchArgsProblem(raw, allowlist)
  const risky = riskyLaunchArgs(raw)
  const riskText = (risk: LaunchArgRisk) => {
    switch (risk) {
      case 'exec':
        return t('raccoon.settings.riskExec')
      case 'debug':
        return t('raccoon.settings.riskDebug')
      case 'profile':
        return t('raccoon.settings.riskProfile')
      case 'extension':
        return t('raccoon.settings.riskExtension')
      case 'proxy':
        return t('raccoon.settings.riskProxy')
      default:
        return t('raccoon.settings.riskSecurity')
    }
  }
  if (!problem && risky.length === 0) return null
  return (
    <div className="mt-2 flex flex-col gap-1">
      {problem && (
        <p role="alert" className="m-0 text-help text-error-text">
          {problem}
        </p>
      )}
      {risky.map((row) => (
        <p
          key={row.flag}
          className="m-0 flex items-start gap-1.5 text-help text-warning-text"
        >
          <span
            aria-hidden="true"
            className="mt-1.5 size-[5px] shrink-0 rounded-full bg-warning-base"
          />
          {row.flag} {riskText(row.risk)}
        </p>
      ))}
    </div>
  )
}

export function NativeProxyProbes({
  value,
  change,
}: {
  value: WorkbenchSettings
  change: (value: WorkbenchSettings) => void
}) {
  const t = useT()
  const geoRaw = value.geoCustomUrl ?? ''
  const stunRaw = value.stunServer ?? ''
  const geoBad = !isValidGeoCustomUrl(geoRaw)
  const stunBad = !isValidStunServer(stunRaw)

  const setField = (key: 'geoCustomUrl' | 'stunServer', nextRaw: string) => {
    const next: WorkbenchSettings = { ...value }
    if (nextRaw === '') delete next[key]
    else next[key] = nextRaw
    change(next)
  }

  return (
    <SettingsGroup title={t('raccoon.settings.proxyProbesTitle')}>
      <SettingRow
        id="native-geo-custom-url"
        title={t('settings.geoCustomTitle')}
        help={t('settings.geoCustomHelp')}
        below={
          <Input
            inputSize="xsmall"
            className="mono"
            aria-label={t('settings.geoCustomTitle')}
            placeholder="https://geo.example.com/json"
            value={geoRaw}
            error={geoBad ? t('settings.probeBadUrl') : undefined}
            onChange={(event) => setField('geoCustomUrl', event.target.value)}
          />
        }
      />
      <SettingRow
        id="native-stun-server"
        title={t('settings.stunServerTitle')}
        help={t('settings.stunServerHelp')}
        below={
          <Input
            inputSize="xsmall"
            className="mono"
            aria-label={t('settings.stunServerTitle')}
            placeholder="stun.cloudflare.com:3478"
            value={stunRaw}
            error={stunBad ? t('settings.probeBadHost') : undefined}
            onChange={(event) => setField('stunServer', event.target.value)}
          />
        }
      />
    </SettingsGroup>
  )
}

function NativeTagRow({ tag }: { tag: Tag }) {
  const t = useT()
  const state = useWorkspace()
  const [name, setName] = useState(tag.name)
  const [color, setColor] = useState(tag.color)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const count = Object.values(useTags((state) => state.byProfile)).filter((ids) =>
    ids.includes(tag.id),
  ).length
  async function save(remove: boolean) {
    if (working || !state.connectionId) return
    setWorking(true)
    setError(null)
    try {
      if (remove) await nativeTagApi.remove(tag.id, state.connectionId)
      else await nativeTagApi.save({ ...tag, name, color }, undefined, state.connectionId)
      await useTags.getState().reload()
      setConfirmDelete(false)
    } catch (cause) {
      setError(nativeError(cause).message)
      await useTags.getState().reload()
    } finally {
      setWorking(false)
    }
  }
  return (
    <div className="row-line flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-4">
        <Input
          inputSize="xsmall"
          aria-label={t('raccoon.settings.tagNameAria', { name: tag.name })}
          className="w-[200px]"
          maxLength={32}
          disabled={working}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <fieldset className="m-0 border-0 p-0" disabled={working}>
          <ColorRadios
            label={t('raccoon.settings.tagColorAria', { name: tag.name })}
            value={color}
            onChange={(value) => {
              if (value) setColor(value)
            }}
          />
        </fieldset>
        <span className="ml-auto text-help text-text-sub-600">
          {count === 1
            ? t('raccoon.settings.tagProfileCountOne')
            : t('raccoon.settings.tagProfileCountMany', { n: count })}
        </span>
        <Button
          size="xsmall"
          variant="neutral"
          mode="stroke"
          disabled={working || !name.trim() || (name === tag.name && color === tag.color)}
          onClick={() => void save(false)}
        >
          {t('raccoon.settings.saveTag')}
        </Button>
        <Button
          size="xsmall"
          variant="error"
          mode="ghost"
          disabled={working}
          onClick={() => setConfirmDelete(true)}
        >
          {t('commands.delete')}
        </Button>
      </div>
      {confirmDelete && (
        <div className="flex flex-wrap items-center gap-2 text-help">
          <span>{t('raccoon.settings.confirmDeleteTagPrompt')}</span>
          <Button
            size="3xsmall"
            variant="error"
            disabled={working}
            onClick={() => void save(true)}
          >
            {t('raccoon.settings.confirmDeleteBtn')}
          </Button>
          <Button
            size="3xsmall"
            variant="neutral"
            mode="ghost"
            disabled={working}
            onClick={() => setConfirmDelete(false)}
          >
            {t('confirm.cancel')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 text-help text-error-text">
          {error}
        </p>
      )}
    </div>
  )
}
export function NativeTags() {
  const t = useT()
  const tags = useTags((state) => state.tags)
  return (
    <SettingsGroup
      title={t('raccoon.settings.workspaceTagsTitle')}
      help={t('raccoon.settings.workspaceTagsHelp')}
    >
      {tags.map((tag) => (
        <NativeTagRow key={`${tag.id}:${tag.name}:${tag.color}`} tag={tag} />
      ))}
      {tags.length === 0 && (
        <p className="py-6 text-center text-body text-text-sub-600">
          {t('raccoon.settings.noTagsHint')}
        </p>
      )}
    </SettingsGroup>
  )
}

function NativeViewRow({ view }: { view: ProfileView }) {
  const t = useT()
  const [name, setName] = useState(view.name)
  const [pinned, setPinned] = useState(view.pinned)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const commit = (change: () => void) => {
    const before = useViews.getState().views
    try {
      change()
      const expected = useViews
        .getState()
        .views.map(({ id, name, pinned, query }) => ({ id, name, pinned, query }))
      const raw = JSON.parse(
        localStorage.getItem(nativePreferenceKey('shardx.views')) ?? 'null',
      ) as { views?: unknown } | null
      if (JSON.stringify(raw?.views) !== JSON.stringify(expected))
        throw new Error(t('raccoon.settings.viewSaveFailed'))
      setError(null)
      return true
    } catch (cause) {
      useViews.setState({ views: before })
      setError(nativeError(cause).message)
      return false
    }
  }
  const save = () => {
    if (
      !name.trim() ||
      viewNameTaken(name, useViews.getState().views, builtinNames(), view.id)
    ) {
      setError(t('raccoon.settings.viewNameInvalid'))
      return
    }
    commit(() => {
      useViews.getState().rename(view.id, name)
      useViews.getState().setPinned(view.id, pinned)
    })
  }
  return (
    <div className="row-line flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-4">
        <Input
          inputSize="xsmall"
          aria-label={t('raccoon.settings.viewNameAria', { name: view.name })}
          className="w-[240px]"
          value={name}
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
        />
        <Switch label={t('viewDialog.pinned')} checked={pinned} onChange={setPinned} />
        <Button
          size="xsmall"
          variant="neutral"
          mode="stroke"
          disabled={name === view.name && pinned === view.pinned}
          onClick={save}
        >
          {t('viewBar.saveView')}
        </Button>
        <Button
          size="xsmall"
          variant="error"
          mode="ghost"
          onClick={() => setConfirmDelete(true)}
        >
          {t('commands.delete')}
        </Button>
      </div>
      {confirmDelete && (
        <div className="flex items-center gap-2 text-help">
          <span>{t('raccoon.settings.confirmDeleteViewPrompt')}</span>
          <Button
            size="3xsmall"
            variant="error"
            onClick={() => {
              if (
                commit(() => useViews.getState().remove(view.id)) &&
                useProfileUi.getState().viewId === view.id
              )
                useProfileUi.setState({ viewId: null, base: null })
            }}
          >
            {t('raccoon.settings.confirmDeleteBtn')}
          </Button>
          <Button
            size="3xsmall"
            variant="neutral"
            mode="ghost"
            onClick={() => setConfirmDelete(false)}
          >
            {t('confirm.cancel')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="m-0 text-help text-error-text">
          {error}
        </p>
      )}
    </div>
  )
}
export function NativeViews() {
  const t = useT()
  const views = useViews((state) => state.views)
  return (
    <SettingsGroup
      title={t('raccoon.settings.workspaceViewsTitle')}
      help={t('raccoon.settings.workspaceViewsHelp')}
    >
      {views.map((view) => (
        <NativeViewRow key={`${view.id}:${view.name}:${view.pinned}`} view={view} />
      ))}
      {views.length === 0 && (
        <p className="py-6 text-center text-body text-text-sub-600">
          {t('raccoon.settings.noViewsHint')}
        </p>
      )}
    </SettingsGroup>
  )
}

function NativeAboutAppUpdate() {
  const t = useT()
  const supported = isAppUpdateSupported()
  const phase = useAppUpdate((state) => state.phase)
  const checking = useAppUpdate((state) => state.checking)
  const version = useAppUpdate((state) => state.version)
  const upToDate = useAppUpdate((state) => state.upToDate)
  const progress = useAppUpdate((state) => state.progress)
  const speed = useAppUpdate((state) => state.speedBytesPerSecond)
  const updateError = useAppUpdate((state) => state.error)
  const checkUpdate = useAppUpdate((state) => state.check)
  const installUpdate = useAppUpdate((state) => state.install)

  const upgrade = async () => {
    if (phase !== 'ready') return
    const confirmed = await confirmModal({
      title: t('sidebar.updateRestartTitle'),
      message: t('sidebar.updateRestartMessage', { v: version ?? '' }),
      confirmLabel: t('sidebar.updateRestartConfirm'),
    })
    if (!confirmed) return
    await installUpdate().catch((detail) =>
      toast.fail({ title: t('sidebar.updateInstallFailed'), detail }),
    )
  }

  const downloadDetail = `${progress === null ? '' : `${Math.round(progress * 100)}% / `}${formatDownloadRate(speed)}`
  const help = !supported
    ? t('raccoon.settings.appUpdateDevDisabled')
    : phase === 'checking' || checking
      ? t('raccoon.settings.updateCheckingBg')
      : phase === 'downloading'
        ? t('raccoon.settings.appUpdateDownloadingHelp', {
            version: version ?? '',
            detail: downloadDetail,
          })
        : phase === 'ready' || phase === 'installing'
          ? t('raccoon.settings.appUpdateReadyHelp', { version: version ?? '' })
          : upToDate
            ? t('raccoon.settings.appUpdateUpToDateHelp')
            : t('raccoon.settings.appUpdateHelp')

  return (
    <SettingRow
      id="native-about-update"
      title={t('raccoon.settings.appUpdateTitle')}
      help={help}
      control={() =>
        phase === 'ready' || phase === 'installing' ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xsmall"
              isLoading={phase === 'installing'}
              disabled={checking}
              onClick={() => void upgrade()}
            >
              {phase === 'installing'
                ? t('sidebar.updateInstalling')
                : t('sidebar.updateInstallVersion', { v: version ?? '' })}
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              isLoading={checking}
              disabled={!supported || checking || phase === 'installing'}
              onClick={() => void checkUpdate()}
            >
              {t('raccoon.settings.appUpdateRecheck')}
            </Button>
          </div>
        ) : phase === 'error' ? (
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            isLoading={checking}
            disabled={!supported || checking}
            onClick={() => void checkUpdate()}
          >
            {t('raccoon.settings.appUpdateRetry')}
          </Button>
        ) : (
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            isLoading={checking || phase === 'checking'}
            disabled={
              !supported ||
              checking ||
              phase === 'checking' ||
              phase === 'downloading'
            }
            onClick={() => void checkUpdate()}
          >
            {t('raccoon.settings.appUpdateCheckNow')}
          </Button>
        )
      }
      below={
        phase === 'downloading' || updateError ? (
          <div className="flex flex-col gap-1.5" aria-live="polite">
            {phase === 'downloading' && progress !== null && (
              <ProgressBar
                aria-label={t('raccoon.settings.appUpdateProgressLabel')}
                value={Math.round(progress * 100)}
                showValue
              />
            )}
            {updateError && (
              <p role="alert" className="m-0 text-help text-error-text">
                {updateError}
              </p>
            )}
          </div>
        ) : undefined
      }
    />
  )
}

export function NativeInfo({ storage }: { storage: boolean }) {
  const t = useT()
  const [info, setInfo] = useState<WorkbenchInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const read = async () => {
    setReading(true)
    try {
      setInfo(await workbenchSettingsApi.info())
      setError(null)
    } catch (cause) {
      setError(nativeError(cause).message)
    } finally {
      setReading(false)
    }
  }
  useEffect(() => {
    void workbenchSettingsApi
      .info()
      .then(setInfo, (cause) => setError(nativeError(cause).message))
  }, [])
  return (
    <>
      <DetailsCard
        id="native-info"
        title={storage ? t('raccoon.settings.localWorkbenchData') : 'Raccoon'}
      >
        {info && (
          <>
            <DetailRow
              id="version"
              label={t('raccoon.settings.appVersionLabel')}
              copy={{ value: info.version }}
            >
              {info.debug
                ? t('raccoon.settings.versionDevBuild', { version: info.version })
                : info.version}
            </DetailRow>
            <DetailRow id="platform" label={t('raccoon.settings.platformLabel')}>
              {info.platform}
            </DetailRow>
            {storage && (
              <>
                <DetailRow id="database-size" label={t('raccoon.settings.dbSizeLabel')}>
                  {(info.databaseBytes / 1024 / 1024).toFixed(2)} MiB
                </DetailRow>
                <DetailRow id="profile-count" label="Profile">
                  {info.profiles}
                </DetailRow>
                <DetailRow id="folder-count" label="Folder">
                  {info.folders}
                </DetailRow>
                <DetailRow id="proxy-count" label={t('sidebar.navProxies')}>
                  {info.proxies}
                </DetailRow>
              </>
            )}
          </>
        )}
      </DetailsCard>
      {storage && (
        <SettingsGroup
          title={t('raccoon.settings.dataRootTitle')}
          help={t('raccoon.settings.dataRootHelp')}
        >
          <div className="py-3">
            <DataRootCard />
          </div>
        </SettingsGroup>
      )}
      <div className="flex gap-2">
        <Button
          size="xsmall"
          variant="neutral"
          mode="stroke"
          disabled={reading}
          onClick={() => void read()}
        >
          {t('raccoon.settings.refreshInfo')}
        </Button>
      </div>
      {!storage && (
        <SettingsGroup>
          <SettingRow
            id="native-about-licenses"
            title={t('raccoon.settings.openSourceTitle')}
            help={t('raccoon.settings.openSourceHelp')}
          />
          <NativeAboutAppUpdate />
        </SettingsGroup>
      )}
      {storage && (
        <SettingsGroup>
          <SettingRow
            id="native-storage-boundary"
            title={t('raccoon.settings.storageScopeTitle')}
            help={t('raccoon.settings.storageScopeHelp')}
          />
        </SettingsGroup>
      )}
      {error && (
        <p role="alert" className="m-0 text-help text-error-text">
          {error}
        </p>
      )}
    </>
  )
}
