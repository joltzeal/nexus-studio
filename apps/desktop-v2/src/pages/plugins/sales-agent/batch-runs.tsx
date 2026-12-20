import { useMemo, useState } from 'react'
import type { AgentBatchView } from '@nexus/plugin-sdk/agent'
import {
  Badge,
  Button,
  DataList,
  EmptyState,
  Select,
  cn,
  type DataListColumn,
} from '@proxyshard/shardx-ui-kit'

import { CopyIcon, EyeIcon, RefreshIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import { PluginBulkAction, PluginBulkBar, focusPluginRow } from '../PluginControls'
import { PluginRowAction } from '../PluginRowAction'
import { agentError, controlAgentBatch, type AgentControl } from './api'
import {
  FIELD_CONTROL_CLASS,
  OUTLINE_BUTTON_CLASS,
  SELECT_CONTROL_CLASS,
} from './controls'
import { fetchAllAgentBatches } from './fetch-all'
import { BatchPeek } from './batch-detail'
import { activeWorkspaceConnectionId } from './native-boundary'
import { useAgentRequestScope } from './scope'
import { batchLabel, controlReason, PRESET_LABELS, type EventStream } from './state'
import { useAgentQuery } from './use-query'

export { AgentEvents } from './agent-events'
export { BatchDetail, BatchPeek } from './batch-detail'

export function BatchRuns({
  connectionId = activeWorkspaceConnectionId(),
  selectedId,
  onSelect,
  revision,
  eventCache,
}: {
  connectionId?: string | null
  selectedId: string | null
  onSelect: (id: string | null) => void
  revision: number
  eventCache: Map<string, EventStream>
}) {
  const t = useT()
  const [attempt, setAttempt] = useState(0)
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'ended'>('all')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const scope = useAgentRequestScope()

  const list = useAgentQuery(
    JSON.stringify([connectionId, attempt, revision]),
    () => fetchAllAgentBatches(connectionId),
    3000,
  )
  const allItems = useMemo(() => list.data?.items ?? [], [list.data])

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    return allItems.filter((batch) => {
      if (statusFilter === 'active') {
        const ended =
          (batch.state === 'completed' || batch.state === 'cancelled') &&
          batch.attention === 0
        if (ended) return false
      } else if (statusFilter === 'ended') {
        const ended =
          (batch.state === 'completed' || batch.state === 'cancelled') &&
          batch.attention === 0
        if (!ended) return false
      }
      if (!query) return true
      return `${batch.id} ${PRESET_LABELS[batch.preset]} ${batchLabel(batch)} ${batch.instruction}`
        .toLowerCase()
        .includes(query)
    })
  }, [allItems, keyword, statusFilter])

  const selectedBatches = useMemo(
    () => filtered.filter((batch) => selected.has(batch.id)),
    [filtered, selected],
  )
  const activeSummary = useMemo(
    () => allItems.find((batch) => batch.id === selectedId) ?? null,
    [allItems, selectedId],
  )
  const bottomInset = useListEndRoom(selectedBatches.length > 0)

  const pausableBatches = useMemo(
    () =>
      selectedBatches.filter((batch) => controlReason(batch, [], 'pause') === null),
    [selectedBatches],
  )

  async function runBulkControl(targets: AgentBatchView[], action: AgentControl) {
    if (bulkBusy || !targets.length) return
    const current = scope.begin()
    setBulkBusy(true)
    let confirmed = 0
    const failed: string[] = []
    try {
      for (const target of targets) {
        try {
          await controlAgentBatch(target.id, action)
          confirmed += 1
        } catch (cause) {
          failed.push(`${target.id.slice(0, 8)}：${agentError(cause)}`)
        }
      }
      if (!current()) return
      setAttempt((value) => value + 1)
      if (failed.length > 0) {
        toast.warn({
          title: `已确认 ${confirmed} 个批次；${failed.length} 个未确认`,
          detail: failed[0],
        })
      } else {
        setSelected(new Set())
        toast.ok(`已对 ${confirmed} 个批次执行操作`)
      }
    } finally {
      if (current()) setBulkBusy(false)
    }
  }

  const columns = useMemo<DataListColumn<AgentBatchView>[]>(
    () => [
      {
        id: 'preset',
        header: '任务预设 / 创建时间',
        width: 'minmax(220px, 1.8fr)',
        cell: (batch) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-medium text-text-strong-950">
              {PRESET_LABELS[batch.preset]}
            </span>
            <span className="truncate text-micro text-text-soft-400 tabular-nums">
              {new Date(batch.createdAt).toLocaleString()} / {batch.id.slice(0, 8)}
            </span>
          </div>
        ),
      },
      {
        id: 'state',
        header: '状态',
        width: '120px',
        cell: (batch) => (
          <Badge
            size="small"
            color={
              batch.attention || batch.state === 'needs_attention'
                ? 'error'
                : batch.state === 'completed'
                  ? 'success'
                  : 'gray'
            }
          >
            {batchLabel(batch)}
          </Badge>
        ),
      },
      {
        id: 'progress',
        header: '完成 Profile',
        width: '112px',
        className: 'text-right',
        cell: (batch) => (
          <span className="text-secondary text-text-sub-600 tabular-nums">
            {batch.completed} / {batch.total}
          </span>
        ),
      },
      {
        id: 'attention',
        header: '待处理',
        width: '88px',
        className: 'text-right',
        cell: (batch) => (
          <span
            className={
              batch.attention > 0
                ? 'font-medium text-error-text tabular-nums'
                : 'text-secondary text-text-soft-400 tabular-nums'
            }
          >
            {batch.attention}
          </span>
        ),
      },
    ],
    [],
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mb-2.5">
        <PluginFilterRow label="运行记录筛选">
          <PluginSearch
            className={FIELD_CONTROL_CLASS}
            aria-label="搜索批次记录"
            placeholder="搜索预设、状态、指令或批次 ID"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onClear={() => setKeyword('')}
          />
          <Select
            size="xsmall"
            className={cn('w-[144px]!', SELECT_CONTROL_CLASS)}
            aria-label="批次状态筛选"
            value={statusFilter}
            options={[
              { value: 'all', label: '全部批次' },
              { value: 'active', label: '运行与待处理' },
              { value: 'ended', label: '已结束批次' },
            ]}
            onChange={(value) => {
              if (value === 'all' || value === 'active' || value === 'ended') {
                setStatusFilter(value)
                setSelected(new Set())
              }
            }}
          />
          <span className="text-secondary text-text-soft-400 tabular-nums">
            共 {filtered.length} 个批次
          </span>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            leftIcon={<RefreshIcon className="size-3.5" />}
            disabled={list.loading || bulkBusy}
            onClick={() => setAttempt((value) => value + 1)}
          >
            刷新记录
          </Button>
        </PluginFilterRow>
      </div>

      <div className="relative flex min-h-0 flex-1 gap-panel">
        <ListColumn>
          <PluginBulkBar
            count={selectedBatches.length}
            onClear={() => setSelected(new Set())}
            onClosedWithFocus={() => focusPluginRow()}
          >
            {(narrow) => (
              <>
                <PluginBulkAction
                  label="批量核对结果"
                  icon={<RefreshIcon className="size-3.5" />}
                  narrow={narrow}
                  keepLabel
                  isLoading={bulkBusy}
                  disabled={bulkBusy}
                  onClick={() => void runBulkControl(selectedBatches, 'reconcile')}
                />
                <PluginBulkAction
                  label="批量暂停"
                  narrow={narrow}
                  disabled={bulkBusy || pausableBatches.length === 0}
                  onClick={() => void runBulkControl(pausableBatches, 'pause')}
                />
                <PluginBulkAction
                  label="复制批次 ID"
                  icon={<CopyIcon className="size-3.5" />}
                  narrow={narrow}
                  disabled={bulkBusy}
                  onClick={() =>
                    void clip.write(selectedBatches.map((item) => item.id).join('\n')).then(
                      () => toast.ok(`已复制 ${selectedBatches.length} 个批次 ID`),
                      () => toast.err('复制失败'),
                    )
                  }
                />
              </>
            )}
          </PluginBulkBar>

          {list.loading && !list.data ? (
            <div className="list-tile flex flex-1 flex-col overflow-hidden">
              <LoadingRows rows={6} />
            </div>
          ) : list.error && !list.data ? (
            <div className="list-tile flex flex-1 items-center justify-center">
              <EmptyState
                title="运行记录读取失败"
                hint={list.error}
                action={{
                  label: '重试',
                  onClick: () => setAttempt((value) => value + 1),
                }}
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="list-tile flex flex-1 items-center justify-center">
              <EmptyState
                title={allItems.length === 0 ? '暂无运行记录' : '没有匹配的记录'}
              />
            </div>
          ) : (
            <DataList<AgentBatchView>
              aria-label="Ecom Agent 批次"
              items={filtered}
              columns={columns}
              rowHeight={56}
              actionsWidth="44px"
              getId={(batch) => batch.id}
              getName={(batch) => PRESET_LABELS[batch.preset]}
              labels={{
                selectAll: '全选批次',
                select: (name) => `选择 ${name}`,
                more: '更多批次操作',
                actions: '批次操作',
                selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                selectionCleared: '已取消选择',
              }}
              status="ready"
              selected={selected}
              currentId={selectedId ?? undefined}
              bottomInset={bottomInset}
              openOnClick
              onOpen={(batch) => onSelect(batch.id)}
              onSelectedChange={(next) => {
                if (!bulkBusy) setSelected(next)
              }}
              rowActions={(batch) => (
                <PluginRowAction
                  label={`查看批次 ${batch.id}`}
                  icon={<EyeIcon className="size-3.5" />}
                  onClick={() => onSelect(batch.id)}
                />
              )}
            />
          )}
        </ListColumn>

        <BatchPeek
          id={selectedId}
          summary={activeSummary}
          cache={eventCache}
          onChanged={() => setAttempt((value) => value + 1)}
          onOpenBatch={(nextId) => {
            setAttempt((value) => value + 1)
            onSelect(nextId)
          }}
          onClose={() => onSelect(null)}
        />
      </div>
    </div>
  )
}
