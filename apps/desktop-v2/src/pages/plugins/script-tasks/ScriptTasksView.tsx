import { useCallback, useEffect, useMemo, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { isTauri } from '@tauri-apps/api/core'
import {
  Alert,
  AlertModal,
  Badge,
  Button,
  Checkbox,
  DataList,
  EmptyState,
  Input,
  Modal,
  Select,
  useLatched,
  usePresence,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import type {
  ScriptCategory,
  ScriptFieldDefinition,
  ScriptFieldValue,
  ScriptPackView,
  ScriptPluginBinding,
  ScriptRunRecord,
  ScriptRunStatus,
  ScriptTaskDescriptor,
} from '@nexus/contracts/script-tasks'
import {
  DeleteIcon,
  InfoIcon,
  NavAutomationIcon,
  NavExtensionsIcon,
  UploadIcon,
} from '../../../shared/icons'
import { toast } from '../../../shared/model/toast'
import { LoadingRows } from '../../../shared/ui/ListStates'
import { useListEndRoom } from '../../../shared/ui/ListColumn'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { useWorkspace } from '../../../raccoon/store'
import type { RaccoonWindow } from '../../../raccoon/profile-metadata'
import {
  formatScriptTaskError,
  scriptTasksApi,
} from '../../../raccoon/plugins/script-tasks/api'
import { PluginPropertyRow, usePeekDismiss } from '../PluginLayout'
import { PluginRowAction } from '../PluginRowAction'

export type ScriptTaskRow = {
  key: string
  pack: ScriptPackView
  task: ScriptTaskDescriptor
}

const CATEGORY_LABELS: Record<ScriptCategory, string> = {
  check: '状态巡检',
  warmup: '浏览预热',
  form: '表单预演',
  workflow: '业务流程',
  custom: '自定义',
}

const RUN_STATUS_META: Record<
  ScriptRunStatus,
  { label: string; color: 'gray' | 'information' | 'success' | 'warning' | 'error' }
> = {
  running: { label: '运行中', color: 'information' },
  dry_run_ok: { label: '预演通过', color: 'success' },
  completed: { label: '已完成', color: 'success' },
  validation_error: { label: '校验未通过', color: 'warning' },
  blocked: { label: '命中拦截', color: 'warning' },
  profile_error: { label: '环境不可用', color: 'error' },
  unsupported_driver: { label: '驱动未启用', color: 'gray' },
  cancelled: { label: '已取消', color: 'gray' },
  timeout: { label: '执行超时', color: 'warning' },
  failed: { label: '执行失败', color: 'error' },
}

function supportsChromiumCdp(profile: RaccoonWindow): boolean {
  if (profile.providerId === 'camoufox') return false
  const aliasSettings = profile.settings?.aliasmode as Record<string, unknown> | undefined
  if (
    profile.providerId === 'aliasmode' &&
    (aliasSettings?.browserEngine === 'firefox' || aliasSettings?.engine === 'firefox')
  ) {
    return false
  }
  return true
}

function buildInitialFieldDrafts(
  fields: ScriptFieldDefinition[],
): Record<string, ScriptFieldValue> {
  const drafts: Record<string, ScriptFieldValue> = {}
  for (const field of fields) {
    if (field.defaultValue !== undefined) {
      drafts[field.name] = field.defaultValue
    } else if (field.type === 'boolean') {
      drafts[field.name] = false
    } else if (field.type === 'select' && field.options?.[0]) {
      drafts[field.name] = field.options[0].value
    } else {
      drafts[field.name] = ''
    }
  }
  return drafts
}

function buildInitialBindingFlags(
  fields: ScriptFieldDefinition[],
): Record<string, boolean> {
  const flags: Record<string, boolean> = {}
  for (const field of fields) {
    if (field.pluginHint) {
      flags[field.name] = false
    }
  }
  return flags
}

export function flattenScriptTaskRows(
  packs: ScriptPackView[],
  search: string,
): { allRows: ScriptTaskRow[]; filteredRows: ScriptTaskRow[] } {
  const allRows: ScriptTaskRow[] = []
  for (const pack of packs) {
    for (const task of pack.tasks) {
      allRows.push({
        key: `${pack.id}:${task.id}`,
        pack,
        task,
      })
    }
  }
  const needle = search.trim().toLowerCase()
  if (!needle) {
    return { allRows, filteredRows: allRows }
  }
  const filteredRows = allRows.filter(({ pack, task }) =>
    [
      task.name,
      task.id,
      task.description,
      task.category,
      CATEGORY_LABELS[task.category],
      task.driver,
      pack.name,
      pack.id,
    ].some((part) => part.toLowerCase().includes(needle)),
  )
  return { allRows, filteredRows }
}

export function useScriptTasksController(connectionId: string | null) {
  const [packs, setPacks] = useState<ScriptPackView[]>([])
  const [runs, setRuns] = useState<ScriptRunRecord[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      const [nextPacks, nextRuns] = await Promise.all([
        scriptTasksApi.catalog(),
        scriptTasksApi.listRuns(connectionId),
      ])
      setPacks(nextPacks)
      setRuns(nextRuns)
      setError(null)
      setStatus('ready')
    } catch (cause) {
      setError(formatScriptTaskError(cause))
      setStatus('error')
    }
  }, [connectionId])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let unlisten: (() => void) | null = null
    void listen('raccoon://script-runs-changed', () => {
      if (!disposed) {
        void scriptTasksApi
          .listRuns(connectionId)
          .then((next) => {
            if (!disposed) setRuns(next)
          })
          .catch(() => {})
      }
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [connectionId])

  return {
    packs,
    runs,
    status,
    error,
    reload,
    setRuns,
  }
}

export function ScriptTasksListSection({
  allRows,
  rows,
  runs,
  status,
  error,
  search,
  openedKey,
  onOpenKey,
  onClearSearch,
  onImportPack,
  onReload,
  onRunRow,
  onRemovePack,
}: {
  allRows: ScriptTaskRow[]
  rows: ScriptTaskRow[]
  runs: ScriptRunRecord[]
  status: 'loading' | 'ready' | 'error'
  error: string | null
  search: string
  openedKey: string | null
  onOpenKey: (key: string | null) => void
  onClearSearch: () => void
  onImportPack: () => void
  onReload: () => void
  onRunRow: (row: ScriptTaskRow) => void
  onRemovePack: (pack: ScriptPackView) => void
}) {
  const bottomInset = useListEndRoom(false)
  const native = isTauri()

  const latestRunByTask = useMemo(() => {
    const map = new Map<string, ScriptRunRecord>()
    for (const run of runs) {
      const key = `${run.packId}:${run.taskId}`
      if (!map.has(key)) {
        map.set(key, run)
      }
    }
    return map
  }, [runs])

  const columns: DataListColumn<ScriptTaskRow>[] = [
    {
      id: 'task',
      header: '脚本任务',
      width: 'minmax(220px, 1.5fr)',
      className: 'text-left',
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="grid size-[32px] shrink-0 place-items-center rounded-control bg-bg-weak-50 text-icon-sub-600"
          >
            <NavAutomationIcon className="size-[16px]" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <strong className="truncate text-ui font-medium text-text-strong-950">
                {row.task.name}
              </strong>
              {row.pack.source === 'workspace' && (
                <Badge size="small" color="information">
                  源码调试
                </Badge>
              )}
            </div>
            <div className="truncate text-micro text-text-soft-400">
              {row.pack.name} v{row.pack.version} / {row.task.id}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 'driver',
      header: '类型 / 驱动',
      width: 'minmax(136px, 0.8fr)',
      className: 'text-left',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          <Badge size="small" color="gray">
            {CATEGORY_LABELS[row.task.category]}
          </Badge>
          <Badge
            size="small"
            color={row.task.driver === 'cdp' ? 'information' : 'warning'}
          >
            {row.task.driver === 'cdp' ? 'CDP' : 'WebDriver'}
          </Badge>
        </div>
      ),
    },
    {
      id: 'description',
      header: '说明',
      width: 'minmax(220px, 1.8fr)',
      className: 'text-left',
      cell: (row) => (
        <span className="line-clamp-2 whitespace-normal text-secondary text-text-sub-600">
          {row.task.description || `${row.task.fields.length} 个可配置参数`}
        </span>
      ),
    },
    {
      id: 'lastRun',
      header: '当前连接最近执行',
      width: 'minmax(150px, 0.9fr)',
      className: 'text-left',
      cell: (row) => {
        const last = latestRunByTask.get(row.key)
        if (!last) {
          return <span className="text-help text-text-soft-400">尚未执行</span>
        }
        const meta = RUN_STATUS_META[last.status]
        return (
          <div className="min-w-0">
            <Badge size="small" color={meta.color}>
              {meta.label}
            </Badge>
            <div className="mt-0.5 truncate text-help text-text-soft-400">
              {last.profileName || last.profileId.slice(0, 8)} / {last.durationMs} ms
            </div>
          </div>
        )
      },
    },
  ]

  const menuItems = (row: ScriptTaskRow): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: '配置并运行',
        icon: <NavAutomationIcon className="size-3.5" />,
        disabled: !native || row.task.driver !== 'cdp',
        onSelect: () => onRunRow(row),
      },
      {
        label: '查看任务详情与记录',
        icon: <InfoIcon className="size-3.5" />,
        onSelect: () => onOpenKey(row.key),
      },
    ]
    if (row.pack.source === 'imported') {
      items.push(
        { type: 'separator' },
        {
          label: `移除脚本包（${row.pack.name}）`,
          icon: <DeleteIcon className="size-3.5" />,
          danger: true,
          onSelect: () => onRemovePack(row.pack),
        },
      )
    }
    return items
  }

  const noMatch = allRows.length > 0 && rows.length === 0
  const empty = (
    <EmptyState
      icon={<NavAutomationIcon />}
      title={noMatch ? `没有匹配“${search.trim()}”的脚本任务` : '尚未导入脚本任务包'}
      hint={
        noMatch
          ? undefined
          : native
            ? '导入包含 raccoon.script.json 的本地脚本目录（例如 scripts/cdp-tasks/sample-pack），即可在此按 Workspace 选择 Profile 可视化执行。'
            : '网页预览不加载本机脚本目录；请在 Raccoon 桌面应用中导入并运行脚本任务。'
      }
      actions={
        noMatch ? (
          <Button size="xsmall" mode="stroke" variant="neutral" onClick={onClearSearch}>
            清除搜索
          </Button>
        ) : native ? (
          <Button
            size="xsmall"
            leftIcon={<UploadIcon className="size-3.5" />}
            onClick={onImportPack}
          >
            导入脚本包
          </Button>
        ) : undefined
      }
    />
  )

  return (
    <DataList<ScriptTaskRow>
      aria-label="CDP 与自动化脚本任务列表"
      items={rows}
      columns={columns}
      actionsWidth="104px"
      rowHeight={58}
      getId={(row) => row.key}
      getName={(row) => row.task.name}
      currentId={openedKey ?? undefined}
      bottomInset={bottomInset}
      openOnClick
      onOpen={(row) => onOpenKey(row.key)}
      labels={{
        selectAll: '选择全部脚本任务',
        select: (name) => `选择 ${name}`,
        more: '更多脚本操作',
        actions: '操作',
        selectedCount: (n) => `已选择 ${n} 项`,
        selectionCleared: '已取消选择',
      }}
      status={status}
      loading={<LoadingRows rowHeight={58} inGrid />}
      error={
        <EmptyState
          icon={<NavExtensionsIcon />}
          title="脚本任务目录读取失败"
          hint={error ?? '请重试'}
          action={{ label: '重新加载', onClick: onReload }}
        />
      }
      empty={empty}
      rowActions={(row) =>
        row.task.driver === 'cdp' ? (
          <PluginRowAction
            label={`运行 ${row.task.name}`}
            icon={<NavAutomationIcon className="size-3.5" />}
            disabled={!native}
            onClick={() => onRunRow(row)}
          />
        ) : (
          <Badge size="small" color="gray">
            未启用
          </Badge>
        )
      }
      menuItems={menuItems}
      className="[&_[data-cell=actions]>span]:!visible"
    />
  )
}

