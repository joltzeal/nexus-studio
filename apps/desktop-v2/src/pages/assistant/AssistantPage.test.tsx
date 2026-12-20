// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assistantApi } from '../../raccoon/assistant/api'
import {
  defaultAssistantSettings,
  useAssistant,
} from '../../raccoon/assistant/store'
import { AssistantPage } from './AssistantPage'

let container: HTMLDivElement
let root: Root

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30))
  })
}

function clickButtonByText(text: string): HTMLElement | null {
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('button, [role="radio"], [role="tab"]'))
  const target = buttons.find((el) => el.textContent?.includes(text))
  if (target) target.click()
  return target ?? null
}

describe('AssistantPage full-screen workspace', () => {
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

    vi.spyOn(assistantApi, 'listExports').mockResolvedValue([
      {
        fileName: 'niche-margin.xlsx',
        relPath: '1797500000000-niche-margin.xlsx',
        format: 'xlsx',
        byteSize: 2048,
        modifiedAt: 1_797_500_000_000,
      },
    ])
    vi.spyOn(assistantApi, 'previewExport').mockResolvedValue({
      fileName: 'niche-margin.xlsx',
      relPath: '1797500000000-niche-margin.xlsx',
      format: 'xlsx',
      kind: 'table',
      columns: ['sku', 'margin'],
      rows: [{ sku: 'SKU-101', margin: '42%' }],
      totalRows: 1,
      truncated: false,
    })
    vi.spyOn(assistantApi, 'listAuditLogs').mockResolvedValue({
      items: [
        {
          id: 'aud-1',
          sessionId: 'sess-1',
          runId: 'run-1',
          toolName: 'web_search',
          source: 'builtin',
          connectionId: null,
          operationId: null,
          approvalId: null,
          redactedArgs: { query: 'portable espresso maker' },
          outcome: 'ok',
          durationMs: 310,
          createdAt: 1_797_500_000_000,
        },
      ],
      total: 1,
    })
    vi.spyOn(assistantApi, 'listSessionLeases').mockResolvedValue([
      {
        leaseId: 'lease-1',
        profileId: 'prof-1',
        connectionId: 'builtin-shardbrowser',
        profileName: 'US Amazon #01',
        ownerLabel: 'AI 助手',
        idleSeconds: 12,
      },
    ])
    vi.spyOn(assistantApi, 'listSessionL1Allows').mockResolvedValue([
      'start_profile',
    ])
    vi.spyOn(assistantApi, 'listMemories').mockResolvedValue([])
    vi.spyOn(assistantApi, 'listWebhooks').mockResolvedValue([])
    vi.spyOn(assistantApi, 'listSchedules').mockResolvedValue([])

    useAssistant.setState({
      open: false,
      initialized: true,
      loading: false,
      error: null,
      nativeAvailable: true,
      settings: defaultAssistantSettings(),
      providers: [],
      mcpServers: [],
      sessions: [
        {
          id: 'sess-1',
          title: '便携咖啡机选品调研',
          scopeConnectionId: 'builtin-shardbrowser',
          activeBranchLeafId: null,
          pinned: true,
          messageCount: 2,
          pendingApprovalCount: 0,
          createdAt: 1_797_500_000_000,
          updatedAt: 1_797_500_000_000,
        },
      ],
      activeSessionId: 'sess-1',
      messagesBySession: { 'sess-1': [] },
      activeLeafBySession: { 'sess-1': null },
      pendingApprovalsBySession: { 'sess-1': [] },
      planBySession: {
        'sess-1': [
          { id: 's1', title: '收集亚马逊热销榜单', status: 'completed' },
          { id: 's2', title: '精算毛利率与 ROI', status: 'in_progress' },
        ],
      },
      subagentTasksByToolCall: {},
      activeRunId: null,
      startingRun: false,
      streamingSessionId: null,
      streamingMessageId: null,
      pendingPromptText: null,
      stagedMentions: [],
      stagedImages: [],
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
    vi.restoreAllMocks()
  })

  it('renders chat workspace with inspector plan/runtime tabs and switches across all 5 views', async () => {
    await act(async () => {
      root.render(<AssistantPage />)
    })
    await flush()

    expect(document.querySelector('[data-assistant-page]')).not.toBeNull()
    expect(document.querySelector('[data-assistant-inspector]')).not.toBeNull()
    expect(document.body.textContent).toContain('收集亚马逊热销榜单')

    // Switch Inspector to Runtime tab -> shows active lease & L1 allow tool
    await act(async () => {
      clickButtonByText('Runtime')
    })
    await flush()
    expect(document.body.textContent).toContain('US Amazon #01')
    expect(document.body.textContent).toContain('start_profile')

    // Switch to Playbooks view
    await act(async () => {
      clickButtonByText('Playbooks')
    })
    await flush()
    expect(document.body.textContent).toContain('Cross-border niche research')
    expect(document.body.textContent).toContain('Competitor review VOC mining')

    // Switch to Artifacts view -> lists export & renders table preview
    await act(async () => {
      clickButtonByText('Artifacts')
    })
    await flush()
    expect(document.body.textContent).toContain('niche-margin.xlsx')
    expect(document.body.textContent).toContain('SKU-101')
    expect(document.body.textContent).toContain('42%')

    // Switch to Memory & Audit view -> open Audit sub-tab
    await act(async () => {
      clickButtonByText('Memory and audit')
    })
    await flush()
    await act(async () => {
      clickButtonByText('Audit log')
    })
    await flush()
    expect(document.body.textContent).toContain('web_search')
    expect(document.body.textContent).toContain('310 ms')
  })
})
