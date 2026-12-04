import { useMemo, useState } from 'react'
import type { AgentAttentionPage } from '@nexus/plugin-sdk/agent'
import {
  Badge,
  Button,
  DataList,
  EmptyState,
  useLatched,
  usePresence,
  type DataListColumn,
} from '@proxyshard/shardx-ui-kit'

import { navigateDetail } from '../../../raccoon/plugins/detail-navigation'
import {
  CopyIcon,
  EyeIcon,
  NavAutomationIcon,
  RefreshIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import {
  PluginBulkAction,
  PluginBulkBar,
  PluginPropertyRow,
  focusPluginRow,
  usePeekDismiss,
} from '../PluginControls'
import { PluginRowAction } from '../PluginRowAction'
import { agentError, controlAgentJob, type AgentJobControl } from './api'
import { fetchAllAgentAttention, fetchAllAgentRelated } from './fetch-all'
import { activeWorkspaceConnectionId } from './native-boundary'
import { JobItems } from './job-items'
import { recoveryHint, stageLabel } from './presentation'
import { useAgentRequestScope } from './scope'
import { JOB_LABELS } from './state'
import { useAgentQuery } from './use-query'

export interface RelatedAgentHistory {
  kind: 'product' | 'account' | 'window'
  id: string
}

type AttentionRow = AgentAttentionPage['items'][number]

const RELATION_LABELS = { product: '商品', window: 'Profile', account: '账号' } as const

export function ReviewWorkbench({
  connectionId = activeWorkspaceConnectionId(),
  related,
  onClearRelated,
  onOpenBatch,
}: {
  connectionId?: string | null
  related?: RelatedAgentHistory | null
  onClearRelated?: () => void
  onOpenBatch: (id: string) => void
}) {
  const t = useT()
  const [attempt, setAttempt] = useState(0)
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<AttentionRow | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const scope = useAgentRequestScope()

  const result = useAgentQuery(
    JSON.stringify([connectionId, related?.kind, related?.id, attempt]),
    () =>
      related
        ? fetchAllAgentRelated(related.kind, related.id)
        : fetchAllAgentAttention(connectionId),
    4000,
  )

  const allRows = useMemo(() => result.data?.items ?? [], [result.data])
  const filteredRows = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    if (!query) return allRows
    return allRows.filter((row) =>
      `${row.windowName} ${row.account} ${JOB_LABELS[row.state]} ${stageLabel(row.phase)} ${row.message ?? ''}`
        .toLowerCase()
        .includes(query),
    )
  }, [allRows, keyword])

  const selectedRows = useMemo(
    () => filteredRows.filter((row) => selectedIds.has(row.jobId)),
    [filteredRows, selectedIds],
  )
  const selectedRow = useMemo(
    () =>
      selected
        ? (allRows.find((row) => row.jobId === selected.jobId) ?? selected)
        : null,
    [allRows, selected],
  )
  const bottomInset = useListEndRoom(selectedRows.length > 0)

  const pausableRows = useMemo(
    () =>
      selectedRows.filter((row) => row.state === 'queued' || row.state === 'running'),
    [selectedRows],
  )
  const takeoverRows = useMemo(
    () =>
      selectedRows.filter(
        (row) => !['completed', 'cancelled', 'skipped'].includes(row.state),
      ),
    [selectedRows],
  )
  const uniqueBatchIds = useMemo(
    () => [...new Set(selectedRows.map((row) => row.batchId))],
    [selectedRows],
  )

  async function runBulkJobControl(rows: AttentionRow[], action: AgentJobControl) {
    if (bulkBusy || !rows.length) return
    const current = scope.begin()
    setBulkBusy(true)
    let confirmed = 0
    const failed: string[] = []
    try {
      for (const row of rows) {
        try {
          await controlAgentJob(row.jobId, action)
          confirmed += 1
        } catch (cause) {
          failed.push(`${row.windowName}：${agentError(cause)}`)
        }
      }
      if (!current()) return
      setAttempt((value) => value + 1)
      if (failed.length > 0) {
        toast.warn({
          title: `已确认 ${confirmed} 个 Profile；${failed.length} 个未确认`,
          detail: failed[0],
        })
      } else {
        setSelectedIds(new Set())
        toast.ok(`已对 ${confirmed} 个 Profile 执行操作`)
      }
    } finally {
      if (current()) setBulkBusy(false)
    }
  }

  const columns = useMemo<DataListColumn<AttentionRow>[]>(
    () => [
      {
        id: 'target',
        header: 'Profile / 账号',
        width: 'minmax(180px, 1.3fr)',
        cell: (row) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-medium text-text-strong-950">
              {row.windowName}
            </span>
            <span className="truncate text-micro text-text-soft-400">
              {row.account}
            </span>
          </div>
        ),
      },
      {
        id: 'state',
        header: '状态 / 阶段',
        width: '164px',
        cell: (row) => (
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <Badge
              size="small"
              color={
                ['completed', 'cancelled', 'skipped'].includes(row.state)
                  ? 'gray'
                  : 'error'
              }
            >
              {JOB_LABELS[row.state]}
            </Badge>
            <span className="truncate text-micro text-text-soft-400">
              {stageLabel(row.phase)}
            </span>
          </div>
        ),
      },
      {
        id: 'reason',
        header: '原因与下一步',
        width: 'minmax(240px, 2fr)',
        cell: (row) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-secondary text-text-strong-950">
              {row.message || '—'}
            </span>
            <span className="truncate text-micro text-text-soft-400">
              {recoveryHint(row.state)}
            </span>
          </div>
        ),
      },
    ],
    [],
  )

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={related ? '关联运行历史' : '待处理工作台'}
    >
      <div className="mb-2.5">
        <PluginFilterRow label="待处理筛选">
          <PluginSearch
            aria-label="搜索待处理任务"
            placeholder="搜索 Profile、账号、阶段或原因"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onClear={() => setKeyword('')}
          />
          {related ? (
            <>
              <Badge size="small" color="information">
                关联{RELATION_LABELS[related.kind]} / {related.id.slice(0, 8)}
              </Badge>
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                onClick={onClearRelated}
              >
                返回全部待处理
              </Button>
            </>
          ) : (
            <span className="text-secondary text-text-soft-400 tabular-nums">
              共 {filteredRows.length} 条记录
            </span>
          )}
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            leftIcon={<RefreshIcon className="size-3.5" />}
            disabled={result.loading || bulkBusy}
            onClick={() => setAttempt((value) => value + 1)}
          >
            刷新工作台
          </Button>
        </PluginFilterRow>
      </div>

      <div className="relative flex min-h-0 flex-1 gap-panel">
        <ListColumn>
          <PluginBulkBar
            count={selectedRows.length}
            onClear={() => setSelectedIds(new Set())}
            onClosedWithFocus={() => focusPluginRow()}
          >
            {(narrow) => (
              <>
                <PluginBulkAction
                  label="暂停派发"
                  narrow={narrow}
                  isLoading={bulkBusy}
                  disabled={bulkBusy || pausableRows.length === 0}
                  onClick={() => void runBulkJobControl(pausableRows, 'pause')}
                />
                <PluginBulkAction
                  label="请求接管"
                  narrow={narrow}
                  keepLabel
                  isLoading={bulkBusy}
                  disabled={bulkBusy || takeoverRows.length === 0}
                  onClick={() => void runBulkJobControl(takeoverRows, 'takeover')}
                />
                {uniqueBatchIds.length === 1 && (
                  <PluginBulkAction
                    label="查看批次"
                    icon={<NavAutomationIcon className="size-3.5" />}
                    narrow={narrow}
                    disabled={bulkBusy}
                    onClick={() => onOpenBatch(uniqueBatchIds[0]!)}
                  />
                )}
                <PluginBulkAction
                  label="复制排查摘要"
                  icon={<CopyIcon className="size-3.5" />}
                  narrow={narrow}
                  disabled={bulkBusy}
                  onClick={() =>
                    void clip
                      .write(
                        selectedRows
                          .map(
                            (row) =>
                              `${row.windowName}\t${row.account}\t${JOB_LABELS[row.state]}\t${row.message || '-'}`,
                          )
                          .join('\n'),
                      )
                      .then(
                        () => toast.ok(`已复制 ${selectedRows.length} 条排查摘要`),
                        () => toast.err('复制失败'),
                      )
                  }
                />
              </>
            )}
          </PluginBulkBar>

          {result.loading && !result.data ? (
            <div className="list-tile flex flex-1 flex-col overflow-hidden">
              <LoadingRows rows={6} />
            </div>
          ) : result.error && !result.data ? (
            <div className="list-tile flex flex-1 items-center justify-center">
              <EmptyState
                title="工作台读取失败"
                hint={result.error}
                action={{
                  label: '重试',
                  onClick: () => setAttempt((value) => value + 1),
                }}
              />
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="list-tile flex flex-1 items-center justify-center">
              <EmptyState
                title={
                  allRows.length === 0
                    ? related
                      ? '没有关联运行记录'
                      : '暂无待处理任务'
                    : '没有匹配的记录'
                }
                hint={
                  allRows.length === 0
                    ? related
                      ? `此${RELATION_LABELS[related.kind]}尚无关联运行记录。这里展示全部状态的任务，包括进行中、已完成和已取消的记录。`
                      : '结果不明、记录待同步及需要人工检查的 Profile 会集中显示在这里。'
                    : '请调整搜索关键词后重试。'
                }
              />
            </div>
          ) : (
            <DataList<AttentionRow>
              aria-label={related ? '关联任务列表' : '全部待处理Profile'}
              items={filteredRows}
              columns={columns}
              rowHeight={60}
              getId={(row) => row.jobId}
              getName={(row) => row.windowName}
              labels={{
                selectAll: '全选记录',
                select: (name) => `选择 ${name}`,
                more: '更多记录操作',
                actions: '记录操作',
                selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                selectionCleared: '已取消选择',
              }}
              status="ready"
              selected={selectedIds}
              currentId={selectedRow?.jobId}
              bottomInset={bottomInset}
              openOnClick
              onOpen={(row) => setSelected(row)}
              onSelectedChange={(next) => {
                if (!bulkBusy) setSelectedIds(next)
              }}
              rowActions={(row) => (
                <div className="flex flex-nowrap items-center gap-1">
                  <PluginRowAction
                    label="查看商品与审查"
                    icon={<EyeIcon className="size-3.5" />}
                    disabled={Boolean(result.error)}
                    onClick={() => setSelected(row)}
                  />
                  <PluginRowAction
                    label="查看批次"
                    icon={<NavAutomationIcon className="size-3.5" />}
                    onClick={() => onOpenBatch(row.batchId)}
                  />
                </div>
              )}
            />
          )}
        </ListColumn>

        <AttentionJobPeek
          row={selectedRow}
          revision={attempt}
          onChanged={() => setAttempt((value) => value + 1)}
          onOpenBatch={onOpenBatch}
          onClose={() => setSelected(null)}
        />
      </div>
    </section>
  )
}