export function ScriptTaskPeekPanel({
  row,
  runs,
  onClose,
  onRun,
  onCancelRun,
  onRemovePack,
}: {
  row: ScriptTaskRow | null
  runs: ScriptRunRecord[]
  onClose: () => void
  onRun: (row: ScriptTaskRow) => void
  onCancelRun: (runId: string) => void
  onRemovePack: (pack: ScriptPackView) => void
}) {
  const presence = usePresence(row ? row.key : null, { maxExitMs: 250 })
  const shown = useLatched(row)
  usePeekDismiss(row !== null, onClose)

  if (!presence.mounted || !shown) return null

  const taskRuns = runs.filter(
    (item) => item.packId === shown.pack.id && item.taskId === shown.task.id,
  )

  return (
    <PeekPanel
      kind="plugin"
      label={`${shown.task.name} 详情`}
      presence={presence}
    >
      <PeekHeader
        subject={shown.key}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.task.name}
          </h2>
        }
        status={
          <Badge
            size="small"
            color={shown.task.driver === 'cdp' ? 'information' : 'warning'}
          >
            {shown.task.driver === 'cdp' ? 'CDP' : 'WebDriver'}
          </Badge>
        }
        primary={
          <Button
            size="3xsmall"
            mode="lighter"
            variant="primary"
            disabled={!isTauri() || shown.task.driver !== 'cdp'}
            onClick={() => onRun(shown)}
          >
            运行
          </Button>
        }
        closeLabel="关闭脚本详情"
        menuLabel="更多脚本操作"
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="small" color="gray">
            {CATEGORY_LABELS[shown.task.category]}
          </Badge>
          {shown.pack.source === 'workspace' && (
            <Badge size="small" color="information">
              源码调试
            </Badge>
          )}
        </div>

        {shown.task.description && (
          <p className="m-0 text-secondary text-text-sub-600">
            {shown.task.description}
          </p>
        )}

        {shown.pack.source === 'imported' && (
          <div>
            <Button
              size="xsmall"
              variant="error"
              mode="stroke"
              leftIcon={<DeleteIcon className="size-3.5" />}
              onClick={() => onRemovePack(shown.pack)}
            >
              移除脚本包
            </Button>
          </div>
        )}

        <PeekSection id="script-manifest" title="脚本清单信息">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="pack-name"
                label="所属脚本包"
                value={`${shown.pack.name} v${shown.pack.version}`}
              />
              <PluginPropertyRow
                id="pack-id"
                label="脚本包 ID"
                value={shown.pack.id}
                mono
              />
              <PluginPropertyRow
                id="task-id"
                label="任务 ID"
                value={shown.task.id}
                mono
              />
              <PluginPropertyRow
                id="task-entry"
                label="入口文件"
                value={shown.task.entry}
                mono
              />
              <PluginPropertyRow
                id="task-mode"
                label="默认模式"
                value={shown.task.dryRunDefault ? '仅预演（dryRun）' : '正式执行'}
              />
              <PluginPropertyRow
                id="pack-dir"
                label="包目录"
                value={shown.pack.rootDir}
                mono
              />
            </div>
          </PropertySheet>
        </PeekSection>

        <PeekSection
          id="script-runs"
          title={`当前连接执行记录（${taskRuns.length}）`}
        >
          {taskRuns.length === 0 ? (
            <p className="m-0 text-help text-text-soft-400">
              当前 Workspace 下暂无该任务的执行记录。
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {taskRuns.slice(0, 12).map((record) => {
                const meta = RUN_STATUS_META[record.status]
                return (
                  <div
                    key={record.runId}
                    className="rounded-surface border border-stroke-soft-200 bg-bg-weak-50 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Badge size="small" color={meta.color}>
                          {meta.label}
                        </Badge>
                        <span className="truncate font-medium text-secondary text-text-strong-950">
                          {record.profileName || record.profileId.slice(0, 8)}
                        </span>
                      </div>
                      {record.status === 'running' ? (
                        <Button
                          size="xsmall"
                          variant="error"
                          mode="stroke"
                          onClick={() => onCancelRun(record.runId)}
                        >
                          取消
                        </Button>
                      ) : (
                        <span className="shrink-0 tabular-nums text-help text-text-soft-400">
                          {record.durationMs} ms
                        </span>
                      )}
                    </div>
                    {record.currentUrl && (
                      <div className="mt-1 truncate font-mono text-help text-text-sub-600">
                        {record.currentUrl}
                      </div>
                    )}
                    {record.error && (
                      <div className="mt-1 text-help text-error-base">
                        [{record.error.code}] {record.error.message}
                      </div>
                    )}
                    {record.output && (
                      <pre className="mt-1.5 max-h-[144px] overflow-auto rounded-control border border-stroke-soft-200 bg-bg-white-0 p-2 font-mono text-help text-text-sub-600">
                        {JSON.stringify(record.output, null, 2)}
                      </pre>
                    )}
                    {record.logs.length > 0 && (
                      <pre className="mt-1.5 max-h-[112px] overflow-auto rounded-control border border-stroke-soft-200 bg-bg-white-0 p-2 font-mono text-help text-text-soft-400">
                        {record.logs.join('\n')}
                      </pre>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}

export function ScriptTaskRunModal({
  target,
  onClose,
  onCompleted,
}: {
  target: ScriptTaskRow | null
  onClose: () => void
  onCompleted: (record: ScriptRunRecord) => void
}) {
  const ws = useWorkspace()
  const cdpProfiles = useMemo(
    () => ws.profiles.filter(supportsChromiumCdp),
    [ws.profiles],
  )
  const [profileId, setProfileId] = useState('')
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, ScriptFieldValue>>({})
  const [usePluginBinding, setUsePluginBinding] = useState<Record<string, boolean>>({})
  const [dryRun, setDryRun] = useState(true)
  const [stopOnBlocked, setStopOnBlocked] = useState(false)
  const [stopOnComplete, setStopOnComplete] = useState(false)
  const [confirmDirect, setConfirmDirect] = useState(false)
  const [running, setRunning] = useState(false)

  useEffect(() => {
    if (!target) return
    const firstRunning = cdpProfiles.find((p) => p.state === 'running')
    setProfileId(firstRunning?.id ?? cdpProfiles[0]?.id ?? '')
    setFieldDrafts(buildInitialFieldDrafts(target.task.fields))
    setUsePluginBinding(buildInitialBindingFlags(target.task.fields))
    setDryRun(target.task.dryRunDefault)
    setStopOnBlocked(false)
    setStopOnComplete(false)
    setConfirmDirect(false)
  }, [cdpProfiles, target])

  if (!target) return null

  const selectedProfile = cdpProfiles.find((p) => p.id === profileId) ?? null
  const needsDirectConfirm =
    selectedProfile !== null &&
    selectedProfile.proxyMode === 'direct' &&
    selectedProfile.state !== 'running'

  const handleRun = async () => {
    if (!ws.connectionId || !profileId || running) return
    setRunning(true)
    try {
      const fieldsPayload: Record<string, ScriptFieldValue> = {}
      const bindingsPayload: Record<string, ScriptPluginBinding> = {}

      for (const field of target.task.fields) {
        if (usePluginBinding[field.name] && field.pluginHint) {
          bindingsPayload[field.name] = {
            pluginId: field.pluginHint.pluginId,
            method: field.pluginHint.method,
            payload: {},
            path: field.pluginHint.path,
            ...(field.pluginHint.capability
              ? { capability: field.pluginHint.capability }
              : {}),
            optional: false,
          }
          continue
        }
        const raw = fieldDrafts[field.name]
        if (raw === undefined) continue
        if (field.type === 'number') {
          const parsed = typeof raw === 'number' ? raw : Number(raw)
          if (Number.isFinite(parsed)) {
            fieldsPayload[field.name] = parsed
          }
        } else {
          fieldsPayload[field.name] = raw
        }
      }

      const record = await scriptTasksApi.run({
        operationId: crypto.randomUUID(),
        packId: target.pack.id,
        taskId: target.task.id,
        connectionId: ws.connectionId,
        profileId,
        dryRun,
        fields: fieldsPayload,
        bindings: bindingsPayload,
        stopProfileOnBlocked: stopOnBlocked,
        stopProfileOnFailure: false,
        stopProfileOnComplete: stopOnComplete,
        timeoutMs: 90_000,
        ...(needsDirectConfirm ? { confirmDirect } : {}),
      })

      onCompleted(record)
      if (record.status === 'dry_run_ok' || record.status === 'completed') {
        toast.ok(`${target.task.name}：${RUN_STATUS_META[record.status].label}`)
      } else {
        toast.warn({
          title: `${target.task.name}：${RUN_STATUS_META[record.status].label}`,
          detail: record.error?.message,
        })
      }
      onClose()
    } catch (cause) {
      toast.fail({
        title: '脚本任务启动失败',
        detail: formatScriptTaskError(cause),
      })
    } finally {
      setRunning(false)
    }
  }

  return (
    <Modal
      open
      title={`运行：${target.task.name}`}
      description={`${target.pack.name} v${target.pack.version} — 由宿主独占租约管理当前 Workspace 的 Profile CDP 连接`}
      icon={<NavAutomationIcon />}
      size="lg"
      closeLabel="关闭运行配置"
      onOpenChange={(open) => {
        if (!open && !running) onClose()
      }}
      footer={
        <>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            disabled={running}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            size="xsmall"
            isLoading={running}
            disabled={
              running ||
              !ws.connectionId ||
              !profileId ||
              (needsDirectConfirm && !confirmDirect)
            }
            onClick={() => void handleRun()}
          >
            {dryRun ? '开始预演' : '开始执行'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {!ws.connectionId ? (
          <Alert status="warning" variant="lighter">
            当前尚未选择可用的 Workspace 连接，请先在左下角切换有效的浏览器接入。
          </Alert>
        ) : cdpProfiles.length === 0 ? (
          <Alert status="warning" variant="lighter">
            当前 Workspace 下没有支持 Chromium CDP 的 Profile（请先创建 Profile，Firefox/Camoufox 内核不支持 CDP）。
          </Alert>
        ) : (
          <Select
            label="目标 Profile（当前 Workspace）"
            size="xsmall"
            value={profileId}
            disabled={running}
            onChange={(value) => setProfileId(value)}
            options={cdpProfiles.map((p) => ({
              value: p.id,
              label: `${p.name}${p.state === 'running' ? '（运行中，直接复用 CDP）' : '（未启动，将自动启动）'}`,
            }))}
          />
        )}

        {target.task.fields.length > 0 && (
          <div className="flex flex-col gap-3 rounded-surface border border-stroke-soft-200 bg-bg-weak-50 p-3">
            <div className="font-medium text-secondary text-text-strong-950">
              任务参数
            </div>
            {target.task.fields.map((field) => {
              const bound = Boolean(usePluginBinding[field.name] && field.pluginHint)
              const val = fieldDrafts[field.name]
              return (
                <div key={field.name} className="flex flex-col gap-1.5">
                  {field.type === 'boolean' ? (
                    <Checkbox
                      checked={Boolean(val)}
                      disabled={running}
                      onCheckedChange={(checked) =>
                        setFieldDrafts((prev) => ({
                          ...prev,
                          [field.name]: Boolean(checked),
                        }))
                      }
                      label={field.label}
                    />
                  ) : field.type === 'select' && field.options ? (
                    <Select
                      label={field.label}
                      size="xsmall"
                      value={String(val ?? '')}
                      disabled={running || bound}
                      onChange={(next) =>
                        setFieldDrafts((prev) => ({ ...prev, [field.name]: next }))
                      }
                      options={field.options}
                    />
                  ) : (
                    <Input
                      inputSize="xsmall"
                      type={
                        field.type === 'password'
                          ? 'password'
                          : field.type === 'number'
                            ? 'number'
                            : 'text'
                      }
                      label={field.label}
                      placeholder={field.placeholder}
                      value={bound ? '' : String(val ?? '')}
                      disabled={running || bound}
                      onChange={(event) =>
                        setFieldDrafts((prev) => ({
                          ...prev,
                          [field.name]: event.target.value,
                        }))
                      }
                    />
                  )}
                  {field.pluginHint && (
                    <Checkbox
                      checked={bound}
                      disabled={running}
                      onCheckedChange={(checked) =>
                        setUsePluginBinding((prev) => ({
                          ...prev,
                          [field.name]: Boolean(checked),
                        }))
                      }
                      label={`运行时从插件 ${field.pluginHint.pluginId}（${field.pluginHint.method} → ${field.pluginHint.path}）动态读取`}
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className="flex flex-col gap-2 rounded-surface border border-stroke-soft-200 p-3">
          <div className="font-medium text-secondary text-text-strong-950">
            执行与安全边界
          </div>
          <Checkbox
            checked={dryRun}
            disabled={running}
            onCheckedChange={(checked) => setDryRun(Boolean(checked))}
            label="仅预演模式（dryRun：填表或巡检后不触发最终提交动作）"
          />
          <Checkbox
            checked={stopOnBlocked}
            disabled={running}
            onCheckedChange={(checked) => setStopOnBlocked(Boolean(checked))}
            label="命中非预期拦截页时立即停止该 Profile"
          />
          <Checkbox
            checked={stopOnComplete}
            disabled={running}
            onCheckedChange={(checked) => setStopOnComplete(Boolean(checked))}
            label="执行结束后自动停止该 Profile（不勾选则保留现场方便继续调试）"
          />
          {needsDirectConfirm && (
            <Checkbox
              checked={confirmDirect}
              disabled={running}
              onCheckedChange={(checked) => setConfirmDirect(Boolean(checked))}
              label="所选 Profile 当前为无代理直连模式，我确认允许直连启动"
            />
          )}
        </div>
      </div>
    </Modal>
  )
}

export function ScriptPackRemoveModal({
  pack,
  busy,
  onCancel,
  onConfirm,
}: {
  pack: ScriptPackView | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <AlertModal
      open={pack !== null}
      status="error"
      title={pack ? `移除脚本包「${pack.name}」` : '移除脚本包'}
      description="移除后将删除已导入的脚本包目录文件，过往脱敏执行记录仍保留供核对。"
      confirmLabel="确认移除"
      cancelLabel="取消"
      isLoading={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    />
  )
}
