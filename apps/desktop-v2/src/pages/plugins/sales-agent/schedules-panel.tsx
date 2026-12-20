import { useState } from 'react'
import {
  AgentScheduleSaveSchema,
  type AgentSchedule,
  type AgentScheduleSave,
} from '@nexus/plugin-sdk/agent'
import { Chip, EmptyState, Input, Textarea } from '@proxyshard/shardx-ui-kit'
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FIELD_CONTROL_CLASS,
  Field,
  FieldGroup,
  FieldLabel,
  LabeledSelect,
  Skeleton,
  Switch,
  toast,
} from './controls'
import { Plus, RefreshCw } from './icons'
import {
  agentError,
  deleteAgentSchedule,
  listAgentSchedules,
  runAgentScheduleNow,
  saveAgentSchedule,
} from './api'
import { PRESET_LABELS } from './state'
import { useAgentQuery } from './use-query'
import { confirmModal } from '../../../shared/lib/confirm'

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

export function formatMinuteOfDay(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(minute)))
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0')
  const mm = String(clamped % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

export function parseTimeInput(raw: string, fallback: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim())
  if (!match) return fallback
  const hh = Number(match[1])
  const mm = Number(match[2])
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh > 23 || mm > 59)
    return fallback
  return hh * 60 + mm
}

function emptySchedule(connectionId: string): AgentScheduleSave {
  return {
    connectionId,
    name: '每日自动巡店与预热',
    enabled: true,
    preset: 'warmup',
    instruction: '',
    concurrency: 2,
    confirmDirect: false,
    windowStartMinute: 540,
    windowEndMinute: 690,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    shuffleOrder: true,
    missedPolicy: 'skip',
    target: {
      folderIds: [],
      windowIds: [],
      includeBlocked: true,
      minIntervalHours: 18,
      skipRunning: true,
      maxWindows: 50,
    },
  }
}

