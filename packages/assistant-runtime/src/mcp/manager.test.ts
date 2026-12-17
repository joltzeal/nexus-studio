import { describe, expect, it, vi } from 'vitest'
import { ASSISTANT_MAX_TOOL_OUTPUT_BYTES } from '@nexus/contracts/assistant'
import {
  McpServerManager,
  type McpClientLike,
  type WorkerMcpServerConfig,
} from './manager.js'

function makeConfig(
  overrides: Partial<WorkerMcpServerConfig> = {},
): WorkerMcpServerConfig {
  return {
    id: 'srv-1',
    slug: 'docs',
    name: 'Local Docs MCP',
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    cwd: null,
    env: [],
    url: null,
    headers: [],
    enabled: true,
    trustReadonlyAnnotations: false,
    toolOverrides: {},
    timeoutMs: 15_000,
    ...overrides,
  }
}

describe('McpServerManager', () => {
  it('namespaces discovered tools as mcp__<slug>__<tool> and filters disabled overrides', async () => {
    const close = vi.fn(async () => {})
    const fakeClient: McpClientLike = {
      listTools: async () => ({
        tools: [
          {
            name: 'search',
            description: 'Search docs',
            inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
            annotations: { readOnlyHint: true, destructiveHint: false },
          },
          {
            name: 'delete_index',
            description: 'Delete search index',
            annotations: { readOnlyHint: false, destructiveHint: true },
          },
        ],
      }),
      callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      close,
    }
    const connector = vi.fn(async () => fakeClient)
    const manager = new McpServerManager(connector)

    const cfg = makeConfig({
      toolOverrides: { delete_index: 'disabled' },
    })

    const listed = await manager.listToolsForServers([cfg])
    expect(listed.errors).toEqual([])
    expect(listed.tools).toHaveLength(2)
    expect(listed.tools[0]).toMatchObject({
      name: 'search',
      namespacedName: 'mcp__docs__search',
      readOnlyHint: true,
      destructiveHint: false,
      override: 'inherit',
    })
    // Disabled tool is excluded from LLM tool definitions.
    expect(listed.definitions.map((d) => d.name)).toEqual(['mcp__docs__search'])

    await expect(manager.callTool(cfg, 'delete_index', {})).rejects.toThrow(/disabled/)

    await manager.disconnectAll()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('truncates oversized MCP tool output to 16 KB and reports isError responses', async () => {
    const huge = 'x'.repeat(ASSISTANT_MAX_TOOL_OUTPUT_BYTES + 4096)
    const fakeClient: McpClientLike = {
      listTools: async () => ({ tools: [{ name: 'dump' }, { name: 'fail' }] }),
      callTool: async ({ name }) => {
        if (name === 'fail') {
          return { content: [{ type: 'text', text: 'boom' }], isError: true }
        }
        return { content: [{ type: 'text', text: huge }] }
      },
      close: async () => {},
    }
    const manager = new McpServerManager(async () => fakeClient)
    const cfg = makeConfig()

    const okRes = await manager.callTool(cfg, 'dump', {})
    expect(okRes.outcome).toBe('ok')
    const out = (okRes.modelContent as { output: string }).output
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(
      ASSISTANT_MAX_TOOL_OUTPUT_BYTES + 64,
    )
    expect(out).toContain('truncated')

    const errRes = await manager.callTool(cfg, 'fail', {})
    expect(errRes.outcome).toBe('error')
    expect((errRes.modelContent as { isError: boolean }).isError).toBe(true)
  })

  it('reconnects automatically when server config signature changes', async () => {
    const closes: number[] = []
    let seq = 0
    const connector = vi.fn(async () => {
      const id = ++seq
      const client: McpClientLike = {
        listTools: async () => ({ tools: [{ name: `tool_${id}` }] }),
        callTool: async () => ({ content: [{ type: 'text', text: `from_${id}` }] }),
        close: async () => {
          closes.push(id)
        },
      }
      return client
    })
    const manager = new McpServerManager(connector)

    const cfg1 = makeConfig({ args: ['v1.js'] })
    const probe1 = await manager.probeServer(cfg1)
    expect(probe1.ok).toBe(true)
    expect(probe1.tools[0]?.namespacedName).toBe('mcp__docs__tool_1')

    const cfg2 = makeConfig({ args: ['v2.js'] })
    const res = await manager.callTool(cfg2, 'tool_2', {})
    expect(res.outcome).toBe('ok')
    expect(connector).toHaveBeenCalledTimes(2)
    expect(closes).toEqual([1])
  })
})
