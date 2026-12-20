import type { DependencyList, EffectCallback, ReactNode } from 'react'
import {
  AgentBatchReportSchema,
  AgentItemViewSchema,
  AgentJobReceiptSchema,
  type AgentModelRequestPage,
} from '@nexus/plugin-sdk/agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlertDialogAction, Button } from './controls'

import { Input } from '@proxyshard/shardx-ui-kit'
import {
  components,
  deferred,
  flushPromises,
  KernelHookHarness,
  text,
} from './test-support'
import {
  cleanAgentRetention,
  controlAgentItem,
  getAgentWorkspace,
  listAgentModelRequests,
  previewAgentRetention,
  saveAgentWorkspace,
} from './api'
import { emptyAgentDraft } from './assignment'
import { PluginPropertyRow } from '../PluginControls'
import {
  BatchReportSection,
  buildAgentTakeoverPrompt,
  buildBatchReportCsv,
  receiptLine,
} from './batch-detail'
import { formatMinuteOfDay, parseTimeInput } from './schedules-panel'
import { ItemReview } from './job-items'
import { RetentionDialog } from './retention-dialog'
import { ids, now, product } from './test-data'
import { WorkspaceLibrary } from './workspace-library'
import { ModelRequestHistory } from './usage-panel'

const state = vi.hoisted(() => ({ hooks: null as KernelHookHarness | null }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) =>
      state.hooks ? state.hooks.state(initial) : react.useState(initial),
    useEffect: (effect: EffectCallback, deps?: DependencyList) =>
      state.hooks ? state.hooks.effect(effect, deps) : react.useEffect(effect, deps),
  }
})
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  controlAgentItem: vi.fn(),
  previewAgentRetention: vi.fn(),
  cleanAgentRetention: vi.fn(),
  saveAgentWorkspace: vi.fn(),
  getAgentWorkspace: vi.fn(),
  listAgentModelRequests: vi.fn(),
}))

let hooks: KernelHookHarness
let view: () => ReactNode
const render = () => hooks.render(view)
const button = (label: string) =>
  components(render(), Button).find((node) => text(node.props.children) === label)!
const click = (label: string) =>
  button(label).props.onClick?.({} as React.MouseEvent<HTMLButtonElement>)

beforeEach(() => {
  vi.clearAllMocks()
  hooks = new KernelHookHarness(state)
})
afterEach(() => hooks.dispose())

const item = AgentItemViewSchema.parse({
  jobId: ids.job,
  productId: ids.product,
  windowId: ids.window,
  windowName: 'Fixture',
  accountId: ids.account,
  state: 'review_required',
  originalTitle: 'Original cotton shirt',
  originalDescription: 'A used cotton shirt with a cuff mark.',
  title: 'Cotton shirt',
  description: 'Used cotton shirt with a small mark near the cuff.',
  submitted: false,
})

