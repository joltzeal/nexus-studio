import { useCallback, useEffect, useState } from 'react'
import {
  AlertModal,
  Badge,
  Button,
  DialogModal,
  Input,
  Switch,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import type {
  AssistantMemoryCategory,
  AssistantMemoryRecord,
  AssistantScheduleKind,
  AssistantScheduleNotifyCondition,
  AssistantScheduleRecord,
  AssistantScheduleRunRecord,
  AssistantWebhookKind,
  AssistantWebhookView,
} from '@nexus/contracts/assistant'
import { SettingsGroup } from '../../pages/settings/SettingRow'
import { SelectField } from '../../shared/ui/SelectField'
import {
  AddIcon,
  ClockIcon,
  DeleteIcon,
  EditIcon,
  PinIconApp,
  PlayIcon,
  RefreshIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { assistantApi, formatAssistantError } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'

interface MemoryDraft {
  id?: string
  title: string
  content: string
  category: AssistantMemoryCategory
  tagsText: string
  pinned: boolean
}

interface WebhookDraft {
  id?: string
  name: string
  kind: AssistantWebhookKind
  url: string
  hasExistingUrl: boolean
  secret: string
  hasExistingSecret: boolean
  clearSecret: boolean
  chatId: string
  enabled: boolean
}

interface ScheduleDraft {
  id?: string
  name: string
  prompt: string
  scheduleKind: AssistantScheduleKind
  intervalMinutes: string
  dailyTime: string
  cronExpr: string
  timezone: string
  webhookId: string
  notifyCondition: AssistantScheduleNotifyCondition
  enabled: boolean
}

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

function scheduleStatusLabel(
  t: ReturnType<typeof useT>,
  status: string,
): string {
  switch (status) {
    case 'running':
      return t('assistant.scheduleStatus.running')
    case 'completed':
      return t('assistant.scheduleStatus.completed')
    case 'error':
      return t('assistant.scheduleStatus.error')
    default:
      return t('assistant.scheduleStatus.idle')
  }
}

function memoryCategoryLabel(
  t: ReturnType<typeof useT>,
  category: AssistantMemoryCategory,
): string {
  switch (category) {
    case 'ecommerce':
      return t('assistant.memoryCategory.ecommerce')
    case 'sourcing':
      return t('assistant.memoryCategory.sourcing')
    case 'preference':
      return t('assistant.memoryCategory.preference')
    case 'workflow':
      return t('assistant.memoryCategory.workflow')
    default:
      return t('assistant.memoryCategory.general')
  }
}

function webhookKindLabel(
  t: ReturnType<typeof useT>,
  kind: AssistantWebhookKind,
): string {
  switch (kind) {
    case 'feishu':
      return t('assistant.webhookKind.feishu')
    case 'wecom':
      return t('assistant.webhookKind.wecom')
    case 'dingtalk':
      return t('assistant.webhookKind.dingtalk')
    case 'telegram':
      return t('assistant.webhookKind.telegram')
    case 'slack':
      return t('assistant.webhookKind.slack')
    default:
      return t('assistant.webhookKind.generic')
  }
}

export function AssistantAdvancedSections({
  sections,
  onOpenSession,
}: {
  sections?: readonly ('memories' | 'webhooks' | 'schedules')[]
  onOpenSession?: (sessionId: string) => void
} = {}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const showMemories = !sections || sections.includes('memories')
  const showWebhooks = !sections || sections.includes('webhooks')
  const showSchedules = !sections || sections.includes('schedules')

  // ── Business Memory state ──────────────────────────────────────────────────
  const [memories, setMemories] = useState<AssistantMemoryRecord[]>([])
  const [memoryQuery, setMemoryQuery] = useState('')
  const [memoryModal, setMemoryModal] = useState<MemoryDraft | null>(null)
  const [memorySaving, setMemorySaving] = useState(false)
  const [memoryError, setMemoryError] = useState<string | null>(null)
  const [deletingMemory, setDeletingMemory] = useState<AssistantMemoryRecord | null>(null)

  // ── Webhook state ──────────────────────────────────────────────────────────
  const [webhooks, setWebhooks] = useState<AssistantWebhookView[]>([])
  const [webhookModal, setWebhookModal] = useState<WebhookDraft | null>(null)
  const [webhookSaving, setWebhookSaving] = useState(false)
  const [webhookError, setWebhookError] = useState<string | null>(null)
  const [testingWebhookId, setTestingWebhookId] = useState<string | null>(null)
  const [deletingWebhook, setDeletingWebhook] = useState<AssistantWebhookView | null>(null)

  // ── Schedule state ─────────────────────────────────────────────────────────
  const [schedules, setSchedules] = useState<AssistantScheduleRecord[]>([])
  const [scheduleModal, setScheduleModal] = useState<ScheduleDraft | null>(null)
  const [scheduleSaving, setScheduleSaving] = useState(false)
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [deletingSchedule, setDeletingSchedule] = useState<AssistantScheduleRecord | null>(
    null,
  )
  const [runsModalSchedule, setRunsModalSchedule] =
    useState<AssistantScheduleRecord | null>(null)
  const [scheduleRuns, setScheduleRuns] = useState<AssistantScheduleRunRecord[]>([])
  const [runsLoading, setRunsLoading] = useState(false)

  const reloadAll = useCallback(async () => {
    if (!nativeAvailable) return
    try {
      const [mems, hooks, scheds] = await Promise.all([
        assistantApi.listMemories(
          memoryQuery.trim() ? { query: memoryQuery.trim() } : undefined,
        ),
        assistantApi.listWebhooks(),
        assistantApi.listSchedules(),
      ])
      setMemories(mems)
      setWebhooks(hooks)
      setSchedules(scheds)
    } catch {
      // Ignore silent load errors when native backend is initializing.
    }
  }, [nativeAvailable, memoryQuery])

  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  // ── Memory handlers ────────────────────────────────────────────────────────
  const handleSaveMemory = async () => {
    if (!memoryModal) return
    const title = memoryModal.title.trim()
    const content = memoryModal.content.trim()
    if (!title || !content) {
      setMemoryError(t('assistant.memoryFieldsRequired'))
      return
    }
    setMemorySaving(true)
    setMemoryError(null)
    try {
      const tags = memoryModal.tagsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
      await assistantApi.saveMemory({
        ...(memoryModal.id ? { id: memoryModal.id } : {}),
        title,
        content,
        category: memoryModal.category,
        tags,
        pinned: memoryModal.pinned,
        source: 'user',
      })
      setMemoryModal(null)
      toast.ok(t('assistant.memorySaved'))
      await reloadAll()
    } catch (error) {
      setMemoryError(formatAssistantError(error))
    } finally {
      setMemorySaving(false)
    }
  }

  const handleDeleteMemory = async () => {
    if (!deletingMemory) return
    try {
      await assistantApi.deleteMemory(deletingMemory.id)
      setDeletingMemory(null)
      toast.ok(t('assistant.memoryDeleted'))
      await reloadAll()
    } catch (error) {
      toast.fail({ title: t('assistant.memoryDeleteFailed'), detail: error })
    }
  }

  // ── Webhook handlers ───────────────────────────────────────────────────────
  const handleSaveWebhook = async () => {
    if (!webhookModal) return
    const name = webhookModal.name.trim()
    const url = webhookModal.url.trim()
    if (!name) {
      setWebhookError(t('assistant.webhookNameRequired'))
      return
    }
    if (!webhookModal.hasExistingUrl && !url) {
      setWebhookError(t('assistant.webhookUrlRequired'))
      return
    }
    setWebhookSaving(true)
    setWebhookError(null)
    try {
      await assistantApi.saveWebhook({
        ...(webhookModal.id ? { id: webhookModal.id } : {}),
        name,
        kind: webhookModal.kind,
        ...(url ? { url } : {}),
        ...(webhookModal.secret.trim() ? { secret: webhookModal.secret.trim() } : {}),
        ...(webhookModal.clearSecret ? { clearSecret: true } : {}),
        chatId: webhookModal.chatId.trim() || null,
        enabled: webhookModal.enabled,
      })
      setWebhookModal(null)
      toast.ok(t('assistant.webhookSaved'))
      await reloadAll()
    } catch (error) {
      setWebhookError(formatAssistantError(error))
    } finally {
      setWebhookSaving(false)
    }
  }

  const handleTestWebhook = async (hook: AssistantWebhookView) => {
    setTestingWebhookId(hook.id)
    try {
      const res = await assistantApi.testWebhook(hook.id)
      if (res.ok) {
        toast.ok(
          t('assistant.webhookTestOk', { ms: String(res.latencyMs) }),
        )
      } else {
        toast.fail({
          title: t('assistant.webhookTestFailed'),
          detail: res.message,
          subject: hook.name,
        })
      }
    } catch (error) {
      toast.fail({ title: t('assistant.webhookTestFailed'), detail: error })
    } finally {
      setTestingWebhookId(null)
    }
  }

  const handleDeleteWebhook = async () => {
    if (!deletingWebhook) return
    try {
      await assistantApi.deleteWebhook(deletingWebhook.id)
      setDeletingWebhook(null)
      toast.ok(t('assistant.webhookDeleted'))
      await reloadAll()
    } catch (error) {
      toast.fail({ title: t('assistant.webhookDeleteFailed'), detail: error })
    }
  }

  // ── Schedule handlers ──────────────────────────────────────────────────────
  const handleSaveSchedule = async () => {
    if (!scheduleModal) return
    const name = scheduleModal.name.trim()
    const prompt = scheduleModal.prompt.trim()
    if (!name || !prompt) {
      setScheduleError(t('assistant.scheduleFieldsRequired'))
      return
    }
    setScheduleSaving(true)
    setScheduleError(null)
    try {
      const intervalNum = Number(scheduleModal.intervalMinutes)
      await assistantApi.saveSchedule({
        ...(scheduleModal.id ? { id: scheduleModal.id } : {}),
        name,
        prompt,
        scheduleKind: scheduleModal.scheduleKind,
        intervalMinutes:
          scheduleModal.scheduleKind === 'interval' && Number.isFinite(intervalNum)
            ? Math.trunc(intervalNum)
            : null,
        dailyTime:
          scheduleModal.scheduleKind === 'daily'
            ? scheduleModal.dailyTime.trim()
            : null,
        cronExpr:
          scheduleModal.scheduleKind === 'cron'
            ? scheduleModal.cronExpr.trim()
            : null,
        timezone: scheduleModal.timezone.trim() || null,
        webhookId: scheduleModal.webhookId || null,
        notifyCondition: scheduleModal.notifyCondition,
        enabled: scheduleModal.enabled,
      })
      setScheduleModal(null)
      toast.ok(t('assistant.scheduleSaved'))
      await reloadAll()
    } catch (error) {
      setScheduleError(formatAssistantError(error))
    } finally {
      setScheduleSaving(false)
    }
  }

  const handleToggleSchedule = async (sched: AssistantScheduleRecord, enabled: boolean) => {
    try {
      await assistantApi.toggleSchedule(sched.id, enabled)
      await reloadAll()
    } catch (error) {
      toast.fail({ title: t('assistant.scheduleToggleFailed'), detail: error })
    }
  }

  const handleRunScheduleNow = async (sched: AssistantScheduleRecord) => {
    try {
      await assistantApi.runScheduleNow(sched.id)
      toast.ok(t('assistant.scheduleTriggered', { name: sched.name }))
      setTimeout(() => void reloadAll(), 1500)
    } catch (error) {
      toast.fail({ title: t('assistant.scheduleRunFailed'), detail: error })
    }
  }

  const handleDeleteSchedule = async () => {
    if (!deletingSchedule) return
    try {
      await assistantApi.deleteSchedule(deletingSchedule.id)
      setDeletingSchedule(null)
      toast.ok(t('assistant.scheduleDeleted'))
      await reloadAll()
    } catch (error) {
      toast.fail({ title: t('assistant.scheduleDeleteFailed'), detail: error })
    }
  }

  const openScheduleRuns = async (sched: AssistantScheduleRecord) => {
    setRunsModalSchedule(sched)
    setRunsLoading(true)
    try {
      const runs = await assistantApi.listScheduleRuns(sched.id, 20)
      setScheduleRuns(runs)
    } catch {
      setScheduleRuns([])
    } finally {
      setRunsLoading(false)
    }
  }

  const defaultLocalTz =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
      : 'Asia/Shanghai'

  return (
    <>
      {/* ── P1: Business Memory ──────────────────────────────────────────── */}
      {showMemories && (
      <SettingsGroup
        title={t('assistant.memoryGroupTitle')}
        help={t('assistant.memoryGroupDesc')}
      >
        <div className="py-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="w-[220px]">
              <Input
                inputSize="small"
                placeholder={t('assistant.memorySearchPlaceholder')}
                value={memoryQuery}
                onChange={(e) => setMemoryQuery(e.target.value)}
              />
            </div>
            <Button
              size="small"
              disabled={!nativeAvailable}
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={() => {
                setMemoryError(null)
                setMemoryModal({
                  title: '',
                  content: '',
                  category: 'ecommerce',
                  tagsText: '',
                  pinned: true,
                })
              }}
            >
              {t('assistant.addMemory')}
            </Button>
          </div>
          {memories.length === 0 ? (
            <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-3 text-secondary text-text-sub-600">
              {t('assistant.memoryEmpty')}
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-weak-50">
              {memories.map((mem) => (
                <div
                  key={mem.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {mem.pinned && (
                        <PinIconApp className="size-3.5 shrink-0 text-primary-text" />
                      )}
                      <span className="truncate text-ui font-medium text-text-strong-950">
                        {mem.title}
                      </span>
                      <Badge size="small" color="gray" variant="soft">
                        {memoryCategoryLabel(t, mem.category)}
                      </Badge>
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-help text-text-sub-600">
                      {mem.content}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      leftIcon={<EditIcon className="size-3.5" />}
                      onClick={() => {
                        setMemoryError(null)
                        setMemoryModal({
                          id: mem.id,
                          title: mem.title,
                          content: mem.content,
                          category: mem.category,
                          tagsText: mem.tags.join(', '),
                          pinned: mem.pinned,
                        })
                      }}
                    >
                      {t('assistant.edit')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="error"
                      leftIcon={<DeleteIcon className="size-3.5" />}
                      onClick={() => setDeletingMemory(mem)}
                    >
                      {t('assistant.delete')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>
      )}

      {/* ── P2: Webhook Notifications ────────────────────────────────────── */}
      {showWebhooks && (
      <SettingsGroup
        title={t('assistant.webhookGroupTitle')}
        help={t('assistant.webhookGroupDesc')}
      >
        <div className="py-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-secondary text-text-sub-600">
              {t('assistant.webhookCount', { count: String(webhooks.length) })}
            </span>
            <Button
              size="small"
              disabled={!nativeAvailable}
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={() => {
                setWebhookError(null)
                setWebhookModal({
                  name: '',
                  kind: 'feishu',
                  url: '',
                  hasExistingUrl: false,
                  secret: '',
                  hasExistingSecret: false,
                  clearSecret: false,
                  chatId: '',
                  enabled: true,
                })
              }}
            >
              {t('assistant.addWebhook')}
            </Button>
          </div>
          {webhooks.length === 0 ? (
            <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-3 text-secondary text-text-sub-600">
              {t('assistant.webhookEmpty')}
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-weak-50">
              {webhooks.map((hook) => (
                <div
                  key={hook.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-ui font-medium text-text-strong-950">
                        {hook.name}
                      </span>
                      <Badge size="small" color="primary" variant="soft">
                        {webhookKindLabel(t, hook.kind)}
                      </Badge>
                      {!hook.enabled && (
                        <Badge size="small" color="gray" variant="soft">
                          {t('assistant.disabledBadge')}
                        </Badge>
                      )}
                    </div>
                    {hook.urlMask && (
                      <div className="mono mt-0.5 truncate text-micro text-text-soft-400">
                        {hook.urlMask}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="3xsmall"
                      mode="stroke"
                      variant="neutral"
                      isLoading={testingWebhookId === hook.id}
                      onClick={() => void handleTestWebhook(hook)}
                    >
                      {t('assistant.webhookTest')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      leftIcon={<EditIcon className="size-3.5" />}
                      onClick={() => {
                        setWebhookError(null)
                        setWebhookModal({
                          id: hook.id,
                          name: hook.name,
                          kind: hook.kind,
                          url: '',
                          hasExistingUrl: hook.hasUrl,
                          secret: '',
                          hasExistingSecret: hook.hasSecret,
                          clearSecret: false,
                          chatId: hook.chatId ?? '',
                          enabled: hook.enabled,
                        })
                      }}
                    >
                      {t('assistant.edit')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="error"
                      leftIcon={<DeleteIcon className="size-3.5" />}
                      onClick={() => setDeletingWebhook(hook)}
                    >
                      {t('assistant.delete')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>
      )}

      {/* ── P2: Scheduled Background Tasks ───────────────────────────────── */}
      {showSchedules && (
      <SettingsGroup
        title={t('assistant.scheduleGroupTitle')}
        help={t('assistant.scheduleGroupDesc')}
      >
        <div className="py-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-secondary text-text-sub-600">
              {t('assistant.scheduleCount', { count: String(schedules.length) })}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="small"
                mode="ghost"
                variant="neutral"
                disabled={!nativeAvailable}
                leftIcon={<RefreshIcon className="size-3.5" />}
                onClick={() => void reloadAll()}
              >
                {t('assistant.scheduleRefresh')}
              </Button>
              <Button
                size="small"
                disabled={!nativeAvailable}
                leftIcon={<AddIcon className="size-3.5" />}
                onClick={() => {
                  setScheduleError(null)
                  setScheduleModal({
                    name: '',
                    prompt: '',
                    scheduleKind: 'daily',
                    intervalMinutes: '60',
                    dailyTime: '09:00',
                    cronExpr: '0 9 * * *',
                    timezone: defaultLocalTz,
                    webhookId: webhooks[0]?.id ?? '',
                    notifyCondition: 'always',
                    enabled: true,
                  })
                }}
              >
                {t('assistant.addSchedule')}
              </Button>
            </div>
          </div>
          {schedules.length === 0 ? (
            <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-3 text-secondary text-text-sub-600">
              {t('assistant.scheduleEmpty')}
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-weak-50">
              {schedules.map((sched) => {
                const cadenceText =
                  sched.scheduleKind === 'interval'
                    ? t('assistant.scheduleCadenceInterval', {
                        mins: String(sched.intervalMinutes ?? 60),
                      })
                    : sched.scheduleKind === 'daily'
                      ? t('assistant.scheduleCadenceDaily', {
                          time: sched.dailyTime ?? '09:00',
                        })
                      : sched.cronExpr ?? ''
                return (
                  <div
                    key={sched.id}
                    className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <ClockIcon className="size-3.5 shrink-0 text-text-soft-400" />
                        <span className="truncate text-ui font-medium text-text-strong-950">
                          {sched.name}
                        </span>
                        <Badge size="small" color="gray" variant="soft">
                          {cadenceText}
                        </Badge>
                        <Badge
                          size="small"
                          color={
                            sched.lastStatus === 'completed'
                              ? 'success'
                              : sched.lastStatus === 'error'
                                ? 'error'
                                : sched.lastStatus === 'running'
                                  ? 'primary'
                                  : 'gray'
                          }
                          variant="soft"
                        >
                          {scheduleStatusLabel(t, sched.lastStatus)}
                        </Badge>
                      </div>
                      <div className="mt-0.5 line-clamp-1 text-help text-text-sub-600">
                        {sched.prompt}
                      </div>
                      <div className="mt-0.5 text-micro text-text-soft-400">
                        {t('assistant.scheduleNextRun', {
                          time: formatTs(sched.nextRunAt),
                        })}
                        {sched.lastSummary ? ` — ${sched.lastSummary}` : ''}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Switch
                        checked={sched.enabled}
                        aria-label={sched.name}
                        onChange={(checked) => void handleToggleSchedule(sched, checked)}
                      />
                      <Button
                        size="3xsmall"
                        mode="stroke"
                        variant="neutral"
                        leftIcon={<PlayIcon className="size-3.5" />}
                        onClick={() => void handleRunScheduleNow(sched)}
                      >
                        {t('assistant.scheduleRunNow')}
                      </Button>
                      {onOpenSession && sched.lastSessionId && (
                        <Button
                          size="3xsmall"
                          mode="ghost"
                          variant="primary"
                          onClick={() => onOpenSession(sched.lastSessionId!)}
                        >
                          {t('assistant.page.openScheduleSession')}
                        </Button>
                      )}
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        onClick={() => void openScheduleRuns(sched)}
                      >
                        {t('assistant.scheduleHistory')}
                      </Button>
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        leftIcon={<EditIcon className="size-3.5" />}
                        onClick={() => {
                          setScheduleError(null)
                          setScheduleModal({
                            id: sched.id,
                            name: sched.name,
                            prompt: sched.prompt,
                            scheduleKind: sched.scheduleKind,
                            intervalMinutes: String(sched.intervalMinutes ?? 60),
                            dailyTime: sched.dailyTime ?? '09:00',
                            cronExpr: sched.cronExpr ?? '0 9 * * *',
                            timezone: sched.timezone ?? defaultLocalTz,
                            webhookId: sched.webhookId ?? '',
                            notifyCondition: sched.notifyCondition,
                            enabled: sched.enabled,
                          })
                        }}
                      >
                        {t('assistant.edit')}
                      </Button>
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="error"
                        leftIcon={<DeleteIcon className="size-3.5" />}
                        onClick={() => setDeletingSchedule(sched)}
                      >
                        {t('assistant.delete')}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </SettingsGroup>
      )}

      {/* ── Memory Modal ─────────────────────────────────────────────────── */}
      <DialogModal
        open={memoryModal !== null}
        onClose={() => !memorySaving && setMemoryModal(null)}
        title={
          memoryModal?.id
            ? t('assistant.editMemoryTitle')
            : t('assistant.addMemoryTitle')
        }
        confirmLabel={t('assistant.save')}
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setMemoryModal(null)}
        onConfirm={() => void handleSaveMemory()}
        isLoading={memorySaving}
        footerNote={
          memoryError ? (
            <span role="alert" className="text-error-text">
              {memoryError}
            </span>
          ) : undefined
        }
      >
        {memoryModal && (
          <div className="flex flex-col gap-3 py-inset">
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.memoryTitleLabel')}
              </span>
              <Input
                inputSize="small"
                placeholder={t('assistant.memoryTitlePlaceholder')}
                value={memoryModal.title}
                onChange={(e) =>
                  setMemoryModal((prev) =>
                    prev ? { ...prev, title: e.target.value } : null,
                  )
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.memoryCategoryLabel')}
              </span>
              <SelectField
                value={memoryModal.category}
                onChange={(val) =>
                  setMemoryModal((prev) =>
                    prev
                      ? { ...prev, category: val as AssistantMemoryCategory }
                      : null,
                  )
                }
                options={[
                  { value: 'ecommerce', label: t('assistant.memoryCategory.ecommerce') },
                  { value: 'sourcing', label: t('assistant.memoryCategory.sourcing') },
                  { value: 'preference', label: t('assistant.memoryCategory.preference') },
                  { value: 'workflow', label: t('assistant.memoryCategory.workflow') },
                  { value: 'general', label: t('assistant.memoryCategory.general') },
                ]}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.memoryContentLabel')}
              </span>
              <Textarea
                rows={4}
                placeholder={t('assistant.memoryContentPlaceholder')}
                value={memoryModal.content}
                onChange={(e) =>
                  setMemoryModal((prev) =>
                    prev ? { ...prev, content: e.target.value } : null,
                  )
                }
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.memoryPinnedHelp')}
              </span>
              <Switch
                checked={memoryModal.pinned}
                aria-label={t('assistant.memoryPinnedHelp')}
                onChange={(checked) =>
                  setMemoryModal((prev) => (prev ? { ...prev, pinned: checked } : null))
                }
              />
            </div>
          </div>
        )}
      </DialogModal>

      {/* ── Webhook Modal ────────────────────────────────────────────────── */}
      <DialogModal
        open={webhookModal !== null}
        onClose={() => !webhookSaving && setWebhookModal(null)}
        title={
          webhookModal?.id
            ? t('assistant.editWebhookTitle')
            : t('assistant.addWebhookTitle')
        }
        confirmLabel={t('assistant.save')}
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setWebhookModal(null)}
        onConfirm={() => void handleSaveWebhook()}
        isLoading={webhookSaving}
        footerNote={
          webhookError ? (
            <span role="alert" className="text-error-text">
              {webhookError}
            </span>
          ) : undefined
        }
      >
        {webhookModal && (
          <div className="flex flex-col gap-3 py-inset">
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.webhookNameLabel')}
              </span>
              <Input
                inputSize="small"
                placeholder={t('assistant.webhookNamePlaceholder')}
                value={webhookModal.name}
                onChange={(e) =>
                  setWebhookModal((prev) =>
                    prev ? { ...prev, name: e.target.value } : null,
                  )
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.webhookKindLabel')}
              </span>
              <SelectField
                value={webhookModal.kind}
                onChange={(val) =>
                  setWebhookModal((prev) =>
                    prev ? { ...prev, kind: val as AssistantWebhookKind } : null,
                  )
                }
                options={[
                  { value: 'feishu', label: t('assistant.webhookKind.feishu') },
                  { value: 'wecom', label: t('assistant.webhookKind.wecom') },
                  { value: 'dingtalk', label: t('assistant.webhookKind.dingtalk') },
                  { value: 'telegram', label: t('assistant.webhookKind.telegram') },
                  { value: 'slack', label: t('assistant.webhookKind.slack') },
                  { value: 'generic', label: t('assistant.webhookKind.generic') },
                ]}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.webhookUrlLabel')}
              </span>
              <Input
                inputSize="small"
                type="password"
                placeholder={
                  webhookModal.hasExistingUrl
                    ? t('assistant.webhookUrlKeepPlaceholder')
                    : 'https://...'
                }
                value={webhookModal.url}
                onChange={(e) =>
                  setWebhookModal((prev) =>
                    prev ? { ...prev, url: e.target.value } : null,
                  )
                }
              />
            </div>
            {webhookModal.kind === 'telegram' ? (
              <div className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {t('assistant.webhookChatIdLabel')}
                </span>
                <Input
                  inputSize="small"
                  placeholder="-1001234567890"
                  value={webhookModal.chatId}
                  onChange={(e) =>
                    setWebhookModal((prev) =>
                      prev ? { ...prev, chatId: e.target.value } : null,
                    )
                  }
                />
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {t('assistant.webhookSecretLabel')}
                </span>
                <Input
                  inputSize="small"
                  type="password"
                  placeholder={
                    webhookModal.hasExistingSecret
                      ? t('assistant.webhookSecretKeepPlaceholder')
                      : t('assistant.webhookSecretPlaceholder')
                  }
                  value={webhookModal.secret}
                  onChange={(e) =>
                    setWebhookModal((prev) =>
                      prev
                        ? { ...prev, secret: e.target.value, clearSecret: false }
                        : null,
                    )
                  }
                />
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.webhookEnabledLabel')}
              </span>
              <Switch
                checked={webhookModal.enabled}
                aria-label={t('assistant.webhookEnabledLabel')}
                onChange={(checked) =>
                  setWebhookModal((prev) => (prev ? { ...prev, enabled: checked } : null))
                }
              />
            </div>
          </div>
        )}
      </DialogModal>

      {/* ── Schedule Modal ───────────────────────────────────────────────── */}
      <DialogModal
        open={scheduleModal !== null}
        onClose={() => !scheduleSaving && setScheduleModal(null)}
        title={
          scheduleModal?.id
            ? t('assistant.editScheduleTitle')
            : t('assistant.addScheduleTitle')
        }
        confirmLabel={t('assistant.save')}
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setScheduleModal(null)}
        onConfirm={() => void handleSaveSchedule()}
        isLoading={scheduleSaving}
        footerNote={
          scheduleError ? (
            <span role="alert" className="text-error-text">
              {scheduleError}
            </span>
          ) : undefined
        }
      >
        {scheduleModal && (
          <div className="flex flex-col gap-3 py-inset">
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.scheduleNameLabel')}
              </span>
              <Input
                inputSize="small"
                placeholder={t('assistant.scheduleNamePlaceholder')}
                value={scheduleModal.name}
                onChange={(e) =>
                  setScheduleModal((prev) =>
                    prev ? { ...prev, name: e.target.value } : null,
                  )
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-secondary font-medium text-text-strong-950">
                {t('assistant.schedulePromptLabel')}
              </span>
              <Textarea
                rows={4}
                placeholder={t('assistant.schedulePromptPlaceholder')}
                value={scheduleModal.prompt}
                onChange={(e) =>
                  setScheduleModal((prev) =>
                    prev ? { ...prev, prompt: e.target.value } : null,
                  )
                }
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {t('assistant.scheduleKindLabel')}
                </span>
                <SelectField
                  value={scheduleModal.scheduleKind}
                  onChange={(val) =>
                    setScheduleModal((prev) =>
                      prev
                        ? { ...prev, scheduleKind: val as AssistantScheduleKind }
                        : null,
                    )
                  }
                  options={[
                    { value: 'daily', label: t('assistant.scheduleKind.daily') },
                    { value: 'interval', label: t('assistant.scheduleKind.interval') },
                    { value: 'cron', label: t('assistant.scheduleKind.cron') },
                  ]}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {scheduleModal.scheduleKind === 'interval'
                    ? t('assistant.scheduleIntervalLabel')
                    : scheduleModal.scheduleKind === 'daily'
                      ? t('assistant.scheduleDailyTimeLabel')
                      : t('assistant.scheduleCronLabel')}
                </span>
                {scheduleModal.scheduleKind === 'interval' ? (
                  <Input
                    inputSize="small"
                    type="number"
                    value={scheduleModal.intervalMinutes}
                    onChange={(e) =>
                      setScheduleModal((prev) =>
                        prev ? { ...prev, intervalMinutes: e.target.value } : null,
                      )
                    }
                  />
                ) : scheduleModal.scheduleKind === 'daily' ? (
                  <Input
                    inputSize="small"
                    placeholder="09:00"
                    value={scheduleModal.dailyTime}
                    onChange={(e) =>
                      setScheduleModal((prev) =>
                        prev ? { ...prev, dailyTime: e.target.value } : null,
                      )
                    }
                  />
                ) : (
                  <Input
                    inputSize="small"
                    placeholder="0 9 * * 1-5"
                    value={scheduleModal.cronExpr}
                    onChange={(e) =>
                      setScheduleModal((prev) =>
                        prev ? { ...prev, cronExpr: e.target.value } : null,
                      )
                    }
                  />
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {t('assistant.scheduleWebhookLabel')}
                </span>
                <SelectField
                  value={scheduleModal.webhookId}
                  onChange={(val) =>
                    setScheduleModal((prev) =>
                      prev ? { ...prev, webhookId: val } : null,
                    )
                  }
                  options={[
                    { value: '', label: t('assistant.scheduleWebhookNone') },
                    ...webhooks.map((w) => ({ value: w.id, label: w.name })),
                  ]}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-secondary font-medium text-text-strong-950">
                  {t('assistant.scheduleNotifyCondLabel')}
                </span>
                <SelectField
                  value={scheduleModal.notifyCondition}
                  onChange={(val) =>
                    setScheduleModal((prev) =>
                      prev
                        ? {
                            ...prev,
                            notifyCondition: val as AssistantScheduleNotifyCondition,
                          }
                        : null,
                    )
                  }
                  options={[
                    { value: 'always', label: t('assistant.scheduleNotify.always') },
                    { value: 'on_error', label: t('assistant.scheduleNotify.on_error') },
                    { value: 'never', label: t('assistant.scheduleNotify.never') },
                  ]}
                />
              </div>
            </div>
          </div>
        )}
      </DialogModal>

      {/* ── Schedule Runs History Modal ──────────────────────────────────── */}
      <DialogModal
        open={runsModalSchedule !== null}
        onClose={() => setRunsModalSchedule(null)}
        title={
          runsModalSchedule
            ? t('assistant.scheduleRunsTitle', { name: runsModalSchedule.name })
            : ''
        }
        confirmLabel={t('confirm.cancel')}
        onConfirm={() => setRunsModalSchedule(null)}
      >
        {runsLoading ? (
          <div className="py-4 text-secondary text-text-soft-400">
            {t('assistant.scheduleRunsLoading')}
          </div>
        ) : scheduleRuns.length === 0 ? (
          <div className="py-4 text-secondary text-text-sub-600">
            {t('assistant.scheduleRunsEmpty')}
          </div>
        ) : (
          <div className="flex max-h-[360px] flex-col divide-y divide-stroke-soft-200 overflow-y-auto">
            {scheduleRuns.map((run) => (
              <div key={run.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    size="small"
                    color={
                      run.status === 'completed'
                        ? 'success'
                        : run.status === 'error'
                          ? 'error'
                          : 'primary'
                    }
                    variant="soft"
                  >
                    {scheduleStatusLabel(t, run.status)}
                  </Badge>
                  <div className="flex items-center gap-2">
                    {onOpenSession && run.sessionId && (
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="primary"
                        onClick={() => {
                          setRunsModalSchedule(null)
                          onOpenSession(run.sessionId!)
                        }}
                      >
                        {t('assistant.page.openScheduleSession')}
                      </Button>
                    )}
                    <span className="mono text-micro text-text-soft-400">
                      {formatTs(run.startedAt)}
                    </span>
                  </div>
                </div>
                {(run.summary || run.errorMessage) && (
                  <div className="mt-1 whitespace-pre-wrap text-secondary text-text-sub-600">
                    {run.summary ?? run.errorMessage}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </DialogModal>

      {/* ── Delete Confirm Modals ────────────────────────────────────────── */}
      <AlertModal
        open={deletingMemory !== null}
        onClose={() => setDeletingMemory(null)}
        status="error"
        title={t('assistant.deleteMemoryConfirmTitle')}
        description={deletingMemory?.title ?? ''}
        confirmLabel={t('assistant.delete')}
        cancelLabel={t('confirm.cancel')}
        onConfirm={() => void handleDeleteMemory()}
      />
      <AlertModal
        open={deletingWebhook !== null}
        onClose={() => setDeletingWebhook(null)}
        status="error"
        title={t('assistant.deleteWebhookConfirmTitle')}
        description={deletingWebhook?.name ?? ''}
        confirmLabel={t('assistant.delete')}
        cancelLabel={t('confirm.cancel')}
        onConfirm={() => void handleDeleteWebhook()}
      />
      <AlertModal
        open={deletingSchedule !== null}
        onClose={() => setDeletingSchedule(null)}
        status="error"
        title={t('assistant.deleteScheduleConfirmTitle')}
        description={deletingSchedule?.name ?? ''}
        confirmLabel={t('assistant.delete')}
        cancelLabel={t('confirm.cancel')}
        onConfirm={() => void handleDeleteSchedule()}
      />
    </>
  )
}
