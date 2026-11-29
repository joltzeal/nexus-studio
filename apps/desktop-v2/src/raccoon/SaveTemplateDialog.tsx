import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { Checkbox, DialogModal, Input } from '@proxyshard/shardx-ui-kit'
import type {
  BrowserProfileTemplate,
  BrowserProfileTemplateSettings,
} from '@nexus/contracts/browser'
import { fromStored, useProfile } from '../entities/profile'
import { clean, nextTagColor, settleNativeTagWrites, useTags } from '../entities/tag'
import { useProfileForm } from '../features/profile-form/model/useProfileForm'
import { commitFocusedField } from '../shared/lib/commitField'
import { t, useT } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { SelectField } from '../shared/ui/SelectField'
import { nativeApi, nativeError } from './api'
import { nativeFingerprintApi } from './fingerprint-api'
import { launchArgsProblem } from './launch-args'
import { useNativeForm } from './native-form-state'
import { nativeProfileTemplateApi } from './profile-template-api'
import {
  templateSettingsFromForm,
  templateSourceOsFromUserAgent,
} from './profile-template-preset'
import { useNativeSettings } from './settings-store'
import { workspace } from './store'
import { nativeTagApi } from './tag-api'

type FingerprintSourceChoice = 'library' | 'os'

type SaveTemplateState = {
  open: boolean
  session: number
  connectionId: string | null
  name: string
  isDefault: boolean
  sourceChoice: FingerprintSourceChoice
  sourcePresetId: string | null
  sourcePresetLabel: string | null
  sourceOs: BrowserProfileTemplate['sourceOs']
  folderId: string | null
  tagIds: string[]
  pendingNewTags: string[]
  settings: BrowserProfileTemplateSettings | null
  templates: BrowserProfileTemplate[]
  fromForm: boolean
  loading: boolean
  saving: boolean
  error: string | null
  revision: number
}

export const useSaveTemplateDialog = create<SaveTemplateState>(() => ({
  open: false,
  session: 0,
  connectionId: null,
  name: '',
  isDefault: false,
  sourceChoice: 'library',
  sourcePresetId: null,
  sourcePresetLabel: null,
  sourceOs: null,
  folderId: null,
  tagIds: [],
  pendingNewTags: [],
  settings: null,
  templates: [],
  fromForm: false,
  loading: false,
  saving: false,
  error: null,
  revision: 0,
}))

