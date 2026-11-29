import { useId, useState, type ReactNode, type RefObject } from 'react'
import { Input, Switch } from '@proxyshard/shardx-ui-kit'
import { PropertySheet } from '../../../shared/ui/peek'
import { SelectField } from '../../../shared/ui/SelectField'
import { AUTO_LANG, AUTO_TZ, LOCALES, TIMEZONES } from '../../../shared/constants'
import { useT } from '../../../shared/i18n'
import { teamRefusal } from '../../../entities/space'
import { useOtherProviderForm } from '../../../raccoon/other-provider-form-adapter'
import {
  addTagName,
  patchAdspower,
  patchAlias,
  patchDraft,
  patchForm,
  problemsOf,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'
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

export function AdspowerBasicsTab({
  draft,
  nameRef,
}: {
  draft: ProfileFormDraft
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const keep = useProfileForm((s) => s.saved?.folder)
  const [blurred, setBlurred] = useState(false)
  const problems = problemsOf(draft)
  const adspower = draft.adspower!
  return (
    <div className="flex flex-col gap-4">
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
      <Input
        label={t('raccoon.form.startUrl')}
        inputSize="xsmall"
        wrapperClassName="gap-[6px]"
        inputMode="url"
        placeholder="https://example.com"
        aria-invalid={!!problems.adspower?.startUrl || undefined}
        value={adspower.startUrl}
        error={tried ? problems.adspower?.startUrl : undefined}
        onChange={(event) => patchAdspower({ startUrl: event.target.value })}
      />
      <p className="m-0 text-help text-text-soft-400">
        {t('raccoon.otherForm.adspowerHelp')}
      </p>
    </div>
  )
}

export function AliasBasicsTab({
  draft,
  nameRef,
}: {
  draft: ProfileFormDraft
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const keep = useProfileForm((s) => s.saved?.folder)
  const aliasKernels = useOtherProviderForm((s) => s.aliasKernels)
  const [blurred, setBlurred] = useState(false)
  const problems = problemsOf(draft)
  const alias = draft.alias!
  const installed = aliasKernels[alias.aliasEngine] ?? []
  const kernelOptions = installed.map((version) => ({
    value: version,
    label: version,
  }))
  const shownKernelOptions = !alias.kernel
    ? kernelOptions
    : kernelOptions.some((option) => option.value === alias.kernel)
      ? kernelOptions
      : [...kernelOptions, { value: alias.kernel, label: alias.kernel }]

  return (
    <div className="flex flex-col gap-4">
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
      <div className="grid grid-cols-2 gap-[12px]">
        <SelectField
          label={t('raccoon.otherForm.engineType')}
          value={alias.aliasEngine}
          disabled={mode === 'edit'}
          options={[
            { value: 'chromium' as const, label: 'Chromium' },
            { value: 'firefox' as const, label: 'Firefox' },
          ]}
          onChange={(aliasEngine) => {
            if (mode !== 'create') return
            const nextInstalled = aliasKernels[aliasEngine] ?? []
            patchAlias({ aliasEngine, kernel: nextInstalled[0] ?? '' })
          }}
        />
        <SelectField
          label={t('raccoon.otherForm.installedEngineVersion')}
          value={alias.kernel}
          disabled={mode === 'edit' || shownKernelOptions.length === 0}
          options={shownKernelOptions}
          placeholder={
            shownKernelOptions.length
              ? t('raccoon.form.selectEngineVersion')
              : t('raccoon.otherForm.downloadInLabFirst')
          }
          onChange={(kernel) => {
            if (mode === 'create') patchAlias({ kernel })
          }}
        />
      </div>
      {mode === 'create' && problems.alias?.kernel && (
        <p className="m-0 text-help text-error-text">{problems.alias.kernel}</p>
      )}
      {alias.aliasEngine === 'firefox' && (
        <p className="m-0 text-help text-text-soft-400">
          {t('raccoon.otherForm.firefoxNoCdp')}
        </p>
      )}
      <Input
        label={t('raccoon.form.startUrl')}
        inputSize="xsmall"
        wrapperClassName="gap-[6px]"
        inputMode="url"
        placeholder="https://example.com"
        aria-invalid={!!problems.alias?.startUrl || undefined}
        value={alias.startUrl}
        error={tried ? problems.alias?.startUrl : undefined}
        onChange={(event) => patchAlias({ startUrl: event.target.value })}
      />
    </div>
  )
}

export function AliasFingerprintTab({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const problems = problemsOf(draft).alias ?? {}
  const alias = draft.alias!
  const viewports = [
    { value: 'default' as const, label: t('raccoon.form.viewportDefault') },
    { value: '1440x900' as const, label: '1440 × 900' },
    { value: '1920x1080' as const, label: '1920 × 1080' },
  ]
  const operatingSystems = [
    { value: 'host' as const, label: t('raccoon.otherForm.followHostOs') },
    { value: 'windows' as const, label: 'Windows' },
    { value: 'macos' as const, label: 'macOS' },
    { value: 'linux' as const, label: 'Linux' },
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
  const timezones = timezoneOptions.some((option) => option.value === alias.timezone)
    ? timezoneOptions
    : [{ value: alias.timezone, label: alias.timezone }, ...timezoneOptions]
  const locales = localeOptions.some((option) => option.value === alias.locale)
    ? localeOptions
    : [{ value: alias.locale, label: alias.locale }, ...localeOptions]

  return (
    <div className="flex flex-col gap-6">
      <Group title={t('raccoon.otherForm.groupIdentityHardware')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.otherForm.osIdentity')}
            value={alias.operatingSystem}
            disabled={mode === 'edit'}
            options={operatingSystems}
            onChange={(operatingSystem) => {
              if (mode === 'create') patchAlias({ operatingSystem })
            }}
          />
          <SelectField
            label={t('raccoon.form.windowSize')}
            value={alias.viewport}
            options={viewports}
            onChange={(viewport) => patchAlias({ viewport })}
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
            value={alias.cpuCores}
            error={tried ? problems.cpuCores : undefined}
            onChange={(event) => patchAlias({ cpuCores: event.target.value })}
          />
          <Input
            label={t('raccoon.form.fingerprintSeed')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            disabled={mode === 'edit'}
            placeholder={mode === 'create' ? t('raccoon.form.autoGenerated') : undefined}
            aria-invalid={!!problems.seed || undefined}
            value={alias.seed}
            error={tried ? problems.seed : undefined}
            onChange={(event) => patchAlias({ seed: event.target.value })}
          />
        </div>
        {mode === 'edit' && (
          <p className="m-0 text-help text-text-soft-400">
            {t('raccoon.otherForm.immutableOnEdit')}
          </p>
        )}
      </Group>
      <Group title={t('raccoon.form.groupRegion')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('inlineEditor.timezoneLabel')}
            value={alias.timezone}
            options={timezones}
            onChange={(timezone) => patchAlias({ timezone })}
          />
          <SelectField
            label={t('inlineEditor.languageLabel')}
            value={alias.locale}
            options={locales}
            onChange={(locale) => patchAlias({ locale })}
          />
        </div>
        {tried && (problems.timezone || problems.locale) && (
          <p className="m-0 text-help text-error-text">
            {problems.timezone ?? problems.locale}
          </p>
        )}
        <Switch
          label={t('raccoon.otherForm.matchGeo')}
          checked={alias.geoip}
          onChange={(geoip) => patchAlias({ geoip })}
        />
      </Group>
    </div>
  )
}
