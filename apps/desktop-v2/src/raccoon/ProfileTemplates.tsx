import { useEffect, useMemo, useState } from 'react'
import { Button, Input, Switch } from '@proxyshard/shardx-ui-kit'
import type { BrowserProfileTemplate } from '@nexus/contracts/browser'
import { fromStored } from '../entities/profile'
import { nativeTagApi } from './tag-api'
import { nativeApi, nativeError } from './api'
import { nativeProfileTemplateApi } from './profile-template-api'
import {
  templateSettingsFromForm,
  templateSourceOsFromUserAgent,
} from './profile-template-preset'
import { useSaveTemplateDialog } from './SaveTemplateDialog'
import { useWorkspace } from './store'
import { useT } from '../shared/i18n'
import { SelectField } from '../shared/ui/SelectField'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { toast } from '../shared/model/toast'

/// Named, Workspace-scoped Profile templates. The default one seeds a new
/// ShardBrowser form; the other templates stay available to replace it later
/// without carrying a fingerprint, cookies or private browser state.
export function NativeProfileTemplates({ connectionId }: { connectionId: string }) {
  const t = useT()
  const state = useWorkspace()
  const dialogRevision = useSaveTemplateDialog((s) => s.revision)
  const profiles = useMemo(
    () =>
      state.profiles.filter(
        (profile) => profile.providerId === 'shardbrowser' && !profile.protected,
      ),
    [state.profiles],
  )
  const [templates, setTemplates] = useState<BrowserProfileTemplate[]>([])
  const [profileId, setProfileId] = useState('')
  const [name, setName] = useState('')
  const [isDefault, setIsDefault] = useState(true)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function reload() {
    setTemplates(await nativeProfileTemplateApi.list(connectionId))
  }

  useEffect(() => {
    let active = true
    setError(null)
    void nativeProfileTemplateApi
      .list(connectionId)
      .then((rows) => {
        if (!active) return
        setTemplates(rows)
        setProfileId((current) =>
          current && profiles.some((profile) => profile.id === current)
            ? current
            : (profiles[0]?.id ?? ''),
        )
      })
      .catch((cause) => {
        if (active) setError(nativeError(cause).message)
      })
    return () => {
      active = false
    }
  }, [connectionId, profiles, dialogRevision])

  const selected = profiles.find((profile) => profile.id === profileId) ?? null
  useEffect(() => {
    if (selected && !name)
      setName(t('raccoon.presets.suggestedName', { name: selected.name }))
  }, [selected, name, t])

  async function createFromProfile() {
    if (!selected || busy) return
    if (selected.protected) {
      setError(t('raccoon.presets.removePasswordFirst'))
      return
    }
    const trimmed = name.trim()
    if (!trimmed) {
      setError(t('raccoon.presets.enterPresetName'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const [tags, rawConfig] = await Promise.all([
        nativeTagApi.list(connectionId),
        nativeApi.call('shardbrowser_profile_config', {
          connectionId,
          id: selected.id,
        }),
      ])
      const config = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
      const form = fromStored(config)
      form.camera_source = selected.settings.shardbrowserCamera ?? 'inherit'
      await nativeProfileTemplateApi.save(connectionId, {
        id: null,
        name: trimmed,
        isDefault,
        folderId: selected.groupId,
        tagIds: tags.by_profile[selected.id] ?? [],
        sourcePresetId: form.gpu_preset_id || null,
        sourceOs: templateSourceOsFromUserAgent(form.user_agent),
        settings: templateSettingsFromForm(
          form,
          typeof selected.settings.extraLaunchArgs === 'string'
            ? selected.settings.extraLaunchArgs
            : '',
        ),
      })
      await reload()
      setName('')
      toast.saved(t('raccoon.presets.savedToast', { name: trimmed }))
    } catch (cause) {
      setError(nativeError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  async function setDefault(template: BrowserProfileTemplate, nextDefault: boolean) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await nativeProfileTemplateApi.save(connectionId, {
        id: template.id,
        name: template.name,
        isDefault: nextDefault,
        folderId: template.folderId,
        tagIds: template.tagIds,
        sourcePresetId: template.sourcePresetId,
        sourceOs: template.sourceOs,
        settings: template.settings,
      })
      await reload()
      toast.saved(
        nextDefault
          ? t('raccoon.presets.defaultChangedToast', { name: template.name })
          : t('raccoon.presets.defaultClearedToast', { name: template.name }),
      )
    } catch (cause) {
      setError(nativeError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  async function rename(template: BrowserProfileTemplate) {
    if (busy) return
    const trimmed = editingName.trim()
    if (!trimmed) {
      setError(t('raccoon.presets.enterPresetName'))
      return
    }
    if (
      templates.some(
        (row) =>
          row.id !== template.id &&
          row.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
      )
    ) {
      setError(t('raccoon.presets.nameTaken', { name: trimmed }))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await nativeProfileTemplateApi.save(connectionId, {
        id: template.id,
        name: trimmed,
        isDefault: template.isDefault,
        folderId: template.folderId,
        tagIds: template.tagIds,
        sourcePresetId: template.sourcePresetId,
        sourceOs: template.sourceOs,
        settings: template.settings,
      })
      await reload()
      setEditingId(null)
      setEditingName('')
      toast.saved(t('raccoon.presets.renamedToast', { name: trimmed }))
    } catch (cause) {
      setError(nativeError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(template: BrowserProfileTemplate) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await nativeProfileTemplateApi.remove(connectionId, template.id)
      await reload()
      toast.ok(t('raccoon.presets.deletedToast', { name: template.name }))
    } catch (cause) {
      setError(nativeError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsGroup
      title={t('raccoon.presets.groupTitle')}
      help={t('raccoon.presets.groupHelp')}
    >
      <SettingRow
        id="native-profile-template-create"
        title={t('raccoon.presets.createFromProfileTitle')}
        help={t('raccoon.presets.createFromProfileHelp')}
        below={
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <SelectField
              aria-label={t('raccoon.presets.selectProfileLabel')}
              value={profileId}
              options={profiles.map((profile) => ({
                value: profile.id,
                label: profile.name,
              }))}
              onChange={(value) => {
                setProfileId(value)
                const next = profiles.find((profile) => profile.id === value)
                setName(
                  next ? t('raccoon.presets.suggestedName', { name: next.name }) : '',
                )
              }}
              placeholder={
                profiles.length
                  ? t('raccoon.presets.selectProfileLabel')
                  : t('raccoon.presets.noProfilesAvailable')
              }
              disabled={busy || profiles.length === 0}
            />
            <Input
              aria-label={t('raccoon.presets.presetNameLabel')}
              inputSize="xsmall"
              value={name}
              maxLength={64}
              disabled={busy || profiles.length === 0}
              onChange={(event) => setName(event.target.value)}
            />
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-help text-text-sub-600">
                <Switch
                  checked={isDefault}
                  disabled={busy || profiles.length === 0}
                  onChange={setIsDefault}
                />
                {t('raccoon.presets.setDefault')}
              </label>
              <Button
                size="xsmall"
                variant="primary"
                mode="filled"
                disabled={busy || !selected || !name.trim()}
                onClick={() => void createFromProfile()}
              >
                {t('raccoon.presets.savePresetButton')}
              </Button>
            </div>
          </div>
        }
      />
      {error && (
        <p role="alert" className="m-0 px-4 pb-3 text-help text-error-text">
          {error}
        </p>
      )}
      {templates.length === 0 ? (
        <p className="m-0 px-4 pb-4 text-help text-text-soft-400">
          {t('raccoon.presets.emptyInWorkspace')}
        </p>
      ) : (
        templates.map((template) => (
          <SettingRow
            key={template.id}
            id={`native-profile-template-${template.id}`}
            title={
              editingId === template.id ? (
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={t('raccoon.presets.renameAria', {
                      name: template.name,
                    })}
                    inputSize="xsmall"
                    className="w-[220px]"
                    maxLength={64}
                    disabled={busy}
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        void rename(template)
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        setEditingId(null)
                        setEditingName('')
                      }
                    }}
                  />
                  <Button
                    size="3xsmall"
                    variant="primary"
                    mode="filled"
                    disabled={busy || !editingName.trim()}
                    onClick={() => void rename(template)}
                  >
                    {t('unsaved.save')}
                  </Button>
                  <Button
                    size="3xsmall"
                    variant="neutral"
                    mode="ghost"
                    disabled={busy}
                    onClick={() => {
                      setEditingId(null)
                      setEditingName('')
                    }}
                  >
                    {t('confirm.cancel')}
                  </Button>
                </div>
              ) : (
                <span className="flex items-center gap-2">
                  {template.name}
                  {template.isDefault && (
                    <span className="rounded-full bg-primary-alpha-16 px-2 py-0.5 text-help text-primary-base">
                      {t('raccoon.bitForm.default')}
                    </span>
                  )}
                </span>
              )
            }
            help={`${template.folderId ? t('raccoon.presets.withFolder') : t('raccoon.presets.withoutFolder')} / ${t('raccoon.presets.tagCount', { n: template.tagIds.length })} / ${template.sourcePresetId ?? (template.sourceOs ? t('raccoon.presets.newByOs', { os: template.sourceOs }) : t('raccoon.presets.anyFingerprintSource'))}`}
            control={() => (
              <div className="flex items-center gap-2">
                <Switch
                  aria-label={t('raccoon.presets.defaultForAria', {
                    name: template.name,
                  })}
                  checked={template.isDefault}
                  disabled={busy}
                  onChange={(next) => void setDefault(template, next)}
                />
                {editingId !== template.id && (
                  <Button
                    size="3xsmall"
                    variant="neutral"
                    mode="stroke"
                    disabled={busy}
                    onClick={() => {
                      setError(null)
                      setEditingId(template.id)
                      setEditingName(template.name)
                    }}
                  >
                    {t('commands.rename')}
                  </Button>
                )}
                <Button
                  size="3xsmall"
                  variant="neutral"
                  mode="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (editingId === template.id) {
                      setEditingId(null)
                      setEditingName('')
                    }
                    void remove(template)
                  }}
                >
                  {t('commands.delete')}
                </Button>
              </div>
            )}
          />
        ))
      )}
    </SettingsGroup>
  )
}
