import { useEffect, useState } from 'react'
import { Button, Input, Switch, Textarea } from '@proxyshard/shardx-ui-kit'
import { useT } from '../shared/i18n'
import { SelectField } from '../shared/ui/SelectField'
import {
  applyNativeProfileTemplate,
  nativeFormProblem,
  saveNativeProfileTemplateFromForm,
} from './profile-form-adapter'
import { useNativeForm } from './native-form-state'
import { useWorkspace } from './store'
import { useProfileForm } from '../features/profile-form/model/useProfileForm'
import { launchArgsProblem, riskyLaunchArgs } from './launch-args'
import { openNativeSaveTemplateFromForm } from './SaveTemplateDialog'
import { useNativeSettings } from './settings-store'
import { nativeApi } from './api'

export function NativeKernelField() {
  const t = useT()
  const state = useWorkspace()
  const context = useNativeForm()
  const installed = state.kernels?.installed
  useEffect(() => {
    if (!context.kernelVersion && installed?.[0])
      useNativeForm.setState({ kernelVersion: installed[0].version })
  }, [context.kernelVersion, installed])
  return (
    <div className="flex flex-col gap-1">
      <SelectField
        label={t('raccoon.bitForm.engineType')}
        value={context.kernelVersion}
        onChange={(kernelVersion) => useNativeForm.setState({ kernelVersion })}
        placeholder={
          installed?.length
            ? t('raccoon.formFields.selectInstalledEngine')
            : t('raccoon.formFields.prepareLatestOnSave')
        }
        options={(installed ?? []).map((kernel) => ({
          value: kernel.version,
          label: kernel.version,
        }))}
      />
      {installed?.length === 0 && (
        <p className="m-0 text-help text-text-soft-400">
          {t('raccoon.formFields.noEngineYetNote')}
        </p>
      )}
    </div>
  )
}

export function NativeFormStatus() {
  const t = useT()
  const state = useWorkspace()
  const context = useNativeForm()
  const [cancelling, setCancelling] = useState(false)
  if (context.kernelPreparing) {
    const download = state.kernels?.download
    const label =
      download?.phase === 'downloading' && download.percent !== null
        ? t('raccoon.formFields.preparingEnginePercent', {
            percent: download.percent.toFixed(0),
          })
        : t('raccoon.formFields.preparingEngine')
    return (
      <span className="flex items-center gap-2">
        <span role="status">{label}</span>
        <Button
          size="xsmall"
          variant="neutral"
          mode="stroke"
          disabled={cancelling}
          isLoading={cancelling}
          onClick={() => {
            setCancelling(true)
            void nativeApi
              .call('shardbrowser_kernel_cancel')
              .catch(() => {})
              .finally(() => setCancelling(false))
          }}
        >
          {t('raccoon.formFields.cancelPrepare')}
        </Button>
      </span>
    )
  }
  const problem = nativeFormProblem()
  return problem ? <span role="status">{problem}</span> : null
}

export function NativeStartUrlField() {
  const t = useT()
  const startUrl = useNativeForm((state) => state.startUrl)
  return (
    <Input
      label={t('raccoon.formFields.startUrlOptional')}
      inputSize="xsmall"
      wrapperClassName="gap-[6px]"
      value={startUrl}
      placeholder={t('raccoon.formFields.startUrlPlaceholder')}
      onChange={(event) => useNativeForm.setState({ startUrl: event.target.value })}
    />
  )
}

export function NativeExtraLaunchArgsField() {
  const t = useT()
  const extraLaunchArgs = useNativeForm((state) => state.extraLaunchArgs)
  const allowlist = useNativeSettings(
    (state) => state.value?.shardbrowserLaunchArgAllowlist ?? '',
  )
  const problem = launchArgsProblem(extraLaunchArgs, allowlist)
  const risky = riskyLaunchArgs(extraLaunchArgs)
  return (
    <div className="flex flex-col gap-1">
      <Textarea
        aria-label={t('raccoon.formFields.extraStartArgsLabel')}
        label={t('settings.extraArgsTitle')}
        rows={3}
        className="mono"
        spellCheck={false}
        maxLength={8192}
        value={extraLaunchArgs}
        placeholder="--disable-background-timer-throttling"
        error={problem ?? undefined}
        onChange={(event) =>
          useNativeForm.setState({ extraLaunchArgs: event.target.value })
        }
      />
      <p className="m-0 text-help text-text-soft-400">
        {t('raccoon.formFields.extraStartArgsHelp')}
      </p>
      {!problem && risky.length > 0 && (
        <p className="m-0 text-help text-warning-text">
          {t('raccoon.formFields.riskyArgsWarning', {
            flags: risky.map((item) => item.flag).join(', '),
          })}
        </p>
      )}
    </div>
  )
}

export function NativeProfileTemplateControls({
  onSaved,
}: {
  onSaved?: () => void
} = {}) {
  const t = useT()
  const context = useNativeForm()
  const mode = useProfileForm((state) => state.mode)
  const draft = useProfileForm((state) => state.draft)
  const [name, setName] = useState('')
  const [isDefault, setIsDefault] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!draft) return null
  const suggestedName = t('raccoon.presets.suggestedName', {
    name: draft.form.name.trim() || 'Profile',
  })
  const templateOptions = context.templates.map((template) => ({
    value: template.id,
    label: template.isDefault
      ? t('raccoon.presets.optionDefault', { name: template.name })
      : template.name,
  }))

  async function apply(templateId: string) {
    setError(null)
    try {
      await applyNativeProfileTemplate(templateId)
      onSaved?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function save() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await saveNativeProfileTemplateFromForm(name.trim() || suggestedName, isDefault)
      setName('')
      setIsDefault(false)
      onSaved?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label={t('raccoon.presets.sectionLabel')} className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui font-medium text-text-strong-950">
          {t('raccoon.presets.sectionLabel')}
        </span>
        <Button
          type="button"
          variant="neutral"
          mode="link"
          size="3xsmall"
          disabled={busy}
          onClick={() => {
            onSaved?.()
            void openNativeSaveTemplateFromForm()
          }}
        >
          {t('commands.saveAsTemplate')}
        </Button>
      </div>
      {mode === 'create' && (
        <SelectField
          label={t('raccoon.presets.chooseToApply')}
          value={context.selectedTemplateId}
          options={templateOptions}
          placeholder={
            templateOptions.length
              ? t('raccoon.presets.chooseToApply')
              : t('raccoon.presets.noneInWorkspace')
          }
          disabled={busy || templateOptions.length === 0}
          onChange={(templateId) => void apply(templateId)}
        />
      )}
      <div className="flex flex-col gap-2">
        <Input
          aria-label={t('raccoon.presets.saveAsNameLabel')}
          inputSize="xsmall"
          value={name}
          maxLength={64}
          placeholder={suggestedName}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex h-[28px] items-center gap-2 text-help text-text-sub-600">
            <Switch checked={isDefault} disabled={busy} onChange={setIsDefault} />
            {t('raccoon.presets.setDefault')}
          </label>
          <Button
            type="button"
            size="xsmall"
            variant="neutral"
            mode="stroke"
            disabled={busy}
            isLoading={busy}
            onClick={() => void save()}
          >
            {t('raccoon.presets.saveAsPreset')}
          </Button>
        </div>
      </div>
      <p className="m-0 text-help text-text-soft-400">
        {t('raccoon.presets.controlsHelp')}
      </p>
      {error && (
        <p role="alert" className="m-0 text-help text-error-text">
          {error}
        </p>
      )}
    </section>
  )
}
