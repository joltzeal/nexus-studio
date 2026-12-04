import { useState, type RefObject } from 'react'
import { Input } from '@proxyshard/shardx-ui-kit'
import { useT } from '../../../shared/i18n'
import { MAX_BATCH_PREFIX_LEN } from '../model/batch-create'
import {
  batchProblemsOf,
  setBatchCount,
  setBatchPrefix,
  useProfileForm,
} from '../model/useProfileForm'

/** Replaces the single Name field when ProfileFormDialog runs in batch-create mode. */
export function BatchBasicsHeader({
  countRef,
}: {
  countRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const batchCount = useProfileForm((s) => s.batchCount)
  const batchPrefix = useProfileForm((s) => s.batchPrefix)
  const tried = useProfileForm((s) => s.tried)
  const [countBlurred, setCountBlurred] = useState(false)
  const [prefixBlurred, setPrefixBlurred] = useState(false)
  const problems = batchProblemsOf()
  const trimmedPrefix = batchPrefix.trim()

  return (
    <div data-batch-basics className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-[12px]">
        <Input
          ref={countRef}
          label={t('profileForm.batchCountLabel')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          inputMode="numeric"
          required
          placeholder="1–100"
          aria-invalid={!!problems.count || undefined}
          value={batchCount}
          error={problems.count && (countBlurred || tried) ? problems.count : undefined}
          onChange={(event) => setBatchCount(event.target.value)}
          onBlur={() => setCountBlurred(true)}
        />
        <Input
          label={t('profileForm.batchPrefixLabel')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          maxLength={MAX_BATCH_PREFIX_LEN}
          placeholder={t('profileForm.batchPrefixPlaceholder')}
          aria-invalid={!!problems.prefix || undefined}
          value={batchPrefix}
          error={
            problems.prefix && (prefixBlurred || tried) ? problems.prefix : undefined
          }
          onChange={(event) => setBatchPrefix(event.target.value)}
          onBlur={() => setPrefixBlurred(true)}
        />
      </div>
      <p className="m-0 text-help text-text-sub-600">
        {trimmedPrefix
          ? t('profileForm.batchPrefixPreview', {
              first: `${trimmedPrefix}-01`,
              second: `${trimmedPrefix}-02`,
            })
          : t('profileForm.batchRandomNameHelp')}
      </p>
    </div>
  )
}
