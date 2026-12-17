import { useEffect, useState } from 'react'
import { Badge, IconButton, Button, cn } from '@proxyshard/shardx-ui-kit'
import type {
  AssistantMessagePart,
  AssistantToolCallState,
  AssistantToolSource,
  AssistantUiIntent,
} from '@nexus/contracts/assistant'
import {
  AlertCircleIcon,
  AlertIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  SpinnerIcon,
  StopIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { assistantApi } from '../../raccoon/assistant/api'
import { executeUiIntent, useAssistant } from '../../raccoon/assistant/store'

type ToolCallPart = Extract<AssistantMessagePart, { type: 'tool_call' }>

function formatJsonBlock(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function sourceBadgeMeta(
  t: ReturnType<typeof useT>,
  source: AssistantToolSource,
): { label: string; color: 'gray' | 'information' | 'primary' | 'warning' } {
  switch (source) {
    case 'builtin':
      return { label: t('assistant.toolSource.builtin'), color: 'gray' }
    case 'browser':
      return { label: t('assistant.toolSource.browser'), color: 'information' }
    case 'plugin':
      return { label: t('assistant.toolSource.plugin'), color: 'primary' }
    case 'mcp':
      return { label: t('assistant.toolSource.mcp'), color: 'warning' }
  }
}

function stateBadgeMeta(
  t: ReturnType<typeof useT>,
  state: AssistantToolCallState,
): {
  label: string
  color: 'primary' | 'warning' | 'success' | 'gray' | 'error'
} {
  switch (state) {
    case 'running':
      return { label: t('assistant.toolState.running'), color: 'primary' }
    case 'awaiting_approval':
      return { label: t('assistant.toolState.awaitingApproval'), color: 'warning' }
    case 'completed':
      return { label: t('assistant.toolState.completed'), color: 'success' }
    case 'denied':
      return { label: t('assistant.toolState.denied'), color: 'warning' }
    case 'cancelled':
      return { label: t('assistant.toolState.cancelled'), color: 'gray' }
    case 'error':
      return { label: t('assistant.toolState.error'), color: 'error' }
  }
}

function StateIcon({ state }: { state: AssistantToolCallState }) {
  switch (state) {
    case 'running':
      return <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-primary-text" />
    case 'awaiting_approval':
      return <AlertIcon className="size-3.5 shrink-0 text-warning-text" />
    case 'completed':
      return <CheckCircleIcon className="size-3.5 shrink-0 text-success-text" />
    case 'denied':
    case 'cancelled':
      return <StopIcon className="size-3.5 shrink-0 text-text-soft-400" />
    case 'error':
      return <AlertCircleIcon className="size-3.5 shrink-0 text-error-text" />
  }
}

function ScreenshotThumb({
  attachmentId,
  mimeType,
}: {
  attachmentId: string
  mimeType: string
}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    if (!nativeAvailable) return
    let cancelled = false
    void assistantApi
      .readAttachment(attachmentId)
      .then((res) => {
        if (!cancelled) {
          setSrc(`data:${res.meta.mimeType || mimeType};base64,${res.dataBase64}`)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [attachmentId, mimeType, nativeAvailable])

  if (!src) return null
  return (
    <img
      src={src}
      alt={t('assistant.browserScreenshotAlt')}
      className="mt-2 max-h-[180px] max-w-full rounded-control border border-stroke-soft-200 object-contain"
    />
  )
}

export function ToolCallCard({
  part,
  className,
}: {
  part: ToolCallPart
  className?: string
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const sourceMeta = sourceBadgeMeta(t, part.source)
  const stateMeta = stateBadgeMeta(t, part.state)

  const formattedArgs = formatJsonBlock(part.displayArgs)
  const formattedDetail =
    part.detail !== undefined ? formatJsonBlock(part.detail) : ''
  const hasPayload = formattedArgs.length > 0 || formattedDetail.length > 0
  const screenshotAttachment =
    part.toolName === 'browser_screenshot' &&
    part.detail &&
    typeof part.detail === 'object' &&
    typeof (part.detail as { attachmentId?: unknown }).attachmentId === 'string'
      ? {
          attachmentId: (part.detail as { attachmentId: string }).attachmentId,
          mimeType:
            typeof (part.detail as { mimeType?: unknown }).mimeType === 'string'
              ? (part.detail as { mimeType: string }).mimeType
              : 'image/jpeg',
        }
      : null

  return (
    <div
      data-tool-call-card={part.toolCallId}
      className={cn(
        'my-1.5 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <StateIcon state={part.state} />
          <span className="mono truncate text-secondary font-medium text-text-strong-950">
            {part.toolName}
          </span>
          <Badge size="small" color={sourceMeta.color} variant="soft">
            {sourceMeta.label}
          </Badge>
          <Badge size="small" color={stateMeta.color} variant="soft">
            {stateMeta.label}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {typeof part.durationMs === 'number' && (
            <span data-numeric="" className="mono text-micro text-text-soft-400">
              {t('assistant.toolDurationMs', { ms: String(part.durationMs) })}
            </span>
          )}
          {hasPayload && (
            <IconButton
              size="3xsmall"
              aria-expanded={expanded}
              label={
                expanded
                  ? t('assistant.hideToolDetails')
                  : t('assistant.showToolDetails')
              }
              icon={
                expanded ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )
              }
              onClick={() => setExpanded((prev) => !prev)}
            />
          )}
        </div>
      </div>

      {part.summary && (
        <div className="mt-1 break-words text-secondary text-text-sub-600">
          {part.summary}
        </div>
      )}

      {screenshotAttachment && (
        <ScreenshotThumb
          attachmentId={screenshotAttachment.attachmentId}
          mimeType={screenshotAttachment.mimeType}
        />
      )}

      {expanded && hasPayload && (
        <div className="mt-2 flex flex-col gap-1.5 border-t border-stroke-soft-200 pt-2">
          {formattedArgs.length > 0 && (
            <div>
              <div className="mb-1 text-micro font-medium text-text-soft-400">
                {t('assistant.toolArgsLabel')}
              </div>
              <pre
                data-selectable=""
                className="mono max-h-[160px] overflow-auto rounded-control border border-stroke-soft-200 bg-bg-white-0 p-2 text-micro text-text-sub-600"
              >
                {formattedArgs}
              </pre>
            </div>
          )}
          {formattedDetail.length > 0 && (
            <div>
              <div className="mb-1 text-micro font-medium text-text-soft-400">
                {t('assistant.toolOutputLabel')}
              </div>
              <pre
                data-selectable=""
                className="mono max-h-[180px] overflow-auto rounded-control border border-stroke-soft-200 bg-bg-white-0 p-2 text-micro text-text-sub-600"
              >
                {formattedDetail}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function uiIntentLabel(t: ReturnType<typeof useT>, intent: AssistantUiIntent): string {
  switch (intent.intent) {
    case 'open_profile_peek':
      return t('assistant.intentOpenProfile')
    case 'open_proxy_peek':
      return t('assistant.intentOpenProxy')
    case 'open_sales_agent':
      return t('assistant.intentOpenSalesAgent')
    case 'open_settings_tab':
      return t('assistant.intentOpenSettings', { tab: intent.tab })
    case 'navigate_section':
      return t('assistant.intentNavigateSection', { section: intent.section })
  }
}

export function UiIntentButton({ intent }: { intent: AssistantUiIntent }) {
  const t = useT()
  return (
    <Button
      size="3xsmall"
      mode="stroke"
      variant="neutral"
      leftIcon={<ExternalLinkIcon className="size-3.5" />}
      onClick={() => executeUiIntent(intent)}
    >
      {uiIntentLabel(t, intent)}
    </Button>
  )
}
