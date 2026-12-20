import { beforeEach, describe, expect, it } from 'vitest'
import type {
  AssistantApprovalDecisionInput,
  AssistantApprovalRecord,
  AssistantEvent,
  AssistantMcpServerView,
  AssistantMessageRecord,
  AssistantRunStartInput,
  AssistantTakeoverResumeInput,
} from '@nexus/contracts/assistant'
import { dispatchStreamPayload, type AssistantApi } from './api'
import {
  defaultAssistantSettings,
  resolveActiveBranchMessages,
  useAssistant,
} from './store'

function createFakeApi() {
  let onEventCb: ((ev: AssistantEvent) => void) | null = null
  const startRunInputs: AssistantRunStartInput[] = []
  const approvalDecisions: AssistantApprovalDecisionInput[] = []
  const takeoverResumes: AssistantTakeoverResumeInput[] = []
  let mcpServers: AssistantMcpServerView[] = []
  const session = {
    id: 'sess-1',
    title: '新对话',
    scopeConnectionId: 'builtin-shardbrowser',
    activeBranchLeafId: null,
    pinned: false,
    messageCount: 0,
    pendingApprovalCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
  }
  const api: AssistantApi = {
    native: true,
    listProviders: async () => [],
    saveProvider: async () => {
      throw new Error('not used')
    },
    deleteProvider: async () => {},
    testProvider: async () => ({ ok: true, latencyMs: 5, message: 'ok' }),
    fetchProviderModels: async () => [],
    transcribeAudio: async () => ({
      text: '测试语音转写',
      durationMs: 120,
      modelId: 'whisper-1',
      providerName: 'OpenAI',
    }),
    getSettings: async () => defaultAssistantSettings(),
    saveSettings: async (input) => ({
      ...defaultAssistantSettings(),
      ...input,
      webSearchProvider: input.webSearchProvider ?? 'builtin',
      webFetchEnabled: input.webFetchEnabled ?? true,
      updatedAt: Date.now(),
    }),
    getStorageStats: async () => ({
      dbPath: '/tmp/assistant.sqlite',
      dbBytes: 1024,
      attachmentsDir: '/tmp/att',
      attachmentsBytes: 0,
      exportsDir: '/tmp/exports',
      exportsBytes: 0,
      sessionCount: 1,
      messageCount: 0,
      auditLogCount: 0,
      memoryCount: 0,
      scheduleCount: 0,
    }),
    clearHistory: async () => {},
    listSessions: async () => [session],
    createSession: async () => session,
    renameSession: async (_, title) => ({ ...session, title }),
    pinSession: async (_, pinned) => ({ ...session, pinned }),
    deleteSession: async () => {},
    getSessionMessages: async () => ({
      session,
      messages: [],
      pendingApprovals: [],
      plan: [],
    }),
    startRun: async (input, onEvent) => {
      startRunInputs.push(input)
      onEventCb = onEvent
      return {
        runId: 'run-1',
        sessionId: input.sessionId,
        userMessageId: 'msg-u1',
        assistantMessageId: 'msg-a1',
      }
    },
    regenerateRun: async (input, onEvent) => {
      onEventCb = onEvent
      return {
        runId: 'run-2',
        sessionId: input.sessionId,
        userMessageId: 'msg-u1',
        assistantMessageId: 'msg-a2',
      }
    },
    cancelRun: async () => true,
    decideApproval: async (input) => {
      approvalDecisions.push(input)
      return {
        id: input.approvalId,
        sessionId: 'sess-1',
        messageId: 'msg-a1',
        runId: 'run-1',
        toolCallId: 'tc-1',
        toolName: 'profile_delete_batch',
        riskLevel: 'L2',
        operationId: 'op-1',
        connectionId: 'builtin-shardbrowser',
        title: '批量删除 Profile',
        description: '将删除选中的 Profile',
        items: [],
        displayArgs: {},
        state: input.decision === 'approve' ? 'approved' : 'rejected',
        decisionNote: input.decisionNote ?? null,
        decidedAt: 2000,
        createdAt: 1500,
      }
    },
    searchMentions: async () => [],
    saveAttachment: async (input) => ({
      id: 'att-1',
      sessionId: input.sessionId,
      kind: input.kind ?? (input.mimeType.startsWith('image/') ? 'image' : 'file'),
      mimeType: input.mimeType,
      byteSize: 128,
      name: input.name ?? null,
      createdAt: 1200,
    }),
    readAttachment: async (id) => ({
      meta: {
        id,
        sessionId: 'sess-1',
        kind: 'image',
        mimeType: 'image/png',
        byteSize: 128,
        createdAt: 1200,
      },
      dataBase64: 'AAAA',
    }),
    resumeTakeover: async (input) => {
      takeoverResumes.push(input)
      return { takeoverId: input.takeoverId, action: input.action }
    },
    listMcpServers: async () => [...mcpServers],
    saveMcpServer: async (input) => {
      const saved: AssistantMcpServerView = {
        id: input.id ?? 'mcp-1',
        slug: input.slug,
        name: input.name,
        transport: input.transport,
        command: input.command ?? null,
        args: input.args ?? [],
        cwd: input.cwd ?? null,
        env: [],
        url: input.url ?? null,
        headers: [],
        enabled: input.enabled,
        trustReadonlyAnnotations: input.trustReadonlyAnnotations ?? false,
        toolOverrides: input.toolOverrides ?? {},
        timeoutMs: input.timeoutMs ?? 30_000,
        createdAt: 1000,
        updatedAt: 1000,
      }
      mcpServers = [...mcpServers.filter((s) => s.id !== saved.id), saved]
      return saved
    },
    deleteMcpServer: async (id) => {
      mcpServers = mcpServers.filter((s) => s.id !== id)
    },
    toggleMcpServer: async (id, enabled) => {
      mcpServers = mcpServers.map((s) => (s.id === id ? { ...s, enabled } : s))
      return mcpServers.find((s) => s.id === id)!
    },
    probeMcpServer: async (id) => ({
      ok: true,
      latencyMs: 12,
      message: 'Connected',
      tools: [
        {
          name: 'search_docs',
          namespacedName: `mcp__${mcpServers.find((s) => s.id === id)?.slug ?? 'docs'}__search_docs`,
          description: 'Search documentation',
          readOnlyHint: true,
          destructiveHint: false,
          override: 'inherit',
        },
      ],
    }),
    listMcpTools: async () => [],
    openExport: async () => {},
    revealExport: async () => {},
    listExports: async () => [],
    previewExport: async (relPath) => ({
      fileName: relPath,
      relPath,
      format: 'markdown',
      kind: 'text',
      text: '# Sample report',
      truncated: false,
    }),
    deleteExport: async () => {},
    attachExportToSession: async (relPath, sessionId) => ({
      id: `att-${relPath}`,
      sessionId,
      kind: 'file',
      mimeType: 'text/markdown',
      byteSize: 256,
      name: relPath,
      createdAt: 1500,
    }),
    exportSessionMarkdown: async (sessionId) => ({
      fileName: `${sessionId}.md`,
      relPath: `1797500000000-${sessionId}.md`,
      format: 'markdown',
      byteSize: 512,
      modifiedAt: 1500,
    }),
    listAuditLogs: async () => ({ items: [], total: 0 }),
    listSessionL1Allows: async () => [],
    revokeSessionL1Allow: async () => [],
    listSessionLeases: async () => [],
    releaseSessionLease: async () => true,
    listMemories: async () => [],
    saveMemory: async (input) => ({
      id: input.id ?? 'mem-1',
      title: input.title,
      content: input.content,
      category: input.category ?? 'general',
      tags: input.tags ?? [],
      scopeConnectionId: input.scopeConnectionId ?? null,
      pinned: input.pinned ?? false,
      source: input.source ?? 'user',
      createdAt: 1000,
      updatedAt: 1000,
    }),
    deleteMemory: async () => {},
    listWebhooks: async () => [],
    saveWebhook: async (input) => ({
      id: input.id ?? 'hook-1',
      name: input.name,
      kind: input.kind,
      hasUrl: true,
      urlMask: 'htt••••hook',
      hasSecret: false,
      secretMask: null,
      chatId: input.chatId ?? null,
      enabled: input.enabled ?? true,
      createdAt: 1000,
      updatedAt: 1000,
    }),
    deleteWebhook: async () => {},
    testWebhook: async () => ({ ok: true, latencyMs: 10, message: 'ok' }),
    listSchedules: async () => [],
    saveSchedule: async (input) => ({
      id: input.id ?? 'sched-1',
      name: input.name,
      prompt: input.prompt,
      connectionId: input.connectionId ?? null,
      scheduleKind: input.scheduleKind,
      intervalMinutes: input.intervalMinutes ?? null,
      dailyTime: input.dailyTime ?? null,
      cronExpr: input.cronExpr ?? null,
      timezone: input.timezone ?? null,
      webhookId: input.webhookId ?? null,
      notifyCondition: input.notifyCondition ?? 'always',
      enabled: input.enabled ?? true,
      lastRunAt: null,
      nextRunAt: 2000,
      lastStatus: 'idle',
      lastSummary: null,
      lastSessionId: null,
      createdAt: 1000,
      updatedAt: 1000,
    }),
    toggleSchedule: async () => {
      throw new Error('not used')
    },
    deleteSchedule: async () => {},
    runScheduleNow: async () => true,
    listScheduleRuns: async () => [],
  }
  return {
    api,
    startRunInputs,
    approvalDecisions,
    takeoverResumes,
    emit: (ev: AssistantEvent) => onEventCb?.(ev),
  }
}

