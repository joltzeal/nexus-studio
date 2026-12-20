import { useEffect, useMemo, useState } from 'react'
import {
  ActionBarPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
} from '@assistant-ui/react'
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  SegmentControl,
  Tag,
  cn,
} from '@proxyshard/shardx-ui-kit'
import type {
  AssistantApprovalRecord,
  AssistantPlanStep,
  AssistantSessionSummary,
} from '@nexus/contracts/assistant'
import {
  AddIcon,
  AlertCircleIcon,
  AssistantIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  DeleteIcon,
  DownloadIcon,
  FileGlyphIcon,
  ImageFileIcon,
  PinIconApp,
  RefreshIcon,
  RenameIcon,
  SearchIcon,
  SpinnerIcon,
  StopIcon,
  UnpinIconApp,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { toast } from '../../shared/model/toast'
import { assistantApi } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'
import { ApprovalCard } from './ApprovalCard'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantRuntimeBridge } from './AssistantRuntimeBridge'
import { RichComposer, mentionKindIcon } from './RichComposer'
import { TakeoverCard } from './TakeoverCard'
import { ToolCallCard, UiIntentButton } from './ToolCallCard'

const EMPTY_APPROVALS: AssistantApprovalRecord[] = []

export function PlanStepIcon({ status }: { status: AssistantPlanStep['status'] }) {
  switch (status) {
    case 'completed':
      return <CheckCircleIcon className="size-3.5 shrink-0 text-success-text" />
    case 'in_progress':
      return <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-primary-text" />
    case 'failed':
      return <AlertCircleIcon className="size-3.5 shrink-0 text-error-text" />
    case 'skipped':
      return <StopIcon className="size-3.5 shrink-0 text-text-soft-400" />
    default:
      return <ClockIcon className="size-3.5 shrink-0 text-text-soft-400" />
  }
}

