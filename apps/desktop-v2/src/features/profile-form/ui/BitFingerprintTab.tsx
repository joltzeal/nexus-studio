import { useId, type ReactNode } from 'react'
import { Input, Switch, Textarea } from '@proxyshard/shardx-ui-kit'
import { AUTO_LANG, AUTO_TZ, LOCALES, TIMEZONES } from '../../../shared/constants'
import { useT } from '../../../shared/i18n'
import { SelectField } from '../../../shared/ui/SelectField'
import {
  patchBit,
  problemsOf,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'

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

const osTypes = [
  { value: 'PC' as const, label: 'PC' },
  { value: 'Android' as const, label: 'Android' },
  { value: 'IOS' as const, label: 'iOS' },
]

export function BitFingerprintTab({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const batch = useProfileForm((s) => s.batch)
  const problems = problemsOf(draft, { batch }).bit ?? {}
  const bit = draft.bit!
  const viewports = [
    { value: 'default' as const, label: t('raccoon.form.viewportDefault') },
    { value: '1440x900' as const, label: '1440 × 900' },
    { value: '1920x1080' as const, label: '1920 × 1080' },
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
  const ratioOptions = [
    { value: '' as const, label: t('raccoon.bitForm.followSystem') },
    ...[1, 1.5, 2, 2.5, 3].map((value) => ({
      value: String(value) as '1' | '1.5' | '2' | '2.5' | '3',
      label: `${value}×`,
    })),
  ]
  const defaultOnOff = [
    { value: '' as const, label: t('raccoon.bitForm.default') },
    { value: '1' as const, label: t('raccoon.bitForm.on') },
    { value: '0' as const, label: t('raccoon.bitForm.off') },
  ]
  const randomOff = [
    { value: '0' as const, label: t('raccoon.bitForm.random') },
    { value: '1' as const, label: t('raccoon.bitForm.off') },
  ]
  const webRtcOptions = [
    { value: '' as const, label: t('raccoon.form.autoFromProxy') },
    { value: '0' as const, label: t('raccoon.bitForm.webrtcReplace') },
    { value: '1' as const, label: t('raccoon.bitForm.allow') },
    { value: '2' as const, label: t('raccoon.bitForm.block') },
    { value: '3' as const, label: t('raccoon.bitForm.webrtcPrivacy') },
  ]
  const timezones = timezoneOptions.some((option) => option.value === bit.timezone)
    ? timezoneOptions
    : [{ value: bit.timezone, label: bit.timezone }, ...timezoneOptions]
  const locales = localeOptions.some((option) => option.value === bit.locale)
    ? localeOptions
    : [{ value: bit.locale, label: bit.locale }, ...localeOptions]
  return (
    <div className="flex flex-col gap-6">
      <Group title={t('raccoon.form.groupIdentity')}>
        {batch && (
          <p data-batch-fingerprint-note className="m-0 text-help text-text-sub-600">
            {t('profileForm.batchBitFingerprintNote')}
          </p>
        )}
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.bitForm.engineType')}
            value={bit.coreProduct}
            options={[
              { value: 'chrome', label: 'Chrome' },
              { value: 'firefox', label: 'Firefox' },
            ]}
            onChange={(coreProduct) => patchBit({ coreProduct })}
          />
          <SelectField
            label={t('raccoon.bitForm.platformIdentity')}
            value={bit.ostype || 'PC'}
            options={osTypes}
            onChange={(ostype) => patchBit({ ostype })}
          />
          <SelectField
            label={t('inlineEditor.osLabel')}
            value={bit.os}
            options={[
              { value: '', label: t('raccoon.bitForm.osAuto') },
              { value: 'Win32', label: 'Windows (Win32)' },
              { value: 'MacIntel', label: 'macOS (MacIntel)' },
              { value: 'Linux x86_64', label: 'Linux (Linux x86_64)' },
              { value: 'Linux armv81', label: 'Android (Linux armv81)' },
              { value: 'iPhone', label: 'iOS (iPhone)' },
            ]}
            onChange={(os) => patchBit({ os })}
          />
          <Input
            label={t('raccoon.bitForm.osVersion')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            placeholder={t('raccoon.bitForm.osVersionHint')}
            aria-invalid={!!problems.osVersion || undefined}
            value={bit.osVersion}
            error={tried ? problems.osVersion : undefined}
            onChange={(event) => patchBit({ osVersion: event.target.value })}
          />
          <Input
            label={t('raccoon.bitForm.browserVersion')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            placeholder={t('raccoon.bitForm.browserVersionHint')}
            aria-invalid={!!problems.version || undefined}
            value={bit.version}
            error={tried ? problems.version : undefined}
            onChange={(event) => patchBit({ version: event.target.value })}
          />
          <Input
            label={t('raccoon.bitForm.userAgent')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={batch}
            placeholder={
              batch ? t('profileForm.batchAutoUniqueField') : t('raccoon.form.autoGenerated')
            }
            aria-invalid={(!batch && !!problems.userAgent) || undefined}
            value={batch ? '' : bit.userAgent}
            error={!batch && tried ? problems.userAgent : undefined}
            onChange={(event) => {
              if (!batch) patchBit({ userAgent: event.target.value })
            }}
          />
        </div>
      </Group>
      <Group title={t('profileForm.groupHardware')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <Input
            label={t('raccoon.bitForm.gpuVendor')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={batch}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : t('raccoon.bitForm.leaveBlankRandom')
            }
            value={batch ? '' : bit.gpuVendor}
            error={!batch && tried ? problems.gpuVendor : undefined}
            onChange={(event) => {
              if (!batch) patchBit({ gpuVendor: event.target.value })
            }}
          />
          <Input
            label={t('raccoon.bitForm.gpuRenderer')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={batch}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : t('raccoon.bitForm.leaveBlankRandom')
            }
            value={batch ? '' : bit.gpuRenderer}
            error={!batch && tried ? problems.gpuRenderer : undefined}
            onChange={(event) => {
              if (!batch) patchBit({ gpuRenderer: event.target.value })
            }}
          />
          <Input
            label={t('raccoon.form.cpuThreads')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1–64"
            aria-invalid={!!problems.hardwareConcurrency || undefined}
            value={bit.hardwareConcurrency}
            error={tried ? problems.hardwareConcurrency : undefined}
            onChange={(event) => patchBit({ hardwareConcurrency: event.target.value })}
          />
          <Input
            label={t('raccoon.form.deviceMemoryGb')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1–8"
            aria-invalid={!!problems.deviceMemory || undefined}
            value={bit.deviceMemory}
            error={tried ? problems.deviceMemory : undefined}
            onChange={(event) => patchBit({ deviceMemory: event.target.value })}
          />
          <SelectField
            label={t('raccoon.bitForm.resolutionSource')}
            value={bit.resolutionType}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '0', label: t('raccoon.bitForm.followComputer') },
              { value: '1', label: t('raccoon.bitForm.custom') },
            ]}
            onChange={(resolutionType) => patchBit({ resolutionType })}
          />
          <SelectField
            label={t('raccoon.bitForm.windowSizeLimit')}
            value={bit.windowSizeLimit}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '1', label: t('raccoon.bitForm.withinResolution') },
              { value: '0', label: t('raccoon.bitForm.unlimited') },
            ]}
            onChange={(windowSizeLimit) => patchBit({ windowSizeLimit })}
          />
          <Input
            label={t('raccoon.form.screenWidth')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder={t('raccoon.bitForm.followComputerHint')}
            aria-invalid={!!problems.screenWidth || undefined}
            value={bit.screenWidth}
            error={tried ? problems.screenWidth : undefined}
            onChange={(event) =>
              patchBit({
                screenWidth: event.target.value,
                resolutionType: bit.resolutionType || '1',
              })
            }
          />
          <Input
            label={t('raccoon.form.screenHeight')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder={t('raccoon.bitForm.followComputerHint')}
            aria-invalid={!!problems.screenHeight || undefined}
            value={bit.screenHeight}
            error={tried ? problems.screenHeight : undefined}
            onChange={(event) =>
              patchBit({
                screenHeight: event.target.value,
                resolutionType: bit.resolutionType || '1',
              })
            }
          />
          <SelectField
            label={t('raccoon.bitForm.displayScale')}
            value={bit.devicePixelRatio}
            options={ratioOptions}
            onChange={(devicePixelRatio) => patchBit({ devicePixelRatio })}
          />
          <SelectField
            label={t('raccoon.form.windowSize')}
            value={bit.viewport}
            options={viewports}
            onChange={(viewport) => patchBit({ viewport })}
          />
        </div>
      </Group>
      <Group title={t('raccoon.form.groupRegion')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('inlineEditor.timezoneLabel')}
            value={bit.timezone}
            options={timezones}
            onChange={(timezone) => patchBit({ timezone })}
          />
          <SelectField
            label={t('inlineEditor.languageLabel')}
            value={bit.locale}
            options={locales}
            onChange={(locale) => patchBit({ locale })}
          />
          <SelectField
            label={t('inlineEditor.uiLanguageLabel')}
            value={bit.isIpCreateDisplayLanguage}
            options={[
              { value: '', label: t('raccoon.bitForm.followSystem') },
              { value: '1', label: t('raccoon.bitForm.fromProxy') },
              { value: '0', label: t('raccoon.bitForm.custom') },
            ]}
            onChange={(isIpCreateDisplayLanguage) =>
              patchBit({ isIpCreateDisplayLanguage })
            }
          />
          <Input
            label={t('raccoon.bitForm.uiLanguageValue')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            placeholder={t('raccoon.bitForm.uiLanguageHint')}
            value={bit.displayLanguages}
            aria-invalid={!!problems.displayLanguages || undefined}
            error={tried ? problems.displayLanguages : undefined}
            onChange={(event) =>
              patchBit({
                displayLanguages: event.target.value,
                isIpCreateDisplayLanguage: bit.isIpCreateDisplayLanguage || '0',
              })
            }
          />
          <SelectField
            label="WebRTC"
            value={bit.webRtc}
            options={webRtcOptions}
            onChange={(webRtc) => patchBit({ webRtc })}
          />
          <SelectField
            label={t('raccoon.bitForm.geolocationPerm')}
            value={bit.position}
            options={[
              { value: '', label: t('raccoon.bitForm.auto') },
              { value: '0', label: t('raccoon.bitForm.ask') },
              { value: '1', label: t('raccoon.bitForm.allow') },
              { value: '2', label: t('raccoon.bitForm.block') },
            ]}
            onChange={(position) => patchBit({ position })}
          />
          <SelectField
            label={t('raccoon.bitForm.geolocationSource')}
            value={bit.isIpCreatePosition}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '1', label: t('raccoon.bitForm.fromProxyIp') },
              { value: '0', label: t('raccoon.bitForm.customCoords') },
            ]}
            onChange={(isIpCreatePosition) => patchBit({ isIpCreatePosition })}
          />
          <Input
            label={t('inlineEditor.latitudeLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder={t('raccoon.bitForm.latHint')}
            value={bit.lat}
            aria-invalid={!!problems.lat || undefined}
            error={tried ? problems.lat : undefined}
            onChange={(event) =>
              patchBit({
                lat: event.target.value,
                isIpCreatePosition: bit.isIpCreatePosition || '0',
              })
            }
          />
          <Input
            label={t('inlineEditor.longitudeLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder={t('raccoon.bitForm.lngHint')}
            value={bit.lng}
            aria-invalid={!!problems.lng || undefined}
            error={tried ? problems.lng : undefined}
            onChange={(event) =>
              patchBit({
                lng: event.target.value,
                isIpCreatePosition: bit.isIpCreatePosition || '0',
              })
            }
          />
          <Input
            label={t('inlineEditor.accuracyLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder={t('raccoon.bitForm.accuracyHint')}
            value={bit.precisionData}
            aria-invalid={!!problems.precisionData || undefined}
            error={tried ? problems.precisionData : undefined}
            onChange={(event) =>
              patchBit({
                precisionData: event.target.value,
                isIpCreatePosition: bit.isIpCreatePosition || '0',
              })
            }
          />
          <SelectField
            label={t('raccoon.bitForm.httpsErrors')}
            value={bit.ignoreHttpsErrors}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '1', label: t('raccoon.bitForm.ignore') },
              { value: '0', label: t('raccoon.bitForm.doNotIgnore') },
            ]}
            onChange={(ignoreHttpsErrors) => patchBit({ ignoreHttpsErrors })}
          />
        </div>
        {(problems.timezone || problems.locale) && tried && (
          <p className="m-0 text-help text-error-text">
            {problems.timezone ?? problems.locale}
          </p>
        )}
        <Switch
          label={t('raccoon.bitForm.matchGeo')}
          checked={bit.geoip}
          onChange={(geoip) => patchBit({ geoip })}
        />
      </Group>
      <Group title={t('raccoon.bitForm.groupNoise')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label="Canvas"
            value={bit.canvas}
            options={randomOff}
            onChange={(canvas) => patchBit({ canvas })}
          />
          <SelectField
            label="WebGL"
            value={bit.webgl}
            options={randomOff}
            onChange={(webgl) => patchBit({ webgl })}
          />
          <SelectField
            label={t('inlineEditor.noiseAudio')}
            value={bit.audioContext}
            options={randomOff}
            onChange={(audioContext) => patchBit({ audioContext })}
          />
          <SelectField
            label={t('inlineEditor.mediaDevicesHeading')}
            value={bit.mediaDevice}
            options={randomOff}
            onChange={(mediaDevice) => patchBit({ mediaDevice })}
          />
          <SelectField
            label={t('raccoon.bitForm.speechVoices')}
            value={bit.speechVoices}
            options={randomOff}
            onChange={(speechVoices) => patchBit({ speechVoices })}
          />
          <SelectField
            label={t('inlineEditor.noiseFonts')}
            value={bit.fontType}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '0', label: t('raccoon.bitForm.systemDefault') },
              { value: '2', label: t('raccoon.bitForm.random') },
            ]}
            onChange={(fontType) => patchBit({ fontType })}
          />
          <SelectField
            label="Do Not Track"
            value={bit.doNotTrack}
            options={defaultOnOff}
            onChange={(doNotTrack) => patchBit({ doNotTrack })}
          />
          <SelectField
            label="ClientRects"
            value={bit.clientRectNoiseEnabled}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '1', label: t('raccoon.bitForm.useMatched') },
              { value: '0', label: t('raccoon.bitForm.useComputer') },
            ]}
            onChange={(clientRectNoiseEnabled) => patchBit({ clientRectNoiseEnabled })}
          />
          <SelectField
            label={t('raccoon.bitForm.portScanProtect')}
            value={bit.portScanProtect}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '0', label: t('raccoon.bitForm.on') },
              { value: '1', label: t('raccoon.bitForm.off') },
            ]}
            onChange={(portScanProtect) => patchBit({ portScanProtect })}
          />
          <Switch
            label={t('raccoon.bitForm.randomFingerprintOnStart')}
            checked={bit.randomFingerprint}
            onChange={(randomFingerprint) => patchBit({ randomFingerprint })}
          />
        </div>
        <Input
          label={t('raccoon.bitForm.portAllowlist')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          placeholder={t('raccoon.bitForm.portAllowlistHint')}
          value={bit.portWhiteList}
          aria-invalid={!!problems.portWhiteList || undefined}
          error={tried ? problems.portWhiteList : undefined}
          onChange={(event) =>
            patchBit({
              portWhiteList: event.target.value,
              portScanProtect: bit.portScanProtect || '0',
            })
          }
        />
      </Group>
      <Group title={t('raccoon.bitForm.groupDeviceInfo')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.bitForm.groupDeviceInfo')}
            value={bit.deviceInfoEnabled}
            options={[
              { value: '', label: t('raccoon.bitForm.default') },
              { value: '1', label: t('raccoon.bitForm.custom') },
              { value: '0', label: t('raccoon.bitForm.useComputer') },
            ]}
            onChange={(deviceInfoEnabled) => patchBit({ deviceInfoEnabled })}
          />
          <Input
            label={t('raccoon.bitForm.computerName')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={batch}
            placeholder={
              batch ? t('profileForm.batchAutoUniqueField') : t('raccoon.form.autoGenerated')
            }
            value={batch ? '' : bit.computerName}
            aria-invalid={(!batch && !!problems.computerName) || undefined}
            error={!batch && tried ? problems.computerName : undefined}
            onChange={(event) => {
              if (!batch) {
                patchBit({
                  computerName: event.target.value,
                  deviceInfoEnabled: bit.deviceInfoEnabled || '1',
                })
              }
            }}
          />
          <Input
            label={t('raccoon.bitForm.macAddress')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={batch}
            placeholder={
              batch ? t('profileForm.batchAutoUniqueField') : t('raccoon.form.autoGenerated')
            }
            value={batch ? '' : bit.macAddr}
            aria-invalid={(!batch && !!problems.macAddr) || undefined}
            error={!batch && tried ? problems.macAddr : undefined}
            onChange={(event) => {
              if (!batch) {
                patchBit({
                  macAddr: event.target.value,
                  deviceInfoEnabled: bit.deviceInfoEnabled || '1',
                })
              }
            }}
          />
          <Input
            label={t('raccoon.bitForm.hostIp')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={batch}
            placeholder={
              batch ? t('profileForm.batchAutoUniqueField') : t('raccoon.bitForm.hostIpHint')
            }
            value={batch ? '' : bit.hostIp}
            aria-invalid={(!batch && !!problems.hostIp) || undefined}
            error={!batch && tried ? problems.hostIp : undefined}
            onChange={(event) => {
              if (!batch) {
                patchBit({
                  hostIp: event.target.value,
                  deviceInfoEnabled: bit.deviceInfoEnabled || '1',
                })
              }
            }}
          />
        </div>
      </Group>
      <Group title={t('raccoon.bitForm.groupTls')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.bitForm.sslDisable')}
            value={bit.disableSslCipherSuitesFlag}
            options={defaultOnOff}
            onChange={(disableSslCipherSuitesFlag) =>
              patchBit({ disableSslCipherSuitesFlag })
            }
          />
          <SelectField
            label={t('raccoon.bitForm.pluginFingerprint')}
            value={bit.enablePlugins}
            options={defaultOnOff}
            onChange={(enablePlugins) => patchBit({ enablePlugins })}
          />
        </div>
        <Textarea
          label={t('raccoon.bitForm.sslSuitesValue')}
          technical
          maxLength={1024}
          value={bit.disableSslCipherSuites}
          error={tried ? problems.disableSslCipherSuites : undefined}
          onChange={(event) =>
            patchBit({
              disableSslCipherSuites: event.target.value,
              disableSslCipherSuitesFlag: bit.disableSslCipherSuitesFlag || '1',
            })
          }
        />
        <Textarea
          label={t('raccoon.bitForm.pluginList')}
          technical
          maxLength={8192}
          value={bit.plugins}
          error={tried ? problems.plugins : undefined}
          onChange={(event) =>
            patchBit({
              plugins: event.target.value,
              enablePlugins: bit.enablePlugins || '1',
            })
          }
        />
      </Group>
    </div>
  )
}
