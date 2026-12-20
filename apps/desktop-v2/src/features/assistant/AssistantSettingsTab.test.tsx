// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAssistantSettings, useAssistant } from '../../raccoon/assistant/store'
import { AssistantSettingsTab } from './AssistantSettingsTab'

let container: HTMLDivElement
let root: Root

describe('AssistantSettingsTab', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    useAssistant.setState({
      initialized: true,
      nativeAvailable: true,
      settings: {
        ...defaultAssistantSettings(),
        primaryProviderId: 'prov-1',
        primaryModelId: 'gpt-4.1',
        approvalMode: 'strict',
        customPrompts: [
          {
            id: 'cp-1',
            command: 'audit',
            title: '环境巡检',
            description: '检查代理和运行态',
            template: '请巡检当前工作区全部环境。',
          },
        ],
      },
      providers: [
        {
          id: 'prov-1',
          name: 'OpenAI Primary',
          driver: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          hasApiKey: true,
          apiKeyMask: 'sk-••••7890',
          customHeaders: [],
          proxyUrl: 'socks5://127.0.0.1:1080',
          hasProxyAuth: true,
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

  it('renders masked provider credentials, custom slash prompts, MCP section, and switches approval policy', async () => {
    const saveSettingsSpy = vi.fn(async (input) => ({
      ...input,
      updatedAt: Date.now(),
    }))
    useAssistant.setState({ saveSettings: saveSettingsSpy })

    await act(async () => {
      root.render(<AssistantSettingsTab />)
    })

    expect(container.textContent).toContain('OpenAI Primary')
    expect(container.textContent).toContain('sk-••••7890')
    expect(container.textContent).toContain('/audit')
    expect(container.textContent).toMatch(/MCP/i)
    expect(container.textContent).toMatch(/STT|语音输入|Voice input/i)

    const autoRoutineBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button'),
    ).find(
      (b) =>
        b.textContent?.includes('Auto routine') ||
        b.textContent?.includes('自动执行常规'),
    )
    expect(autoRoutineBtn).toBeDefined()

    await act(async () => {
      autoRoutineBtn!.click()
    })

    expect(saveSettingsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ approvalMode: 'auto_routine' }),
    )
  })

  it('shows non-native preview notice instead of provider forms in browser preview mode', async () => {
    useAssistant.setState({ nativeAvailable: false })
    await act(async () => {
      root.render(<AssistantSettingsTab />)
    })

    expect(container.textContent).not.toContain('OpenAI Primary')
    expect(container.textContent).toMatch(/preview|预览/i)
  })
})