export function SessionPlanBar({ steps }: { steps: readonly AssistantPlanStep[] }) {
  const t = useT()
  const [expanded, setExpanded] = useState(true)
  if (steps.length === 0) return null
  const completedCount = steps.filter((s) => s.status === 'completed').length
  const activeStep = steps.find((s) => s.status === 'in_progress')

  return (
    <div
      data-assistant-plan-bar=""
      className="shrink-0 border-b border-stroke-soft-200 bg-bg-weak-50 px-3 py-1.5"
    >
      <div className="flex items-center justify-between gap-2">
        <Button
          size="3xsmall"
          mode="ghost"
          variant="neutral"
          onClick={() => setExpanded((prev) => !prev)}
          leftIcon={
            expanded ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )
          }
        >
          {t('assistant.planProgress', {
            done: String(completedCount),
            total: String(steps.length),
          })}
        </Button>
        {!expanded && activeStep && (
          <span className="min-w-0 truncate text-micro text-text-sub-600">
            {activeStep.title}
          </span>
        )}
      </div>
      {expanded && (
        <div className="mt-1.5 flex max-h-[120px] flex-col gap-1 overflow-y-auto">
          {steps.map((step) => (
            <div
              key={step.id}
              className="flex items-center gap-1.5 text-secondary text-text-sub-600"
            >
              <PlanStepIcon status={step.status} />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  step.status === 'completed' && 'text-text-soft-400 line-through',
                  step.status === 'in_progress' && 'font-medium text-text-strong-950',
                )}
              >
                {step.title}
              </span>
              {step.note && (
                <span className="max-w-[140px] truncate text-micro text-text-soft-400">
                  {step.note}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ReasoningPart({ text }: { text: string }) {
  const t = useT()
  const isRunning = useAuiState((s) => s.message.status?.type === 'running')
  const [expanded, setExpanded] = useState(false)
  if (!text.trim()) return null

  return (
    <div className="mb-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <Button
          size="3xsmall"
          mode="ghost"
          variant="neutral"
          onClick={() => setExpanded((prev) => !prev)}
          leftIcon={
            expanded ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )
          }
        >
          {isRunning ? t('assistant.thinkingRunning') : t('assistant.thinkingDone')}
        </Button>
      </div>
      {(expanded || isRunning) && (
        <div
          data-selectable=""
          className="mt-1.5 max-h-[180px] overflow-y-auto whitespace-pre-wrap text-secondary text-text-sub-600"
        >
          {text}
        </div>
      )}
    </div>
  )
}

function TextPart({ text }: { text: string }) {
  const isRunning = useAuiState((s) => s.message.status?.type === 'running')
  return <AssistantMarkdown content={text} streaming={isRunning} />
}

function MessageImageThumb({
  attachmentId,
  mimeType,
  name,
}: {
  attachmentId: string
  mimeType: string
  name?: string
}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const [dataUrl, setDataUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!nativeAvailable) return
    let cancelled = false
    void assistantApi
      .readAttachment(attachmentId)
      .then((res) => {
        if (!cancelled) {
          setDataUrl(`data:${res.meta.mimeType || mimeType};base64,${res.dataBase64}`)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [attachmentId, mimeType, nativeAvailable])

  if (dataUrl) {
    return (
      <img
        src={dataUrl}
        alt={name ?? t('assistant.attachedImageAlt')}
        className="max-h-[120px] max-w-[180px] rounded-control border border-stroke-soft-200 object-cover"
      />
    )
  }

  return (
    <Tag variant="gray" leftIcon={<ImageFileIcon className="size-3.5" />}>
      {name ?? t('assistant.attachedImageAlt')}
    </Tag>
  )
}

export function UserMessageRow() {
  const messageId = useAuiState((s) => s.message.id)
  const record = useAssistant((s) =>
    s.activeSessionId
      ? s.messagesBySession[s.activeSessionId]?.find((m) => m.id === messageId)
      : undefined,
  )

  const mentions = useMemo(
    () => (record ? record.parts.filter((p) => p.type === 'entity_mention') : []),
    [record],
  )
  const images = useMemo(
    () => (record ? record.parts.filter((p) => p.type === 'image_ref') : []),
    [record],
  )
  const files = useMemo(
    () => (record ? record.parts.filter((p) => p.type === 'file_ref') : []),
    [record],
  )

  return (
    <MessagePrimitive.Root className="flex justify-end px-3 py-1.5">
      <div
        data-selectable=""
        className="flex max-w-[85%] flex-col gap-1.5 rounded-tile bg-primary-tint px-3 py-2 text-ui text-text-strong-950"
      >
        {mentions.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {mentions.map((part) => (
              <Tag
                key={part.id}
                variant="stroke"
                leftIcon={mentionKindIcon(part.mention.kind)}
              >
                @{part.mention.label}
              </Tag>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {images.map((part) => (
              <MessageImageThumb
                key={part.id}
                attachmentId={part.attachmentId}
                mimeType={part.mimeType}
                {...(part.name ? { name: part.name } : {})}
              />
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {files.map((part) => (
              <Tag
                key={part.id}
                variant="stroke"
                leftIcon={<FileGlyphIcon className="size-3.5" />}
              >
                {part.name ?? part.attachmentId}
              </Tag>
            ))}
          </div>
        )}
        <MessagePrimitive.Parts
          components={{
            Text: ({ text }) =>
              text ? (
                <div className="whitespace-pre-wrap break-words">{text}</div>
              ) : null,
          }}
        />
      </div>
    </MessagePrimitive.Root>
  )
}

export function AssistantMessageRow() {
  const t = useT()
  const messageId = useAuiState((s) => s.message.id)
  const isRunning = useAuiState((s) => s.message.status?.type === 'running')
  const activeSessionId = useAssistant((s) => s.activeSessionId)
  const record = useAssistant((s) =>
    s.activeSessionId
      ? s.messagesBySession[s.activeSessionId]?.find((m) => m.id === messageId)
      : undefined,
  )
  const pendingApprovals = useAssistant((s) =>
    s.activeSessionId
      ? (s.pendingApprovalsBySession[s.activeSessionId] ?? EMPTY_APPROVALS)
      : EMPTY_APPROVALS,
  )
  const decidingApprovalIds = useAssistant((s) => s.decidingApprovalIds)
  const decideApproval = useAssistant((s) => s.decideApproval)
  const resumingTakeoverIds = useAssistant((s) => s.resumingTakeoverIds)
  const resumeTakeover = useAssistant((s) => s.resumeTakeover)

  const pendingById = useMemo(
    () => new Map(pendingApprovals.map((a) => [a.id, a])),
    [pendingApprovals],
  )

  const uiIntents = useMemo(
    () => (record ? record.parts.filter((p) => p.type === 'ui_intent') : []),
    [record],
  )
  const unreferencedApprovals = useMemo(() => {
    if (!record) return []
    const referenced = new Set(
      record.parts
        .filter((p) => p.type === 'approval_ref')
        .map((p) => p.approvalId),
    )
    return pendingApprovals.filter(
      (a) => a.messageId === record.id && !referenced.has(a.id),
    )
  }, [record, pendingApprovals])

  return (
    <MessagePrimitive.Root className="group flex flex-col gap-1 px-3 py-2">
      <div className="flex min-w-0 items-center gap-1.5 text-micro text-text-soft-400">
        <AssistantIcon className="size-3.5 shrink-0 text-primary-text" />
        <span className="shrink-0 whitespace-nowrap">{t('assistant.title')}</span>
        {record?.modelId && (
          <span className="mono min-w-0 truncate">{record.modelId}</span>
        )}
        {isRunning && (
          <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-primary-text" />
        )}
      </div>
      <div className="min-w-0 pl-1">
        {record ? (
          <>
            {record.parts.map((part) => {
              switch (part.type) {
                case 'thinking':
                  return <ReasoningPart key={part.id} text={part.text} />
                case 'tool_call':
                  return <ToolCallCard key={part.id} part={part} />
                case 'approval_ref': {
                  const approval = pendingById.get(part.approvalId)
                  if (!approval) return null
                  return (
                    <ApprovalCard
                      key={part.id}
                      approval={approval}
                      busy={Boolean(decidingApprovalIds[approval.id])}
                      onDecide={(input) => decideApproval(input)}
                    />
                  )
                }
                case 'takeover_ref':
                  return (
                    <TakeoverCard
                      key={part.id}
                      part={part}
                      busy={Boolean(resumingTakeoverIds[part.takeoverId])}
                      onResume={(input) => resumeTakeover(input)}
                    />
                  )
                case 'text':
                  return part.text ? (
                    <AssistantMarkdown
                      key={part.id}
                      content={part.text}
                      streaming={isRunning}
                    />
                  ) : null
                default:
                  return null
              }
            })}
            {unreferencedApprovals.map((approval) => (
              <ApprovalCard
                key={`fallback-ap-${approval.id}`}
                approval={approval}
                busy={Boolean(decidingApprovalIds[approval.id])}
                onDecide={(input) => decideApproval(input)}
              />
            ))}
            {uiIntents.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {uiIntents.map((part) => (
                  <UiIntentButton key={part.id} intent={part.intent} />
                ))}
              </div>
            )}
          </>
        ) : (
          <MessagePrimitive.Parts
            components={{
              Reasoning: ReasoningPart,
              Text: TextPart,
            }}
          />
        )}
        {record?.status === 'error' && record.errorMessage && (
          <div
            role="alert"
            className="mt-2 flex items-start gap-2 rounded-control bg-error-tint px-2.5 py-2 text-secondary text-error-text"
          >
            <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words">{record.errorMessage}</span>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 pl-1">
        <ActionBarPrimitive.Root
          hideWhenRunning
          className="flex items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100"
        >
          <ActionBarPrimitive.Copy asChild>
            <IconButton
              size="3xsmall"
              label={t('assistant.copyMessage')}
              icon={<CopyIcon className="size-3.5" />}
            />
          </ActionBarPrimitive.Copy>
          {activeSessionId && (
            <ActionBarPrimitive.Reload asChild>
              <IconButton
                size="3xsmall"
                label={t('assistant.regenerate')}
                icon={<RefreshIcon className="size-3.5" />}
              />
            </ActionBarPrimitive.Reload>
          )}
        </ActionBarPrimitive.Root>
        {record?.usage && (
          <span
            data-numeric=""
            className="mono text-micro text-text-soft-400"
          >
            {t('assistant.usageCompact', {
              in: String(record.usage.inputTokens),
              out: String(record.usage.outputTokens),
            })}
          </span>
        )}
      </div>
    </MessagePrimitive.Root>
  )
}

type SessionFilter = 'all' | 'pinned' | 'scheduled'

function isScheduledSession(session: AssistantSessionSummary): boolean {
  return session.title.startsWith('[定时]') || session.title.startsWith('[Scheduled]')
}

function classifyTimeBucket(updatedAt: number, now: number): 'today' | 'week' | 'earlier' {
  const diff = now - updatedAt
  const dayMs = 24 * 60 * 60 * 1000
  if (diff < dayMs) return 'today'
  if (diff < 7 * dayMs) return 'week'
  return 'earlier'
}

export function AssistantSessionList({
  variant = 'popover',
  onSessionSelected,
}: {
  variant?: 'popover' | 'page'
  onSessionSelected?: () => void
}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const sessions = useAssistant((s) => s.sessions)
  const activeSessionId = useAssistant((s) => s.activeSessionId)
  const selectSession = useAssistant((s) => s.selectSession)
  const createSession = useAssistant((s) => s.createSession)
  const renameSession = useAssistant((s) => s.renameSession)
  const pinSession = useAssistant((s) => s.pinSession)
  const deleteSession = useAssistant((s) => s.deleteSession)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<SessionFilter>('all')
  const [exportingId, setExportingId] = useState<string | null>(null)

  const commitRename = async (sessionId: string) => {
    const clean = draftTitle.trim()
    setEditingId(null)
    if (!clean) return
    try {
      await renameSession(sessionId, clean)
    } catch (error) {
      toast.fail({ title: t('assistant.renameFailed'), detail: error })
    }
  }

  const handleExportMarkdown = async (sessionId: string) => {
    if (!nativeAvailable || exportingId) return
    setExportingId(sessionId)
    try {
      const exported = await assistantApi.exportSessionMarkdown(sessionId)
      toast.ok(t('assistant.page.sessionExported', { file: exported.fileName }))
    } catch (error) {
      toast.fail({ title: t('assistant.page.sessionExportFailed'), detail: error })
    } finally {
      setExportingId(null)
    }
  }

  const filteredSessions = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return sessions.filter((s) => {
      if (filter === 'pinned' && !s.pinned) return false
      if (filter === 'scheduled' && !isScheduledSession(s)) return false
      if (needle && !s.title.toLowerCase().includes(needle)) return false
      return true
    })
  }, [sessions, filter, search])

  const grouped = useMemo(() => {
    if (variant === 'popover') {
      return [{ key: 'all' as const, label: null as string | null, items: filteredSessions }]
    }
    const now = Date.now()
    const pinned: AssistantSessionSummary[] = []
    const today: AssistantSessionSummary[] = []
    const week: AssistantSessionSummary[] = []
    const earlier: AssistantSessionSummary[] = []
    for (const s of filteredSessions) {
      if (s.pinned && filter === 'all') {
        pinned.push(s)
        continue
      }
      const bucket = classifyTimeBucket(s.updatedAt, now)
      if (bucket === 'today') today.push(s)
      else if (bucket === 'week') week.push(s)
      else earlier.push(s)
    }
    const groups: Array<{
      key: string
      label: string | null
      items: AssistantSessionSummary[]
    }> = []
    if (pinned.length > 0) {
      groups.push({ key: 'pinned', label: t('assistant.page.groupPinned'), items: pinned })
    }
    if (today.length > 0) {
      groups.push({ key: 'today', label: t('assistant.page.groupToday'), items: today })
    }
    if (week.length > 0) {
      groups.push({ key: 'week', label: t('assistant.page.groupWeek'), items: week })
    }
    if (earlier.length > 0) {
      groups.push({ key: 'earlier', label: t('assistant.page.groupEarlier'), items: earlier })
    }
    return groups
  }, [filteredSessions, variant, filter, t])

  return (
    <div
      className={cn(
        variant === 'page'
          ? 'tile flex w-[264px] shrink-0 flex-col overflow-hidden'
          : 'flex w-[216px] shrink-0 flex-col overflow-hidden border-r border-stroke-soft-200 bg-bg-weak-50',
      )}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <span className="text-micro font-medium text-text-sub-600">
          {t('assistant.sessionsTitle')}
        </span>
        <Button
          size="3xsmall"
          mode="stroke"
          variant="neutral"
          leftIcon={<AddIcon className="size-3.5" />}
          onClick={() => {
            void createSession()
            onSessionSelected?.()
          }}
        >
          {t('assistant.newSession')}
        </Button>
      </div>

      {variant === 'page' && (
        <div className="flex flex-col gap-2 px-2.5 pb-2">
          <Input
            inputSize="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('assistant.page.searchSessions')}
            leftIcon={<SearchIcon className="size-3.5" />}
          />
          <SegmentControl
            size="small"
            value={filter}
            onChange={(val) => setFilter(val as SessionFilter)}
            items={[
              { value: 'all', label: t('assistant.page.filterAll') },
              { value: 'pinned', label: t('assistant.page.filterPinned') },
              { value: 'scheduled', label: t('assistant.page.filterScheduled') },
            ]}
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {filteredSessions.length === 0 ? (
          <div className="px-2 py-6 text-center text-secondary text-text-soft-400">
            {sessions.length === 0
              ? t('assistant.noSessions')
              : t('assistant.page.noMatchingSessions')}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {grouped.map((group) => (
              <div key={group.key} className="flex flex-col gap-0.5">
                {group.label && (
                  <div className="px-2 pt-1 pb-0.5 text-micro font-medium text-text-soft-400">
                    {group.label}
                  </div>
                )}
                {group.items.map((session) => {
                  const active = session.id === activeSessionId
                  if (editingId === session.id) {
                    return (
                      <div key={session.id} className="px-1 py-0.5">
                        <Input
                          inputSize="small"
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onBlur={() => void commitRename(session.id)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Enter') void commitRename(session.id)
                            if (e.key === 'Escape') setEditingId(null)
                          }}
                        />
                      </div>
                    )
                  }
                  return (
                    <div
                      key={session.id}
                      className={cn(
                        'group flex items-center gap-1 rounded-control px-2 py-1.5',
                        active
                          ? 'bg-bg-active text-text-strong-950'
                          : 'text-text-sub-600 hover:bg-bg-hover',
                      )}
                    >
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        contentAlign="start"
                        className="min-w-0 flex-1 shrink px-0"
                        onClick={() => {
                          void selectSession(session.id)
                          onSessionSelected?.()
                        }}
                      >
                        {session.title}
                      </Button>
                      {session.pendingApprovalCount > 0 && (
                        <Badge size="small" color="warning" variant="soft">
                          {session.pendingApprovalCount}
                        </Badge>
                      )}
                      <div className="flex shrink-0 items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                        <IconButton
                          size="3xsmall"
                          label={session.pinned ? t('assistant.unpin') : t('assistant.pin')}
                          icon={
                            session.pinned ? (
                              <UnpinIconApp className="size-3.5" />
                            ) : (
                              <PinIconApp className="size-3.5" />
                            )
                          }
                          onClick={() => void pinSession(session.id, !session.pinned)}
                        />
                        {variant === 'page' && nativeAvailable && (
                          <IconButton
                            size="3xsmall"
                            label={t('assistant.page.exportMarkdown')}
                            icon={<DownloadIcon className="size-3.5" />}
                            disabled={exportingId === session.id}
                            onClick={() => void handleExportMarkdown(session.id)}
                          />
                        )}
                        <IconButton
                          size="3xsmall"
                          label={t('assistant.rename')}
                          icon={<RenameIcon className="size-3.5" />}
                          onClick={() => {
                            setEditingId(session.id)
                            setDraftTitle(session.title)
                          }}
                        />
                        <IconButton
                          size="3xsmall"
                          label={t('assistant.deleteSession')}
                          icon={<DeleteIcon className="size-3.5" />}
                          onClick={() => void deleteSession(session.id)}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function AssistantChatThread({
  configured,
  variant = 'popover',
}: {
  configured: boolean
  variant?: 'popover' | 'page'
}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const sendMessage = useAssistant((s) => s.sendMessage)

  return (
    <AssistantRuntimeBridge>
      <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
        <ThreadPrimitive.Viewport
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-contain',
            variant === 'page' ? 'py-3' : 'py-2',
          )}
        >
          <div className={cn(variant === 'page' && 'mx-auto w-full max-w-[820px] px-3')}>
            <ThreadPrimitive.Empty>
              <div className="flex min-h-[260px] flex-col items-center justify-center px-4 py-8">
                <EmptyState
                  icon={<AssistantIcon className="size-[21px] text-primary-text" />}
                  headingLevel={3}
                  title={t('assistant.emptyTitle')}
                  hint={
                    configured
                      ? t('assistant.emptyConfiguredDesc')
                      : t('assistant.emptyUnconfiguredDesc')
                  }
                  action={
                    !configured
                      ? {
                          label: t('assistant.goConfigureModel'),
                          onClick: () =>
                            void useNav.getState().openSettings('assistant'),
                        }
                      : undefined
                  }
                />
                {configured && nativeAvailable && (
                  <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                    {(
                      [
                        t('assistant.starter1'),
                        t('assistant.starter2'),
                        t('assistant.starter3'),
                      ] as const
                    ).map((prompt) => (
                      <Button
                        key={prompt}
                        size="3xsmall"
                        mode="stroke"
                        variant="neutral"
                        className="h-auto min-h-[24px] max-w-full py-1 text-left whitespace-normal"
                        onClick={() => void sendMessage(prompt)}
                      >
                        {prompt}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </ThreadPrimitive.Empty>

            <ThreadPrimitive.Messages
              components={{
                UserMessage: UserMessageRow,
                AssistantMessage: AssistantMessageRow,
              }}
            />
          </div>
        </ThreadPrimitive.Viewport>

        <div className={cn(variant === 'page' && 'mx-auto w-full max-w-[820px] px-3 pb-2')}>
          <RichComposer configured={configured} />
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeBridge>
  )
}
