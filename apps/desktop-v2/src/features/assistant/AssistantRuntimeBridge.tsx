import { useCallback, useMemo, type ReactNode } from 'react'
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import type { AssistantMessageRecord } from '@nexus/contracts/assistant'
import {
  resolveActiveBranchMessages,
  useAssistant,
} from '../../raccoon/assistant/store'

const EMPTY_MESSAGES: AssistantMessageRecord[] = []

function toThreadMessageLike(record: AssistantMessageRecord): ThreadMessageLike {
  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'reasoning'; text: string }
  > = []

  for (const part of record.parts) {
    if (part.type === 'thinking') {
      content.push({ type: 'reasoning', text: part.text })
    } else if (part.type === 'text') {
      content.push({ type: 'text', text: part.text })
    }
  }

  if (content.length === 0) {
    if (record.status === 'error' && record.errorMessage) {
      content.push({ type: 'text', text: record.errorMessage })
    } else {
      content.push({ type: 'text', text: '' })
    }
  }

  const status: ThreadMessageLike['status'] =
    record.role === 'assistant'
      ? record.status === 'streaming'
        ? { type: 'running' }
        : record.status === 'cancelled'
          ? { type: 'incomplete', reason: 'cancelled' }
          : record.status === 'error'
            ? {
                type: 'incomplete',
                reason: 'error',
                error: record.errorMessage ?? '执行失败',
              }
            : { type: 'complete', reason: 'stop' }
      : undefined

  return {
    id: record.id,
    role: record.role,
    content,
    createdAt: new Date(record.createdAt),
    ...(status ? { status } : {}),
  }
}

export function AssistantRuntimeBridge({ children }: { children: ReactNode }) {
  const activeSessionId = useAssistant((s) => s.activeSessionId)
  const rawMessages = useAssistant((s) =>
    s.activeSessionId ? (s.messagesBySession[s.activeSessionId] ?? EMPTY_MESSAGES) : EMPTY_MESSAGES,
  )
  const activeLeafId = useAssistant((s) =>
    s.activeSessionId ? (s.activeLeafBySession[s.activeSessionId] ?? null) : null,
  )
  const isRunning = useAssistant((s) => s.activeRunId !== null)
  const sendMessage = useAssistant((s) => s.sendMessage)
  const regenerateMessage = useAssistant((s) => s.regenerateMessage)
  const cancelActiveRun = useAssistant((s) => s.cancelActiveRun)

  const branchMessages = useMemo(
    () => resolveActiveBranchMessages(rawMessages, activeLeafId),
    [rawMessages, activeLeafId],
  )

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = message.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim()
      if (!text) return
      await sendMessage(text, {
        parentMessageId: message.parentId ?? undefined,
      })
    },
    [sendMessage],
  )

  const onReload = useCallback(
    async (parentId: string | null) => {
      if (!parentId) return
      await regenerateMessage(parentId)
    },
    [regenerateMessage],
  )

  const onCancel = useCallback(async () => {
    await cancelActiveRun()
  }, [cancelActiveRun])

  const runtime = useExternalStoreRuntime({
    messages: branchMessages,
    isRunning,
    convertMessage: toThreadMessageLike,
    onNew,
    onReload,
    onCancel,
  })

  return (
    <AssistantRuntimeProvider key={activeSessionId ?? 'empty'} runtime={runtime}>
      {children}
    </AssistantRuntimeProvider>
  )
}
