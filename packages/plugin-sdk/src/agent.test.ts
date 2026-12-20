import { describe, expect, it } from 'vitest'
import {
  AgentBatchCreateSchema,
  AgentBatchDetailSchema,
  AgentAccountSnapshotSchema,
  AgentJobReceiptSchema,
  AgentJobStateSchema,
  AgentNotificationSchema,
  AgentScheduleSaveSchema,
  AgentScopeSchema,
  AgentScriptExecuteInputSchema,
  AgentSettingsSchema,
  AgentStepResultSchema,
} from './agent.js'

const uuid = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`

describe('sales Agent boundaries', () => {
  it('preserves unknown account status in the immutable Agent snapshot', () => {
    const account = {
      accountId: uuid(1),
      bindingRevision: uuid(2),
      account: 'fixture@example.invalid',
      status: 'unknown',
      homepageUrl: '',
      platformUserId: '123',
    }
    expect(AgentAccountSnapshotSchema.parse(account).status).toBe('unknown')
  })

  const modelSettings = {
    decision: {
      baseUrl: 'https://decision.example.invalid',
      apiKey: 'fixture-decision-key',
      model: 'fixture-decision',
    },
    generation: {
      baseUrl: 'https://generation.example.invalid/v1',
      apiKey: 'fixture-generation-key',
      model: 'fixture-vision',
    },
  }

  it.each(['', 'not-a-url', 'https://', 'http://[broken'])(
    'returns validation issues for malformed model and notification URLs: %j',
    (baseUrl) => {
      for (const kind of ['decision', 'generation', 'notifications'] as const) {
        const input =
          kind === 'notifications'
            ? { ...modelSettings, notifications: { baseUrl } }
            : {
                ...modelSettings,
                [kind]: { ...modelSettings[kind], baseUrl },
              }
        expect(AgentSettingsSchema.safeParse(input).success).toBe(false)
      }
    },
  )

  it('normalizes pasted endpoint whitespace without weakening endpoint restrictions', () => {
    expect(
      AgentSettingsSchema.parse({
        ...modelSettings,
        generation: {
          ...modelSettings.generation,
          baseUrl: '  https://generation.example.invalid/v1  ',
        },
      }).generation?.baseUrl,
    ).toBe('https://generation.example.invalid/v1')
    for (const baseUrl of [
      'http://remote.example.invalid',
      'https://user:password@example.invalid',
      'https://example.invalid?key=fixture',
    ])
      expect(
        AgentSettingsSchema.safeParse({
          ...modelSettings,
          generation: { ...modelSettings.generation, baseUrl },
        }).success,
      ).toBe(false)
  })

  it('rejects assigning a product or window twice', () => {
    const draft = {
      operationId: uuid(1),
      preset: 'post_listing',
      assignments: [
        { windowId: uuid(2), productIds: [uuid(4)] },
        { windowId: uuid(3), productIds: [uuid(4)] },
      ],
    }
    expect(AgentBatchCreateSchema.safeParse(draft).success).toBe(false)
    expect(
      AgentBatchCreateSchema.safeParse({
        ...draft,
        assignments: [{ windowId: uuid(2) }, { windowId: uuid(2) }],
      }).success,
    ).toBe(false)
  })

  it('keeps category optional and requires products for listing tasks', () => {
    const draft = {
      operationId: uuid(1),
      preset: 'post_listing',
      assignments: [
        {
          windowId: uuid(2),
          productIds: [uuid(3)],
          overrides: [{ productId: uuid(3), title: 'Vintage blue ceramic mug' }],
        },
      ],
    }
    expect(AgentBatchCreateSchema.parse(draft).concurrency).toBe(3)
    expect(
      AgentBatchCreateSchema.safeParse({
        ...draft,
        assignments: [{ windowId: uuid(2) }],
      }).success,
    ).toBe(false)
  })

  it('rejects an override for a product assigned elsewhere', () => {
    expect(
      AgentBatchCreateSchema.safeParse({
        operationId: uuid(1),
        preset: 'post_listing',
        assignments: [
          {
            windowId: uuid(2),
            productIds: [uuid(3)],
            overrides: [{ productId: uuid(4), price: 12 }],
          },
        ],
      }).success,
    ).toBe(false)
  })

  it('bounds concurrency and requires explicit conversation targets', () => {
    expect(
      AgentBatchCreateSchema.safeParse({
        operationId: uuid(1),
        preset: 'message',
        concurrency: 100,
        assignments: [{ windowId: uuid(2), messages: [{ text: 'Hello' }] }],
      }).success,
    ).toBe(false)
  })

  it('validates runtime AI endpoints resolved from main project settings and requires a current lease', () => {
    expect(AgentSettingsSchema.safeParse({}).success).toBe(false)
    expect(
      AgentSettingsSchema.safeParse({
        ...modelSettings,
        decision: {
          driver: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          apiKey: '',
          model: 'claude-sonnet-4-5',
        },
      }).success,
    ).toBe(false)
    expect(
      AgentSettingsSchema.safeParse({
        ...modelSettings,
        decision: {
          driver: 'openai_compatible',
          baseUrl: 'http://127.0.0.1:11434/v1',
          apiKey: '',
          model: 'qwen2.5',
        },
      }).success,
    ).toBe(true)
    expect(
      AgentScopeSchema.safeParse({
        batchId: uuid(1),
        jobId: uuid(2),
        windowId: uuid(3),
        accountId: uuid(4),
        leaseId: uuid(5),
        fence: 0,
      }).success,
    ).toBe(false)
  })

  it('requires an explicit execution mode without inventing a browser lease', () => {
    const lease = {
      batchId: uuid(1),
      jobId: uuid(2),
      windowId: uuid(3),
      accountId: uuid(4),
      leaseId: uuid(5),
      fence: 1,
    }
    expect(AgentScopeSchema.safeParse(lease).success).toBe(false)
    for (const mode of ['content_preparation', 'browser']) {
      expect(AgentScopeSchema.parse({ ...lease, mode }).mode).toBe(mode)
    }
  })

  it('distinguishes preparation completion and a window requiring login', () => {
    expect(AgentStepResultSchema.parse({ state: 'prepared', phase: 'ready' }).state).toBe(
      'prepared',
    )
    expect(AgentJobStateSchema.parse('login_required')).toBe('login_required')
    expect(
      AgentStepResultSchema.parse({ state: 'login_required', phase: 'inspect' }).state,
    ).toBe('login_required')
  })

  it('supports warmup preset and PII-free job receipts + batch reports', () => {
    const batchCreate = AgentBatchCreateSchema.parse({
      operationId: uuid(1),
      preset: 'warmup',
      assignments: [{ windowId: uuid(2) }],
    })
    expect(batchCreate.preset).toBe('warmup')
    expect(
      AgentBatchCreateSchema.safeParse({
        operationId: uuid(1),
        preset: 'warmup',
        assignments: [{ windowId: uuid(2), productIds: [uuid(3)] }],
      }).success,
    ).toBe(false)

    const receipt = AgentJobReceiptSchema.parse({
      accountStatus: 'blocked',
      isAccountBanned: true,
      platformUserId: '3215485911',
      username: 'ps_victoire',
      executionMode: 'api_only_blocked',
      wallet: {
        status: 'observed',
        available: { amount: '12.50', currency: 'USD' },
        pending: { amount: '3.00', currency: 'USD' },
      },
      bankAccounts: { status: 'observed', count: 1, hasDefault: true },
      messages: {
        status: 'observed',
        unreadMessages: 2,
        unreadNotifications: 1,
        conversationCount: 1,
      },
      syncedToVintedAccounts: { identity: true, wallet: true, bankAccounts: true },
      observedAt: '2026-12-16T00:00:00Z',
    })
    expect(receipt.wallet?.available?.amount).toBe('12.50')
    expect(
      AgentJobReceiptSchema.safeParse({
        ...receipt,
        bankAccounts: { status: 'observed', count: 1, account_number: '****1234' },
      }).success,
    ).toBe(false)

    const detail = AgentBatchDetailSchema.parse({
      batch: {
        id: uuid(1),
        preset: 'warmup',
        instruction: '',
        state: 'needs_attention',
        concurrency: 3,
        total: 1,
        completed: 0,
        attention: 1,
        createdAt: '2026-12-16T00:00:00Z',
        updatedAt: '2026-12-16T00:01:00Z',
      },
      jobs: [
        {
          id: uuid(2),
          windowId: uuid(3),
          windowName: 'US-01',
          accountId: uuid(4),
          account: 'ps_victoire',
          state: 'blocked',
          phase: 'finished',
          message: '账号已封禁，已通过 API 读取余额',
          productCount: 0,
          receipt,
          createdAt: '2026-12-16T00:00:00Z',
          updatedAt: '2026-12-16T00:01:00Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      report: {
        totalWindows: 1,
        completedWindows: 0,
        blockedWindows: 1,
        loginRequiredWindows: 0,
        attentionWindows: 1,
        runningWindows: 0,
        queuedWindows: 0,
        blockedAccounts: [
          {
            jobId: uuid(2),
            windowId: uuid(3),
            windowName: 'US-01',
            accountId: uuid(4),
            account: 'ps_victoire',
            accountStatus: 'blocked',
            walletStatus: 'observed',
            available: { amount: '12.50', currency: 'USD' },
            pending: { amount: '3.00', currency: 'USD' },
            bankAccountCount: 1,
            unreadMessages: 2,
            synced: true,
          },
        ],
        balances: [
          {
            jobId: uuid(2),
            windowId: uuid(3),
            windowName: 'US-01',
            accountId: uuid(4),
            account: 'ps_victoire',
            accountStatus: 'blocked',
            walletStatus: 'observed',
            available: { amount: '12.50', currency: 'USD' },
            pending: { amount: '3.00', currency: 'USD' },
            bankAccountCount: 1,
            unreadMessages: 2,
            synced: true,
          },
        ],
        currencyTotals: [
          {
            currency: 'USD',
            availableTotal: '12.50',
            pendingTotal: '3.00',
            availableAccounts: 1,
            pendingAccounts: 1,
          },
        ],
        unreadMessagesTotal: 2,
        syncedCount: 1,
      },
    })
    expect(detail.report?.blockedWindows).toBe(1)
  })

  it('validates circuit breaker, webhook notifications, patrol schedules and script bridge inputs', () => {
    const parsedSettings = AgentSettingsSchema.parse({
      ...modelSettings,
      execution: { circuitBreakerThreshold: 2, circuitBreakerCooldownMs: 1_800_000 },
      notifications: {
        enabled: false,
        webhook: {
          enabled: true,
          kind: 'dingtalk',
          url: 'https://oapi.dingtalk.com/robot/send?access_token=fixture-token',
          onCompleted: true,
          onAttention: true,
        },
      },
    })
    expect(parsedSettings.execution.circuitBreakerThreshold).toBe(2)
    expect(parsedSettings.notifications.webhook.kind).toBe('dingtalk')
    expect(
      AgentSettingsSchema.safeParse({
        ...modelSettings,
        notifications: {
          enabled: false,
          webhook: {
            enabled: true,
            kind: 'telegram',
            url: 'https://api.telegram.org/botx/sendMessage',
            chatId: '',
          },
        },
      }).success,
    ).toBe(false)
    expect(
      AgentSettingsSchema.safeParse({
        ...modelSettings,
        notifications: {
          enabled: false,
          webhook: { enabled: true, kind: 'generic', url: 'http://example.com/hook' },
        },
      }).success,
    ).toBe(false)

    const notif = AgentNotificationSchema.parse({
      notificationId: uuid(5),
      batchId: uuid(6),
      kind: 'attention',
      settings: parsedSettings.notifications,
      title: '巡店任务需要处理',
      body: '触发熔断',
      report: {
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
        circuitBreakerReason: '连续验证挑战达到阈值',
        blockedAccounts: [],
        newlyBlockedAccounts: [],
        unreadHighlights: [],
        balances: [],
        currencyTotals: [],
        currencyDeltas: [
          { currency: 'USD', availableDelta: '15.00', pendingDelta: '-2.50' },
        ],
        unreadMessagesTotal: 0,
        syncedCount: 1,
      },
    })
    expect(notif.report?.circuitBreakerTripped).toBe(true)

    const schedule = AgentScheduleSaveSchema.parse({
      connectionId: 'builtin-shardbrowser',
      name: '美区每日巡店',
      preset: 'warmup',
      windowStartMinute: 540,
      windowEndMinute: 690,
      target: { folderIds: ['folder-us'], includeBlocked: true, minIntervalHours: 18 },
    })
    expect(schedule.shuffleOrder).toBe(true)
    expect(
      AgentScheduleSaveSchema.safeParse({
        connectionId: 'builtin-shardbrowser',
        name: '非法时间窗',
        windowStartMinute: 700,
        windowEndMinute: 600,
      }).success,
    ).toBe(false)

    const scriptExec = AgentScriptExecuteInputSchema.parse({
      packId: 'raccoon.vinted-warmup',
      taskId: 'vinted-daily-warmup',
      platformOrigin: 'https://www.vinted.com',
      expectedUserId: '3215485911',
      fields: { noImageMode: 'cdn_only', dryRun: false },
    })
    expect(scriptExec.packId).toBe('raccoon.vinted-warmup')
    expect(
      AgentScriptExecuteInputSchema.safeParse({
        packId: '../escape',
        taskId: 'run',
        platformOrigin: 'https://www.vinted.com',
        expectedUserId: '123',
      }).success,
    ).toBe(false)
  })
})