function nextTemplateName(
  baseName: string,
  templates: readonly BrowserProfileTemplate[],
): string {
  const taken = new Set(templates.map((row) => row.name.trim().toLocaleLowerCase()))
  const initial = t('raccoon.presets.suggestedName', {
    name: baseName.trim() || 'Profile',
  }).slice(0, 64)
  if (!taken.has(initial.toLocaleLowerCase())) return initial
  for (let index = 2; index < 1000; index++) {
    const suffix = ` ${index}`
    const candidate = `${initial.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate
  }
  return initial
}

export function closeNativeSaveTemplateDialog() {
  if (useSaveTemplateDialog.getState().saving) return
  useSaveTemplateDialog.setState((state) => ({
    open: false,
    session: state.session + 1,
    loading: false,
    saving: false,
    error: null,
  }))
}

export async function openNativeSaveTemplateFromProfile(
  profileId: string,
): Promise<void> {
  const profile = workspace.state.profiles.find((row) => row.id === profileId)
  if (!profile) {
    toast.err(t('raccoon.commandPolicy.profileMissing'))
    return
  }
  if (profile.providerId !== 'shardbrowser') {
    toast.err(t('raccoon.commandPolicy.managedWorkspaceOnly'))
    return
  }
  if (profile.protected) {
    toast.err(t('raccoon.presets.removePasswordFirst'))
    return
  }
  const extraArgs =
    typeof profile.settings.extraLaunchArgs === 'string'
      ? profile.settings.extraLaunchArgs
      : ''
  const allowlist =
    useNativeSettings.getState().value?.shardbrowserLaunchArgAllowlist ?? ''
  const argsProblem = launchArgsProblem(extraArgs, allowlist)
  if (argsProblem) {
    toast.err(argsProblem)
    return
  }

  const session = useSaveTemplateDialog.getState().session + 1
  const connectionId = profile.connectionId
  useSaveTemplateDialog.setState({
    open: true,
    session,
    connectionId,
    name: '',
    isDefault: false,
    sourceChoice: 'library',
    sourcePresetId: null,
    sourcePresetLabel: null,
    sourceOs: null,
    folderId: profile.groupId,
    tagIds: [],
    pendingNewTags: [],
    settings: null,
    templates: [],
    fromForm: false,
    loading: true,
    saving: false,
    error: null,
  })

  try {
    const [templates, tags, fingerprints, rawConfig] = await Promise.all([
      nativeProfileTemplateApi.list(connectionId),
      nativeTagApi.list(connectionId),
      useProfile.getState().fingerprints.length > 0
        ? Promise.resolve(useProfile.getState().fingerprints)
        : nativeFingerprintApi.list().catch(() => []),
      nativeApi.call('shardbrowser_profile_config', {
        connectionId,
        id: profile.id,
      }),
    ])
    if (useSaveTemplateDialog.getState().session !== session) return
    const config = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
    const form = fromStored(config)
    form.camera_source = profile.settings.shardbrowserCamera ?? 'inherit'
    const sourcePresetId = form.gpu_preset_id || null
    const sourcePresetLabel = sourcePresetId
      ? (fingerprints.find((fp) => fp.id === sourcePresetId)?.label ?? sourcePresetId)
      : null
    const sourceOs = templateSourceOsFromUserAgent(form.user_agent)
    useSaveTemplateDialog.setState({
      name: nextTemplateName(profile.name, templates),
      isDefault: templates.length === 0,
      sourceChoice: sourcePresetId ? 'library' : 'os',
      sourcePresetId,
      sourcePresetLabel,
      sourceOs,
      tagIds: tags.by_profile[profile.id] ?? [],
      settings: templateSettingsFromForm(form, extraArgs),
      templates,
      loading: false,
    })
  } catch (cause) {
    if (useSaveTemplateDialog.getState().session !== session) return
    useSaveTemplateDialog.setState({
      loading: false,
      error: nativeError(cause).message,
    })
  }
}

export async function openNativeSaveTemplateFromForm(): Promise<void> {
  const context = useNativeForm.getState()
  const draft = useProfileForm.getState().draft
  if (!draft || !context.connectionId) return
  const allowlist =
    useNativeSettings.getState().value?.shardbrowserLaunchArgAllowlist ?? ''
  const argsProblem = launchArgsProblem(context.extraLaunchArgs, allowlist)
  if (argsProblem) {
    toast.err(argsProblem)
    return
  }

  const session = useSaveTemplateDialog.getState().session + 1
  const connectionId = context.connectionId
  const folderId = draft.folder
    ? (workspace.state.folders.find((row) => row.name === draft.folder)?.id ?? null)
    : null
  const sourcePresetId = draft.form.gpu_preset_id || null
  const sourcePresetLabel = sourcePresetId
    ? (useProfile.getState().fingerprints.find((fp) => fp.id === sourcePresetId)?.label ??
      sourcePresetId)
    : null
  const sourceOs = templateSourceOsFromUserAgent(draft.form.user_agent)
  const settings = templateSettingsFromForm(draft.form, context.extraLaunchArgs)

  useSaveTemplateDialog.setState({
    open: true,
    session,
    connectionId,
    name: nextTemplateName(draft.form.name, context.templates),
    isDefault: context.templates.length === 0,
    sourceChoice: sourcePresetId ? 'library' : 'os',
    sourcePresetId,
    sourcePresetLabel,
    sourceOs,
    folderId,
    tagIds: [...draft.tagIds],
    pendingNewTags: [...draft.newTags],
    settings,
    templates: context.templates,
    fromForm: true,
    loading: false,
    saving: false,
    error: null,
  })

  try {
    const templates = await nativeProfileTemplateApi.list(connectionId)
    if (useSaveTemplateDialog.getState().session !== session) return
    useSaveTemplateDialog.setState((current) => ({
      templates,
      name: current.name || nextTemplateName(draft.form.name, templates),
    }))
  } catch {
    /* keep the form's cached template list */
  }
}

async function submitSaveTemplate(): Promise<void> {
  const state = useSaveTemplateDialog.getState()
  if (state.saving || state.loading || !state.connectionId || !state.settings) return
  const trimmed = state.name.trim()
  if (!trimmed) {
    useSaveTemplateDialog.setState({ error: t('raccoon.presets.enterPresetName') })
    return
  }
  const clash = state.templates.some(
    (row) => row.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
  )
  if (clash) {
    useSaveTemplateDialog.setState({
      error: t('raccoon.presets.nameTaken', { name: trimmed }),
    })
    return
  }

  useSaveTemplateDialog.setState({ saving: true, error: null })
  try {
    const tagIds = [...state.tagIds]
    if (state.pendingNewTags.length > 0) {
      await settleNativeTagWrites()
      const registry = await nativeTagApi.list(state.connectionId)
      for (const rawTag of state.pendingNewTags) {
        const cleaned = clean(rawTag)
        if (!cleaned) continue
        const existing = registry.tags.find(
          (tag) => tag.name.toLocaleLowerCase() === cleaned.toLocaleLowerCase(),
        )
        const savedTag =
          existing ??
          (await nativeTagApi.save(
            {
              id: crypto.randomUUID(),
              name: cleaned,
              color: nextTagColor(registry.tags),
            },
            undefined,
            state.connectionId,
          ))
        if (!existing) registry.tags.push(savedTag)
        tagIds.push(savedTag.id)
      }
      await useTags.getState().reload()
    }

    const useLibrary = state.sourceChoice === 'library' && state.sourcePresetId !== null
    const saved = await nativeProfileTemplateApi.save(state.connectionId, {
      id: null,
      name: trimmed,
      isDefault: state.isDefault,
      folderId: state.folderId,
      tagIds: [...new Set(tagIds)],
      sourcePresetId: useLibrary ? state.sourcePresetId : null,
      sourceOs: state.sourceOs,
      settings: state.settings,
    })
    const templates = await nativeProfileTemplateApi
      .list(state.connectionId)
      .catch(() => [...state.templates.filter((row) => row.id !== saved.id), saved])
    if (state.fromForm && useNativeForm.getState().connectionId === state.connectionId) {
      useNativeForm.setState({ templates, selectedTemplateId: saved.id })
    }
    useSaveTemplateDialog.setState((current) => ({
      open: false,
      saving: false,
      error: null,
      revision: current.revision + 1,
    }))
    toast.saved(t('raccoon.presets.savedToast', { name: saved.name }))
  } catch (cause) {
    useSaveTemplateDialog.setState({
      saving: false,
      error: nativeError(cause).message,
    })
  }
}

export function NativeSaveTemplateDialog() {
  const t = useT()
  const state = useSaveTemplateDialog()
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!state.open || state.loading) return
    const id = requestAnimationFrame(() => {
      nameRef.current?.focus()
      nameRef.current?.select()
    })
    return () => cancelAnimationFrame(id)
  }, [state.open, state.loading, state.session])

  const trimmed = state.name.trim()
  const clash =
    trimmed.length > 0 &&
    state.templates.some(
      (row) => row.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
    )
  const currentDefault = state.templates.find((row) => row.isDefault) ?? null
  const sourceOptions: { value: FingerprintSourceChoice; label: string }[] = []
  if (state.sourcePresetId) {
    sourceOptions.push({
      value: 'library',
      label: t('raccoon.presets.sourceLibrary', {
        name: state.sourcePresetLabel ?? state.sourcePresetId,
      }),
    })
  }
  if (state.sourceOs) {
    sourceOptions.push({
      value: 'os',
      label: t('raccoon.presets.sourceOs', { os: state.sourceOs }),
    })
  }

  const canConfirm =
    !state.loading &&
    !state.saving &&
    state.settings !== null &&
    trimmed.length > 0 &&
    !clash

  return (
    <DialogModal
      open={state.open}
      onOpenChange={(next) => {
        if (!next) closeNativeSaveTemplateDialog()
      }}
      title={t('commands.saveAsTemplate')}
      initialFocusRef={nameRef}
      confirmLabel={t('raccoon.presets.savePresetButton')}
      cancelLabel={t('confirm.cancel')}
      isLoading={state.saving}
      isDisabled={!canConfirm}
      onConfirm={() => {
        commitFocusedField()
        void submitSaveTemplate()
      }}
      footerNote={
        state.error ? (
          <span role="alert" className="text-error-text">
            {state.error}
          </span>
        ) : undefined
      }
    >
      <fieldset
        disabled={state.saving || state.loading}
        className="m-0 min-w-0 border-0 p-0"
      >
        <div className="flex flex-col gap-4 py-4">
          <p className="m-0 text-secondary text-text-sub-600">
            {t('raccoon.presets.saveDialogHelp')}
          </p>
          <Input
            ref={nameRef}
            label={t('raccoon.presets.presetNameLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            maxLength={64}
            value={state.name}
            error={clash ? t('raccoon.presets.nameTaken', { name: trimmed }) : undefined}
            onChange={(event) =>
              useSaveTemplateDialog.setState({
                name: event.target.value,
                error: null,
              })
            }
          />
          {sourceOptions.length > 0 && (
            <div className="flex flex-col gap-1">
              <SelectField
                label={t('raccoon.presets.sourceLabel')}
                value={
                  sourceOptions.some((opt) => opt.value === state.sourceChoice)
                    ? state.sourceChoice
                    : sourceOptions[0].value
                }
                options={sourceOptions}
                disabled={sourceOptions.length <= 1}
                onChange={(sourceChoice) =>
                  useSaveTemplateDialog.setState({ sourceChoice })
                }
              />
              <p className="m-0 text-help text-text-soft-400">
                {t('raccoon.presets.sourceHelp')}
              </p>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <Checkbox
              checked={state.isDefault}
              onCheckedChange={(checked) =>
                useSaveTemplateDialog.setState({ isDefault: checked === true })
              }
              label={t('raccoon.presets.setDefault')}
            />
            {state.isDefault && currentDefault && (
              <p className="m-0 text-help text-text-soft-400">
                {t('raccoon.presets.replacesDefault', { name: currentDefault.name })}
              </p>
            )}
          </div>
        </div>
      </fieldset>
    </DialogModal>
  )
}
