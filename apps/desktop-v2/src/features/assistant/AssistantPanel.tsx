import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActionBarPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
} from '@assistant-ui/react'
import {
  Badge,
  Button,
  DismissButton,
  EmptyState,
  IconButton,
  Input,
  Tag,
  Tooltip,
  cn,
  useContextMenu,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import type { AssistantApprovalRecord } from '@nexus/contracts/assistant'
import {
  AddIcon,
  AlertCircleIcon,
  AssistantIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DeleteIcon,
  ImageFileIcon,
  NavSettingsIcon,
  PinIconApp,
  RefreshIcon,
  RenameIcon,
  SidebarIcon,
  SpinnerIcon,
  UnfoldMoreIcon,
  UnpinIconApp,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { toast } from '../../shared/model/toast'
import { assistantApi } from '../../raccoon/assistant/api'
import {
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  useAssistant,
} from '../../raccoon/assistant/store'
import { ApprovalCard } from './ApprovalCard'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantRuntimeBridge } from './AssistantRuntimeBridge'
import { RichComposer, mentionKindIcon } from './RichComposer'
import { TakeoverCard } from './TakeoverCard'
import { ToolCallCard, UiIntentButton } from './ToolCallCard'

const EMPTY_APPROVALS: AssistantApprovalRecord[] = []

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

function UserMessageRow() {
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

function AssistantMessageRow() {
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
      <div className="flex items-center gap-1.5 text-micro text-text-soft-400">
        <AssistantIcon className="size-3.5 text-primary-text" />
        <span>{t('assistant.title')}</span>
        {record?.modelId && (
          <span className="mono truncate">{record.modelId}</span>
        )}
        {isRunning && <SpinnerIcon className="size-3.5 animate-spin text-primary-text" />}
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

function SessionSidebar() {
  const t = useT()
  const sessions = useAssistant((s) => s.sessions)
  const activeSessionId = useAssistant((s) => s.activeSessionId)
  const selectSession = useAssistant((s) => s.selectSession)
  const createSession = useAssistant((s) => s.createSession)
  const renameSession = useAssistant((s) => s.renameSession)
  const pinSession = useAssistant((s) => s.pinSession)
  const deleteSession = useAssistant((s) => s.deleteSession)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')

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

  return (
    <div className="flex w-[216px] shrink-0 flex-col border-r border-stroke-soft-200 bg-bg-weak-50">
      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
        <span className="text-micro font-medium text-text-sub-600">
          {t('assistant.sessionsTitle')}
        </span>
        <IconButton
          size="3xsmall"
          label={t('assistant.newSession')}
          icon={<AddIcon className="size-3.5" />}
          onClick={() => void createSession()}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {sessions.length === 0 ? (
          <div className="px-2 py-4 text-center text-secondary text-text-soft-400">
            {t('assistant.noSessions')}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {sessions.map((session) => {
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
                      ? 'bg-bg-white-0 text-text-strong-950'
                      : 'text-text-sub-600 hover:bg-bg-white-0/60',
                  )}
                >
                  <Button
                    size="3xsmall"
                    mode="ghost"
                    variant="neutral"
                    className="min-w-0 flex-1 justify-start !px-0"
                    onClick={() => void selectSession(session.id)}
                  >
                    <span className="truncate">{session.title}</span>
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
        )}
      </div>
    </div>
  )
}

export function AssistantPanel() {
  const t = useT()
  const wideMode = useAssistant((s) => s.wideMode)
  const panelWidth = useAssistant((s) => s.panelWidth)
  const setOpen = useAssistant((s) => s.setOpen)
  const setWideMode = useAssistant((s) => s.setWideMode)
  const setPanelWidth = useAssistant((s) => s.setPanelWidth)
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const settings = useAssistant((s) => s.settings)
  const providers = useAssistant((s) => s.providers)
  const sessions = useAssistant((s) => s.sessions)
  const activeSessionId = useAssistant((s) => s.activeSessionId)
  const selectSession = useAssistant((s) => s.selectSession)
  const createSession = useAssistant((s) => s.createSession)
  const sendMessage = useAssistant((s) => s.sendMessage)
  const error = useAssistant((s) => s.error)
  const clearError = useAssistant((s) => s.clearError)

  const sessionMenu = useContextMenu()
  const resizingRef = useRef<{ startX: number; startW: number } | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.()
    }
  }, [])

  const configured = useMemo(() => {
    if (!settings.primaryProviderId) return false
    return providers.some((p) => p.id === settings.primaryProviderId && p.enabled)
  }, [providers, settings.primaryProviderId])

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null

  const sessionMenuItems = useMemo<MenuItem[]>(() => {
    const items: MenuItem[] = [
      {
        label: t('assistant.newSession'),
        onSelect: () => {
          void createSession()
        },
      },
    ]
    if (sessions.length > 0) {
      items.push({ type: 'separator' })
      for (const session of sessions) {
        items.push({
          type: 'radio',
          label: session.title,
          checked: session.id === activeSessionId,
          onSelect: () => {
            void selectSession(session.id)
          },
        })
      }
    }
    return items
  }, [sessions, activeSessionId, createSession, selectSession, t])

  const startResize = (clientX: number) => {
    resizeCleanupRef.current?.()
    resizingRef.current = { startX: clientX, startW: panelWidth }
    const onMove = (ev: MouseEvent) => {
      const state = resizingRef.current
      if (!state) return
      const delta = state.startX - ev.clientX
      const next = Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, state.startW + delta))
      setPanelWidth(next)
    }
    const cleanup = () => {
      resizingRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', cleanup)
      resizeCleanupRef.current = null
    }
    resizeCleanupRef.current = cleanup
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', cleanup)
  }

  const resolvedWidth = wideMode
    ? 'min(780px, calc(100vw - 48px))'
    : `${panelWidth}px`

  return (
    <section
      role="dialog"
      aria-label={t('assistant.title')}
      data-assistant-panel=""
      style={{ width: resolvedWidth }}
      className="white-surface relative flex h-[min(640px,calc(100vh-88px))] max-w-[calc(100vw-32px)] overflow-hidden rounded-dialog border border-stroke-soft-200 bg-bg-white-0 shadow-lg"
    >
      {!wideMode && (
        <div
          aria-hidden="true"
          onMouseDown={(e) => {
            e.preventDefault()
            startResize(e.clientX)
          }}
          className="absolute top-0 bottom-0 left-0 z-10 w-[5px] cursor-ew-resize"
        />
      )}

      {wideMode && <SessionSidebar />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-stroke-soft-200 px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <AssistantIcon className="size-3.5 shrink-0 text-primary-text" />
            {wideMode ? (
              <span className="truncate text-ui font-semibold text-text-strong-950">
                {activeSession?.title ?? t('assistant.title')}
              </span>
            ) : (
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                className="max-w-[180px]"
                onClick={(e) =>
                  sessionMenu.openFrom(e.currentTarget, sessionMenuItems, {
                    heading: t('assistant.sessionsTitle'),
                  })
                }
              >
                <span className="truncate">
                  {activeSession?.title ?? t('assistant.title')}
                </span>
                <UnfoldMoreIcon className="size-3.5 shrink-0 text-icon-soft-400" />
              </Button>
            )}
            <Tooltip content={t('assistant.approvalModeHint')} side="bottom">
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                onClick={() => void useNav.getState().openSettings('assistant')}
              >
                <Badge
                  size="small"
                  color={settings.approvalMode === 'strict' ? 'gray' : 'primary'}
                  variant="soft"
                >
                  {settings.approvalMode === 'strict'
                    ? t('assistant.modeStrictShort')
                    : t('assistant.modeAutoRoutineShort')}
                </Badge>
              </Button>
            </Tooltip>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              size="3xsmall"
              label={t('assistant.newSession')}
              icon={<AddIcon className="size-3.5" />}
              onClick={() => void createSession()}
            />
            <IconButton
              size="3xsmall"
              label={wideMode ? t('assistant.collapseWide') : t('assistant.expandWide')}
              icon={<SidebarIcon className="size-3.5" />}
              onClick={() => setWideMode(!wideMode)}
            />
            <IconButton
              size="3xsmall"
              label={t('assistant.openSettings')}
              icon={<NavSettingsIcon className="size-3.5" />}
              onClick={() => void useNav.getState().openSettings('assistant')}
            />
            <DismissButton
              label={t('assistant.closePanel')}
              onClick={() => setOpen(false)}
            />
          </div>
        </header>

        {!nativeAvailable && (
          <div className="border-b border-stroke-soft-200 bg-bg-weak-50 px-3 py-2 text-secondary text-text-sub-600">
            {t('assistant.previewNotice')}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-b border-stroke-soft-200 bg-error-tint px-3 py-2 text-secondary text-error-text"
          >
            <span className="min-w-0 truncate">{error}</span>
            <DismissButton label={t('assistant.dismissError')} onClick={clearError} />
          </div>
        )}

        <AssistantRuntimeBridge>
          <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
            <ThreadPrimitive.Viewport className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2">
              <ThreadPrimitive.Empty>
                <div className="flex h-full flex-col items-center justify-center px-4 py-6">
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
            </ThreadPrimitive.Viewport>

            <RichComposer configured={configured} />
          </ThreadPrimitive.Root>
        </AssistantRuntimeBridge>
      </div>
      {sessionMenu.node}
    </section>
  )
}