describe('item review receipt recovery', () => {
  const onSaved = vi.fn()
  const onReload = vi.fn()
  beforeEach(() => {
    view = () =>
      ItemReview({
        item,
        jobState: 'review_required',
        onSaved,
        onReload,
        onClose: vi.fn(),
      })
    render()
    hooks.flushEffects()
  })

  it('freezes all edits after a lost receipt and reads before another decision', async () => {
    vi.mocked(controlAgentItem).mockRejectedValue(new Error('Reply lost'))
    click('确认资料并继续')
    await flushPromises()
    expect(text(render())).toContain('不要重复操作')
    expect(button('确认资料并继续').props.disabled).toBe(true)
    expect(button('跳过此商品').props.disabled).toBe(true)
    click('确认资料并继续')
    expect(controlAgentItem).toHaveBeenCalledExactlyOnceWith({
      jobId: ids.job,
      productId: ids.product,
      action: 'approve',
    })
    expect(onSaved).not.toHaveBeenCalled()
    onReload.mockResolvedValue({ ...item, controlRevision: 1 })
    click('重新读取商品')
    await flushPromises()
    expect(onReload).toHaveBeenCalledOnce()
    expect(controlAgentItem).toHaveBeenCalledOnce()
  })

  it('does not claim save for a receipt older than the displayed item revision', async () => {
    view = () =>
      ItemReview({
        item: { ...item, controlRevision: 3 },
        jobState: 'review_required',
        onSaved,
        onReload,
        onClose: vi.fn(),
      })
    vi.mocked(controlAgentItem).mockResolvedValue({
      revision: 2,
      items: [{ productId: ids.product, action: 'approve', revision: 2 }],
    })
    click('确认资料并继续')
    await flushPromises()
    expect(onSaved).not.toHaveBeenCalled()
    expect(text(render())).toContain('修订未确认')
    expect(button('确认资料并继续').props.disabled).toBe(true)
  })

  it('keeps cancelled job items read-only and ignores late success after closing', async () => {
    view = () =>
      ItemReview({
        item,
        jobState: 'cancelled',
        onSaved,
        onReload,
        onClose: vi.fn(),
      })
    expect(button('确认资料并继续').props.disabled).toBe(true)
    click('确认资料并继续')
    expect(controlAgentItem).not.toHaveBeenCalled()
    view = () =>
      ItemReview({
        item,
        jobState: 'review_required',
        onSaved,
        onReload,
        onClose: vi.fn(),
      })
    const late = deferred<Awaited<ReturnType<typeof controlAgentItem>>>()
    vi.mocked(controlAgentItem).mockReturnValue(late.promise)
    click('确认资料并继续')
    hooks.dispose()
    late.resolve({
      revision: 1,
      items: [{ productId: ids.product, action: 'approve', revision: 1 }],
    })
    await flushPromises()
    expect(onSaved).not.toHaveBeenCalled()
  })
})

describe('retention preview and confirmation', () => {
  const onCleaned = vi.fn()
  const preview = {
    token: 'fixture-one-use-token',
    before: now,
    batches: 2,
    protected: 3,
    artifactBytes: 1024,
  }
  const confirm = () =>
    components(render(), AlertDialogAction)[0]!.props.onClick?.({
      preventDefault() {},
    } as React.MouseEvent<HTMLButtonElement>)
  beforeEach(() => {
    view = () => RetentionDialog({ onClose: vi.fn(), onCleaned })
    render()
    hooks.flushEffects()
    vi.mocked(previewAgentRetention).mockResolvedValue(preview)
  })

  it('requires a fresh preview and discards its token when retention days change', async () => {
    confirm()
    expect(cleanAgentRetention).not.toHaveBeenCalled()
    click('预览可清理任务')
    await flushPromises()
    expect(text(render())).toContain('受保护批次')
    components(render(), Input)[0]!.props.onChange?.({
      target: { valueAsNumber: 45 },
    } as React.ChangeEvent<HTMLInputElement>)
    confirm()
    expect(cleanAgentRetention).not.toHaveBeenCalled()
    expect(button('清理预览中的任务')).toBeUndefined()
  })

  it('invalidates an uncertain clean token and never repeats the destructive request', async () => {
    vi.mocked(cleanAgentRetention).mockRejectedValue(new Error('Reply lost'))
    click('预览可清理任务')
    await flushPromises()
    click('清理预览中的任务')
    confirm()
    await flushPromises()
    expect(cleanAgentRetention).toHaveBeenCalledExactlyOnceWith(preview.token)
    expect(onCleaned).not.toHaveBeenCalled()
    expect(text(render())).toContain('请重新预览后核对')
    confirm()
    expect(cleanAgentRetention).toHaveBeenCalledOnce()
    expect(button('清理预览中的任务')).toBeUndefined()
  })

  it('ignores a preview arriving after the dialog session closes', async () => {
    const late = deferred<typeof preview>()
    vi.mocked(previewAgentRetention).mockReturnValue(late.promise)
    click('预览可清理任务')
    hooks.dispose()
    late.resolve(preview)
    await flushPromises()
    expect(cleanAgentRetention).not.toHaveBeenCalled()
    expect(onCleaned).not.toHaveBeenCalled()
  })
})