function AttentionJobPeek({
  row,
  revision,
  onChanged,
  onOpenBatch,
  onClose,
}: {
  row: AttentionRow | null
  revision: number
  onChanged: () => void
  onOpenBatch: (id: string) => void
  onClose: () => void
}) {
  const t = useT()
  usePeekDismiss(row !== null, onClose)

  const presence = usePresence(row?.jobId ?? null, { maxExitMs: 250 })
  const shown = useLatched(row)
  if (!presence.mounted || !shown) return null

  return (
    <PeekPanel kind="plugin" label={`${shown.windowName} 审查详情`} presence={presence}>
      <PeekHeader
        subject={shown.jobId}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.windowName}
          </h2>
        }
        status={
          <Badge
            size="small"
            color={
              ['completed', 'cancelled', 'skipped'].includes(shown.state)
                ? 'gray'
                : 'error'
            }
          >
            {JOB_LABELS[shown.state]}
          </Badge>
        }
        extra={
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            leftIcon={<NavAutomationIcon className="size-3.5" />}
            onClick={() => onOpenBatch(shown.batchId)}
          >
            所属批次
          </Button>
        }
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="job-summary" title="作业概览">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="window"
                label="执行 Profile"
                value={shown.windowName}
                selectable
                action={
                  <Button
                    size="3xsmall"
                    mode="ghost"
                    variant="neutral"
                    onClick={() =>
                      navigateDetail({ kind: 'window', id: shown.windowId })
                    }
                  >
                    定位
                  </Button>
                }
              />
              <PluginPropertyRow
                id="account"
                label="关联账号"
                value={shown.account}
                selectable
                action={
                  <Button
                    size="3xsmall"
                    mode="ghost"
                    variant="neutral"
                    onClick={() =>
                      navigateDetail({ kind: 'account', id: shown.accountId })
                    }
                  >
                    查看
                  </Button>
                }
              />
              <PluginPropertyRow
                id="phase"
                label="当前阶段"
                value={stageLabel(shown.phase)}
              />
              <PluginPropertyRow
                id="message"
                label="原因说明"
                value={shown.message || '暂无额外说明'}
                empty={!shown.message}
                wrap
                selectable
              />
              <PluginPropertyRow
                id="hint"
                label="恢复建议"
                value={recoveryHint(shown.state)}
                wrap
              />
            </div>
          </PropertySheet>
        </PeekSection>

        <PeekSection id="job-items" title="商品进度与审查">
          <JobItems
            key={shown.jobId}
            jobId={shown.jobId}
            windowName={shown.windowName}
            jobState={shown.state}
            revision={revision}
            onChanged={onChanged}
          />
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
