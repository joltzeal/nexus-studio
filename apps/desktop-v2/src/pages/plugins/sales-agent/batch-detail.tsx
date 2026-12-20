import { useState } from 'react'
import type {
  AgentBatchReport,
  AgentBatchView,
  AgentJobReceipt,
  AgentJobView,
  AgentMoney,
} from '@nexus/plugin-sdk/agent'
import { Badge as KitBadge, Button as KitButton, useLatched, usePresence } from '@proxyshard/shardx-ui-kit'
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Skeleton,
  toast,
} from './controls'

import { navigateDetail } from '../../../raccoon/plugins/detail-navigation'
import { PeekIcon, RefreshIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { PluginPropertyRow, usePeekDismiss } from '../PluginControls'
import { agentError, listAgentItems, retryAgentAttentionBatch } from './api'
import { fetchFullAgentBatch } from './fetch-all'
import { AgentEvents } from './agent-events'
import { ArtifactCover } from './artifact-cover'
import { JobItems } from './job-items'
import { recoveryHint, stageLabel } from './presentation'
import { RetryCountdown } from './retry-countdown'
import { RunControls } from './run-controls'
import {
  batchLabel,
  JOB_LABELS,
  needsAttention,
  PRESET_LABELS,
  type EventStream,
} from './state'
import { useAgentQuery } from './use-query'
import { UsagePanel } from './usage-panel'

function formatMoney(money: AgentMoney | null | undefined): string {
  return money ? `${money.amount} ${money.currency}` : '—'
}

function formatSignedMoney(money: AgentMoney | null | undefined): string {
  if (!money) return ''
  return money.amount.startsWith('-')
    ? `${money.amount} ${money.currency}`
    : `+${money.amount} ${money.currency}`
}

const FAILURE_KIND_LABELS: Record<string, string> = {
  challenge: '人机验证',
  proxy_error: '代理异常',
  schema_drift: '接口结构变化',
  timeout: '执行超时',
  login_required: '需要登录',
  unknown: '执行异常',
}

async function openAgentTakeover(prompt: string): Promise<void> {
  const { useAssistant } = await import('../../../raccoon/assistant/store')
  useAssistant.getState().openWithPrompt(prompt)
}

export function buildAgentTakeoverPrompt(
  batch: AgentBatchView,
  jobs: readonly AgentJobView[],
  focusJob?: AgentJobView,
): string {
  const presetLabel = PRESET_LABELS[batch.preset]
  if (focusJob) {
    const failureKind = focusJob.receipt?.failureKind
    const failureLabel =
      failureKind && FAILURE_KIND_LABELS[failureKind]
        ? FAILURE_KIND_LABELS[failureKind]
        : (failureKind ?? 'unknown')
    return [
      `请接管处理 Ecom Agent 异常作业：`,
      `批次 ${batch.id}（${presetLabel}）`,
      `窗口「${focusJob.windowName}」(${focusJob.windowId})，账号 ${focusJob.account}`,
      `状态：${JOB_LABELS[focusJob.state]}，阶段：${focusJob.phase}，异常分类：${failureLabel}`,
      `异常详情：${focusJob.message || '无详细信息'}`,
      `请读取该批次事件和对应 Profile 的代理与环境状态，直接诊断原因并执行或给出恢复方案。`,
    ].join('\n')
  }
  const attentionJobs = jobs.filter(needsAttention).slice(0, 6)
  const summary = attentionJobs.length
    ? attentionJobs
        .map(
          (item) =>
            `- ${item.windowName} (${item.account}): ${JOB_LABELS[item.state]} — ${item.message || item.phase}`,
        )
        .join('\n')
    : '请先调用 sales_agent_get_batch 查看异常作业明细。'
  return [
    `请接管处理 Ecom Agent 异常批次 ${batch.id}（${presetLabel}），当前待处理 ${batch.attention} / ${batch.total}：`,
    summary,
    `请排查对应 Profile 的代理连通性、登录状态与执行事件，并直接处理或发起复检。`,
  ].join('\n')
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value)
  if (/[",\r\n]/.test(raw)) return `"${raw.replace(/"/g, '""')}"`
  return raw
}

export function buildBatchReportCsv(report: AgentBatchReport): string {
  const header = [
    '窗口名',
    '账号',
    '账号状态',
    '今日新增封禁',
    '风险类型',
    '钱包状态',
    '可用余额',
    '可用变动',
    '待结算余额',
    '收款卡数',
    '未读消息',
    '待发货订单',
    '已写回账号池',
  ]
  const rows = report.balances.map((row) => [
    row.windowName,
    row.account,
    row.accountStatus,
    row.newlyBlocked ? '是' : '否',
    row.failureKind ?? 'none',
    row.walletStatus,
    row.available ? `${row.available.amount} ${row.available.currency}` : '',
    row.availableDelta ? formatSignedMoney(row.availableDelta) : '',
    row.pending ? `${row.pending.amount} ${row.pending.currency}` : '',
    row.bankAccountCount ?? '',
    row.unreadMessages ?? '',
    row.pendingShipmentOrders ?? '',
    row.synced ? '是' : '否',
  ])
  return `\uFEFF${[header, ...rows].map((cols) => cols.map(csvCell).join(',')).join('\r\n')}\r\n`
}

function downloadCsv(batchId: string, report: AgentBatchReport): void {
  const csv = buildBatchReportCsv(report)
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `raccoon-patrol-${batchId.slice(0, 8)}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function receiptLine(receipt: AgentJobReceipt): string {
  const parts: string[] = []
  if (
    receipt.failureKind &&
    receipt.failureKind !== 'none' &&
    FAILURE_KIND_LABELS[receipt.failureKind]
  ) {
    parts.push(`异常 ${FAILURE_KIND_LABELS[receipt.failureKind]}`)
  }
  if (receipt.wallet?.status === 'observed') {
    parts.push(
      `可用 ${formatMoney(receipt.wallet.available)} / 待结算 ${formatMoney(receipt.wallet.pending)}`,
    )
  } else if (receipt.wallet?.status === 'not_activated') {
    parts.push('钱包未开通')
  }
  if (receipt.bankAccounts?.status === 'observed' && receipt.bankAccounts.count !== null) {
    parts.push(`收款账户 ${receipt.bankAccounts.count}`)
  }
  if (receipt.messages?.status === 'observed' && receipt.messages.unreadMessages !== null) {
    parts.push(`未读消息 ${receipt.messages.unreadMessages}`)
  }
  if (receipt.orders?.status === 'observed' && receipt.orders.pendingShipment !== null) {
    parts.push(`待发货 ${receipt.orders.pendingShipment}`)
  }
  if (receipt.warmup && receipt.executionMode === 'warmup_and_api') {
    parts.push(`浏览 ${receipt.warmup.visitedItems} 件`)
  }
  const synced = receipt.syncedToAccountPool ?? receipt.syncedToVintedAccounts
  if (synced && (synced.identity || synced.wallet || synced.bankAccounts)) {
    parts.push('已同步账号池')
  }
  return parts.join('；')
}

export function BatchReportSection({
  report,
  batchId,
  canRetryAttention = false,
  retryingAttention = false,
  onRetryAttention,
}: {
  report: AgentBatchReport
  batchId?: string
  canRetryAttention?: boolean
  retryingAttention?: boolean
  onRetryAttention?: () => void
}) {
  const deltaByCurrency = new Map(
    (report.currencyDeltas ?? []).map((entry) => [entry.currency, entry]),
  )
  const currencySummary = report.currencyTotals.length
    ? report.currencyTotals
        .map((item) => {
          const delta = deltaByCurrency.get(item.currency)
          const deltaLabel =
            delta && delta.availableDelta !== '0.00'
              ? `（较上次 ${delta.availableDelta.startsWith('-') ? delta.availableDelta : `+${delta.availableDelta}`} ${item.currency}）`
              : ''
          return `${item.currency}：可用 ${item.availableTotal}（${item.availableAccounts} 账号）/ 待结算 ${item.pendingTotal}（${item.pendingAccounts} 账号）${deltaLabel}`
        })
        .join('；')
    : '暂无已读取余额'
  const riskParts: string[] = []
  const timeoutWindows = report.balances.filter((row) => row.failureKind === 'timeout').length
  if ((report.challengeWindows ?? 0) > 0) riskParts.push(`人机验证 ${report.challengeWindows}`)
  if ((report.proxyErrorWindows ?? 0) > 0) riskParts.push(`代理异常 ${report.proxyErrorWindows}`)
  if ((report.schemaDriftWindows ?? 0) > 0) riskParts.push(`接口变化 ${report.schemaDriftWindows}`)
  if (timeoutWindows > 0) riskParts.push(`执行超时 ${timeoutWindows}`)
  const newlyBlocked = report.newlyBlockedAccounts ?? []
  const unreadHighlights = report.unreadHighlights ?? []
  const balanceRows = report.balances.filter(
    (row) =>
      row.walletStatus !== 'skipped' ||
      row.bankAccountCount !== null ||
      row.unreadMessages !== null ||
      (row.pendingShipmentOrders ?? null) !== null ||
      Boolean(row.failureKind && row.failureKind !== 'none'),
  )
  return (
    <PeekSection id="batch-report" title="批次执行汇报">
      {report.circuitBreakerTripped ? (
        <Alert variant="destructive">
          <AlertDescription>
            {report.circuitBreakerReason || '高风险异常达到熔断阈值，已自动暂停剩余队列'}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {batchId ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => downloadCsv(batchId, report)}
          >
            导出 CSV 汇报
          </Button>
        ) : null}
        {canRetryAttention && onRetryAttention ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={retryingAttention}
            onClick={onRetryAttention}
          >
            {retryingAttention ? '正在创建复检批次…' : '复检异常窗口'}
          </Button>
        ) : null}
      </div>
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          <PluginPropertyRow
            id="report-windows"
            label="窗口统计"
            value={`共 ${report.totalWindows} 个窗口：完成 ${report.completedWindows}，封禁 ${report.blockedWindows}，掉登 ${report.loginRequiredWindows}，待处理 ${report.attentionWindows}`}
          />
          {riskParts.length > 0 ? (
            <PluginPropertyRow
              id="report-risks"
              label="风险细分"
              value={riskParts.join('；')}
            />
          ) : null}
          <PluginPropertyRow
            id="report-balances"
            label="余额汇总"
            value={currencySummary}
            wrap
          />
          <PluginPropertyRow
            id="report-sync"
            label="账号池与消息"
            value={`已同步 Vinted 账号池 ${report.syncedCount} / ${report.totalWindows} 个窗口；未读消息合计 ${report.unreadMessagesTotal} 条${(report.pendingShipmentTotal ?? 0) > 0 ? `；待发货 ${report.pendingShipmentTotal} 单` : ''}`}
          />
        </div>
      </PropertySheet>
      {newlyBlocked.length > 0 ? (
        <div className="flex flex-col gap-1.5" aria-label="今日新增封禁">
          <strong className="text-help text-error-text">
            今日新增封禁（{newlyBlocked.length}）
          </strong>
          {newlyBlocked.map((row) => (
            <div
              key={`new-${row.jobId}`}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2 text-help"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="destructive">新增封禁</Badge>
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => navigateDetail({ kind: 'account', id: row.accountId })}
                >
                  {row.account || row.windowName}
                </Button>
                <span className="text-text-sub-600">{row.windowName}</span>
              </div>
              <span className="tabular-nums text-text-strong-950">
                {row.walletStatus === 'observed'
                  ? `可用 ${formatMoney(row.available)} / 待结算 ${formatMoney(row.pending)}`
                  : row.walletStatus === 'not_activated'
                    ? '钱包未开通'
                    : '余额未读取'}
                {row.bankAccountCount !== null ? `；收款卡 ${row.bankAccountCount}` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {unreadHighlights.length > 0 ? (
        <div className="flex flex-col gap-1.5" aria-label="未读买家消息窗口">
          <strong className="text-help text-text-strong-950">
            有未读消息的窗口（{unreadHighlights.length}）
          </strong>
          {unreadHighlights.slice(0, 12).map((row) => (
            <div
              key={`unread-${row.jobId}`}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2 text-help"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-text-strong-950">
                  {row.windowName}
                </span>
                <span className="truncate text-text-sub-600">{row.account}</span>
                <Badge variant="outline">未读 {row.unreadMessages}</Badge>
                {(row.pendingShipmentOrders ?? 0) > 0 ? (
                  <Badge variant="outline">待发货 {row.pendingShipmentOrders}</Badge>
                ) : null}
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigateDetail({ kind: 'window', id: row.windowId })}
              >
                打开窗口
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {report.blockedAccounts.length > 0 ? (
        <div className="flex flex-col gap-1.5" aria-label="封禁账号汇总">
          <strong className="text-help text-error-text">
            封禁账号（{report.blockedAccounts.length}）
          </strong>
          {report.blockedAccounts.map((row) => (
            <div
              key={row.jobId}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2 text-help"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => navigateDetail({ kind: 'account', id: row.accountId })}
                >
                  {row.account || row.windowName}
                </Button>
                <span className="text-text-sub-600">{row.windowName}</span>
              </div>
              <span className="tabular-nums text-text-strong-950">
                {row.walletStatus === 'observed'
                  ? `可用 ${formatMoney(row.available)} / 待结算 ${formatMoney(row.pending)}`
                  : row.walletStatus === 'not_activated'
                    ? '钱包未开通'
                    : '余额未读取'}
                {row.bankAccountCount !== null ? `；收款卡 ${row.bankAccountCount}` : ''}
                {row.unreadMessages !== null ? `；未读 ${row.unreadMessages}` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {balanceRows.length > 0 ? (
        <div className="flex flex-col gap-1.5" aria-label="逐窗口余额明细">
          <strong className="text-help text-text-strong-950">
            余额与接口回执明细（{balanceRows.length}）
          </strong>
          {balanceRows.map((row) => (
            <div
              key={row.jobId}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2 text-help"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-text-strong-950">
                  {row.windowName}
                </span>
                <span className="truncate text-text-sub-600">{row.account}</span>
                {row.accountStatus === 'blocked' ? (
                  <Badge variant="destructive">已封禁</Badge>
                ) : null}
                {row.failureKind && FAILURE_KIND_LABELS[row.failureKind] ? (
                  <Badge variant="destructive">
                    {FAILURE_KIND_LABELS[row.failureKind]}
                  </Badge>
                ) : null}
              </div>
              <span className="tabular-nums text-text-sub-600">
                {row.walletStatus === 'observed'
                  ? `可用 ${formatMoney(row.available)} / 待结算 ${formatMoney(row.pending)}`
                  : row.walletStatus === 'not_activated'
                    ? '钱包未开通'
                    : '余额未读取'}
                {row.availableDelta ? `（${formatSignedMoney(row.availableDelta)}）` : ''}
                {row.bankAccountCount !== null ? `；收款卡 ${row.bankAccountCount}` : ''}
                {row.unreadMessages !== null ? `；未读 ${row.unreadMessages}` : ''}
                {(row.pendingShipmentOrders ?? null) !== null
                  ? `；待发货 ${row.pendingShipmentOrders}`
                  : ''}
                {row.synced ? '；已写回账号池' : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </PeekSection>
  )
}

export function BatchPeek({
  id,
  summary,
  cache,
  onChanged,
  onOpenBatch,
  onClose,
}: {
  id: string | null
  summary: AgentBatchView | null
  cache: Map<string, EventStream>
  onChanged: () => void
  onOpenBatch?: (batchId: string) => void
  onClose: () => void
}) {
  const t = useT()
  const [refreshTick, setRefreshTick] = useState(0)
  usePeekDismiss(id !== null, onClose)

  const presence = usePresence(id, { maxExitMs: 250 })
  const latchedId = useLatched(id)
  const latchedSummary = useLatched(summary)
  if (!presence.mounted || !latchedId) return null

  const titleText = latchedSummary
    ? PRESET_LABELS[latchedSummary.preset]
    : '批次详情'

  return (
    <PeekPanel kind="plugin" label={`${titleText} 详情`} presence={presence}>
      <PeekHeader
        subject={latchedId}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {titleText}
          </h2>
        }
        status={
          latchedSummary ? (
            <KitBadge
              size="small"
              color={
                latchedSummary.attention || latchedSummary.state === 'needs_attention'
                  ? 'error'
                  : latchedSummary.state === 'completed'
                    ? 'success'
                    : 'gray'
              }
            >
              {batchLabel(latchedSummary)}
            </KitBadge>
          ) : undefined
        }
        extra={
          <KitButton
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            leftIcon={<RefreshIcon className="size-3.5" />}
            onClick={() => {
              setRefreshTick((value) => value + 1)
              onChanged()
            }}
          >
            刷新
          </KitButton>
        }
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <BatchDetail
          key={latchedId}
          id={latchedId}
          cache={cache}
          externalRevision={refreshTick}
          embeddedInPeek
          onChanged={onChanged}
          onOpenBatch={onOpenBatch}
          onClose={onClose}
        />
      </PeekBody>
    </PeekPanel>
  )
}

export function BatchDetail({
  id,
  cache,
  externalRevision = 0,
  embeddedInPeek = false,
  onChanged,
  onOpenBatch,
  onClose,
}: {
  id: string
  cache: Map<string, EventStream>
  externalRevision?: number
  embeddedInPeek?: boolean
  onChanged: () => void
  onOpenBatch?: (batchId: string) => void
  onClose: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [retryingAttention, setRetryingAttention] = useState(false)
  const [selectedJob, setSelectedJob] = useState<AgentJobView | null>(null)
  const detail = useAgentQuery(
    JSON.stringify([id, attempt, externalRevision]),
    () => fetchFullAgentBatch(id),
    2500,
  )
  const data = detail.data
  const selected = data?.jobs.find((job) => job.id === selectedJob?.id) ?? selectedJob
  const canRetryAttention = Boolean(
    data &&
      (data.batch.preset === 'warmup' || data.batch.preset === 'inspect_accounts') &&
      data.jobs.some((job) =>
        ['login_required', 'failed', 'review_required', 'paused'].includes(job.state),
      ),
  )
  function changed() {
    setAttempt((value) => value + 1)
    onChanged()
  }
  async function handleRetryAttention() {
    if (!data || retryingAttention) return
    setRetryingAttention(true)
    try {
      const next = await retryAgentAttentionBatch(data.batch.id)
      toast.success(`已创建异常窗口复检批次（${next.total} 个窗口）。`)
      changed()
      onOpenBatch?.(next.id)
    } catch (cause) {
      toast.error(agentError(cause))
    } finally {
      setRetryingAttention(false)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="批次详情">
      {!embeddedInPeek && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-help">
          <strong>批次详情</strong>
          <code className="mono">{id}</code>
          <Button size="sm" variant="outline" disabled={detail.loading} onClick={changed}>
            刷新详情
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            关闭详情
          </Button>
        </div>
      )}
      {detail.loading ? <Skeleton className="h-[96px] w-full" /> : null}
      {detail.error ? (
        <Alert variant="destructive">
          <AlertDescription>{detail.error}</AlertDescription>
        </Alert>
      ) : null}
      {data ? (
        <>
          <PeekSection id="batch-overview" title="批次概览">
            <PropertySheet>
              <div className="flex flex-col gap-[2px]">
                <PluginPropertyRow
                  id="batch-id"
                  label="批次 ID"
                  value={data.batch.id}
                  mono
                  selectable
                />
                <PluginPropertyRow
                  id="preset"
                  label="任务预设"
                  value={PRESET_LABELS[data.batch.preset]}
                />
                <PluginPropertyRow
                  id="progress"
                  label="执行进度"
                  value={`完成 ${data.batch.completed} / ${data.batch.total}，待处理 ${data.batch.attention}，并发 ${data.batch.concurrency}`}
                />
                {data.batch.instruction ? (
                  <PluginPropertyRow
                    id="instruction"
                    label="批次指令"
                    value={data.batch.instruction}
                    wrap
                    selectable
                  />
                ) : null}
              </div>
            </PropertySheet>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <RunControls
                batch={data.batch}
                jobs={data.jobs}
                stale={!!detail.error}
                onChanged={changed}
              />
              {data.batch.attention > 0 || data.jobs.some(needsAttention) ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void openAgentTakeover(
                      buildAgentTakeoverPrompt(data.batch, data.jobs),
                    )
                  }}
                >
                  Agent 接管处理
                </Button>
              ) : null}
            </div>
          </PeekSection>

          {data.report ? (
            <BatchReportSection
              report={data.report}
              batchId={data.batch.id}
              canRetryAttention={canRetryAttention}
              retryingAttention={retryingAttention}
              onRetryAttention={() => {
                void handleRetryAttention()
              }}
            />
          ) : null}

          <PeekSection
            id="batch-jobs"
            title={`执行 Profile 作业 (${data.jobs.length})`}
          >
            <div className="flex flex-col gap-2" aria-label="批次Profile作业">
              {data.jobs.map((job) => {
                const isJobOpen = selected?.id === job.id
                const hasProducts =
                  data.batch.preset === 'post_listing' || job.productCount > 0
                return (
                  <div
                    key={job.id}
                    className="flex min-w-0 flex-col gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3 text-help"
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() =>
                            navigateDetail({ kind: 'window', id: job.windowId })
                          }
                        >
                          {job.windowName}
                        </Button>
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() =>
                            navigateDetail({ kind: 'account', id: job.accountId })
                          }
                        >
                          {job.account}
                        </Button>
                      </div>
                      <Badge variant={needsAttention(job) ? 'destructive' : 'outline'}>
                        {JOB_LABELS[job.state]}
                      </Badge>
                    </div>
                    {job.takeover !== 'none' ? (
                      <p className="m-0 text-help text-text-sub-600" role="status">
                        {job.takeover === 'ready'
                          ? '已隔离，可人工操作'
                          : job.takeover === 'stopping'
                            ? '正在隔离，请勿人工操作'
                            : '隔离未确认，请先核对Profile'}
                      </p>
                    ) : null}
                    <div className="flex min-w-0 items-center gap-2">
                      {job.progress?.currentProductId ? (
                        <CurrentCover
                          jobId={job.id}
                          productId={job.progress.currentProductId}
                        />
                      ) : null}
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
                        <strong>{stageLabel(job.phase)}</strong>
                        {hasProducts || job.progress ? (
                          <span className="text-help text-text-sub-600">
                            {job.progress
                              ? `已发布 ${job.progress.published} — 已跳过 ${job.progress.skipped} / ${job.productCount} 件`
                              : `共 ${job.productCount} 件商品`}
                          </span>
                        ) : null}
                        {job.retry ? (
                          <span className="text-help text-text-sub-600">
                            读取重试 {job.retry.attempt} / {job.retry.maxAttempts} —{' '}
                            <RetryCountdown at={job.retry.nextAttemptAt} />
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {job.receipt && receiptLine(job.receipt) ? (
                      <p className="m-0 text-help tabular-nums text-text-sub-600">
                        回执：{receiptLine(job.receipt)}
                      </p>
                    ) : null}
                    {job.message ? (
                      <p
                        className={
                          needsAttention(job)
                            ? 'm-0 whitespace-pre-wrap text-error-text wrap-anywhere'
                            : 'm-0 whitespace-pre-wrap text-text-strong-950 wrap-anywhere'
                        }
                      >
                        {job.message}
                      </p>
                    ) : null}
                    <p className="m-0 text-help text-text-sub-600">
                      {recoveryHint(job.state)}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {hasProducts ? (
                        <Button
                          size="icon"
                          aria-label="商品与审查"
                          variant={isJobOpen ? 'secondary' : 'outline'}
                          disabled={!!detail.error}
                          onClick={() =>
                            setSelectedJob((current) =>
                              current?.id === job.id ? null : job,
                            )
                          }
                        >
                          <PeekIcon className="size-3.5" />
                        </Button>
                      ) : null}
                      <RunControls
                        job={job}
                        stale={!!detail.error}
                        onChanged={changed}
                      />
                      {needsAttention(job) ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            void openAgentTakeover(
                              buildAgentTakeoverPrompt(data.batch, data.jobs, job),
                            )
                          }}
                        >
                          Agent 接管
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </PeekSection>

          {selected ? (
            <PeekSection id="selected-job-items" title="当前作业商品明细">
              <JobItems
                key={selected.id}
                jobId={selected.id}
                windowName={selected.windowName}
                jobState={selected.state}
                revision={attempt}
                onChanged={changed}
              />
            </PeekSection>
          ) : null}
        </>
      ) : null}
      <PeekSection id="batch-usage" title="用量与请求明细">
        <UsagePanel id={id} revision={attempt} />
      </PeekSection>
      <PeekSection id="batch-events" title="实时事件流">
        <AgentEvents id={id} cache={cache} revision={attempt} />
      </PeekSection>
    </div>
  )
}

function CurrentCover({ jobId, productId }: { jobId: string; productId: string }) {
  const item = useAgentQuery(JSON.stringify([jobId, productId]), async () => {
    const first = await listAgentItems(jobId, 1, 50)
    const found = first.items.find((entry) => entry.productId === productId)
    if (found || first.total <= 50) return found ?? null
    return (
      (await listAgentItems(jobId, 2, 50)).items.find(
        (entry) => entry.productId === productId,
      ) ?? null
    )
  })
  return (
    <ArtifactCover
      jobId={jobId}
      artifactId={item.data?.artifactId}
      title={item.data?.title || '当前商品首图'}
    />
  )
}
