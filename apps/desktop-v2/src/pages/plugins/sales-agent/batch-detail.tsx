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
import { listAgentItems } from './api'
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

export function receiptLine(receipt: AgentJobReceipt): string {
  const parts: string[] = []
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
  if (receipt.warmup && receipt.executionMode === 'warmup_and_api') {
    parts.push(`浏览 ${receipt.warmup.visitedItems} 件`)
  }
  if (
    receipt.syncedToVintedAccounts &&
    (receipt.syncedToVintedAccounts.identity ||
      receipt.syncedToVintedAccounts.wallet ||
      receipt.syncedToVintedAccounts.bankAccounts)
  ) {
    parts.push('已同步账号池')
  }
  return parts.join('；')
}

export function BatchReportSection({ report }: { report: AgentBatchReport }) {
  const currencySummary = report.currencyTotals.length
    ? report.currencyTotals
        .map(
          (item) =>
            `${item.currency}：可用 ${item.availableTotal}（${item.availableAccounts} 账号）/ 待结算 ${item.pendingTotal}（${item.pendingAccounts} 账号）`,
        )
        .join('；')
    : '暂无已读取余额'
  const balanceRows = report.balances.filter(
    (row) =>
      row.walletStatus !== 'skipped' ||
      row.bankAccountCount !== null ||
      row.unreadMessages !== null,
  )
  return (
    <PeekSection id="batch-report" title="批次执行汇报">
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          <PluginPropertyRow
            id="report-windows"
            label="窗口统计"
            value={`共 ${report.totalWindows} 个窗口：完成 ${report.completedWindows}，封禁 ${report.blockedWindows}，掉登 ${report.loginRequiredWindows}，待处理 ${report.attentionWindows}`}
          />
          <PluginPropertyRow
            id="report-balances"
            label="余额汇总"
            value={currencySummary}
            wrap
          />
          <PluginPropertyRow
            id="report-sync"
            label="账号池与消息"
            value={`已同步 Vinted 账号池 ${report.syncedCount} / ${report.totalWindows} 个窗口；未读消息合计 ${report.unreadMessagesTotal} 条`}
          />
        </div>
      </PropertySheet>
      {report.blockedAccounts.length > 0 ? (
        <div className="flex flex-col gap-1.5" aria-label="封禁账号汇总">
          <strong className="text-help text-error-text">
            封禁账号（{report.blockedAccounts.length}）
          </strong>
          {report.blockedAccounts.map((row) => (
            <div
              key={row.jobId}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-3 py-2 text-help"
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
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-3 py-2 text-help"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-text-strong-950">
                  {row.windowName}
                </span>
                <span className="truncate text-text-sub-600">{row.account}</span>
                {row.accountStatus === 'blocked' ? (
                  <Badge variant="destructive">已封禁</Badge>
                ) : null}
              </div>
              <span className="tabular-nums text-text-sub-600">
                {row.walletStatus === 'observed'
                  ? `可用 ${formatMoney(row.available)} / 待结算 ${formatMoney(row.pending)}`
                  : row.walletStatus === 'not_activated'
                    ? '钱包未开通'
                    : '余额未知'}
                {row.bankAccountCount !== null ? `；收款卡 ${row.bankAccountCount}` : ''}
                {row.unreadMessages !== null ? `；未读 ${row.unreadMessages}` : ''}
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
  onClose,
}: {
  id: string | null
  summary: AgentBatchView | null
  cache: Map<string, EventStream>
  onChanged: () => void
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
  onClose,
}: {
  id: string
  cache: Map<string, EventStream>
  externalRevision?: number
  embeddedInPeek?: boolean
  onChanged: () => void
  onClose: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [selectedJob, setSelectedJob] = useState<AgentJobView | null>(null)
  const detail = useAgentQuery(
    JSON.stringify([id, attempt, externalRevision]),
    () => fetchFullAgentBatch(id),
    2500,
  )
  const data = detail.data
  const selected = data?.jobs.find((job) => job.id === selectedJob?.id) ?? selectedJob
  function changed() {
    setAttempt((value) => value + 1)
    onChanged()
  }
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="批次详情">
      {!embeddedInPeek && (
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto text-help [&>*]:shrink-0">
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
            <p className="m-0 text-help text-text-sub-600">
              核对结果：只检查已有提交。同步记录：补写已确认结果。继续执行：仅恢复可安全执行的暂停Profile。接管须等待隔离确认。
            </p>
            <RunControls
              batch={data.batch}
              jobs={data.jobs}
              stale={!!detail.error}
              onChanged={changed}
            />
          </PeekSection>

          {data.report ? <BatchReportSection report={data.report} /> : null}

          <PeekSection
            id="batch-jobs"
            title={`执行 Profile 作业 (${data.jobs.length})`}
          >
            <div className="flex flex-col gap-2" aria-label="批次Profile作业">
              {data.jobs.map((job) => {
                const isJobOpen = selected?.id === job.id
                return (
                  <div
                    key={job.id}
                    className="flex min-w-0 flex-col gap-2 rounded-control bg-bg-weak-50 p-3 text-help"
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
                        <span className="text-help text-text-sub-600">
                          {job.progress
                            ? `已发布 ${job.progress.published} — 已跳过 ${job.progress.skipped} / ${job.productCount} 件`
                            : `共 ${job.productCount} 件商品`}
                        </span>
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
                      <p className="m-0 whitespace-pre-wrap text-text-strong-950 wrap-anywhere">
                        {job.message}
                      </p>
                    ) : null}
                    <p className="m-0 text-help text-text-sub-600">
                      {recoveryHint(job.state)}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                      <RunControls
                        job={job}
                        stale={!!detail.error}
                        onChanged={changed}
                      />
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
