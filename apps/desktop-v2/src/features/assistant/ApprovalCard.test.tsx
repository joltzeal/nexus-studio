// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AssistantApprovalDecisionInput,
  AssistantApprovalRecord,
} from '@nexus/contracts/assistant'
import { ApprovalCard } from './ApprovalCard'
import { ToolCallCard } from './ToolCallCard'

let container: HTMLDivElement
let root: Root

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ApprovalCard and ToolCallCard', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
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

  it('supports L2 batch subset selection, hides session-allow, and disables approve when none checked', async () => {
    const onDecide = vi.fn<(input: AssistantApprovalDecisionInput) => void>()
    const approval: AssistantApprovalRecord = {
      id: 'ap-batch',
      sessionId: 's1',
      messageId: 'm1',
      runId: 'r1',
      toolCallId: 'tc1',
      toolName: 'profile_delete_batch',
      riskLevel: 'L2',
      operationId: 'op-1',
      connectionId: 'conn-1',
      title: '批量删除 2 个 Profile',
      description: '移入回收站',
      warning: '此操作涉及批量变更',
      items: [
        { id: 'p1', label: 'Store Alpha', selectedByDefault: true },
        { id: 'p2', label: 'Store Beta', selectedByDefault: true },
      ],
      displayArgs: { profileIds: ['p1', 'p2'] },
      state: 'pending',
      createdAt: 1000,
    }

    await act(async () => {
      root.render(<ApprovalCard approval={approval} onDecide={onDecide} />)
    })

    expect(container.textContent).toContain('此操作涉及批量变更')
    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    )
    // Only the 2 batch item checkboxes exist; L2 never offers session-wide allow.
    expect(checkboxes).toHaveLength(2)

    // Uncheck the second item.
    await act(async () => {
      checkboxes[1]!.click()
    })

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    const approveBtn = buttons.find((b) => b.textContent?.includes('批准') || b.textContent?.includes('Approve'))
    expect(approveBtn).toBeDefined()
    expect(approveBtn?.disabled).toBe(false)

    await act(async () => {
      approveBtn!.click()
    })
    expect(onDecide).toHaveBeenCalledWith({
      approvalId: 'ap-batch',
      decision: 'approve',
      selectedItemIds: ['p1'],
    })

    // Uncheck the first item too -> approve button becomes aria-disabled and ignores clicks.
    await act(async () => {
      checkboxes[0]!.click()
    })
    expect(approveBtn?.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      approveBtn!.click()
    })
    expect(onDecide).toHaveBeenCalledTimes(1)
  })

  it('offers session-allow checkbox on L1 and forwards rejection note', async () => {
    const onDecide = vi.fn<(input: AssistantApprovalDecisionInput) => void>()
    const approval: AssistantApprovalRecord = {
      id: 'ap-l1',
      sessionId: 's1',
      messageId: 'm1',
      runId: 'r1',
      toolCallId: 'tc2',
      toolName: 'profile_start',
      riskLevel: 'L1',
      operationId: 'op-2',
      connectionId: 'conn-1',
      title: '启动 Profile',
      description: '启动 Store Alpha',
      items: [],
      displayArgs: { profileId: 'p1' },
      state: 'pending',
      createdAt: 1000,
    }

    await act(async () => {
      root.render(<ApprovalCard approval={approval} onDecide={onDecide} />)
    })

    const allowCheckbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    expect(allowCheckbox).not.toBeNull()

    await act(async () => {
      allowCheckbox!.click()
    })

    const noteInput = container.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')
    expect(noteInput).not.toBeNull()
    await act(async () => {
      setInputValue(noteInput!, '先换代理再启动')
    })

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    const rejectBtn = buttons.find((b) => b.textContent?.includes('拒绝') || b.textContent?.includes('Reject'))
    expect(rejectBtn).toBeDefined()
    await act(async () => {
      rejectBtn!.click()
    })

    expect(onDecide).toHaveBeenCalledWith({
      approvalId: 'ap-l1',
      decision: 'reject',
      decisionNote: '先换代理再启动',
    })
  })

  it('toggles redacted arguments and output detail in ToolCallCard', async () => {
    await act(async () => {
      root.render(
        <ToolCallCard
          part={{
            type: 'tool_call',
            id: 'tc-card-1',
            toolCallId: 'tc-1',
            toolName: 'proxy_list',
            source: 'builtin',
            displayArgs: { limit: 10 },
            state: 'completed',
            summary: '共返回 2 条代理记录',
            detail: { count: 2 },
            durationMs: 18,
          }}
        />,
      )
    })

    expect(container.textContent).toContain('proxy_list')
    expect(container.textContent).toContain('共返回 2 条代理记录')
    expect(container.textContent).toContain('18 ms')
    expect(container.querySelectorAll('pre')).toHaveLength(0)

    const toggleBtn = container.querySelector<HTMLButtonElement>('button')
    expect(toggleBtn).not.toBeNull()
    await act(async () => {
      toggleBtn!.click()
    })

    const preBlocks = container.querySelectorAll('pre')
    expect(preBlocks).toHaveLength(2)
    expect(preBlocks[0]?.textContent).toContain('"limit": 10')
    expect(preBlocks[1]?.textContent).toContain('"count": 2')
  })
})
