// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  defaultAssistantSettings,
  useAssistant,
} from '../../raccoon/assistant/store'
import { useNav } from '../../shared/model/navigation'
import { AssistantHost } from './AssistantHost'

let container: HTMLDivElement
let root: Root

async function waitUntil(predicate: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
  }
}

describe('AssistantHost and floating panel', () => {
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
      open: false,
      wideMode: false,
      panelWidth: 420,
      initialized: true,
      loading: false,
      error: null,
      nativeAvailable: true,
      settings: defaultAssistantSettings(),
      providers: [],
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
    })
    useNav.setState({ section: 'profiles' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.querySelectorAll('[data-bulk-bar]').forEach((el) => el.remove())
  })

  it('renders floating trigger button, hides when disabled in settings, and shifts above BulkBar', async () => {
    await act(async () => {
      root.render(<AssistantHost />)
    })

    const host = document.querySelector('[data-assistant-host]')
    expect(host).not.toBeNull()
    expect(host?.className).toContain('bottom-[16px]')

    const bar = document.createElement('div')
    bar.setAttribute('data-bulk-bar', '')
    document.body.appendChild(bar)
    await waitUntil(() =>
      Boolean(
        document
          .querySelector('[data-assistant-host]')
          ?.className.includes('bottom-[72px]'),
      ),
    )

    expect(document.querySelector('[data-assistant-host]')?.className).toContain(
      'bottom-[72px]',
    )

    bar.remove()
    await waitUntil(() =>
      Boolean(
        document
          .querySelector('[data-assistant-host]')
          ?.className.includes('bottom-[16px]'),
      ),
    )
    expect(document.querySelector('[data-assistant-host]')?.className).toContain(
      'bottom-[16px]',
    )

    await act(async () => {
      useAssistant.setState((state) => ({
        settings: { ...state.settings, showFloatingButton: false },
      }))
    })
    expect(document.querySelector('[data-assistant-host]')).toBeNull()
  })

  it('expands floating panel on FAB click and displays unconfigured dialog', async () => {
    await act(async () => {
      root.render(<AssistantHost />)
    })

    const fab = document.querySelector<HTMLButtonElement>('[data-assistant-fab]')
    expect(fab).not.toBeNull()

    await act(async () => {
      fab!.click()
    })
    await waitUntil(() => document.querySelector('[data-assistant-panel]') !== null)

    expect(document.querySelector('[data-assistant-panel]')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('automatically hides floating FAB and popover while on the dedicated AI Agent page', async () => {
    await act(async () => {
      root.render(<AssistantHost />)
    })
    expect(document.querySelector('[data-assistant-host]')).not.toBeNull()

    await act(async () => {
      useNav.setState({ section: 'assistant' })
    })
    expect(document.querySelector('[data-assistant-host]')).toBeNull()

    await act(async () => {
      useNav.setState({ section: 'profiles' })
    })
    expect(document.querySelector('[data-assistant-host]')).not.toBeNull()
  })
})
