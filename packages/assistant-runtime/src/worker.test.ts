import { describe, expect, it, vi } from 'vitest'
import { BrowserSessionManager, type BrowserLike } from './browser/session.js'
import { McpServerManager, type McpClientLike } from './mcp/manager.js'
import type { WorkerToHostMessage } from './protocol.js'
import { AssistantWorkerHost } from './worker.js'

describe('AssistantWorkerHost JSON-RPC lifecycle & cleanup', () => {
  it('routes ping, browser.exec, mcp.probe/callTool, and releases all handles on shutdown', async () => {
    const frames: WorkerToHostMessage[] = []
    const browserClose = vi.fn(async () => {})
    const mcpClose = vi.fn(async () => {})

    const fakeBrowser: BrowserLike = {
      contexts: () => [
        {
          pages: () => [
            {
              url: () => 'https://example.com',
              title: async () => 'Example',
              isClosed: () => false,
              bringToFront: async () => {},
              close: async () => {},
              goto: async () => {},
              locator: () => {
                throw new Error('unused')
              },
              getByText: () => {
                throw new Error('unused')
              },
              waitForSelector: async () => {},
              evaluate: async <R>() => '' as R,
              screenshot: async () => Buffer.from('jpg'),
              viewportSize: () => ({ width: 800, height: 600 }),
              keyboard: { press: async () => {} },
              mouse: { wheel: async () => {} },
            },
          ],
          newPage: async () => {
            throw new Error('unused')
          },
        },
      ],
      isConnected: () => true,
      close: browserClose,
    }

    const fakeMcpClient: McpClientLike = {
      listTools: async () => ({
        tools: [
          {
            name: 'ping_tool',
            annotations: { readOnlyHint: true, destructiveHint: false },
          },
        ],
      }),
      callTool: async () => ({ content: [{ type: 'text', text: 'pong-from-mcp' }] }),
      close: mcpClose,
    }

    const host = new AssistantWorkerHost(
      (frame) => frames.push(frame),
      new BrowserSessionManager(async () => fakeBrowser),
      new McpServerManager(async () => fakeMcpClient),
    )

    await host.handleMessage({ id: '1', method: 'ping' })
    expect(frames[0]).toMatchObject({ id: '1', ok: true, result: { pong: true } })

    await host.handleMessage({
      id: '2',
      method: 'browser.exec',
      params: {
        sessionId: 'sess-1',
        profileId: 'prof-1',
        connectionId: 'conn-1',
        providerId: 'shardbrowser',
        cdpWsUrl: 'ws://127.0.0.1:9222/devtools/browser/abc',
        toolName: 'browser_tabs_list',
        args: {},
      },
    })
    expect(frames[1]).toMatchObject({ id: '2', ok: true })

    const mcpServer = {
      id: 'srv-1',
      slug: 'echo',
      name: 'Echo MCP',
      transport: 'stdio' as const,
      command: 'node',
      args: ['echo.js'],
      enabled: true,
      trustReadonlyAnnotations: false,
      toolOverrides: {},
      timeoutMs: 10_000,
    }
    await host.handleMessage({
      id: '3',
      method: 'mcp.probe',
      params: { server: mcpServer },
    })
    expect(frames[2]).toMatchObject({ id: '3', ok: true, result: { ok: true } })

    await host.handleMessage({
      id: '4',
      method: 'mcp.callTool',
      params: { server: mcpServer, toolName: 'ping_tool', args: {} },
    })
    expect(frames[3]).toMatchObject({
      id: '4',
      ok: true,
      result: { outcome: 'ok', modelContent: { output: 'pong-from-mcp' } },
    })

    // Shutdown cleanly closes both Playwright CDP handle and external MCP client.
    await host.handleMessage({ id: '5', method: 'shutdown' })
    expect(frames[4]).toMatchObject({ id: '5', ok: true, result: { stopped: true } })
    expect(browserClose).toHaveBeenCalledTimes(1)
    expect(mcpClose).toHaveBeenCalledTimes(1)

    // Subsequent run.start is rejected while shutting down.
    await host.handleMessage({
      id: '6',
      method: 'run.start',
      params: {
        runId: 'r-late',
        sessionId: 'sess-1',
        messageId: 'm-1',
        parentId: null,
        provider: { id: 'p1', name: 'OpenAI', driver: 'openai' },
        model: {
          id: 'gpt-4.1',
          label: 'GPT-4.1',
          vision: true,
          reasoning: false,
          contextWindow: 128000,
        },
        reasoningEffort: 'medium',
        systemPrompt: 'test',
        messages: [],
        maxSteps: 5,
        compactionThresholdRatio: 0.75,
      },
    })
    expect(frames[5]).toMatchObject({
      id: '6',
      ok: false,
      error: { code: 'worker_shutting_down' },
    })
  })

  it('catches unexpected handler throws and replies with structured error frames instead of rejecting', async () => {
    const frames: WorkerToHostMessage[] = []
    const brokenMcp = {
      disconnect: vi.fn(async () => {
        throw new Error('simulated transport crash')
      }),
      disconnectAll: vi.fn(async () => {}),
    } as unknown as McpServerManager

    const host = new AssistantWorkerHost(
      (frame) => frames.push(frame),
      new BrowserSessionManager(),
      brokenMcp,
    )

    await expect(
      host.handleMessage({
        id: 'err-1',
        method: 'mcp.disconnect',
        params: { serverId: 'srv-1' },
      }),
    ).resolves.toBeUndefined()
    expect(frames[0]).toMatchObject({
      id: 'err-1',
      ok: false,
      error: {
        code: 'worker_internal_error',
        message: 'simulated transport crash',
      },
    })
  })
})
