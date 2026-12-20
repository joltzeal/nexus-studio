import { useState } from 'react'
import { Alert, Badge, Button, Input } from '@proxyshard/shardx-ui-kit'
import type {
  AssistantMessagePart,
  AssistantTakeoverResumeInput,
} from '@nexus/contracts/assistant'
import { ExternalLinkIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { executeUiIntent } from '../../raccoon/assistant/store'

type TakeoverPart = Extract<AssistantMessagePart, { type: 'takeover_ref' }>

function takeoverStatusMeta(
  t: ReturnType<typeof useT>,
  state: TakeoverPart['state'],
): { label: string; color: 'warning' | 'success' | 'gray' } {
  switch (state) {
    case 'pending':
      return { label: t('assistant.takeoverPending'), color: 'warning' }
    case 'resumed':
      return { label: t('assistant.takeoverResumed'), color: 'success' }
    case 'cancelled':
      return { label: t('assistant.takeoverCanceled'), color: 'gray' }
  }
}

export interface TakeoverCardProps {
  part: TakeoverPart
  busy?: boolean
  onResume: (input: AssistantTakeoverResumeInput) => Promise<void> | void
}

export function TakeoverCard({ part, busy = false, onResume }: TakeoverCardProps) {
  const t = useT()
  const [note, setNote] = useState('')
  const statusMeta = takeoverStatusMeta(t, part.state)

  const submit = (action: 'continue' | 'cancel') => {
    const cleanNote = note.trim()
    void onResume({
      takeoverId: part.takeoverId,
      action,
      ...(cleanNote ? { note: cleanNote } : {}),
    })
  }

  return (
    <div
      data-takeover-card={part.takeoverId}
      className="my-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="small" color={statusMeta.color} variant="soft">
            {statusMeta.label}
          </Badge>
          <span className="text-ui font-semibold text-text-strong-950">
            {t('assistant.takeoverTitle')}
          </span>
        </div>
        <Button
          size="3xsmall"
          mode="stroke"
          variant="neutral"
          leftIcon={<ExternalLinkIcon className="size-3.5" />}
          onClick={() =>
            executeUiIntent({
              intent: 'open_profile_peek',
              connectionId: part.connectionId,
              profileId: part.profileId,
            })
          }
        >
          {t('assistant.takeoverOpenProfile')}
        </Button>
      </div>

      <p className="m-0 mt-1.5 break-words text-secondary text-text-sub-600">
        {part.reason}
      </p>

      {part.url && (
        <div
          data-selectable=""
          className="mono mt-1 break-all text-micro text-text-soft-400"
        >
          {part.url}
        </div>
      )}

      {part.state === 'pending' && (
        <>
          <Alert status="warning" variant="lighter" role="none" className="mt-2">
            {t('assistant.takeoverGuidance')}
          </Alert>

          <div className="mt-2.5">
            <Input
              inputSize="small"
              disabled={busy}
              value={note}
              placeholder={t('assistant.takeoverNotePlaceholder')}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          <div className="mt-2.5 flex items-center justify-end gap-2">
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={busy}
              onClick={() => submit('cancel')}
            >
              {t('assistant.takeoverCancelBtn')}
            </Button>
            <Button
              size="xsmall"
              variant="primary"
              isLoading={busy}
              disabled={busy}
              onClick={() => submit('continue')}
            >
              {t('assistant.takeoverContinueBtn')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
