import { describe, expect, it } from 'vitest'
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'
import type { AssistantEvent } from '@nexus/contracts/assistant'
import { runAgentLoop } from './agent-loop.js'

function createMockStreamingModel(chunks: unknown[]) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: chunks as never[] }),
    }),
    doGenerate: async () => ({
      content: [{ type: 'text', text: '工作台代理诊断' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
      warnings: [],
    }),
  })
}

describe('assistant-runtime agent loop', () => {
  it('streams thinking, text, usage, and generates session title via AG-UI events', async () => {
    const events: AssistantEvent[] = []
    const metas: Array<Record<string, unknown>> = []
    const mockModel = createMockStreamingModel([
      { type: 'reasoning-start', id: 'r1' },
      { type: 'reasoning-delta', id: 'r1', delta: 'Checking workspace...' },
      { type: 'reasoning-end', id: 'r1' },
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: '你好，' },
      { type: 'text-delta', id: 't1', delta: 'Raccoon 助手已就绪。' },
      { type: 'text-end', id: 't1' },
      {
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 24, noCache: 20, cacheRead: 4, cacheWrite: 0 },
          outputTokens: { total: 18, text: 12, reasoning: 6 },
        },
      },
    ])

    const controller = new AbortController()
    const outcome = await runAgentLoop(
      {
        runId: 'run-1',
        sessionId: 'sess-1',
        messageId: 'msg-2',
        parentId: 'msg-1',
        provider: { id: 'p1', name: 'Mock', driver: 'openai' },
        model: {
          id: 'mock-1',
          label: 'Mock 1',
          vision: false,
          reasoning: true,
          contextWindow: 128_000,
        },
        reasoningEffort: 'medium',
        systemPrompt: 'You are Raccoon Assistant.',
        messages: [{ id: 'msg-1', role: 'user', text: '帮我检查当前代理状态' }],
        maxSteps: 5,
        compactionThresholdRatio: 0.75,
        generateTitle: true,
      },
      {
        emitEvent: (ev) => events.push(ev),
        emitMeta: (meta) => metas.push(meta),
        invokeHostTool: async () => ({
          outcome: 'ok',
          summary: 'ok',
          modelContent: {},
          durationMs: 1,
        }),
        resolveModel: () => mockModel,
      },
      controller.signal,
    )

    expect(outcome.finishReason).toBe('stop')
    expect(outcome.sessionTitle).toBe('工作台代理诊断')
    expect(events.map((e) => e.type)).toEqual([
      'run_started',
      'step_started',
      'thinking_delta',
      'text_delta',
      'text_delta',
      'usage',
      'run_finished',
    ])
    expect(metas).toContainEqual({ sessionId: 'sess-1', title: '工作台代理诊断' })
  })

  it('routes tool calls through host callback and bounds returned tool payloads', async () => {
    const events: AssistantEvent[] = []
    const toolRequests: Array<{ toolName: string; args: unknown }> = []
    let callCount = 0

    const mockModel = new MockLanguageModelV4({
      doStream: async () => {
        callCount += 1
        if (callCount === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call',
                  toolCallId: 'tc-1',
                  toolName: 'list_connections',
                  input: '{}',
                },
                {
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                  usage: {
                    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 8, text: 8, reasoning: 0 },
                  },
                },
              ] as never[],
            }),
          }
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 't2' },
              { type: 'text-delta', id: 't2', delta: '当前共有 1 个已启用工作区。' },
              { type: 'text-end', id: 't2' },
              {
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 12, text: 12, reasoning: 0 },
                },
              },
            ] as never[],
          }),
        }
      },
    })

    const outcome = await runAgentLoop(
      {
        runId: 'run-2',
        sessionId: 'sess-1',
        messageId: 'msg-4',
        parentId: 'msg-3',
        provider: { id: 'p1', name: 'Mock', driver: 'openai' },
        model: {
          id: 'mock-1',
          label: 'Mock 1',
          vision: false,
          reasoning: false,
          contextWindow: 128_000,
        },
        reasoningEffort: 'none',
        systemPrompt: 'You are Raccoon Assistant.',
        messages: [{ id: 'msg-3', role: 'user', text: '有哪些工作区？' }],
        tools: [
          {
            name: 'list_connections',
            description: 'List configured Raccoon workspaces',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
        maxSteps: 4,
        compactionThresholdRatio: 0.75,
      },
      {
        emitEvent: (ev) => events.push(ev),
        invokeHostTool: async (req) => {
          toolRequests.push({ toolName: req.toolName, args: req.args })
          return {
            outcome: 'ok',
            summary: '1 workspace',
            modelContent: [{ id: 'builtin-shardbrowser', name: 'ShardBrowser' }],
            durationMs: 3,
          }
        },
        resolveModel: () => mockModel,
      },
      new AbortController().signal,
    )

    expect(outcome.finishReason).toBe('stop')
    expect(toolRequests).toEqual([{ toolName: 'list_connections', args: {} }])
    expect(
      events.some((e) => e.type === 'text_delta' && e.delta.includes('1 个已启用工作区')),
    ).toBe(true)
  })
})
