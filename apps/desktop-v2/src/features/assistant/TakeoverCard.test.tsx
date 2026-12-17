// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantTakeoverResumeInput } from '@nexus/contracts/assistant'
import { TakeoverCard } from './TakeoverCard'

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

describe('TakeoverCard', () => {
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

  it('shows pending takeover details and submits continue action with optional note', async () => {
    const onResume = vi.fn<(input: AssistantTakeoverResumeInput) => void>()

    await act(async () => {
      root.render(
        <TakeoverCard
          part={{
            type: 'takeover_ref',
            id: 'tk-1',
            takeoverId: 'tk-1',
            profileId: 'prof-1',
            connectionId: 'conn-1',
            reason: '检测到登录验证码，请完成人机校验后继续',
            url: 'https://shop.example.com/challenge',
            state: 'pending',
          }}
          onResume={onResume}
        />,
      )
    })

    expect(container.textContent).toContain('检测到登录验证码')
    expect(container.textContent).toContain('https://shop.example.com/challenge')

    const noteInput = container.querySelector<HTMLInputElement>('input')
    expect(noteInput).not.toBeNull()
    await act(async () => {
      setInputValue(noteInput!, '验证已完成')
    })

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    const continueBtn = buttons.find(
      (b) => b.textContent?.includes('继续') || b.textContent?.includes('Done'),
    )
    expect(continueBtn).toBeDefined()
    await act(async () => {
      continueBtn!.click()
    })

    expect(onResume).toHaveBeenCalledWith({
      takeoverId: 'tk-1',
      action: 'continue',
      note: '验证已完成',
    })
  })

  it('hides action inputs once takeover is resumed', async () => {
    const onResume = vi.fn()
    await act(async () => {
      root.render(
        <TakeoverCard
          part={{
            type: 'takeover_ref',
            id: 'tk-2',
            takeoverId: 'tk-2',
            profileId: 'prof-1',
            connectionId: 'conn-1',
            reason: '完成二步验证',
            state: 'resumed',
          }}
          onResume={onResume}
        />,
      )
    })

    expect(container.querySelector('input')).toBeNull()
  })
})
