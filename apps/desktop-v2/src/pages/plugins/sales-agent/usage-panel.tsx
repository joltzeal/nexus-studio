import { useState } from 'react'
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
} from './controls'

import { Tooltip } from '@proxyshard/shardx-ui-kit'

import { getAgentUsage } from './api'
import { fetchAllAgentModelRequests } from './fetch-all'
import { moneyLabel } from './presentation'
import { useAgentQuery } from './use-query'

const NOTIFICATIONS = {
  disabled: '通知未开启',
  pending: '通知待发送',
  sent: '通知已发送',
  failed: '通知发送失败',
  none: '暂无通知',
}

export function UsagePanel({ id, revision }: { id: string; revision: number }) {
  const [attempt, setAttempt] = useState(0)
  const result = useAgentQuery(
    JSON.stringify([id, revision, attempt]),
    () => getAgentUsage(id),
    5000,
  )
  return (
    <section
      className="flex min-w-0 flex-col gap-3"
      aria-label="模型用量与预算"
    >
      <div className="flex min-w-0 items-center justify-between gap-2 text-help">
        <strong>模型用量与预算</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={result.loading}
          onClick={() => setAttempt((value) => value + 1)}
        >
          刷新用量
        </Button>
      </div>
      {result.error ? (
        <Alert variant="destructive">
          <AlertDescription>{result.error}</AlertDescription>
        </Alert>
      ) : null}
      {result.data ? (
        <>
          <dl className="m-0 grid grid-cols-2 gap-2.5 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3 text-help [&_dt]:mb-0.5 [&_dt]:text-text-sub-600 [&_dd]:m-0 [&_dd]:font-medium [&_dd]:wrap-anywhere [&_dd]:tabular-nums">
            <div>
              <dt>模型请求</dt>
              <dd>
                {result.data.requests} / {result.data.maxRequests}
              </dd>
            </div>
            <div>
              <dt>请求结果</dt>
              <dd>
                成功 {result.data.succeeded} / 失败 {result.data.failed}
              </dd>
            </div>
            <div>
              <dt>累计耗时</dt>
              <dd>{(result.data.elapsedMs / 1000).toFixed(1)} 秒</dd>
            </div>
            <div>
              <dt>已知 Token</dt>
              <dd>
                输入 {result.data.inputTokens} / 输出 {result.data.outputTokens}
              </dd>
            </div>
            <div>
              <dt>估算费用</dt>
              <dd>{moneyLabel(result.data.estimatedCostUsd)}</dd>
            </div>
            <div>
              <dt>费用预算</dt>
              <dd>
                {result.data.maxCostUsd === null
                  ? '未设置'
                  : moneyLabel(result.data.maxCostUsd)}
              </dd>
            </div>
          </dl>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-help">
            <Badge
              variant={result.data.notification === 'failed' ? 'destructive' : 'outline'}
            >
              {NOTIFICATIONS[result.data.notification]}
            </Badge>
            <span className="text-text-sub-600">
              用量未知的请求 {result.data.unknownUsage}{' '}
              次；估算费用按已配置价格计算，已消费费用无法撤回。
            </span>
          </div>
        </>
      ) : result.loading ? (
        <p className="text-help text-text-sub-600">正在读取用量…</p>
      ) : null}
      <ModelRequestHistory id={id} revision={revision + attempt} />
    </section>
  )
}

const REQUEST_STATES = {
  active: '进行中',
  unknown: '回执未知',
  succeeded: '已成功',
  failed: '失败',
  cancelled: '已取消',
} as const

export function ModelRequestHistory({ id, revision }: { id: string; revision: number }) {
  const [attempt, setAttempt] = useState(0)
  const result = useAgentQuery(
    JSON.stringify([id, revision, attempt]),
    () => fetchAllAgentModelRequests(id),
    5000,
  )
  return (
    <section
      className="flex min-w-0 flex-col gap-2 border-t border-stroke-soft-200 pt-3"
      aria-label="模型请求明细"
    >
      <div className="flex min-w-0 items-center justify-between gap-2 text-help">
        <div className="flex items-center gap-2">
          <strong>模型请求明细</strong>
          {result.data ? (
            <span className="text-text-sub-600 tabular-nums">
              共 {result.data.total} 条
            </span>
          ) : null}
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={result.loading}
          onClick={() => setAttempt((value) => value + 1)}
        >
          刷新请求明细
        </Button>
      </div>
      {result.error ? (
        <Alert variant="destructive">
          <AlertDescription>{result.error}</AlertDescription>
        </Alert>
      ) : null}
      {result.loading ? <Skeleton className="h-[64px] w-full" /> : null}
      {result.data ? (
        <>
          {result.data.items.length > 0 ? (
            <div
              className="flex max-h-[260px] flex-col gap-2 overflow-y-auto overscroll-contain pr-0.5"
              aria-label="模型请求摘要"
            >
              {result.data.items.map((request) => (
                <div
                  key={request.requestId}
                  className="flex flex-col gap-1 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2.5 text-help"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>
                      {request.kind === 'decision' ? '结构化判断' : '识图与英文文案'}
                    </strong>
                    <Badge
                      variant={
                        request.state === 'unknown' || request.state === 'failed'
                          ? 'destructive'
                          : 'outline'
                      }
                    >
                      {REQUEST_STATES[request.state]}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-sub-600 tabular-nums">
                    <Tooltip content={request.requestId}>
                      <span tabIndex={0}>请求 {request.requestId.slice(0, 8)}</span>
                    </Tooltip>
                    <Tooltip content={request.jobId}>
                      <span tabIndex={0}>作业 {request.jobId.slice(0, 8)}</span>
                    </Tooltip>
                    <span>{request.status === null ? '—' : `HTTP ${request.status}`}</span>
                    <span>{(request.elapsedMs / 1000).toFixed(1)} 秒</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-text-sub-600 tabular-nums">
                    <span>
                      输入 {request.inputTokens ?? '未知'} / 输出{' '}
                      {request.outputTokens ?? '未知'}
                    </span>
                    <span className="font-medium text-text-strong-950">
                      {moneyLabel(request.estimatedCostUsd)}
                    </span>
                  </div>
                  <time dateTime={request.startedAt} className="text-micro text-text-soft-400">
                    {new Date(request.startedAt).toLocaleString()}
                  </time>
                </div>
              ))}
            </div>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>暂无模型请求记录</EmptyTitle>
                <EmptyDescription>
                  此批次取得模型调用许可后，会在这里记录请求摘要。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </>
      ) : null}
    </section>
  )
}
