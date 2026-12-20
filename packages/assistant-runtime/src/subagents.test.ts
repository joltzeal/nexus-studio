import { describe, expect, it, vi } from 'vitest'
import type { AssistantEvent } from '@nexus/contracts/assistant'
import type { LanguageModel } from 'ai'
import { runParallelSubagents } from './subagents.js'

function createFakeModel(replyText: (prompt: string) => string): LanguageModel {
  return {
    specificationVersion: 'v3',
    provider: 'test',
    modelId: 'fake-aux',
    supportedUrls: {},
    async doGenerate(options: { prompt: Array<{ role: string; content: unknown }> }) {
      const userTurn = options.prompt.find((m) => m.role === 'user')
      const promptStr = JSON.stringify(userTurn?.content ?? '')
      return {
        content: [{ type: 'text', text: replyText(promptStr) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 15, text: 15, reasoning: 0 },
        },
        warnings: [],
      }
    },
    async doStream() {
      throw new Error('doStream not expected for subagents')
    },
  } as unknown as LanguageModel
}

describe('parallel subagent runner', () => {
  it('runs multiple read-only tasks concurrently and emits subagent_progress events', async () => {
    const events: AssistantEvent[] = []
    const invokeSubagentTool = vi.fn(async () => ({
      outcome: 'ok' as const,
      summary: 'ok',
      modelContent: { items: [] },
      durationMs: 1,
    }))

    const out = await runParallelSubagents(
      {
        runId: 'run-1',
        toolCallId: 'tc-sub',
        provider: { id: 'p1', name: 'Test', driver: 'openai' },
        model: {
          id: 'fake-aux',
          label: 'Fake Aux',
          vision: false,
          reasoning: false,
          contextWindow: 64_000,
        },
        tasks: [
          { id: 't1', title: 'Competitor A', prompt: 'Summarize A' },
          { id: 't2', title: 'Competitor B', prompt: 'Summarize B' },
        ],
        tools: [],
        concurrency: 2,
      },
      {
        emitEvent: (ev) => events.push(ev),
        invokeSubagentTool,
        resolveModel: () =>
          createFakeModel((p) => (p.includes('Competitor A') ? 'Result A' : 'Result B')),
      },
      new AbortController().signal,
    )

    expect(out.completedCount).toBe(2)
    expect(out.failedCount).toBe(0)
    expect(out.results[0]?.output).toBe('Result A')
    expect(out.results[1]?.output).toBe('Result B')
    expect(events.some((e) => e.type === 'subagent_progress')).toBe(true)
    const lastProgress = [...events].reverse().find((e) => e.type === 'subagent_progress')
    expect(lastProgress?.type).toBe('subagent_progress')
    if (lastProgress?.type === 'subagent_progress') {
      expect(lastProgress.tasks.every((t) => t.status === 'completed')).toBe(true)
    }
  })
})