describe('raccoon assistant store', () => {
  beforeEach(() => {
    useAssistant.setState({
      open: false,
      initialized: false,
      loading: false,
      error: null,
      nativeAvailable: true,
      settings: defaultAssistantSettings(),
      providers: [],
      mcpServers: [],
      mcpToolsByServer: {},
      sessions: [],
      activeSessionId: null,
      messagesBySession: {},
      activeLeafBySession: {},
      pendingApprovalsBySession: {},
      activeRunId: null,
      startingRun: false,
      streamingSessionId: null,
      streamingMessageId: null,
      pendingPromptText: null,
      stagedMentions: [],
      stagedImages: [],
      contextAttached: true,
      decidingApprovalIds: {},
      resumingTakeoverIds: {},
    })
  })

  it('resolves branch chains from leaf back to root without mixing sibling branches', () => {
    const messages: AssistantMessageRecord[] = [
      {
        id: 'u1',
        sessionId: 's1',
        parentId: null,
        role: 'user',
        parts: [{ type: 'text', id: 'p1', text: 'first' }],
        status: 'completed',
        createdAt: 1,
      },
      {
        id: 'a1',
        sessionId: 's1',
        parentId: 'u1',
        role: 'assistant',
        parts: [{ type: 'text', id: 'p2', text: 'answer v1' }],
        status: 'completed',
        createdAt: 2,
      },
      {
        id: 'a2',
        sessionId: 's1',
        parentId: 'u1',
        role: 'assistant',
        parts: [{ type: 'text', id: 'p3', text: 'answer v2' }],
        status: 'completed',
        createdAt: 3,
      },
    ]

    expect(resolveActiveBranchMessages(messages, 'a1').map((m) => m.id)).toEqual([
      'u1',
      'a1',
    ])
    expect(resolveActiveBranchMessages(messages, 'a2').map((m) => m.id)).toEqual([
      'u1',
      'a2',
    ])
  })

  it('accumulates thinking and text deltas and updates session title on run_finished', async () => {
    const { api, emit } = createFakeApi()
    await useAssistant.getState().bootstrap(api)
    await useAssistant.getState().sendMessage('查看当前状态', {}, api)

    emit({ type: 'thinking_delta', runId: 'run-1', partId: 'th-1', delta: '思考中' })
    emit({ type: 'text_delta', runId: 'run-1', partId: 'tx-1', delta: '一切' })
    emit({ type: 'text_delta', runId: 'run-1', partId: 'tx-1', delta: '正常。' })
    emit({
      type: 'usage',
      runId: 'run-1',
      usage: { inputTokens: 12, outputTokens: 8 },
    })
    emit({
      type: 'run_finished',
      runId: 'run-1',
      finishReason: 'stop',
      messageId: 'msg-a1',
      sessionTitle: '工作台状态检查',
    })

    const state = useAssistant.getState()
    expect(state.activeRunId).toBeNull()
    expect(state.sessions[0]?.title).toBe('工作台状态检查')
    const branch = resolveActiveBranchMessages(
      state.messagesBySession['sess-1'] ?? [],
      state.activeLeafBySession['sess-1'],
    )
    expect(branch).toHaveLength(2)
    expect(branch[1]?.status).toBe('completed')
    expect(branch[1]?.parts).toEqual([
      { type: 'thinking', id: 'th-1', text: '思考中', done: true },
      { type: 'text', id: 'tx-1', text: '一切正常。' },
    ])
    expect(branch[1]?.usage).toEqual({ inputTokens: 12, outputTokens: 8 })
  })

  it('tracks tool_call, pending approvals, approval decisions, and ui_intent events', async () => {
    const { api, emit, approvalDecisions } = createFakeApi()
    await useAssistant.getState().bootstrap(api)
    await useAssistant.getState().sendMessage('删除测试环境', {}, api)

    emit({
      type: 'tool_call_start',
      runId: 'run-1',
      toolCallId: 'tc-1',
      toolName: 'profile_delete_batch',
      source: 'builtin',
      riskLevel: 'L2',
      displayArgs: { profileIds: ['p1', 'p2', 'p3'] },
    })

    const approval: AssistantApprovalRecord = {
      id: 'ap-1',
      sessionId: 'sess-1',
      messageId: 'msg-a1',
      runId: 'run-1',
      toolCallId: 'tc-1',
      toolName: 'profile_delete_batch',
      riskLevel: 'L2',
      operationId: 'op-1',
      connectionId: 'builtin-shardbrowser',
      title: '批量删除 3 个 Profile',
      description: '移入回收站',
      items: [
        { id: 'p1', label: 'Store 1', selectedByDefault: true },
        { id: 'p2', label: 'Store 2', selectedByDefault: true },
      ],
      displayArgs: { profileIds: ['p1', 'p2'] },
      state: 'pending',
      createdAt: 1500,
    }
    emit({ type: 'approval_required', runId: 'run-1', approval })

    let state = useAssistant.getState()
    expect(state.pendingApprovalsBySession['sess-1']).toHaveLength(1)
    expect(state.sessions[0]?.pendingApprovalCount).toBe(1)
    const msgAfterApproval = state.messagesBySession['sess-1']?.[1]
    expect(msgAfterApproval?.parts[0]).toMatchObject({
      type: 'tool_call',
      state: 'awaiting_approval',
    })
    expect(msgAfterApproval?.parts[1]).toEqual({
      type: 'approval_ref',
      id: 'ap-ap-1',
      approvalId: 'ap-1',
    })

    await useAssistant.getState().decideApproval(
      { approvalId: 'ap-1', decision: 'approve', selectedItemIds: ['p1'] },
      api,
    )
    expect(approvalDecisions).toHaveLength(1)
    expect(useAssistant.getState().pendingApprovalsBySession['sess-1']).toEqual([])
    expect(useAssistant.getState().sessions[0]?.pendingApprovalCount).toBe(0)

    emit({
      type: 'tool_call_result',
      runId: 'run-1',
      toolCallId: 'tc-1',
      outcome: 'ok',
      summary: '已删除 1 个 Profile',
      detail: { deleted: ['p1'] },
      durationMs: 42,
    })
    emit({
      type: 'ui_intent',
      runId: 'run-1',
      intent: { intent: 'navigate_section', section: 'trash' },
    })

    state = useAssistant.getState()
    const finalAssistant = state.messagesBySession['sess-1']?.[1]
    expect(finalAssistant?.parts[0]).toMatchObject({
      type: 'tool_call',
      state: 'completed',
      summary: '已删除 1 个 Profile',
      durationMs: 42,
    })
    expect(finalAssistant?.parts[2]).toMatchObject({
      type: 'ui_intent',
      intent: { intent: 'navigate_section', section: 'trash' },
    })
  })

  it('sends staged mentions and images, clears staged state, and respects contextAttached=false', async () => {
    const { api, startRunInputs } = createFakeApi()
    await useAssistant.getState().bootstrap(api)

    useAssistant.getState().addStagedMention({
      kind: 'profile',
      id: 'prof-1',
      label: 'Shop US-01',
      connectionId: 'builtin-shardbrowser',
    })
    await useAssistant.getState().attachImageFile(
      {
        mimeType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        name: 'error.png',
      },
      api,
    )
    useAssistant.getState().setContextAttached(false)

    await useAssistant.getState().sendMessage('排查这张报错截图', {}, api)

    expect(startRunInputs).toHaveLength(1)
    expect(startRunInputs[0]?.mentions).toHaveLength(1)
    expect(startRunInputs[0]?.attachmentIds).toEqual(['att-1'])
    expect(startRunInputs[0]?.context).toBeUndefined()

    const state = useAssistant.getState()
    expect(state.stagedMentions).toEqual([])
    expect(state.stagedImages).toEqual([])
    const userMsg = state.messagesBySession['sess-1']?.[0]
    expect(userMsg?.parts.map((p) => p.type)).toEqual([
      'entity_mention',
      'image_ref',
      'text',
    ])
  })

  it('tracks human_takeover_required events and updates takeover_ref state on resumeTakeover', async () => {
    const { api, emit, takeoverResumes } = createFakeApi()
    await useAssistant.getState().bootstrap(api)
    await useAssistant.getState().sendMessage('帮我检查后台订单', {}, api)

    emit({
      type: 'human_takeover_required',
      runId: 'run-1',
      takeoverId: 'tk-1',
      profileId: 'prof-1',
      connectionId: 'builtin-shardbrowser',
      reason: '需要完成二步验证',
      url: 'https://shop.example.com/2fa',
    })

    const assistantMsg = useAssistant.getState().messagesBySession['sess-1']?.[1]
    expect(assistantMsg?.parts[0]).toMatchObject({
      type: 'takeover_ref',
      takeoverId: 'tk-1',
      state: 'pending',
    })

    await useAssistant
      .getState()
      .resumeTakeover({ takeoverId: 'tk-1', action: 'continue', note: '已输入验证码' }, api)

    expect(takeoverResumes).toEqual([
      { takeoverId: 'tk-1', action: 'continue', note: '已输入验证码' },
    ])
    const updatedMsg = useAssistant.getState().messagesBySession['sess-1']?.[1]
    expect(updatedMsg?.parts[0]).toMatchObject({
      type: 'takeover_ref',
      takeoverId: 'tk-1',
      state: 'resumed',
    })
  })

  it('manages external MCP servers, probes tools, toggles enabled, and cleans up on delete', async () => {
    const { api } = createFakeApi()
    await useAssistant.getState().bootstrap(api)

    const saved = await useAssistant.getState().saveMcpServer(
      {
        slug: 'docs',
        name: 'Docs MCP',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@example/docs-mcp'],
        enabled: true,
        trustReadonlyAnnotations: false,
        timeoutMs: 30_000,
      },
      api,
    )
    expect(useAssistant.getState().mcpServers).toHaveLength(1)

    const probe = await useAssistant.getState().probeMcpServer(saved.id, api)
    expect(probe.ok).toBe(true)
    expect(useAssistant.getState().mcpToolsByServer[saved.id]?.[0]?.namespacedName).toBe(
      'mcp__docs__search_docs',
    )

    await useAssistant.getState().toggleMcpServer(saved.id, false, api)
    expect(useAssistant.getState().mcpServers[0]?.enabled).toBe(false)

    await useAssistant.getState().deleteMcpServer(saved.id, api)
    expect(useAssistant.getState().mcpServers).toEqual([])
    expect(useAssistant.getState().mcpToolsByServer[saved.id]).toBeUndefined()
  })

  it('buffers stream events emitted before startRun resolves so fast run_error never leaves UI stuck', async () => {
    const { api } = createFakeApi()
    api.startRun = async (input, onEvent) => {
      onEvent({
        type: 'run_started',
        runId: 'run-fast',
        sessionId: input.sessionId,
        messageId: 'msg-a-fast',
        parentId: 'msg-u-fast',
      })
      onEvent({
        type: 'run_error',
        runId: 'run-fast',
        code: 'invalid_api_key',
        message: 'API Key 无效',
        retryable: false,
      })
      return {
        runId: 'run-fast',
        sessionId: input.sessionId,
        userMessageId: 'msg-u-fast',
        assistantMessageId: 'msg-a-fast',
      }
    }

    await useAssistant.getState().bootstrap(api)
    await useAssistant.getState().sendMessage('测试快速报错', {}, api)

    const state = useAssistant.getState()
    expect(state.activeRunId).toBeNull()
    expect(state.startingRun).toBe(false)
    expect(state.error).toBe('API Key 无效')
    const assistantMsg = state.messagesBySession['sess-1']?.find(
      (m) => m.id === 'msg-a-fast',
    )
    expect(assistantMsg?.status).toBe('error')
    expect(assistantMsg?.errorMessage).toBe('API Key 无效')
  })

  it('clears pending approvals and takeover cards on run_cancelled and resets streaming state on deleteSession', async () => {
    const { api, emit } = createFakeApi()
    await useAssistant.getState().bootstrap(api)
    await useAssistant.getState().sendMessage('执行高风险操作', {}, api)

    emit({
      type: 'approval_required',
      runId: 'run-1',
      approval: {
        id: 'ap-cancel',
        sessionId: 'sess-1',
        messageId: 'msg-a1',
        runId: 'run-1',
        toolCallId: 'tc-1',
        toolName: 'trash_profiles',
        riskLevel: 'L2',
        operationId: 'op-1',
        connectionId: 'builtin-shardbrowser',
        title: '移入回收站',
        description: '移入回收站',
        items: [],
        displayArgs: {},
        state: 'pending',
        createdAt: 1000,
      },
    })
    emit({
      type: 'human_takeover_required',
      runId: 'run-1',
      takeoverId: 'tk-cancel',
      profileId: 'prof-1',
      connectionId: 'builtin-shardbrowser',
      reason: '需要人工验证',
    })
    emit({ type: 'run_cancelled', runId: 'run-1', reason: '已由用户停止生成' })

    let state = useAssistant.getState()
    expect(state.activeRunId).toBeNull()
    expect(state.pendingApprovalsBySession['sess-1']).toEqual([])
    expect(state.sessions[0]?.pendingApprovalCount).toBe(0)
    const msg = state.messagesBySession['sess-1']?.[1]
    const takeoverPart = msg?.parts.find((p) => p.type === 'takeover_ref')
    expect(takeoverPart).toMatchObject({ state: 'cancelled' })

    // Deleting an actively streaming session must clear activeRunId too.
    await useAssistant.getState().sendMessage('第二轮对话', {}, api)
    expect(useAssistant.getState().activeRunId).toBe('run-1')
    await useAssistant.getState().deleteSession('sess-1', api)
    state = useAssistant.getState()
    expect(state.activeRunId).toBeNull()
    expect(state.streamingSessionId).toBeNull()
  })

  it('sanitizes and forwards oversized terminal run_error events instead of silently dropping them', () => {
    const received: AssistantEvent[] = []
    dispatchStreamPayload(
      {
        type: 'run_error',
        runId: 'run-long',
        code: 'upstream_error',
        message: 'X'.repeat(3000),
        retryable: true,
      },
      (ev) => received.push(ev),
    )
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      type: 'run_error',
      runId: 'run-long',
      code: 'upstream_error',
    })
    if (received[0]?.type === 'run_error') {
      expect(received[0].message.length).toBeLessThanOrEqual(2000)
    }
  })

  it('tracks plan_updated, subagent_progress, and document file_ref attachments', async () => {
    const { api, emit } = createFakeApi()
    await useAssistant.getState().bootstrap(api)
    await useAssistant.getState().attachImageFile(
      {
        kind: 'file',
        mimeType: 'text/csv',
        dataBase64: 'c2t1LHByaWNlCkExLDM5Ljk5',
        name: 'skus.csv',
      },
      api,
    )
    expect(useAssistant.getState().stagedImages[0]).toMatchObject({
      kind: 'file',
      mimeType: 'text/csv',
      name: 'skus.csv',
    })

    await useAssistant.getState().sendMessage('分析这份 SKU 表', {}, api)
    const userMsg = useAssistant.getState().messagesBySession['sess-1']?.[0]
    expect(userMsg?.parts.some((p) => p.type === 'file_ref')).toBe(true)

    emit({
      type: 'plan_updated',
      runId: 'run-1',
      sessionId: 'sess-1',
      steps: [
        { id: 's1', title: '解析 CSV 表格', status: 'completed' },
        { id: 's2', title: '并行调研竞品', status: 'in_progress' },
      ],
    })
    emit({
      type: 'subagent_progress',
      runId: 'run-1',
      toolCallId: 'tc-sub-1',
      tasks: [{ id: 't1', title: '竞品 A', status: 'running' }],
    })

    expect(useAssistant.getState().planBySession['sess-1']).toHaveLength(2)
    expect(useAssistant.getState().subagentTasksByToolCall['tc-sub-1']?.[0]?.status).toBe(
      'running',
    )
  })

  it('starts a new session with an attached export artifact or playbook prompt', async () => {
    const { api } = createFakeApi()
    await useAssistant.getState().bootstrap(api)

    const attached = await useAssistant
      .getState()
      .startSessionWithExport(
        '1797500000000-niche.md',
        'niche.md',
        '分析这份报告',
        api,
      )
    expect(attached).toBe(true)
    expect(useAssistant.getState().stagedImages[0]?.name).toBe('1797500000000-niche.md')
    expect(useAssistant.getState().pendingPromptText).toBe('分析这份报告')

    const launched = await useAssistant.getState().launchPlaybookPrompt(
      '执行选品深调',
      { title: '跨境选品深调', sendImmediately: false },
      api,
    )
    expect(launched).toBe(true)
    expect(useAssistant.getState().pendingPromptText).toBe('执行选品深调')
  })
})