describe('workspace revision conflict recovery', () => {
  it('preserves edits saved before assignment while recovering one lost draft receipt', async () => {
    const draft = {
      ...emptyAgentDraft(),
      products: [product],
      overrides: { [ids.product]: { productId: ids.product, title: 'Edited mug' } },
    }
    const onLoaded = vi.fn()
    view = () =>
      WorkspaceLibrary({
        draft,
        locked: false,
        onLoaded,
        onLockChange: vi.fn(),
      })
    render()
    hooks.flushEffects()
    components(render(), Input)[0]!.props.onChange?.({
      target: { value: 'Before assignment' },
    } as React.ChangeEvent<HTMLInputElement>)
    vi.mocked(saveAgentWorkspace).mockRejectedValue(new Error('Reply lost'))
    click('另存为新草稿')
    await flushPromises()
    expect(text(render())).toContain('保存未确认')
    expect(button('另存为新草稿').props.disabled).toBe(true)
    expect(saveAgentWorkspace).toHaveBeenCalledOnce()
    const input = vi.mocked(saveAgentWorkspace).mock.calls[0]![0]
    expect(input.data.assignments).toEqual([])
    expect(input.data.unassignedOverrides).toEqual([
      { productId: ids.product, title: 'Edited mug' },
    ])
    vi.mocked(getAgentWorkspace).mockResolvedValue({
      id: input.id,
      kind: input.kind,
      name: input.name,
      data: input.data,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    click('读取原保存结果')
    await flushPromises()
    expect(text(render())).toContain('草稿已保存')
    expect(button('另存为新草稿').props.disabled).toBe(false)
    expect(saveAgentWorkspace).toHaveBeenCalledOnce()
    expect(onLoaded).not.toHaveBeenCalled()
    expect(draft.overrides[ids.product]?.title).toBe('Edited mug')
  })

  it('preserves the form and requires loading or saving separately after a conflicting read', async () => {
    const draft = emptyAgentDraft()
    const onLoaded = vi.fn()
    view = () =>
      WorkspaceLibrary({
        draft,
        locked: false,
        onLoaded,
        onLockChange: vi.fn(),
      })
    render()
    hooks.flushEffects()
    components(render(), Input)[0]!.props.onChange?.({
      target: { value: 'My draft' },
    } as React.ChangeEvent<HTMLInputElement>)
    vi.mocked(saveAgentWorkspace).mockRejectedValue(new Error('Revision conflict'))
    click('另存为新草稿')
    await flushPromises()
    const input = vi.mocked(saveAgentWorkspace).mock.calls[0]![0]
    vi.mocked(getAgentWorkspace).mockResolvedValue({
      id: input.id,
      kind: input.kind,
      name: 'Updated elsewhere',
      data: { ...input.data, instruction: 'Another edit' },
      revision: 2,
      createdAt: now,
      updatedAt: now,
    })
    click('读取原保存结果')
    await flushPromises()
    expect(text(render())).toContain('修订已被其他操作更新')
    expect(components(render(), Input)[0]!.props.value).toBe('My draft')
    expect(button('更新已载入记录')).toBeUndefined()
    expect(button('另存为新草稿').props.disabled).toBe(false)
    expect(onLoaded).not.toHaveBeenCalled()
    expect(saveAgentWorkspace).toHaveBeenCalledOnce()
  })
})

describe('unpaginated model request history', () => {
  let currentRevision = 0
  const page: AgentModelRequestPage = {
    batchId: ids.batch,
    items: [
      {
        requestId: ids.operation,
        jobId: ids.job,
        kind: 'generation',
        state: 'unknown',
        startedAt: now,
        elapsedMs: 5000,
        inputTokens: null,
        outputTokens: 0,
        estimatedCostUsd: null,
        status: null,
      },
      {
        requestId: ids.image,
        jobId: ids.job,
        kind: 'decision',
        state: 'succeeded',
        startedAt: now,
        elapsedMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        status: 200,
      },
    ],
    total: 2,
    page: 1,
    pageSize: 20,
  }
  beforeEach(() => {
    currentRevision = 0
    view = () => ModelRequestHistory({ id: ids.batch, revision: currentRevision })
  })

  it('distinguishes unknown receipts, nullable usage and a real zero cost without pagination controls', async () => {
    vi.mocked(listAgentModelRequests).mockResolvedValue(page)
    render()
    hooks.flushEffects()
    await flushPromises()
    expect(text(render())).toContain('回执未知')
    expect(text(render())).toContain('输入 未知 / 输出 0')
    expect(text(render())).toContain('费用未知')
    expect(text(render())).toContain('USD 0.0000')
    expect(text(render())).toContain('共 2 条')
    expect(text(render())).not.toContain('结束时间')
    expect(text(render())).not.toContain('上一页')
    expect(listAgentModelRequests).toHaveBeenCalledExactlyOnceWith(ids.batch, 1, 20)
  })

  it('does not replace a newer refresh with a late previous response', async () => {
    const staleReply = deferred<AgentModelRequestPage>()
    vi.mocked(listAgentModelRequests)
      .mockReturnValueOnce(staleReply.promise)
      .mockResolvedValueOnce({
        ...page,
        total: 1,
        items: [{ ...page.items[0]!, state: 'cancelled' }],
      })
    render()
    hooks.flushEffects()
    currentRevision = 1
    render()
    hooks.flushEffects()
    await flushPromises()
    expect(text(render())).toContain('已取消')
    staleReply.resolve(page)
    await flushPromises()
    expect(text(render())).toContain('已取消')
    expect(text(render())).not.toContain('回执未知')
    expect(listAgentModelRequests).toHaveBeenCalledTimes(2)
  })
})

describe('batch execution report and job receipts', () => {
  it('renders window counts, blocked accounts, per-currency balances and sync status', () => {
    const report = AgentBatchReportSchema.parse({
      totalWindows: 2,
      completedWindows: 1,
      blockedWindows: 1,
      loginRequiredWindows: 0,
      attentionWindows: 0,
      runningWindows: 0,
      queuedWindows: 0,
      syncedCount: 2,
      unreadMessagesTotal: 5,
      currencyTotals: [
        {
          currency: 'USD',
          availableTotal: '42.50',
          pendingTotal: '15.00',
          availableAccounts: 2,
          pendingAccounts: 1,
        },
        {
          currency: 'GBP',
          availableTotal: '10.00',
          pendingTotal: '0.00',
          availableAccounts: 1,
          pendingAccounts: 1,
        },
      ],
      blockedAccounts: [
        {
          jobId: ids.job,
          windowId: ids.window,
          windowName: 'US-01',
          accountId: ids.account,
          account: 'blocked_user',
          accountStatus: 'blocked',
          walletStatus: 'observed',
          available: { amount: '12.50', currency: 'USD' },
          pending: { amount: '15.00', currency: 'USD' },
          bankAccountCount: 1,
          unreadMessages: 3,
          synced: true,
        },
      ],
      balances: [
        {
          jobId: ids.job,
          windowId: ids.window,
          windowName: 'US-01',
          accountId: ids.account,
          account: 'blocked_user',
          accountStatus: 'blocked',
          walletStatus: 'observed',
          available: { amount: '12.50', currency: 'USD' },
          pending: { amount: '15.00', currency: 'USD' },
          bankAccountCount: 1,
          unreadMessages: 3,
          synced: true,
        },
        {
          jobId: ids.operation,
          windowId: ids.otherWindow,
          windowName: 'US-02',
          accountId: ids.account,
          account: 'healthy_user',
          accountStatus: 'active',
          walletStatus: 'observed',
          available: { amount: '30.00', currency: 'USD' },
          pending: { amount: '0.00', currency: 'USD' },
          bankAccountCount: 0,
          unreadMessages: 2,
          synced: true,
        },
      ],
    })
    view = () => BatchReportSection({ report })
    const tree = render()
    const rows = components(tree, PluginPropertyRow).map((row) => ({
      id: row.props.id,
      value: row.props.value,
    }))
    expect(rows).toEqual([
      {
        id: 'report-windows',
        value: '共 2 个窗口：完成 1，封禁 1，掉登 0，待处理 0',
      },
      {
        id: 'report-balances',
        value:
          'USD：可用 42.50（2 账号）/ 待结算 15.00（1 账号）；GBP：可用 10.00（1 账号）/ 待结算 0.00（1 账号）',
      },
      {
        id: 'report-sync',
        value: '已同步 Vinted 账号池 2 / 2 个窗口；未读消息合计 5 条',
      },
    ])
    const output = text(tree)
    expect(output).toContain('封禁账号（1）')
    expect(output).toContain('blocked_user')
    expect(output).toContain('可用 12.50 USD / 待结算 15.00 USD')
    expect(output).toContain('收款卡 1')
    expect(output).toContain('未读 3')
    expect(output).toContain('已写回账号池')

    const summary = receiptLine(
      AgentJobReceiptSchema.parse({
        executionMode: 'warmup_and_api',
        accountStatus: 'active',
        wallet: {
          status: 'observed',
          available: { amount: '30.00', currency: 'USD' },
          pending: { amount: '0.00', currency: 'USD' },
        },
        bankAccounts: { status: 'observed', count: 1, hasDefault: true },
        messages: {
          status: 'observed',
          unreadMessages: 2,
          unreadNotifications: 0,
          conversationCount: 2,
        },
        warmup: {
          visitedItems: 4,
          searches: 1,
          favorites: 1,
          noImageMode: 'cdn_only',
          durationMs: 12000,
        },
        syncedToVintedAccounts: { identity: true, wallet: true, bankAccounts: true },
      }),
    )
    expect(summary).toContain('可用 30.00 USD / 待结算 0.00 USD')
    expect(summary).toContain('收款账户 1')
    expect(summary).toContain('未读消息 2')
    expect(summary).toContain('浏览 4 件')
    expect(summary).toContain('已同步账号池')
  })

  it('renders circuit breaker alert, newly blocked accounts, deltas, unread highlights and builds PII-free CSV', () => {
    const onRetry = vi.fn()
    const report = AgentBatchReportSchema.parse({
      totalWindows: 2,
      completedWindows: 1,
      blockedWindows: 1,
      loginRequiredWindows: 0,
      attentionWindows: 1,
      runningWindows: 0,
      queuedWindows: 0,
      challengeWindows: 1,
      proxyErrorWindows: 0,
      schemaDriftWindows: 0,
      pendingShipmentTotal: 3,
      circuitBreakerTripped: true,
      circuitBreakerReason: '累计高风险异常 2 次达到熔断阈值 2',
      newlyBlockedAccounts: [
        {
          jobId: ids.job,
          windowId: ids.window,
          windowName: 'US-01',
          accountId: ids.account,
          account: 'fresh_ban',
          accountStatus: 'blocked',
          failureKind: 'blocked',
          newlyBlocked: true,
          walletStatus: 'observed',
          available: { amount: '50.00', currency: 'USD' },
          pending: { amount: '10.00', currency: 'USD' },
          availableDelta: { amount: '15.00', currency: 'USD' },
          bankAccountCount: 1,
          unreadMessages: 4,
          pendingShipmentOrders: 3,
          synced: true,
        },
      ],
      blockedAccounts: [],
      unreadHighlights: [
        {
          jobId: ids.job,
          windowId: ids.window,
          windowName: 'US-01',
          accountId: ids.account,
          account: 'fresh_ban',
          accountStatus: 'blocked',
          walletStatus: 'observed',
          available: { amount: '50.00', currency: 'USD' },
          pending: { amount: '10.00', currency: 'USD' },
          bankAccountCount: 1,
          unreadMessages: 4,
          pendingShipmentOrders: 3,
          synced: true,
        },
      ],
      balances: [
        {
          jobId: ids.job,
          windowId: ids.window,
          windowName: 'US-01',
          accountId: ids.account,
          account: 'fresh_ban',
          accountStatus: 'blocked',
          failureKind: 'challenge',
          newlyBlocked: true,
          walletStatus: 'observed',
          available: { amount: '50.00', currency: 'USD' },
          pending: { amount: '10.00', currency: 'USD' },
          availableDelta: { amount: '15.00', currency: 'USD' },
          bankAccountCount: 1,
          unreadMessages: 4,
          pendingShipmentOrders: 3,
          synced: true,
        },
      ],
      currencyTotals: [
        {
          currency: 'USD',
          availableTotal: '50.00',
          pendingTotal: '10.00',
          availableAccounts: 1,
          pendingAccounts: 1,
        },
      ],
      currencyDeltas: [
        { currency: 'USD', availableDelta: '15.00', pendingDelta: '0.00' },
      ],
      unreadMessagesTotal: 4,
      syncedCount: 1,
    })

    view = () =>
      BatchReportSection({
        report,
        batchId: ids.batch,
        canRetryAttention: true,
        onRetryAttention: onRetry,
      })
    const tree = render()
    const out = text(tree)
    expect(out).toContain('累计高风险异常 2 次达到熔断阈值 2')
    expect(out).toContain('今日新增封禁（1）')
    expect(out).toContain('有未读消息的窗口（1）')
    expect(out).toContain('导出 CSV 汇报')
    expect(out).toContain('复检异常窗口')
    click('复检异常窗口')
    expect(onRetry).toHaveBeenCalledOnce()

    const csv = buildBatchReportCsv(report)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('窗口名,账号,账号状态,今日新增封禁')
    expect(csv).toContain('US-01,fresh_ban,blocked,是,challenge,observed,50.00 USD,+15.00 USD,10.00 USD,1,4,3,是')

    expect(formatMinuteOfDay(540)).toBe('09:00')
    expect(formatMinuteOfDay(690)).toBe('11:30')
    expect(parseTimeInput('09:45', 0)).toBe(585)
    expect(parseTimeInput('25:99', 540)).toBe(540)
  })

  it('surfaces timeout and proxy failure rows in receipt lines and batch reports even without wallet reads', () => {
    const timeoutReceipt = AgentJobReceiptSchema.parse({
      platform: 'vinted',
      accountStatus: 'unknown',
      failureKind: 'timeout',
      executionMode: 'api_only',
      observedAt: now,
    })
    expect(receiptLine(timeoutReceipt)).toContain('异常 执行超时')

    const failedReport = AgentBatchReportSchema.parse({
      totalWindows: 1,
      completedWindows: 0,
      blockedWindows: 0,
      loginRequiredWindows: 0,
      attentionWindows: 1,
      runningWindows: 0,
      queuedWindows: 0,
      challengeWindows: 0,
      proxyErrorWindows: 0,
      schemaDriftWindows: 0,
      pendingShipmentTotal: 0,
      circuitBreakerTripped: false,
      circuitBreakerReason: null,
      newlyBlockedAccounts: [],
      blockedAccounts: [],
      unreadHighlights: [],
      balances: [
        {
          jobId: ids.job,
          windowId: ids.window,
          windowName: 'US-02',
          accountId: ids.account,
          account: 'slow_shop',
          accountStatus: 'unknown',
          failureKind: 'timeout',
          walletStatus: 'skipped',
          available: null,
          pending: null,
          bankAccountCount: null,
          unreadMessages: null,
          synced: false,
        },
      ],
      currencyTotals: [],
      currencyDeltas: [],
      unreadMessagesTotal: 0,
      syncedCount: 0,
    })
    view = () => BatchReportSection({ report: failedReport, batchId: ids.batch })
    const tree = render()
    const out = text(tree)
    const riskRow = components(tree, PluginPropertyRow).find(
      (row) => row.props.id === 'report-risks',
    )
    expect(riskRow?.props.value).toContain('执行超时 1')
    expect(out).toContain('US-02')
    expect(out).toContain('执行超时')
    expect(out).toContain('余额未读取')

    const prompt = buildAgentTakeoverPrompt(
      {
        id: ids.batch,
        preset: 'warmup',
        instruction: '',
        state: 'needs_attention',
        concurrency: 3,
        total: 1,
        completed: 0,
        attention: 1,
        createdAt: now,
        updatedAt: now,
      },
      [],
      {
        id: ids.job,
        windowId: ids.window,
        windowName: 'US-02',
        accountId: ids.account,
        account: 'slow_shop',
        state: 'failed',
        phase: 'warmup_execute',
        message: '代理或网络异常：ERR_PROXY_CONNECTION_FAILED',
        productCount: 0,
        takeover: 'none',
        receipt: timeoutReceipt,
        createdAt: now,
        updatedAt: now,
      },
    )
    expect(prompt).toContain(ids.batch)
    expect(prompt).toContain('ERR_PROXY_CONNECTION_FAILED')
    expect(prompt).toContain('US-02')
  })
})

vi.mock('./scope', async () => {
  const react = await import('react')
  const { RequestScope } = await import('./state')
  return {
    useAgentConnection: () => 'local',
    useAgentRequestScope: () => {
      const [scope] = react.useState(() => new RequestScope())
      react.useEffect(() => () => scope.invalidate(), [scope])
      return scope
    },
  }
})
