// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  defaultAssistantSettings,
  useAssistant,
} from '../../raccoon/assistant/store'
import { RichComposer } from './RichComposer'

let container: HTMLDivElement
let root: Root

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('RichComposer', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    useAssistant.setState({
      open: true,
      initialized: true,
      loading: false,
      error: null,
      nativeAvailable: true,
      settings: {
        ...defaultAssistantSettings(),
        primaryProviderId: 'prov-1',
        primaryModelId: 'deepseek-chat',
        customPrompts: [
          {
            id: 'custom-1',
            command: 'check-proxies',
            title: '代理巡检',
            description: '检查代理延迟',
            template: '请检查全部代理状态并列出异常。',
          },
        ],
      },
      providers: [
        {
          id: 'prov-1',
          name: 'DeepSeek',
          driver: 'openai_compatible',
          baseUrl: 'https://api.deepseek.com/v1',
          hasApiKey: true,
          apiKeyMask: 'sk-****',
          customHeaders: [],
          proxyUrl: null,
          hasProxyAuth: false,
          models: [
            {
              id: 'deepseek-chat',
              label: 'DeepSeek Chat',
              vision: false,
              reasoning: false,
              contextWindow: 64000,
            },
          ],
          enabled: true,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      sessions: [],
      activeSessionId: null,
      messagesBySession: {},
      activeLeafBySession: {},
      pendingApprovalsBySession: {},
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

  it('expands built-in and custom / slash commands into the composer textarea', async () => {
    await act(async () => {
      root.render(<RichComposer configured={true} />)
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()

    await act(async () => {
      setTextareaValue(textarea!, '/check')
    })

    const listbox = container.querySelector('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.textContent).toContain('/check-proxies')

    const cmdBtn = Array.from(
      listbox?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((b) => b.textContent?.includes('/check-proxies'))
    expect(cmdBtn).toBeDefined()
    await act(async () => {
      cmdBtn!.click()
    })

    expect(textarea?.value).toBe('请检查全部代理状态并列出异常。')
    expect(container.querySelector('[role="listbox"]')).toBeNull()
  })

  it('shows staged mentions, toggles context chip, and warns when model lacks vision support', async () => {
    useAssistant.setState({
      stagedMentions: [
        {
          kind: 'profile',
          id: 'p-1',
          label: 'Amazon US-1',
          connectionId: 'conn-1',
        },
      ],
      stagedImages: [
        {
          attachmentId: 'att-1',
          mimeType: 'image/png',
          previewUrl: 'data:image/png;base64,AAAA',
          name: 'screen.png',
          byteSize: 2048,
        },
      ],
    })

    await act(async () => {
      root.render(<RichComposer configured={true} />)
    })

    expect(container.textContent).toContain('@Amazon US-1')
    expect(container.querySelector('img[alt="screen.png"]')).not.toBeNull()
    // Active model has vision=false -> warning alert is rendered.
    expect(container.querySelector('[role="status"]')).not.toBeNull()

    // Toggle workspace context chip off.
    const contextChip = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    expect(contextChip).not.toBeNull()
    await act(async () => {
      contextChip!.click()
    })
    expect(useAssistant.getState().contextAttached).toBe(false)
  })
})