export function PatrolSchedulesPanel({
  connectionId,
  onOpenBatch,
}: {
  connectionId: string | null
  onOpenBatch: (batchId: string) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [editing, setEditing] = useState<AgentScheduleSave | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const query = useAgentQuery(
    JSON.stringify(['schedules', connectionId, attempt]),
    () => (connectionId ? listAgentSchedules(connectionId) : Promise.resolve([])),
    10_000,
  )
  const items = query.data ?? []

  if (!connectionId) {
    return (
      <div className="list-tile flex flex-1 items-center justify-center">
        <EmptyState title="请先选择 Workspace" />
      </div>
    )
  }

  async function toggleSchedule(schedule: AgentSchedule, enabled: boolean) {
    if (busyId) return
    setBusyId(schedule.id)
    try {
      await saveAgentSchedule({
        id: schedule.id,
        connectionId: schedule.connectionId,
        name: schedule.name,
        enabled,
        preset: schedule.preset,
        instruction: schedule.instruction,
        concurrency: schedule.concurrency,
        confirmDirect: schedule.confirmDirect,
        windowStartMinute: schedule.windowStartMinute,
        windowEndMinute: schedule.windowEndMinute,
        weekdays: schedule.weekdays,
        shuffleOrder: schedule.shuffleOrder,
        missedPolicy: schedule.missedPolicy,
        target: schedule.target,
      })
      toast.success(enabled ? '已启用定时巡店计划。' : '已暂停定时巡店计划。')
      setAttempt((value) => value + 1)
    } catch (cause) {
      toast.error(agentError(cause))
    } finally {
      setBusyId(null)
    }
  }

  async function runNow(schedule: AgentSchedule) {
    if (busyId) return
    setBusyId(schedule.id)
    try {
      const result = await runAgentScheduleNow(schedule.id)
      setAttempt((value) => value + 1)
      if (result.batch) {
        toast.success(`已触发巡店批次（${result.selectedWindows} 个窗口）。`)
        onOpenBatch(result.batch.id)
      } else {
        toast.success(result.status || '当前没有符合条件的待巡检窗口。')
      }
    } catch (cause) {
      toast.error(agentError(cause))
    } finally {
      setBusyId(null)
    }
  }

  async function removeSchedule(schedule: AgentSchedule) {
    if (busyId) return
    const ok = await confirmModal({
      title: '删除自动巡店计划',
      message: `确认删除「${schedule.name}」吗？已生成的历史批次记录不会被删除。`,
      confirmLabel: '删除计划',
      danger: true,
    })
    if (!ok) return
    setBusyId(schedule.id)
    try {
      await deleteAgentSchedule(schedule.id)
      toast.success('巡店计划已删除。')
      setAttempt((value) => value + 1)
    } catch (cause) {
      toast.error(agentError(cause))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section
      role="tabpanel"
      aria-label="自动巡店计划"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pr-0.5"
    >
      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={query.loading}
            onClick={() => setAttempt((value) => value + 1)}
          >
            <RefreshCw data-icon="inline-start" />
            刷新
          </Button>
          <Button
            size="sm"
            onClick={() => setEditing(emptySchedule(connectionId))}
          >
            <Plus data-icon="inline-start" />
            新建定时计划
          </Button>
        </div>
      </div>

      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{query.error}</AlertDescription>
        </Alert>
      ) : null}

      {query.loading && items.length === 0 ? (
        <Skeleton className="h-[112px] w-full" aria-label="加载巡店计划" />
      ) : null}

      {!query.loading && items.length === 0 ? (
        <div className="list-tile flex flex-1 items-center justify-center py-8">
          <EmptyState title="暂无定时计划" />
        </div>
      ) : null}

      <div className="flex flex-col gap-2" aria-label="巡店计划列表">
        {items.map((schedule) => {
          const isBusy = busyId === schedule.id
          const daysLabel =
            schedule.weekdays.length === 7
              ? '每天'
              : schedule.weekdays.map((d) => WEEKDAY_LABELS[d] ?? '').join('、')
          return (
            <div
              key={schedule.id}
              className="tile flex min-w-0 flex-col gap-2 p-3 text-help"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <strong className="text-body text-text-strong-950">
                    {schedule.name}
                  </strong>
                  <Badge variant="outline">{PRESET_LABELS[schedule.preset]}</Badge>
                  <Badge variant="outline">
                    {daysLabel} {formatMinuteOfDay(schedule.windowStartMinute)}–
                    {formatMinuteOfDay(schedule.windowEndMinute)} 随机触发
                  </Badge>
                </div>
                <Switch
                  id={`schedule-toggle-${schedule.id}`}
                  checked={schedule.enabled}
                  disabled={isBusy}
                  onCheckedChange={(checked) => {
                    void toggleSchedule(schedule, checked)
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-text-sub-600">
                <span>并发 {schedule.concurrency}</span>
                <span>最多 {schedule.target.maxWindows} 窗</span>
                <span>冷却间隔 {schedule.target.minIntervalHours} 小时</span>
                <span>{schedule.target.includeBlocked ? '包含封禁号纯API查余额' : '跳过封禁号'}</span>
                <span>{schedule.target.skipRunning ? '礼让人工运行中窗口' : '不跳过运行中窗口'}</span>
                {schedule.shuffleOrder ? <span>每日随机打乱顺序</span> : null}
                {schedule.target.folderIds.length > 0 ? (
                  <span>限定 {schedule.target.folderIds.length} 个文件夹</span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-text-sub-600">
                <div className="flex flex-wrap items-center gap-3">
                  <span>
                    下次计划：
                    {schedule.enabled && schedule.nextRunAt
                      ? new Date(schedule.nextRunAt).toLocaleString()
                      : '已暂停'}
                  </span>
                  {schedule.lastStatus ? <span>最近结果：{schedule.lastStatus}</span> : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {schedule.lastBatchId ? (
                    <Button
                      size="sm"
                      variant="link"
                      onClick={() => onOpenBatch(schedule.lastBatchId!)}
                    >
                      查看最近批次
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() => {
                      void runNow(schedule)
                    }}
                  >
                    立即执行
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() =>
                      setEditing({
                        id: schedule.id,
                        connectionId: schedule.connectionId,
                        name: schedule.name,
                        enabled: schedule.enabled,
                        preset: schedule.preset,
                        instruction: schedule.instruction,
                        concurrency: schedule.concurrency,
                        confirmDirect: schedule.confirmDirect,
                        windowStartMinute: schedule.windowStartMinute,
                        windowEndMinute: schedule.windowEndMinute,
                        weekdays: schedule.weekdays,
                        shuffleOrder: schedule.shuffleOrder,
                        missedPolicy: schedule.missedPolicy,
                        target: schedule.target,
                      })
                    }
                  >
                    编辑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => {
                      void removeSchedule(schedule)
                    }}
                  >
                    删除
                  </Button>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {editing ? (
        <ScheduleEditorDialog
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            setAttempt((value) => value + 1)
          }}
        />
      ) : null}
    </section>
  )
}

export function ScheduleEditorDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial: AgentScheduleSave
  onClose: () => void
  onSaved: () => void
}) {
  const [draft, setDraft] = useState<AgentScheduleSave>(initial)
  const [folderText, setFolderText] = useState(initial.target.folderIds.join(', '))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function toggleWeekday(day: number) {
    setDraft((prev) => {
      const exists = prev.weekdays.includes(day)
      const next = exists
        ? prev.weekdays.filter((d) => d !== day)
        : [...prev.weekdays, day].sort((a, b) => a - b)
      return next.length ? { ...prev, weekdays: next } : prev
    })
  }

  async function submit() {
    if (saving) return
    const folderIds = folderText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const candidate: AgentScheduleSave = {
      ...draft,
      target: { ...draft.target, folderIds },
    }
    const parsed = AgentScheduleSaveSchema.safeParse(candidate)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '请检查巡店计划配置。')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await saveAgentSchedule(parsed.data)
      toast.success('巡店计划已保存。')
      onSaved()
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sales-agent-dialog">
        <DialogHeader>
          <DialogTitle>{initial.id ? '编辑定时计划' : '新建定时计划'}</DialogTitle>
        </DialogHeader>

        <div className="flex min-w-0 flex-col gap-3">
          <FieldGroup className="grid min-w-0 grid-cols-2 gap-3">
            <Field className="col-span-full">
              <FieldLabel htmlFor="schedule-name">计划名称</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-name"
                value={draft.name}
                maxLength={120}
                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-preset">任务预设</FieldLabel>
              <LabeledSelect
                id="schedule-preset"
                ariaLabel="巡店任务预设"
                value={draft.preset}
                options={[
                  { value: 'warmup', label: PRESET_LABELS.warmup },
                  { value: 'inspect_accounts', label: PRESET_LABELS.inspect_accounts },
                ]}
                onValueChange={(value) => {
                  if (value === 'warmup' || value === 'inspect_accounts')
                    setDraft((p) => ({ ...p, preset: value }))
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-missed">休眠错过策略</FieldLabel>
              <LabeledSelect
                id="schedule-missed"
                ariaLabel="休眠错过策略"
                value={draft.missedPolicy}
                options={[
                  { value: 'skip', label: '跳过本次并顺延至下次（推荐）' },
                  { value: 'run_once', label: '恢复运行后立即补跑一次' },
                ]}
                onValueChange={(value) => {
                  if (value === 'skip' || value === 'run_once')
                    setDraft((p) => ({ ...p, missedPolicy: value }))
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-start">随机时间窗开始（本地时间）</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-start"
                type="time"
                value={formatMinuteOfDay(draft.windowStartMinute)}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    windowStartMinute: parseTimeInput(e.target.value, p.windowStartMinute),
                  }))
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-end">随机时间窗结束（本地时间）</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-end"
                type="time"
                value={formatMinuteOfDay(draft.windowEndMinute)}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    windowEndMinute: parseTimeInput(e.target.value, p.windowEndMinute),
                  }))
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-concurrency">并发窗口数</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-concurrency"
                type="number"
                min={1}
                max={10}
                value={draft.concurrency}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    concurrency: Math.max(1, Math.min(10, e.target.valueAsNumber || 1)),
                  }))
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-max-windows">单次最多巡检窗口</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-max-windows"
                type="number"
                min={1}
                max={100}
                value={draft.target.maxWindows}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    target: {
                      ...p.target,
                      maxWindows: Math.max(1, Math.min(100, e.target.valueAsNumber || 1)),
                    },
                  }))
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-interval">同窗最小间隔（小时）</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-interval"
                type="number"
                min={0}
                max={168}
                value={draft.target.minIntervalHours}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    target: {
                      ...p.target,
                      minIntervalHours: Math.max(
                        0,
                        Math.min(168, e.target.valueAsNumber || 0),
                      ),
                    },
                  }))
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-folders">限定文件夹 ID（逗号分隔，留空全部）</FieldLabel>
              <Input
                inputSize="xsmall"
                className={FIELD_CONTROL_CLASS}
                id="schedule-folders"
                value={folderText}
                placeholder="留空扫描当前 Workspace 全部窗口"
                onChange={(e) => setFolderText(e.target.value)}
              />
            </Field>
          </FieldGroup>

          <Field>
            <FieldLabel>运行星期</FieldLabel>
            <div className="flex flex-wrap items-center gap-1.5">
              {WEEKDAY_LABELS.map((label, idx) => {
                const active = draft.weekdays.includes(idx)
                return (
                  <Chip
                    key={label}
                    selected={active}
                    size="small"
                    className={active ? undefined : FIELD_CONTROL_CLASS}
                    onClick={() => toggleWeekday(idx)}
                  >
                    {label}
                  </Chip>
                )
              })}
            </div>
          </Field>

          <FieldGroup className="grid min-w-0 grid-cols-2 gap-2">
            <Field orientation="horizontal">
              <Switch
                id="schedule-include-blocked"
                checked={draft.target.includeBlocked}
                onCheckedChange={(includeBlocked) =>
                  setDraft((p) => ({ ...p, target: { ...p.target, includeBlocked } }))
                }
              />
              <FieldLabel htmlFor="schedule-include-blocked">包含异常账号（仅查余额）</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Switch
                id="schedule-skip-running"
                checked={draft.target.skipRunning}
                onCheckedChange={(skipRunning) =>
                  setDraft((p) => ({ ...p, target: { ...p.target, skipRunning } }))
                }
              />
              <FieldLabel htmlFor="schedule-skip-running">跳过人工使用中的窗口</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Switch
                id="schedule-shuffle"
                checked={draft.shuffleOrder}
                onCheckedChange={(shuffleOrder) =>
                  setDraft((p) => ({ ...p, shuffleOrder }))
                }
              />
              <FieldLabel htmlFor="schedule-shuffle">每日随机打乱窗口顺序</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Switch
                id="schedule-direct"
                checked={draft.confirmDirect}
                onCheckedChange={(confirmDirect) =>
                  setDraft((p) => ({ ...p, confirmDirect }))
                }
              />
              <FieldLabel htmlFor="schedule-direct">允许直连窗口（默认跳过无代理窗口）</FieldLabel>
            </Field>
          </FieldGroup>

          <Field>
            <FieldLabel htmlFor="schedule-instruction">附加要求（选填）</FieldLabel>
            <Textarea
              className={FIELD_CONTROL_CLASS}
              id="schedule-instruction"
              rows={2}
              value={draft.instruction}
              placeholder="留空按默认策略执行"
              onChange={(e) => setDraft((p) => ({ ...p, instruction: e.target.value }))}
            />
          </Field>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={saving}
            onClick={() => {
              void submit()
            }}
          >
            {saving ? '保存中…' : '保存计划'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
