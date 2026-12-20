import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  DismissButton,
  IconButton,
  SegmentControl,
  Tooltip,
} from '@proxyshard/shardx-ui-kit'
import type { AssistantPlanStep } from '@nexus/contracts/assistant'
import { PageBody, PageHeader } from '../../widgets/PageHeader'
import { NavSettingsIcon, PeekIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { useAssistant } from '../../raccoon/assistant/store'
import {
  AssistantChatThread,
  AssistantSessionList,
  SessionPlanBar,
} from '../../features/assistant/AssistantChatParts'
import { AssistantAdvancedSections } from '../../features/assistant/AssistantAdvancedSections'
import { AssistantArtifactsView } from './AssistantArtifactsView'
import { AssistantInspector } from './AssistantInspector'
import { AssistantKnowledgeView } from './AssistantKnowledgeView'
import { AssistantPlaybooksView } from './AssistantPlaybooksView'

export type AgentPageTab = 'chat' | 'playbooks' | 'schedules' | 'artifacts' | 'knowledge'

const EMPTY_PLAN: AssistantPlanStep[] = []

export function AssistantPage() {
  const t = useT()
  const initialized = useAssistant((s) => s.initialized)
  const bootstrap = useAssistant((s) => s.bootstrap)
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const settings = useAssistant((s) => s.settings)
  const providers = useAssistant((s) => s.providers)
  const activePlan = useAssistant((s) =>
    s.activeSessionId ? (s.planBySession[s.activeSessionId] ?? EMPTY_PLAN) : EMPTY_PLAN,
  )
  const selectSession = useAssistant((s) => s.selectSession)
  const error = useAssistant((s) => s.error)
  const clearError = useAssistant((s) => s.clearError)

  const [tab, setTab] = useState<AgentPageTab>('chat')
  const [inspectorOpen, setInspectorOpen] = useState(true)

  useEffect(() => {
    if (!initialized) {
      void bootstrap()
    }
  }, [initialized, bootstrap])

  const configured = useMemo(() => {
    if (!settings.primaryProviderId) return false
    return providers.some((p) => p.id === settings.primaryProviderId && p.enabled)
  }, [providers, settings.primaryProviderId])

  const activeModelLabel = useMemo(() => {
    if (!configured || !settings.primaryModelId) return null
    return settings.primaryModelId
  }, [configured, settings.primaryModelId])

  const handleOpenSessionFromSchedule = (sessionId: string) => {
    void selectSession(sessionId)
    setTab('chat')
  }

  return (
    <div data-assistant-page="" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PageHeader
        title={t('assistant.page.title')}
        after={
          <SegmentControl
            size="small"
            fit
            semantics="tabs"
            value={tab}
            onChange={(val) => setTab(val as AgentPageTab)}
            items={[
              { value: 'chat', label: t('assistant.page.tabChat') },
              { value: 'playbooks', label: t('assistant.page.tabPlaybooks') },
              { value: 'schedules', label: t('assistant.page.tabSchedules') },
              { value: 'artifacts', label: t('assistant.page.tabArtifacts') },
              { value: 'knowledge', label: t('assistant.page.tabKnowledge') },
            ]}
          />
        }
        actions={
          <>
            {activeModelLabel && (
              <Badge size="small" color="gray" variant="soft">
                <span className="mono">{activeModelLabel}</span>
              </Badge>
            )}
            <Tooltip content={t('assistant.approvalModeHint')} side="bottom">
              <Button
                size="xsmall"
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
            {tab === 'chat' && (
              <IconButton
                size="xsmall"
                mode={inspectorOpen ? 'lighter' : 'stroke'}
                variant={inspectorOpen ? 'primary' : 'neutral'}
                label={t('assistant.inspector.toggle')}
                icon={<PeekIcon className="size-3.5" />}
                onClick={() => setInspectorOpen((prev) => !prev)}
              />
            )}
            <IconButton
              size="xsmall"
              mode="stroke"
              label={t('assistant.openSettings')}
              icon={<NavSettingsIcon className="size-3.5" />}
              onClick={() => void useNav.getState().openSettings('assistant')}
            />
          </>
        }
      />

      {!nativeAvailable && (
        <div className="shrink-0 px-gutter pb-2">
          <div className="tile px-3 py-2 text-secondary text-text-sub-600">
            {t('assistant.previewNotice')}
          </div>
        </div>
      )}

      {tab === 'chat' && (
        <PageBody scroll={false}>
          <div className="flex min-h-0 flex-1 gap-panel overflow-hidden">
            <AssistantSessionList variant="page" />

            <div className="tile flex min-w-0 flex-1 flex-col overflow-hidden">
              {error && (
                <div
                  role="alert"
                  className="flex shrink-0 items-center justify-between gap-2 border-b border-stroke-soft-200 bg-error-tint px-4 py-2 text-secondary text-error-text"
                >
                  <span className="min-w-0 truncate">{error}</span>
                  <DismissButton label={t('assistant.dismissError')} onClick={clearError} />
                </div>
              )}

              <SessionPlanBar steps={activePlan} />

              <AssistantChatThread configured={configured} variant="page" />
            </div>

            {inspectorOpen && (
              <AssistantInspector onOpenArtifacts={() => setTab('artifacts')} />
            )}
          </div>
        </PageBody>
      )}

      {tab === 'playbooks' && (
        <PageBody scrollKey="assistant-playbooks">
          <AssistantPlaybooksView
            configured={configured}
            onLaunched={() => setTab('chat')}
          />
        </PageBody>
      )}

      {tab === 'schedules' && (
        <PageBody scrollKey="assistant-schedules">
          <AssistantAdvancedSections
            sections={['schedules', 'webhooks']}
            onOpenSession={handleOpenSessionFromSchedule}
          />
        </PageBody>
      )}

      {tab === 'artifacts' && (
        <PageBody scroll={false}>
          <AssistantArtifactsView onOpenChatWithExport={() => setTab('chat')} />
        </PageBody>
      )}

      {tab === 'knowledge' && (
        <PageBody scrollKey="assistant-knowledge">
          <AssistantKnowledgeView />
        </PageBody>
      )}
    </div>
  )
}
