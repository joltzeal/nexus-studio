// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultAssistantSettings, useAssistant } from '../../raccoon/assistant/store'
import { AssistantPanel } from './AssistantPanel'

let container: HTMLDivElement
let root: Root

describe('AssistantPanel timeline & modes', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    }
    useAssistant.setState({
      open: true,
      wideMode: true,
      panelWidth: 420,
      initialized: true,
      loading: false,
      error: null,
      nativeAvailable: true,
      settings: {
        ...defaultAssistantSettings(),
        primaryProviderId: 'prov-1',
        primaryModelId: 'gpt-4.1',
      },
      providers: [
        {
          id: 'prov-1',
          name: 'OpenAI',
          driver: 'openai',
          baseUrl: null,
          hasApiKey: true,
          apiKeyMask: 'sk-••••1234',
          customHeaders: [],
          proxyUrl: null,
          hasProxyAuth: false,
          models: [
            {
              id: 'gpt-4.1',
              label: 'GPT-4.1',
              vision: true,
              reasoning: false,
              contextWindow: 128_000,
            },
          ],
          enabled: true,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      mcpServers: [],
      mcpToolsByServer: {},
      sessions: [
        {
          id: 'sess-1',
          title: '工作台排查会话',
          scopeConnectionId: 'builtin-shardbrowser',
          activeBranchLeafId: 'msg-a1',
          pinned: false,
          messageCount: 2,
          pendingApprovalCount: 1,
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      activeSessionId: 'sess-1',
      messagesBySession: {
        'sess-1': [
          {
            id: 'msg-u1',
            sessionId: 'sess-1',
            parentId: null,
            role: 'user',
            parts: [
              {
                type: 'entity_mention',
                id: 'm1',
                mention: {
                  kind: 'profile',
                  id: 'prof-1',
                  label: 'Shop US-01',
                  connectionId: 'builtin-shardbrowser',
                },
              },
              { type: 'text', id: 't1', text: '请帮我检查这个 Profile 并清理回收站' },
            ],
            status: 'completed',
            createdAt: 1000,
          },
          {
            id: 'msg-a1',
            sessionId: 'sess-1',
            parentId: 'msg-u1',
            role: 'assistant',
            modelId: 'gpt-4.1',
            parts: [
              { type: 'thinking', id: 'th-1', text: '先检查状态再请求审批', done: true },
              {
                type: 'tool_call',
                id: 'tc-1',
                toolCallId: 'call-1',
                toolName: 'list_profiles',
                source: 'builtin',
                displayArgs: { connectionId: 'builtin-shardbrowser' },
                state: 'completed',
                summary: '找到 1 个 Profile',
                durationMs: 14,
              },
              { type: 'approval_ref', id: 'ap-1', approvalId: 'approval-1' },
              {
                type: 'takeover_ref',
                id: 'tk-1',
                takeoverId: 'takeover-1',
                profileId: 'prof-1',
                connectionId: 'builtin-shardbrowser',
                reason: '请在浏览器中完成登录验证',
                url: 'https://shop.example.com/login',
                state: 'pending',
              },
              { type: 'text', id: 'tx-1', text: '已找到目标环境并等待你的确认。' },
              {
                type: 'ui_intent',
                id: 'ui-1',
                intent: {
                  intent: 'open_profile_peek',
                  connectionId: 'builtin-shardbrowser',
                  profileId: 'prof-1',
                },
              },
            ],
            usage: { inputTokens: 120, outputTokens: 45 },
            status: 'completed',
            createdAt: 1500,
          },
        ],
      },
      activeLeafBySession: { 'sess-1': 'msg-a1' },
      pendingApprovalsBySession: {
        'sess-1': [
          {
            id: 'approval-1',
            sessionId: 'sess-1',
            messageId: 'msg-a1',
            runId: 'run-1',
            toolCallId: 'call-2',
            toolName: 'purge_trash_profile',
            riskLevel: 'L2',
            operationId: 'op-1',
            connectionId: 'builtin-shardbrowser',
            title: '永久删除回收站 Profile',
            description: '此操作不可逆',
            warning: '删除后无法恢复',
            items: [{ id: 'prof-old', label: 'Old Store', selectedByDefault: true }],
            displayArgs: { profileId: 'prof-old' },
            state: 'pending',
            createdAt: 1400,
          },
        ],
      },
      activeRunId: null,
      streamingSessionId: null,
      streamingMessageId: null,
      pendingPromptText: null,
      selectedProviderOverride: null,
      selectedModelOverride: null,
      reasoningEffortOverride: null,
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

  it('renders session sidebar, @mentions, tool calls, inline approval card, takeover card, and ui_intent', async () => {
    await act(async () => {
      root.render(<AssistantPanel />)
    })

    expect(container.textContent).toContain('工作台排查会话')
    expect(container.textContent).toContain('@Shop US-01')
    expect(container.querySelector('[data-tool-call-card="call-1"]')).not.toBeNull()
    expect(container.querySelector('[data-approval-card="approval-1"]')).not.toBeNull()
    expect(container.querySelector('[data-takeover-card="takeover-1"]')).not.toBeNull()
    expect(container.textContent).toContain('已找到目标环境并等待你的确认。')
  })

  it('shows explicit browser preview notice and disables composer when nativeAvailable is false', async () => {
    useAssistant.setState({ nativeAvailable: false })
    await act(async () => {
      root.render(<AssistantPanel />)
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea?.disabled).toBe(true)
    expect(container.textContent).toMatch(/preview|预览/i)
  })

  it('keeps narrow header session switcher title and icon in separate non-wrapping slots', async () => {
    useAssistant.setState({ wideMode: false })
    await act(async () => {
      root.render(<AssistantPanel />)
    })

    const header = container.querySelector('header')
    expect(header).not.toBeNull()
    const sessionBtn = Array.from(header!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('工作台排查会话'),
    )
    expect(sessionBtn).toBeDefined()
    const directSpans = Array.from(sessionBtn!.children).filter((el) => el.tagName === 'SPAN')
    expect(directSpans).toHaveLength(2)
    expect(directSpans[0]?.className).toContain('truncate')
    expect(directSpans[0]?.querySelector('svg')).toBeNull()
    expect(directSpans[1]?.querySelector('svg')).not.toBeNull()
  })
})
