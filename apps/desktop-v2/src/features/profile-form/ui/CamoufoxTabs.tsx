import { useId, useState, type ReactNode, type RefObject } from 'react'
import { Input, Switch } from '@proxyshard/shardx-ui-kit'
import { PropertySheet } from '../../../shared/ui/peek'
import { SelectField } from '../../../shared/ui/SelectField'
import { AUTO_LANG, AUTO_TZ, LOCALES, TIMEZONES } from '../../../shared/constants'
import { useT } from '../../../shared/i18n'
import { teamRefusal } from '../../../entities/space'
import { useWorkspace } from '../../../raccoon/store'
import {
  addTagName,
  patchCamoufox,
  patchDraft,
  patchForm,
  problemsOf,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'
import { BatchBasicsHeader } from './BatchBasicsHeader'
import { FolderField } from './FolderField'
import { ColorRow, NotesRow } from './fields'
import { TagsField } from './TagsField'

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

export function CamoufoxBasicsTab({
  draft,
  nameRef,
}: {
  draft: ProfileFormDraft
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const batch = useProfileForm((s) => s.batch)
  const keep = useProfileForm((s) => s.saved?.folder)
  const state = useWorkspace()
  const [blurred, setBlurred] = useState(false)
  const problems = problemsOf(draft, { batch })
  const camoufox = draft.camoufox!
  const installed = state.camoufoxKernels?.installed.map((item) => item.version) ?? []
  const baseOptions = [
    ...(mode === 'create'
      ? [{ value: '__latest', label: t('raccoon.form.latestStable') }]
      : []),
    ...installed.map((version) => ({ value: version, label: version })),
  ]
  const kernelOptions = baseOptions.some((option) => option.value === camoufox.kernel)
    ? baseOptions
    : camoufox.kernel
      ? [...baseOptions, { value: camoufox.kernel, label: camoufox.kernel }]
      : baseOptions

  return (
    <div className="flex flex-col gap-4">
      {batch ? (
        <BatchBasicsHeader countRef={nameRef} />
      ) : (
        <Input
          ref={nameRef}
          label={t('profileForm.name')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          required
          maxLength={40}
          aria-invalid={!!problems.name || undefined}
          value={draft.form.name}
          error={problems.name && (blurred || tried) ? problems.name : undefined}
          onChange={(event) => patchForm({ name: event.target.value })}
          onBlur={() => setBlurred(true)}
        />
      )}
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          <div className="flex flex-col gap-[2px]">
            <FolderField
              value={draft.folder}
              keep={keep}
              onChange={(folder) => patchDraft({ folder })}
            />
            <TagsField
              value={draft.tagIds}
              newNames={draft.newTags}
              onChange={(tagIds) => patchDraft({ tagIds })}
              onNewNamesChange={(newTags) => patchDraft({ newTags })}
              onCreate={teamRefusal('create') ? undefined : addTagName}
            />
          </div>
          <ColorRow value={draft.form.color} onChange={(color) => patchForm({ color })} />
          <NotesRow value={draft.form.notes} onChange={(notes) => patchForm({ notes })} />
        </div>
      </PropertySheet>
      <SelectField
        label={t('raccoon.profileDetails.engineVersion')}
        value={camoufox.kernel}
        disabled={mode === 'edit'}
        options={kernelOptions}
        onChange={(kernel) => {
          if (mode === 'create') patchCamoufox({ kernel })
        }}
      />
      {mode === 'create' && problems.camoufox?.kernel && (
        <p className="m-0 text-help text-error-text">{problems.camoufox.kernel}</p>
      )}
      <Input
        label={t('raccoon.form.startUrl')}
        inputSize="xsmall"
        wrapperClassName="gap-[6px]"
        inputMode="url"
        placeholder="https://example.com"
        aria-invalid={!!problems.camoufox?.startUrl || undefined}
        value={camoufox.startUrl}
        error={tried ? problems.camoufox?.startUrl : undefined}
        onChange={(event) => patchCamoufox({ startUrl: event.target.value })}
      />
      <Switch
        label={t('raccoon.camoufoxForm.ublockLabel')}
        checked={camoufox.ublockOrigin}
        onChange={(ublockOrigin) => patchCamoufox({ ublockOrigin })}
      />
      <p className="m-0 text-help text-text-soft-400">
        {t('raccoon.camoufoxForm.basicsHelp')}
      </p>
    </div>
  )
}

export function CamoufoxFingerprintTab({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const batch = useProfileForm((s) => s.batch)
  const problems = problemsOf(draft, { batch }).camoufox ?? {}
  const camoufox = draft.camoufox!

  const operatingSystems = [
    { value: 'host' as const, label: t('raccoon.otherForm.followHostOs') },
    { value: 'windows' as const, label: 'Windows' },
    { value: 'macos' as const, label: 'macOS' },
    { value: 'linux' as const, label: 'Linux' },
  ]
  const viewports = [
    { value: 'default' as const, label: t('raccoon.form.viewportDefault') },
    { value: '1440x900' as const, label: '1440 × 900' },
    { value: '1920x1080' as const, label: '1920 × 1080' },
  ]
  const dprOptions = [
    { value: '' as const, label: t('raccoon.camoufoxForm.dprAuto') },
    { value: '1' as const, label: '1x' },
    { value: '1.5' as const, label: '1.5x' },
    { value: '2' as const, label: '2x' },
  ]
  const webrtcOptions = [
    { value: 'auto' as const, label: t('raccoon.camoufoxForm.webrtcAuto') },
    { value: 'block' as const, label: t('raccoon.camoufoxForm.webrtcBlock') },
  ]
  const canvasOptions = [
    { value: 'auto' as const, label: t('raccoon.camoufoxForm.canvasAuto') },
    { value: 'on' as const, label: t('raccoon.camoufoxForm.canvasOn') },
    { value: 'off' as const, label: t('raccoon.camoufoxForm.canvasOff') },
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
  const timezones = timezoneOptions.some((option) => option.value === camoufox.timezone)
    ? timezoneOptions
    : [{ value: camoufox.timezone, label: camoufox.timezone }, ...timezoneOptions]
  const locales = localeOptions.some((option) => option.value === camoufox.locale)
    ? localeOptions
    : [{ value: camoufox.locale, label: camoufox.locale }, ...localeOptions]

  return (
    <div className="flex flex-col gap-6">
      <Group title={t('raccoon.otherForm.groupIdentityHardware')}>
        {batch && (
          <p data-batch-fingerprint-note className="m-0 text-help text-text-sub-600">
            {t('profileForm.batchSeedFingerprintNote')}
          </p>
        )}
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.otherForm.osIdentity')}
            value={camoufox.operatingSystem}
            disabled={mode === 'edit'}
            options={operatingSystems}
            onChange={(operatingSystem) => {
              if (mode === 'create') patchCamoufox({ operatingSystem })
            }}
          />
          <Input
            label={t('raccoon.form.fingerprintSeed')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            disabled={mode === 'edit' || batch}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : mode === 'create'
                  ? t('raccoon.form.autoGenerated')
                  : undefined
            }
            aria-invalid={(!batch && !!problems.seed) || undefined}
            value={batch ? '' : camoufox.seed}
            error={!batch && tried ? problems.seed : undefined}
            onChange={(event) => {
              if (!batch) patchCamoufox({ seed: event.target.value })
            }}
          />
          <Input
            label={t('inlineEditor.cpuLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            disabled={mode === 'edit'}
            placeholder={
              mode === 'create'
                ? t('raccoon.otherForm.cpuCoresCreateHint')
                : t('raccoon.otherForm.unspecified')
            }
            aria-invalid={!!problems.cpuCores || undefined}
            value={camoufox.cpuCores}
            error={tried ? problems.cpuCores : undefined}
            onChange={(event) => patchCamoufox({ cpuCores: event.target.value })}
          />
          <SelectField
            label={t('raccoon.form.windowSize')}
            value={camoufox.viewport}
            options={viewports}
            onChange={(viewport) => patchCamoufox({ viewport })}
          />
          <Input
            label={t('raccoon.camoufoxForm.webglVendor')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={mode === 'edit' || batch}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : t('raccoon.camoufoxForm.autoFromOsSeed')
            }
            aria-invalid={(!batch && !!problems.webglVendor) || undefined}
            value={batch ? '' : camoufox.webglVendor}
            error={!batch && tried ? problems.webglVendor : undefined}
            onChange={(event) => {
              if (!batch) patchCamoufox({ webglVendor: event.target.value })
            }}
          />
          <Input
            label={t('raccoon.camoufoxForm.webglRenderer')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            disabled={mode === 'edit' || batch}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : t('raccoon.camoufoxForm.autoFromOsSeed')
            }
            aria-invalid={(!batch && !!problems.webglRenderer) || undefined}
            value={batch ? '' : camoufox.webglRenderer}
            error={!batch && tried ? problems.webglRenderer : undefined}
            onChange={(event) => {
              if (!batch) patchCamoufox({ webglRenderer: event.target.value })
            }}
          />
        </div>
        {mode === 'edit' && (
          <p className="m-0 text-help text-text-soft-400">
            {t('raccoon.camoufoxForm.immutableOnEdit')}
          </p>
        )}
      </Group>

      <Group title={t('raccoon.camoufoxForm.groupScreenPrivacy')}>
        <div className="grid grid-cols-3 gap-[12px]">
          <Input
            label={t('raccoon.camoufoxForm.screenWidth')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1920"
            aria-invalid={!!problems.screenWidth || undefined}
            value={camoufox.screenWidth}
            error={tried ? problems.screenWidth : undefined}
            onChange={(event) => patchCamoufox({ screenWidth: event.target.value })}
          />
          <Input
            label={t('raccoon.camoufoxForm.screenHeight')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="1080"
            aria-invalid={!!problems.screenHeight || undefined}
            value={camoufox.screenHeight}
            error={tried ? problems.screenHeight : undefined}
            onChange={(event) => patchCamoufox({ screenHeight: event.target.value })}
          />
          <SelectField
            label={t('raccoon.camoufoxForm.dprLabel')}
            value={camoufox.devicePixelRatio}
            options={dprOptions}
            onChange={(devicePixelRatio) => patchCamoufox({ devicePixelRatio })}
          />
        </div>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label="WebRTC"
            value={camoufox.webrtc}
            options={webrtcOptions}
            onChange={(webrtc) => patchCamoufox({ webrtc })}
          />
          <SelectField
            label={t('raccoon.camoufoxForm.canvasNoiseLabel')}
            value={camoufox.canvasNoise}
            options={canvasOptions}
            onChange={(canvasNoise) => patchCamoufox({ canvasNoise })}
          />
        </div>
        <div className="flex flex-col gap-2.5">
          <Switch
            label={t('raccoon.camoufoxForm.fontSpacingSeedLabel')}
            checked={camoufox.fontSpacingSeed}
            onChange={(fontSpacingSeed) => patchCamoufox({ fontSpacingSeed })}
          />
          <Switch
            label="Do Not Track"
            checked={camoufox.doNotTrack}
            onChange={(doNotTrack) => patchCamoufox({ doNotTrack })}
          />
          <Switch
            label={t('raccoon.camoufoxForm.gpcLabel')}
            checked={camoufox.globalPrivacyControl}
            onChange={(globalPrivacyControl) => patchCamoufox({ globalPrivacyControl })}
          />
        </div>
      </Group>

      <Group title={t('raccoon.form.groupRegion')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('inlineEditor.timezoneLabel')}
            value={camoufox.timezone}
            options={timezones}
            onChange={(timezone) => patchCamoufox({ timezone })}
          />
          <SelectField
            label={t('inlineEditor.languageLabel')}
            value={camoufox.locale}
            options={locales}
            onChange={(locale) => patchCamoufox({ locale })}
          />
        </div>
        {tried && (problems.timezone || problems.locale) && (
          <p className="m-0 text-help text-error-text">
            {problems.timezone ?? problems.locale}
          </p>
        )}
        <Switch
          label={t('raccoon.otherForm.matchGeo')}
          checked={camoufox.geoip}
          onChange={(geoip) => patchCamoufox({ geoip })}
        />
        <div className="grid grid-cols-3 gap-[12px]">
          <Input
            label={t('raccoon.camoufoxForm.latitudeLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder="40.7128"
            aria-invalid={!!problems.latitude || undefined}
            value={camoufox.latitude}
            error={tried ? problems.latitude : undefined}
            onChange={(event) => patchCamoufox({ latitude: event.target.value })}
          />
          <Input
            label={t('raccoon.camoufoxForm.longitudeLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder="-74.0060"
            aria-invalid={!!problems.longitude || undefined}
            value={camoufox.longitude}
            error={tried ? problems.longitude : undefined}
            onChange={(event) => patchCamoufox({ longitude: event.target.value })}
          />
          <Input
            label={t('raccoon.camoufoxForm.accuracyLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="50"
            aria-invalid={!!problems.accuracy || undefined}
            value={camoufox.accuracy}
            error={tried ? problems.accuracy : undefined}
            onChange={(event) => patchCamoufox({ accuracy: event.target.value })}
          />
        </div>
      </Group>
    </div>
  )
}
