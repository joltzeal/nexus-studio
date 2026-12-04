import { useId, type ReactNode } from 'react'
import { Input, Switch } from '@proxyshard/shardx-ui-kit'
import { AUTO_LANG, AUTO_TZ, LOCALES, TIMEZONES } from '../../../shared/constants'
import { useT } from '../../../shared/i18n'
import { SelectField } from '../../../shared/ui/SelectField'
import {
  patchCloak,
  problemsOf,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'

function detectHostOs(): 'macos' | 'windows' | 'linux' {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : ''
  if (ua.includes('mac')) return 'macos'
  if (ua.includes('win')) return 'windows'
  return 'linux'
}

/** A titled group of fields, matching ShardBrowser's Fingerprint tab rhythm. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="m-0 text-section-label text-text-soft-400">
        {title}
      </h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  )
}

/// CloakBrowser's fingerprint tab: aligned with CloakBrowser's C++ seed-derived
/// model, gating inapplicable or conflicting flags per host OS and proxy mode.
export function CloakFingerprintTab({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const batch = useProfileForm((s) => s.batch)
  const problems = problemsOf(draft, { batch }).cloak ?? {}
  const cloak = draft.cloak!
  const passthrough = !batch && cloak.nativeFingerprint
  const hasProxy = Boolean(draft.form.proxy_id || draft.newProxyLine.trim())
  const hostOs = detectHostOs()
  const isMacHost = hostOs === 'macos'
  const effectiveMacPersona = cloak.platformIdentity
    ? cloak.platformIdentity === 'macos'
    : isMacHost
  const crossPlatformSpoof =
    !passthrough && Boolean(cloak.platformIdentity) && cloak.platformIdentity !== hostOs

  const viewports = [
    { value: 'default' as const, label: t('raccoon.form.viewportDefault') },
    { value: '1440x900' as const, label: '1440 × 900' },
    { value: '1920x1080' as const, label: '1920 × 1080' },
  ]
  const colorSchemes = [
    { value: '' as const, label: t('raccoon.cloakForm.followEngineDefault') },
    { value: 'light' as const, label: t('raccoon.cloakForm.colorSchemeLight') },
    { value: 'dark' as const, label: t('raccoon.cloakForm.colorSchemeDark') },
    { value: 'no-preference' as const, label: t('raccoon.cloakForm.colorSchemeNone') },
  ]
  const platformIdentities = [
    { value: '' as const, label: t('raccoon.cloakForm.followEngineDefault') },
    { value: 'windows' as const, label: 'Windows' },
    { value: 'macos' as const, label: 'macOS' },
    { value: 'linux' as const, label: 'Linux' },
  ]
  const gpuVendors = [
    { value: '' as const, label: t('raccoon.cloakForm.fromSeed') },
    { value: 'nvidia' as const, label: 'NVIDIA' },
    { value: 'intel' as const, label: 'Intel' },
  ]
  const humanPresets = [
    { value: 'default' as const, label: t('raccoon.cloakForm.humanPresetDefault') },
    { value: 'careful' as const, label: t('raccoon.cloakForm.humanPresetCareful') },
  ]
  const timezoneOptions = TIMEZONES.map((timezone) =>
    timezone === AUTO_TZ
      ? { value: '', label: t('raccoon.form.autoFromProxy') }
      : { value: timezone, label: timezone },
  )
  const localeOptions = LOCALES.map((locale) =>
    locale.code === AUTO_LANG
      ? { value: '', label: t('raccoon.form.autoFromProxy') }
      : { value: locale.code, label: locale.label },
  )
  const timezones = timezoneOptions.some((option) => option.value === cloak.timezone)
    ? timezoneOptions
    : [{ value: cloak.timezone, label: cloak.timezone }, ...timezoneOptions]
  const singleLocaleValue = cloak.locale.includes(',') ? '' : cloak.locale
  const locales = localeOptions.some((option) => option.value === singleLocaleValue)
    ? localeOptions
    : [{ value: singleLocaleValue, label: singleLocaleValue }, ...localeOptions]

  return (
    <div className="flex flex-col gap-6">
      <Group title={t('raccoon.form.groupIdentity')}>
        {batch && (
          <p data-batch-fingerprint-note className="m-0 text-help text-text-sub-600">
            {t('profileForm.batchSeedFingerprintNote')}
          </p>
        )}
        <Switch
          label={t('raccoon.cloakForm.useRealFingerprint')}
          checked={!batch && cloak.nativeFingerprint}
          disabled={batch}
          onChange={(nativeFingerprint) => {
            if (!batch) patchCloak({ nativeFingerprint })
          }}
        />
        {passthrough && (
          <p className="m-0 text-help text-text-sub-600">
            {t('raccoon.cloakForm.nativeModeHelp')}
          </p>
        )}
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.cloakForm.platformIdentity')}
            value={cloak.platformIdentity}
            disabled={passthrough}
            options={platformIdentities}
            onChange={(platformIdentity) => patchCloak({ platformIdentity })}
          />
          <SelectField
            label={t('raccoon.cloakForm.gpuVendor')}
            value={cloak.gpuVendor}
            disabled={passthrough}
            options={gpuVendors}
            onChange={(gpuVendor) => patchCloak({ gpuVendor })}
          />
          <Input
            label={t('raccoon.cloakForm.platformVersion')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            maxLength={32}
            disabled={passthrough}
            placeholder={t('raccoon.cloakForm.platformVersionHint')}
            aria-invalid={!!problems.platformVersion || undefined}
            value={cloak.platformVersion}
            error={tried ? problems.platformVersion : undefined}
            onChange={(event) => patchCloak({ platformVersion: event.target.value })}
          />
          <SelectField
            label={t('raccoon.cloakForm.colorScheme')}
            value={cloak.colorScheme}
            options={colorSchemes}
            onChange={(colorScheme) => patchCloak({ colorScheme })}
          />
        </div>
        {crossPlatformSpoof && (
          <p className="m-0 text-help text-warning-text">
            {t('raccoon.cloakForm.crossPlatformFontWarning')}
          </p>
        )}
      </Group>

      <Group title={t('profileForm.groupHardware')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <Input
            label={t('raccoon.form.fingerprintSeed')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            maxLength={5}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : mode === 'create'
                  ? t('raccoon.form.autoGenerated')
                  : undefined
            }
            disabled={mode === 'edit' || batch || passthrough}
            aria-invalid={(!batch && !!problems.seed) || undefined}
            value={batch ? '' : cloak.seed}
            error={!batch && tried ? problems.seed : undefined}
            onChange={(event) => {
              if (!batch) patchCloak({ seed: event.target.value })
            }}
          />
          <SelectField
            label={t('raccoon.form.windowSize')}
            value={cloak.viewport}
            disabled={passthrough}
            options={viewports}
            onChange={(viewport) => patchCloak({ viewport })}
          />
          <Input
            label={t('raccoon.form.cpuThreads')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1–64"
            disabled={passthrough}
            aria-invalid={!!problems.hardwareConcurrency || undefined}
            value={cloak.hardwareConcurrency}
            error={tried ? problems.hardwareConcurrency : undefined}
            onChange={(event) => patchCloak({ hardwareConcurrency: event.target.value })}
          />
          <Input
            label={t('raccoon.form.deviceMemoryGb')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1–64"
            disabled={passthrough}
            aria-invalid={!!problems.deviceMemory || undefined}
            value={cloak.deviceMemory}
            error={tried ? problems.deviceMemory : undefined}
            onChange={(event) => patchCloak({ deviceMemory: event.target.value })}
          />
          <Input
            label={t('raccoon.form.screenWidth')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="800–7680"
            disabled={passthrough}
            aria-invalid={!!problems.screenWidth || undefined}
            value={cloak.screenWidth}
            error={tried ? problems.screenWidth : undefined}
            onChange={(event) => patchCloak({ screenWidth: event.target.value })}
          />
          <Input
            label={t('raccoon.form.screenHeight')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="600–4320"
            disabled={passthrough}
            aria-invalid={!!problems.screenHeight || undefined}
            value={cloak.screenHeight}
            error={tried ? problems.screenHeight : undefined}
            onChange={(event) => patchCloak({ screenHeight: event.target.value })}
          />
          <Input
            label={t('raccoon.cloakForm.taskbarHeight')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="0–200"
            disabled={passthrough}
            aria-invalid={!!problems.taskbarHeight || undefined}
            value={cloak.taskbarHeight}
            error={tried ? problems.taskbarHeight : undefined}
            onChange={(event) => patchCloak({ taskbarHeight: event.target.value })}
          />
          <Input
            label={t('raccoon.cloakForm.maxTouchPoints')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="0–10"
            disabled={passthrough}
            aria-invalid={!!problems.maxTouchPoints || undefined}
            value={cloak.maxTouchPoints}
            error={tried ? problems.maxTouchPoints : undefined}
            onChange={(event) => patchCloak({ maxTouchPoints: event.target.value })}
          />
        </div>
      </Group>

      <Group title={t('raccoon.form.groupRegion')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('inlineEditor.timezoneLabel')}
            value={cloak.timezone}
            options={timezones}
            onChange={(timezone) => patchCloak({ timezone })}
          />
          <SelectField
            label={t('inlineEditor.languageLabel')}
            value={singleLocaleValue}
            options={locales}
            onChange={(locale) => patchCloak({ locale })}
          />
          <Input
            label={t('raccoon.cloakForm.multiLocaleLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            maxLength={64}
            placeholder={t('raccoon.cloakForm.multiLocaleHint')}
            aria-invalid={!!problems.locale || undefined}
            value={cloak.locale}
            onChange={(event) => patchCloak({ locale: event.target.value })}
          />
          <Input
            label="WebRTC IP"
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            maxLength={45}
            disabled={passthrough}
            placeholder={t('raccoon.cloakForm.webrtcIpHint')}
            aria-invalid={!!problems.webrtcIp || undefined}
            value={cloak.webrtcIp}
            error={tried ? problems.webrtcIp : undefined}
            onChange={(event) => patchCloak({ webrtcIp: event.target.value })}
          />
        </div>
        {tried && (problems.timezone || problems.locale) && (
          <p className="m-0 text-help text-error-text">
            {problems.timezone ?? problems.locale}
          </p>
        )}
        <Switch
          label={t('raccoon.cloakForm.matchGeo')}
          checked={!passthrough && hasProxy && cloak.geoip}
          disabled={passthrough || !hasProxy}
          onChange={(geoip) => patchCloak({ geoip })}
        />
      </Group>

      <Group title={t('raccoon.cloakForm.groupHumanize')}>
        <Switch
          label={t('raccoon.cloakForm.humanizeToggle')}
          checked={cloak.humanize}
          onChange={(humanize) => patchCloak({ humanize })}
        />
        {cloak.humanize && (
          <div className="grid grid-cols-2 gap-[12px]">
            <SelectField
              label={t('raccoon.cloakForm.humanPreset')}
              value={cloak.humanPreset}
              options={humanPresets}
              onChange={(humanPreset) => patchCloak({ humanPreset })}
            />
          </div>
        )}
      </Group>

      <Group title={t('raccoon.cloakForm.groupNoiseCompat')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <Switch
            label={t('raccoon.cloakForm.disableNoise')}
            checked={cloak.noiseOff}
            disabled={passthrough}
            onChange={(noiseOff) => patchCloak({ noiseOff })}
          />
          <Switch
            label={t('raccoon.cloakForm.allowThirdPartyCookies')}
            checked={cloak.allowThirdPartyCookies}
            disabled={passthrough}
            onChange={(allowThirdPartyCookies) => patchCloak({ allowThirdPartyCookies })}
          />
          <Switch
            label={t('raccoon.cloakForm.disableWindowsVoices')}
            checked={!effectiveMacPersona && cloak.sapiVoicesOff}
            disabled={passthrough || effectiveMacPersona}
            onChange={(sapiVoicesOff) => patchCloak({ sapiVoicesOff })}
          />
          <Switch
            label={t('raccoon.cloakForm.portableCookies')}
            checked={cloak.portableCookies}
            disabled={passthrough}
            onChange={(portableCookies) => patchCloak({ portableCookies })}
          />
        </div>
        {mode === 'edit' && cloak.portableCookies && (
          <p className="m-0 text-help text-text-sub-600">
            {t('raccoon.cloakForm.portableCookiesEditHint')}
          </p>
        )}
      </Group>

      <Group title={t('raccoon.cloakForm.groupStorageProxy')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <Input
            label={t('raccoon.cloakForm.storageQuotaMb')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1024–1048576"
            disabled={passthrough}
            aria-invalid={!!problems.storageQuota || undefined}
            value={cloak.storageQuota}
            error={tried ? problems.storageQuota : undefined}
            onChange={(event) => patchCloak({ storageQuota: event.target.value })}
          />
          <Input
            label={t('raccoon.cloakForm.defaultSearchEngine')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            maxLength={512}
            disabled={passthrough}
            placeholder={t('raccoon.cloakForm.searchEngineHint')}
            aria-invalid={!!problems.searchEngine || undefined}
            value={cloak.searchEngine}
            error={tried ? problems.searchEngine : undefined}
            onChange={(event) => patchCloak({ searchEngine: event.target.value })}
          />
        </div>
        <Switch
          label={t('raccoon.cloakForm.transparentProxy')}
          checked={hasProxy && !passthrough && cloak.transparentProxy}
          disabled={!hasProxy || passthrough}
          onChange={(transparentProxy) => patchCloak({ transparentProxy })}
        />
        <Input
          label={t('raccoon.cloakForm.transparentProxyDns')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          maxLength={512}
          placeholder={t('raccoon.cloakForm.transparentProxyDnsHint')}
          disabled={!hasProxy || passthrough || !cloak.transparentProxy || isMacHost}
          aria-invalid={!!problems.transparentProxyDns || undefined}
          value={cloak.transparentProxyDns}
          error={tried ? problems.transparentProxyDns : undefined}
          onChange={(event) => patchCloak({ transparentProxyDns: event.target.value })}
        />
        {isMacHost && (
          <p className="m-0 text-help text-text-sub-600">
            {t('raccoon.cloakForm.transparentDnsPlatformHint')}
          </p>
        )}
      </Group>
    </div>
  )
}
