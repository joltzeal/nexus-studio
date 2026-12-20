// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assistantApi } from '../../raccoon/assistant/api'
import {
  defaultAssistantSettings,
  useAssistant,
} from '../../raccoon/assistant/store'
import { RichComposer } from './RichComposer'
import * as voiceRecorder from './voiceRecorder'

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
          kind: 'image',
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

  it('does not submit on Enter during IME composition or immediately after WebKit compositionend', async () => {
    const sendSpy = vi.fn(async () => {})
    const originalSend = useAssistant.getState().sendMessage
    useAssistant.setState({ sendMessage: sendSpy })

    try {
      await act(async () => {
        root.render(<RichComposer configured={true} />)
      })

      const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
      expect(textarea).not.toBeNull()
      expect(container.querySelector('.assistant-composer-box')).not.toBeNull()
      expect(container.querySelector('.assistant-composer-textarea')).not.toBeNull()

      await act(async () => {
        setTextareaValue(textarea!, '你好')
      })

      // 1. Active composition (compositionstart -> Enter)
      await act(async () => {
        textarea!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        textarea!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        )
      })
      expect(sendSpy).not.toHaveBeenCalled()

      // 2. keyCode 229 (VK_PROCESSKEY) during IME confirmation
      await act(async () => {
        textarea!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        const ev = new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        })
        textarea!.dispatchEvent(ev)
      })
      expect(sendSpy).not.toHaveBeenCalled()

      // 3. WebKit / WKWebView bug 165004: compositionend immediately followed by Enter keydown (keyCode 13, isComposing false)
      await act(async () => {
        textarea!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        textarea!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        const ev = new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        })
        textarea!.dispatchEvent(ev)
        expect(ev.defaultPrevented).toBe(true)
      })
      expect(sendSpy).not.toHaveBeenCalled()

      // 4. Normal Enter well after compositionend submits the message
      await new Promise((r) => setTimeout(r, 70))
      await act(async () => {
        textarea!.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            keyCode: 13,
            bubbles: true,
            cancelable: true,
          }),
        )
        await Promise.resolve()
      })
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy).toHaveBeenCalledWith('你好')
    } finally {
      useAssistant.setState({ sendMessage: originalSend })
    }
  })

  it('encodes mono PCM chunks into a valid 16kHz RIFF/WAVE base64 payload', () => {
    const samples = new Float32Array(4800)
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.sin((i / samples.length) * Math.PI * 8) * 0.5
    }
    const { dataBase64, byteSize } = voiceRecorder.encodeMonoWavBase64([samples], 48_000, 16_000)
    const raw = Uint8Array.from(atob(dataBase64), (ch) => ch.charCodeAt(0))
    expect(byteSize).toBe(raw.byteLength)
    expect(String.fromCharCode(...raw.slice(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...raw.slice(8, 12))).toBe('WAVE')
    const view = new DataView(raw.buffer)
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(24, true)).toBe(16_000) // downsampled to 16 kHz
    expect(view.getUint16(34, true)).toBe(16) // 16-bit PCM
  })

  it('records voice input, transcribes via assistantApi, and inserts transcript into composer draft', async () => {
    const stopSpy = vi.fn(async () => ({
      mimeType: 'audio/wav' as const,
      dataBase64: btoa('RIFFmockWAVE'),
      durationMs: 1200,
      byteSize: 12,
    }))
    const cancelSpy = vi.fn()
    const startSpy = vi
      .spyOn(voiceRecorder, 'startVoiceRecording')
      .mockResolvedValue({ stop: stopSpy, cancel: cancelSpy })
    const transcribeSpy = vi.spyOn(assistantApi, 'transcribeAudio').mockResolvedValue({
      text: '帮我新建一个美国代理 Profile',
      durationMs: 240,
      modelId: 'whisper-1',
      providerName: 'DeepSeek',
    })

    try {
      await act(async () => {
        root.render(<RichComposer configured={true} />)
      })

      const voiceBtn = container.querySelector<HTMLButtonElement>('[data-assistant-voice-btn]')
      expect(voiceBtn).not.toBeNull()

      await act(async () => {
        voiceBtn!.click()
        await Promise.resolve()
      })
      expect(startSpy).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[data-assistant-voice-bar]')).not.toBeNull()

      await act(async () => {
        voiceBtn!.click()
        await Promise.resolve()
      })
      expect(stopSpy).toHaveBeenCalledTimes(1)
      expect(transcribeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          mimeType: 'audio/wav',
        }),
      )

      const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
      expect(textarea?.value).toBe('帮我新建一个美国代理 Profile')
      expect(container.querySelector('[data-assistant-voice-bar]')).toBeNull()
    } finally {
      startSpy.mockRestore()
      transcribeSpy.mockRestore()
    }
  })
})
