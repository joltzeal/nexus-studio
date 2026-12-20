import { useEffect, useMemo, useRef } from 'react'
import {
  Badge,
  Button,
  DismissButton,
  IconButton,
  Tooltip,
  useContextMenu,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import type { AssistantPlanStep } from '@nexus/contracts/assistant'
import {
  AddIcon,
  AssistantIcon,
  ExternalLinkIcon,
  NavSettingsIcon,
  SidebarIcon,
  UnfoldMoreIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import {
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  useAssistant,
} from '../../raccoon/assistant/store'
import {
  AssistantChatThread,
  AssistantSessionList,
  SessionPlanBar,
} from './AssistantChatParts'

const EMPTY_PLAN: AssistantPlanStep[] = []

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
  const activePlan = useAssistant((s) =>
    s.activeSessionId ? (s.planBySession[s.activeSessionId] ?? EMPTY_PLAN) : EMPTY_PLAN,
  )
  const selectSession = useAssistant((s) => s.selectSession)
  const createSession = useAssistant((s) => s.createSession)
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

  const openFullWorkspace = () => {
    setOpen(false)
    void useNav.getState().setSection('assistant')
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

      {wideMode && <AssistantSessionList variant="popover" />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-stroke-soft-200 px-3">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <AssistantIcon className="size-3.5 shrink-0 text-primary-text" />
            {wideMode ? (
              <span className="min-w-0 truncate text-ui font-semibold text-text-strong-950">
                {activeSession?.title ?? t('assistant.title')}
              </span>
            ) : (
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                contentAlign="start"
                className="min-w-0 max-w-[180px] shrink"
                rightIcon={<UnfoldMoreIcon className="size-3.5 text-icon-soft-400" />}
                onClick={(e) =>
                  sessionMenu.openFrom(e.currentTarget, sessionMenuItems, {
                    heading: t('assistant.sessionsTitle'),
                  })
                }
              >
                {activeSession?.title ?? t('assistant.title')}
              </Button>
            )}
            <Tooltip content={t('assistant.approvalModeHint')} side="bottom">
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                className="shrink-0 whitespace-nowrap"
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
              label={t('assistant.page.openInPage')}
              icon={<ExternalLinkIcon className="size-3.5" />}
              onClick={openFullWorkspace}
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

        <SessionPlanBar steps={activePlan} />

        <AssistantChatThread configured={configured} variant="popover" />
      </div>
      {sessionMenu.node}
    </section>
  )
}
