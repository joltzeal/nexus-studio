import { useState, type RefObject } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { Button, Input } from '@proxyshard/shardx-ui-kit'
import { useT } from '../../../shared/i18n'
import { PropertySheet } from '../../../shared/ui/peek'
import { SelectField } from '../../../shared/ui/SelectField'
import { addTagName } from '../model/useProfileForm'
import {
  patchCloak,
  patchDraft,
  patchForm,
  problemsOf,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'
import { FolderField } from './FolderField'
import { ColorRow, NotesRow } from './fields'
import { TagsField } from './TagsField'
import { useWorkspace } from '../../../raccoon/store'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { teamRefusal } from '../../../entities/space'

/// CloakBrowser's Basics: the same name field, property sheet, Folder, tags,
/// color, notes as a ShardBrowser profile, plus fixed engine, start URL,
/// unpacked Chrome extensions, and safe operator switches.
export function CloakBasicsTab({
  draft,
  nameRef,
}: {
  draft: ProfileFormDraft
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const state = useWorkspace()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const keep = useProfileForm((s) => s.saved?.folder)
  const [blurred, setBlurred] = useState(false)
  const problems = problemsOf(draft)
  const cloak = draft.cloak!
  const kernels = state.cloakKernels?.installed ?? []
  const kernelOptions = [
    ...(mode === 'create'
      ? [{ value: '__latest' as string, label: t('raccoon.form.latestStable') }]
      : []),
    ...kernels.map((row) => ({ value: row.version as string, label: row.version })),
  ]
  const kernelValue = cloak.kernel || kernels[0]?.version || ''
  const shownKernelOptions = !kernelValue
    ? [{ value: '', label: t('raccoon.form.unassigned') }]
    : !kernelOptions.some((option) => option.value === kernelValue)
      ? [...kernelOptions, { value: kernelValue, label: kernelValue }]
      : kernelOptions

  const pickExtensionDirectory = async () => {
    if (!isNativeRaccoon()) return
    const selected = await openDialog({ directory: true, multiple: false }).catch(
      () => null,
    )
    if (typeof selected !== 'string' || !selected.trim()) return
    if (cloak.extensionPaths.includes(selected)) return
    patchCloak({ extensionPaths: [...cloak.extensionPaths, selected] })
  }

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
      <SelectField
        label={t('raccoon.cloakForm.engine')}
        value={kernelValue}
        onChange={(kernel) => {
          if (mode === 'create') patchCloak({ kernel })
        }}
        options={shownKernelOptions}
        disabled={mode === 'edit'}
        placeholder={mode === 'create' ? t('raccoon.form.selectEngineVersion') : undefined}
      />
      {mode === 'create' && problemOfKernel(problems) && (
        <p className="m-0 text-help text-error-text">{problems.cloak?.kernel}</p>
      )}
      <Input
        label={t('raccoon.form.startUrl')}
        inputSize="xsmall"
        wrapperClassName="gap-[6px]"
        inputMode="url"
        placeholder="https://example.com"
        aria-invalid={!!problems.cloak?.startUrl || undefined}
        value={cloak.startUrl}
        error={tried ? problems.cloak?.startUrl : undefined}
        onChange={(event) => patchCloak({ startUrl: event.target.value })}
      />
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui font-medium text-text-strong-950">
            {t('raccoon.cloakForm.extensionPathsLabel')}
          </span>
          <Button
            type="button"
            size="3xsmall"
            variant="neutral"
            mode="stroke"
            disabled={!isNativeRaccoon() || cloak.extensionPaths.length >= 16}
            onClick={() => void pickExtensionDirectory()}
          >
            {t('raccoon.cloakForm.addExtensionDir')}
          </Button>
        </div>
        <p className="m-0 text-help text-text-sub-600">
          {t('raccoon.cloakForm.extensionPathsHelp')}
        </p>
        {cloak.extensionPaths.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {cloak.extensionPaths.map((dir) => (
              <li
                key={dir}
                className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 px-2 py-1 text-help"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-text-sub-600">
                  {dir}
                </span>
                <Button
                  type="button"
                  size="3xsmall"
                  variant="error"
                  mode="ghost"
                  onClick={() =>
                    patchCloak({
                      extensionPaths: cloak.extensionPaths.filter((item) => item !== dir),
                    })
                  }
                >
                  {t('raccoon.cloakForm.removeExtension')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {tried && problems.cloak?.extensionPaths && (
          <p className="m-0 text-help text-error-text">{problems.cloak.extensionPaths}</p>
        )}
      </div>
      <Input
        label={t('raccoon.cloakForm.extraArgsLabel')}
        inputSize="xsmall"
        wrapperClassName="gap-[6px]"
        technical
        maxLength={8192}
        placeholder={t('raccoon.cloakForm.extraArgsHint')}
        aria-invalid={!!problems.cloak?.extraLaunchArgs || undefined}
        value={cloak.extraLaunchArgs}
        error={tried ? problems.cloak?.extraLaunchArgs : undefined}
        onChange={(event) => patchCloak({ extraLaunchArgs: event.target.value })}
      />
    </div>
  )
}

function problemOfKernel(problems: ReturnType<typeof problemsOf>): boolean {
  return !!problems.cloak?.kernel
}
