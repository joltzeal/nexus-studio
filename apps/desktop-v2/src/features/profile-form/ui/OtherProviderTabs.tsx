import { useState, type RefObject } from 'react'
import { Input } from '@proxyshard/shardx-ui-kit'
import { PropertySheet } from '../../../shared/ui/peek'
import { useT } from '../../../shared/i18n'
import { teamRefusal } from '../../../entities/space'
import {
  addTagName,
  patchAdspower,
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

export function AdspowerBasicsTab({
  draft,
  nameRef,
}: {
  draft: ProfileFormDraft
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const batch = useProfileForm((s) => s.batch)
  const keep = useProfileForm((s) => s.saved?.folder)
  const [blurred, setBlurred] = useState(false)
  const problems = problemsOf(draft, { batch })
  const adspower = draft.adspower!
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
