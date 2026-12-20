import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  IconButton,
  SegmentControl,
  cn,
} from '@proxyshard/shardx-ui-kit'
import type {
  AssistantMessageRecord,
  AssistantPlanStep,
  AssistantSessionLeaseItem,
  AssistantSubagentTaskProgress,
} from '@nexus/contracts/assistant'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  ClockIcon,
  DownloadIcon,
  FileGlyphIcon,
  FolderIcon,
  ImageFileIcon,
  LockedIcon,
  NavBrowsersIcon,
  RefreshIcon,
  RemovePasswordIcon,
  SpinnerIcon,
  StopIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { assistantApi } from '../../raccoon/assistant/api'
import {
  resolveActiveBranchMessages,
  useAssistant,
} from '../../raccoon/assistant/store'
import { PlanStepIcon } from '../../features/assistant/AssistantChatParts'

type InspectorTab = 'plan' | 'files' | 'env'

const EMPTY_MESSAGES: AssistantMessageRecord[] = []
const EMPTY_PLAN: AssistantPlanStep[] = []

interface SessionExportItem {
  id: string
  fileName: string
  relPath: string
  format?: string
}

interface SessionAttachmentItem {
  id: string
  kind: 'image' | 'file'
  name: string
  mimeType: string
}

function SubagentStatusIcon({
  status,
}: {
  status: AssistantSubagentTaskProgress['status']
}) {
  switch (status) {
    case 'completed':
      return <CheckCircleIcon className="size-3.5 shrink-0 text-success-text" />
    case 'running':
      return <SpinnerIcon className="size-3.5 shrink-0 animate-spin text-primary-text" />
    case 'error':
      return <AlertCircleIcon className="size-3.5 shrink-0 text-error-text" />
    case 'cancelled':
      return <StopIcon className="size-3.5 shrink-0 text-text-soft-400" />
    default:
      return <ClockIcon className="size-3.5 shrink-0 text-text-soft-400" />
  }
}

