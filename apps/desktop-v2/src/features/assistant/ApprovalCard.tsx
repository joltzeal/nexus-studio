import { useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, Checkbox, Input } from '@proxyshard/shardx-ui-kit'
import type {
  AssistantApprovalDecisionInput,
  AssistantApprovalRecord,
  AssistantRiskLevel,
} from '@nexus/contracts/assistant'
import { ChevronDownIcon, ChevronRightIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'

function riskBadgeMeta(
  t: ReturnType<typeof useT>,
  riskLevel: AssistantRiskLevel,
): { label: string; color: 'gray' | 'primary' | 'error' | 'warning' } {
  switch (riskLevel) {
    case 'L0':
      return { label: t('assistant.risk.L0'), color: 'gray' }
    case 'L1':
      return { label: t('assistant.risk.L1'), color: 'primary' }
    case 'L2':
      return { label: t('assistant.risk.L2'), color: 'error' }
    case 'mcp':
      return { label: t('assistant.risk.mcp'), color: 'warning' }
  }
}

function formatArgs(value: unknown): string {
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export interface ApprovalCardProps {
  approval: AssistantApprovalRecord
  busy?: boolean
  onDecide: (input: AssistantApprovalDecisionInput) => Promise<void> | void
}

export function ApprovalCard({ approval, busy = false, onDecide }: ApprovalCardProps) {
  const t = useT()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () =>
      new Set(
        approval.items
          .filter((item) => item.selectedByDefault !== false)
          .map((item) => item.id),
      ),
  )
  const [allowSimilar, setAllowSimilar] = useState(false)
  const [note, setNote] = useState('')
  const [showArgs, setShowArgs] = useState(false)

  useEffect(() => {
    setSelectedIds(
      new Set(
        approval.items
          .filter((item) => item.selectedByDefault !== false)
          .map((item) => item.id),
      ),
    )
    setAllowSimilar(false)
    setNote('')
    setShowArgs(false)
  }, [approval.id, approval.items])

  const riskMeta = riskBadgeMeta(t, approval.riskLevel)
  const argsJson = useMemo(() => formatArgs(approval.displayArgs), [approval.displayArgs])
  const hasItems = approval.items.length > 0
  const approveDisabled = busy || (hasItems && selectedIds.size === 0)

  const toggleItem = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const submit = (decision: 'approve' | 'reject') => {
    const cleanNote = note.trim()
    const payload: AssistantApprovalDecisionInput = {
      approvalId: approval.id,
      decision,
      ...(cleanNote ? { decisionNote: cleanNote } : {}),
      ...(decision === 'approve' && hasItems
        ? { selectedItemIds: [...selectedIds] }
        : {}),
      ...(decision === 'approve' && approval.riskLevel === 'L1' && allowSimilar
        ? { allowSimilarInSession: true }
        : {}),
    }
    void onDecide(payload)
  }

  return (
    <div
      data-approval-card={approval.id}
      className="my-2 rounded-control border border-stroke-soft-200 bg-bg-white-0 p-3 shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="small" color={riskMeta.color} variant="soft">
          {riskMeta.label}
        </Badge>
        <span className="text-ui font-semibold text-text-strong-950">
          {approval.title}
        </span>
      </div>

      <div className="mono mt-0.5 truncate text-micro text-text-soft-400">
        {approval.toolName}
      </div>

      {approval.description && (
        <p className="m-0 mt-1.5 break-words text-secondary text-text-sub-600">
          {approval.description}
        </p>
      )}

      {approval.warning && (
        <Alert status="warning" variant="lighter" role="none" className="mt-2">
          {approval.warning}
        </Alert>
      )}

      {hasItems && (
        <div className="mt-2.5 flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-micro font-medium text-text-sub-600">
              {t('assistant.approvalSelectedCount', {
                selected: String(selectedIds.size),
                total: String(approval.items.length),
              })}
            </span>
            {approval.items.length > 1 && (
              <div className="flex items-center gap-1">
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  disabled={busy}
                  onClick={() =>
                    setSelectedIds(new Set(approval.items.map((item) => item.id)))
                  }
                >
                  {t('assistant.selectAll')}
                </Button>
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  disabled={busy}
                  onClick={() => setSelectedIds(new Set())}
                >
                  {t('assistant.clearSelection')}
                </Button>
              </div>
            )}
          </div>
          <div className="flex max-h-[160px] flex-col gap-1.5 overflow-y-auto rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2">
            {approval.items.map((item) => (
              <Checkbox
                key={item.id}
                hitArea={false}
                disabled={busy}
                checked={selectedIds.has(item.id)}
                onCheckedChange={(checked) => toggleItem(item.id, checked)}
                label={
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-secondary text-text-strong-950">
                      {item.label}
                    </span>
                    {item.detail && (
                      <span className="truncate text-micro text-text-soft-400">
                        {item.detail}
                      </span>
                    )}
                  </span>
                }
              />
            ))}
          </div>
        </div>
      )}

      {argsJson && (
        <div className="mt-2">
          <Button
            size="3xsmall"
            mode="ghost"
            variant="neutral"
            leftIcon={
              showArgs ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )
            }
            onClick={() => setShowArgs((prev) => !prev)}
          >
            {showArgs
              ? t('assistant.hideApprovalParams')
              : t('assistant.showApprovalParams')}
          </Button>
          {showArgs && (
            <pre
              data-selectable=""
              className="mono mt-1.5 max-h-[150px] overflow-auto rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2 text-micro text-text-sub-600"
            >
              {argsJson}
            </pre>
          )}
        </div>
      )}

      {approval.riskLevel === 'L1' && (
        <div className="mt-2.5">
          <Checkbox
            hitArea={false}
            disabled={busy}
            checked={allowSimilar}
            onCheckedChange={setAllowSimilar}
            label={
              <span className="text-secondary text-text-sub-600">
                {t('assistant.approvalAllowSimilar')}
              </span>
            }
          />
        </div>
      )}

      <div className="mt-2.5">
        <Input
          inputSize="small"
          disabled={busy}
          value={note}
          placeholder={t('assistant.approvalNotePlaceholder')}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>

      <div className="mt-2.5 flex items-center justify-end gap-2">
        <Button
          size="xsmall"
          mode="stroke"
          variant="neutral"
          disabled={busy}
          onClick={() => submit('reject')}
        >
          {t('assistant.rejectAction')}
        </Button>
        <Button
          size="xsmall"
          variant={approval.riskLevel === 'L2' ? 'error' : 'primary'}
          isLoading={busy}
          disabled={approveDisabled}
          onClick={() => submit('approve')}
        >
          {t('assistant.approveAction')}
        </Button>
      </div>
    </div>
  )
}
