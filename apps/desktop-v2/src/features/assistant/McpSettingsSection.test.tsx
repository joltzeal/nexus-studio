// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAssistantSettings, useAssistant } from '../../raccoon/assistant/store'
import { McpSettingsSection } from './McpSettingsSection'

let container: HTMLDivElement
let root: Root

describe('McpSettingsSection', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    useAssistant.setState({
      initialized: true,
      nativeAvailable: true,
      settings: defaultAssistantSettings(),
      providers: [],
      mcpServers: [
        {
          id: 'srv-1',
          slug: 'github',
          name: 'GitHub MCP',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          cwd: null,
          env: [{ name: 'GITHUB_TOKEN', maskedValue: 'ghp••••7890', hasValue: true }],
          url: null,
          headers: [],
          enabled: true,
          trustReadonlyAnnotations: false,
          toolOverrides: {},
          timeoutMs: 30_000,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      mcpToolsByServer: {
        'srv-1': [
          {
            name: 'list_issues',
            namespacedName: 'mcp__github__list_issues',
            description: 'List repository issues',
            readOnlyHint: true,
            destructiveHint: false,
            override: 'inherit',
          },
        ],
      },
      sessions: [],
      activeSessionId: null,
      messagesBySession: {},
      activeLeafBySession: {},
      pendingApprovalsBySession: {},
      activeRunId: null,
      streamingSessionId: null,
      streamingMessageId: null,
      pendingPromptText: null,
      stagedMentions: [],
      stagedImages: [],
      contextAttached: true,
      decidingApprovalIds: {},
      resumingTakeoverIds: {},
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it('renders non-sandbox security notice, server namespace badge, and expandable discovered tools', async () => {
    await act(async () => {
      root.render(<McpSettingsSection />)
    })

    expect(container.textContent).toContain('GitHub MCP')
    expect(container.textContent).toContain('mcp__github__*')
    expect(container.textContent).toMatch(/sandbox|沙箱/i)

    const expandToolsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((b) => b.textContent?.includes('1'))
    expect(expandToolsBtn).toBeDefined()

    await act(async () => {
      expandToolsBtn!.click()
    })

    expect(container.textContent).toContain('list_issues')
    expect(container.textContent).toContain('List repository issues')
  })

  it('invokes probeMcpServer when clicking probe button', async () => {
    const probeSpy = vi.fn(async () => ({
      ok: true,
      latencyMs: 15,
      message: 'Connected',
      tools: [],
    }))
    useAssistant.setState({ probeMcpServer: probeSpy })

    await act(async () => {
      root.render(<McpSettingsSection />)
    })

    const probeBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((b) => b.textContent?.includes('Probe') || b.textContent?.includes('探测'))
    expect(probeBtn).toBeDefined()

    await act(async () => {
      probeBtn!.click()
    })

    expect(probeSpy).toHaveBeenCalledWith('srv-1')
  })
})