export function AssistantInspector({
  onOpenArtifacts,
}: {
  onOpenArtifacts: () => void
}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const activeSessionId = useAssistant((s) => s.activeSessionId)
  const rawMessages = useAssistant((s) =>
    s.activeSessionId
      ? (s.messagesBySession[s.activeSessionId] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES,
  )
  const activeLeafId = useAssistant((s) =>
    s.activeSessionId ? (s.activeLeafBySession[s.activeSessionId] ?? null) : null,
  )
  const plan = useAssistant((s) =>
    s.activeSessionId ? (s.planBySession[s.activeSessionId] ?? EMPTY_PLAN) : EMPTY_PLAN,
  )
  const subagentLive = useAssistant((s) => s.subagentTasksByToolCall)

  const [tab, setTab] = useState<InspectorTab>('plan')
  const [leases, setLeases] = useState<AssistantSessionLeaseItem[]>([])
  const [l1Allows, setL1Allows] = useState<string[]>([])
  const [envLoading, setEnvLoading] = useState(false)
  const [exportingMd, setExportingMd] = useState(false)

  const branchMessages = useMemo(
    () => resolveActiveBranchMessages(rawMessages, activeLeafId),
    [rawMessages, activeLeafId],
  )

  const subagentGroups = useMemo(() => {
    const groups: Array<{ toolCallId: string; tasks: AssistantSubagentTaskProgress[] }> = []
    for (const msg of branchMessages) {
      for (const part of msg.parts) {
        if (part.type !== 'tool_call' || part.toolName !== 'spawn_subagents') continue
        const live = subagentLive[part.toolCallId]
        if (live && live.length > 0) {
          groups.push({ toolCallId: part.toolCallId, tasks: live })
          continue
        }
        const detail = part.detail as { tasks?: unknown } | undefined
        if (detail && Array.isArray(detail.tasks)) {
          const parsed: AssistantSubagentTaskProgress[] = []
          for (const item of detail.tasks) {
            if (
              item &&
              typeof item === 'object' &&
              typeof (item as { id?: unknown }).id === 'string' &&
              typeof (item as { title?: unknown }).title === 'string'
            ) {
              const rec = item as Record<string, unknown>
              const status =
                rec.status === 'running' ||
                rec.status === 'completed' ||
                rec.status === 'error' ||
                rec.status === 'cancelled'
                  ? rec.status
                  : 'queued'
              parsed.push({
                id: rec.id as string,
                title: rec.title as string,
                status,
                ...(typeof rec.summary === 'string' ? { summary: rec.summary } : {}),
                ...(typeof rec.durationMs === 'number'
                  ? { durationMs: rec.durationMs }
                  : {}),
              })
            }
          }
          if (parsed.length > 0) {
            groups.push({ toolCallId: part.toolCallId, tasks: parsed })
          }
        }
      }
    }
    return groups
  }, [branchMessages, subagentLive])

  const { attachments, exports: sessionExports } = useMemo(() => {
    const attList: SessionAttachmentItem[] = []
    const expList: SessionExportItem[] = []
    const seenAtt = new Set<string>()
    const seenExp = new Set<string>()
    for (const msg of branchMessages) {
      for (const part of msg.parts) {
        if (part.type === 'image_ref' || part.type === 'file_ref') {
          if (seenAtt.has(part.attachmentId)) continue
          seenAtt.add(part.attachmentId)
          attList.push({
            id: part.attachmentId,
            kind: part.type === 'image_ref' ? 'image' : 'file',
            name: part.name ?? part.attachmentId,
            mimeType: part.mimeType,
          })
        } else if (part.type === 'tool_call' && part.toolName === 'export_artifact') {
          const detail = part.detail as
            | {
                relPath?: unknown
                fileName?: unknown
                format?: unknown
                exportArtifact?: Record<string, unknown>
              }
            | undefined
          const nested =
            detail?.exportArtifact && typeof detail.exportArtifact === 'object'
              ? detail.exportArtifact
              : detail
          const relPath = typeof nested?.relPath === 'string' ? nested.relPath : null
          const fileName =
            typeof nested?.fileName === 'string' ? nested.fileName : relPath
          if (relPath && fileName && !seenExp.has(relPath)) {
            seenExp.add(relPath)
            expList.push({
              id: part.toolCallId,
              fileName,
              relPath,
              ...(typeof nested?.format === 'string' ? { format: nested.format } : {}),
            })
          }
        }
      }
    }
    return { attachments: attList, exports: expList }
  }, [branchMessages])

  const tokenTotals = useMemo(() => {
    let input = 0
    let output = 0
    let reasoning = 0
    for (const msg of branchMessages) {
      if (!msg.usage) continue
      input += msg.usage.inputTokens
      output += msg.usage.outputTokens
      reasoning += msg.usage.reasoningTokens ?? 0
    }
    return { input, output, reasoning }
  }, [branchMessages])

  const reloadEnv = useCallback(async () => {
    if (!nativeAvailable || !activeSessionId) {
      setLeases([])
      setL1Allows([])
      return
    }
    setEnvLoading(true)
    try {
      const [nextLeases, nextAllows] = await Promise.all([
        assistantApi.listSessionLeases(activeSessionId),
        assistantApi.listSessionL1Allows(activeSessionId),
      ])
      setLeases(nextLeases)
      setL1Allows(nextAllows)
    } catch {
      // Keep previous inspector snapshot on transient read failure.
    } finally {
      setEnvLoading(false)
    }
  }, [nativeAvailable, activeSessionId])

  useEffect(() => {
    if (tab === 'env') {
      void reloadEnv()
    }
  }, [tab, reloadEnv])

  const handleReleaseLease = async (lease: AssistantSessionLeaseItem) => {
    if (!activeSessionId) return
    try {
      await assistantApi.releaseSessionLease(activeSessionId, lease.profileId)
      toast.ok(t('assistant.inspector.leaseReleased', { name: lease.profileName }))
      await reloadEnv()
    } catch (error) {
      toast.fail({ title: t('assistant.inspector.leaseReleaseFailed'), detail: error })
    }
  }

  const handleRevokeL1 = async (toolName?: string) => {
    if (!activeSessionId) return
    try {
      const remaining = await assistantApi.revokeSessionL1Allow(
        activeSessionId,
        toolName ?? null,
      )
      setL1Allows(remaining)
      toast.ok(t('assistant.inspector.l1Revoked'))
    } catch (error) {
      toast.fail({ title: t('assistant.inspector.l1RevokeFailed'), detail: error })
    }
  }

  const handleExportSessionMd = async () => {
    if (!activeSessionId || !nativeAvailable) return
    setExportingMd(true)
    try {
      const item = await assistantApi.exportSessionMarkdown(activeSessionId)
      toast.ok(t('assistant.page.sessionExported', { file: item.fileName }))
    } catch (error) {
      toast.fail({ title: t('assistant.page.sessionExportFailed'), detail: error })
    } finally {
      setExportingMd(false)
    }
  }

  return (
    <aside
      data-assistant-inspector=""
      className="tile flex w-[320px] shrink-0 flex-col overflow-hidden"
    >
      <div className="shrink-0 border-b border-stroke-soft-200 px-3 py-2">
        <SegmentControl
          size="small"
          semantics="tabs"
          value={tab}
          onChange={(val) => setTab(val as InspectorTab)}
          items={[
            { value: 'plan', label: t('assistant.inspector.tabPlan') },
            { value: 'files', label: t('assistant.inspector.tabFiles') },
            { value: 'env', label: t('assistant.inspector.tabEnv') },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === 'plan' && (
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-micro font-medium text-text-sub-600">
                  {t('assistant.inspector.planHeading')}
                </span>
                {plan.length > 0 && (
                  <Badge size="small" color="gray" variant="soft">
                    {plan.filter((s) => s.status === 'completed').length}/{plan.length}
                  </Badge>
                )}
              </div>
              {plan.length === 0 ? (
                <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
                  {t('assistant.inspector.planEmpty')}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2.5">
                  {plan.map((step) => (
                    <div key={step.id} className="flex items-start gap-2 text-secondary">
                      <div className="mt-0.5">
                        <PlanStepIcon status={step.status} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            'break-words text-text-strong-950',
                            step.status === 'completed' &&
                              'text-text-soft-400 line-through',
                          )}
                        >
                          {step.title}
                        </div>
                        {step.note && (
                          <div className="mt-0.5 text-micro text-text-soft-400">
                            {step.note}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <span className="text-micro font-medium text-text-sub-600">
                {t('assistant.inspector.subagentsHeading')}
              </span>
              {subagentGroups.length === 0 ? (
                <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
                  {t('assistant.inspector.subagentsEmpty')}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {subagentGroups.map((group) => (
                    <div
                      key={group.toolCallId}
                      className="flex flex-col gap-1.5 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2.5"
                    >
                      {group.tasks.map((task) => (
                        <div key={task.id} className="flex items-start gap-2 text-secondary">
                          <div className="mt-0.5">
                            <SubagentStatusIcon status={task.status} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-text-strong-950">
                                {task.title}
                              </span>
                              {typeof task.durationMs === 'number' && (
                                <span
                                  data-numeric=""
                                  className="mono shrink-0 text-micro text-text-soft-400"
                                >
                                  {(task.durationMs / 1000).toFixed(1)}s
                                </span>
                              )}
                            </div>
                            {task.summary && (
                              <div className="mt-0.5 line-clamp-2 text-micro text-text-sub-600">
                                {task.summary}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'files' && (
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-micro font-medium text-text-sub-600">
                  {t('assistant.inspector.exportsHeading')}
                </span>
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="primary"
                  onClick={onOpenArtifacts}
                >
                  {t('assistant.inspector.openAllArtifacts')}
                </Button>
              </div>
              {sessionExports.length === 0 ? (
                <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
                  {t('assistant.inspector.exportsEmpty')}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {sessionExports.map((exp) => (
                    <div
                      key={exp.relPath}
                      className="flex flex-col gap-1.5 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <FileGlyphIcon className="size-3.5 shrink-0 text-primary-text" />
                        <span className="min-w-0 flex-1 truncate text-secondary font-medium text-text-strong-950">
                          {exp.fileName}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          size="3xsmall"
                          mode="stroke"
                          variant="neutral"
                          onClick={() =>
                            void assistantApi.openExport(exp.relPath).catch((error) => {
                              toast.fail({
                                title: t('assistant.exportOpenFailed'),
                                detail: error,
                              })
                            })
                          }
                        >
                          {t('assistant.exportOpen')}
                        </Button>
                        <Button
                          size="3xsmall"
                          mode="ghost"
                          variant="neutral"
                          leftIcon={<FolderIcon className="size-3.5" />}
                          onClick={() =>
                            void assistantApi.revealExport(exp.relPath).catch((error) => {
                              toast.fail({
                                title: t('assistant.exportRevealFailed'),
                                detail: error,
                              })
                            })
                          }
                        >
                          {t('assistant.exportReveal')}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <span className="text-micro font-medium text-text-sub-600">
                {t('assistant.inspector.attachmentsHeading')}
              </span>
              {attachments.length === 0 ? (
                <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
                  {t('assistant.inspector.attachmentsEmpty')}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2"
                    >
                      {att.kind === 'image' ? (
                        <ImageFileIcon className="size-3.5 shrink-0 text-text-sub-600" />
                      ) : (
                        <FileGlyphIcon className="size-3.5 shrink-0 text-text-sub-600" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-secondary text-text-strong-950">
                          {att.name}
                        </div>
                        <div className="mono truncate text-micro text-text-soft-400">
                          {att.mimeType}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'env' && (
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-micro font-medium text-text-sub-600">
                  {t('assistant.inspector.leasesHeading')}
                </span>
                <IconButton
                  size="3xsmall"
                  label={t('assistant.scheduleRefresh')}
                  icon={<RefreshIcon className="size-3.5" />}
                  disabled={envLoading}
                  onClick={() => void reloadEnv()}
                />
              </div>
              {leases.length === 0 ? (
                <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
                  {t('assistant.inspector.leasesEmpty')}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {leases.map((lease) => (
                    <div
                      key={lease.leaseId}
                      className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <NavBrowsersIcon className="size-3.5 shrink-0 text-primary-text" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-secondary font-medium text-text-strong-950">
                            {lease.profileName}
                          </div>
                          <div className="mono text-micro text-text-soft-400">
                            {t('assistant.inspector.leaseIdle', {
                              seconds: String(lease.idleSeconds),
                            })}
                          </div>
                        </div>
                      </div>
                      <Button
                        size="3xsmall"
                        mode="stroke"
                        variant="error"
                        onClick={() => void handleReleaseLease(lease)}
                      >
                        {t('assistant.inspector.releaseLease')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-micro font-medium text-text-sub-600">
                  {t('assistant.inspector.l1AllowsHeading')}
                </span>
                {l1Allows.length > 0 && (
                  <Button
                    size="3xsmall"
                    mode="ghost"
                    variant="error"
                    onClick={() => void handleRevokeL1()}
                  >
                    {t('assistant.inspector.revokeAll')}
                  </Button>
                )}
              </div>
              {l1Allows.length === 0 ? (
                <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
                  {t('assistant.inspector.l1AllowsEmpty')}
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {l1Allows.map((tool) => (
                    <div
                      key={tool}
                      className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <LockedIcon className="size-3.5 shrink-0 text-text-soft-400" />
                        <span className="mono truncate text-micro text-text-strong-950">
                          {tool}
                        </span>
                      </div>
                      <IconButton
                        size="3xsmall"
                        label={t('assistant.inspector.revokeTool')}
                        icon={<RemovePasswordIcon className="size-3.5" />}
                        onClick={() => void handleRevokeL1(tool)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <span className="text-micro font-medium text-text-sub-600">
                {t('assistant.inspector.sessionStatsHeading')}
              </span>
              <div className="flex flex-col gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3">
                <div className="grid grid-cols-2 gap-2 text-secondary">
                  <div>
                    <div className="text-micro text-text-soft-400">
                      {t('assistant.inspector.inputTokens')}
                    </div>
                    <div data-numeric="" className="mono font-medium text-text-strong-950">
                      {tokenTotals.input.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-micro text-text-soft-400">
                      {t('assistant.inspector.outputTokens')}
                    </div>
                    <div data-numeric="" className="mono font-medium text-text-strong-950">
                      {tokenTotals.output.toLocaleString()}
                    </div>
                  </div>
                </div>
                {activeSessionId && nativeAvailable && (
                  <Button
                    size="small"
                    mode="stroke"
                    variant="neutral"
                    isLoading={exportingMd}
                    leftIcon={<DownloadIcon className="size-3.5" />}
                    onClick={() => void handleExportSessionMd()}
                  >
                    {t('assistant.page.exportMarkdown')}
                  </Button>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </aside>
  )
}
