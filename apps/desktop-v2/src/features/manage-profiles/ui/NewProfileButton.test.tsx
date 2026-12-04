// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NewProfileButton } from './NewProfileButton'

const openProfileFormMock = vi.fn()
let blockedReason: string | null = null

vi.mock('../../../raccoon/store', () => ({ useWorkspace: () => ({}) }))
vi.mock('../../../entities/space', () => ({ useRightsChange: () => {} }))
vi.mock('../../../entities/profile', () => ({
  useProfile: (selector: (s: { folderRegistry: string[] }) => unknown) =>
    selector({ folderRegistry: [] }),
}))
vi.mock('../../../shared/model/navigation', () => ({
  useNav: (selector: (s: { section: string }) => unknown) => selector({ section: 'profiles' }),
}))
vi.mock('../../commands', () => ({
  command: (id: string) => ({ id, keys: id === 'profile.new' ? ['C'] : undefined }),
  labelOf: (id: string) => (id === 'profile.batchNew' ? '批量添加' : '新建配置'),
  capOf: () => 'C',
  reasonOf: () => blockedReason,
}))
vi.mock('../../profile-form/model/useProfileForm', () => ({
  openProfileForm: (...args: unknown[]) => openProfileFormMock(...args),
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  blockedReason = null
  openProfileFormMock.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  document.body.innerHTML = ''
})

it('renders a single button when split is false', async () => {
  await act(async () => {
    root.render(<NewProfileButton />)
  })
  expect(host.querySelector('[role="group"]')).toBeNull()
  const buttons = host.querySelectorAll('button')
  expect(buttons).toHaveLength(1)
  expect(buttons[0]!.textContent).toContain('新建配置')

  await act(async () => {
    buttons[0]!.click()
  })
  expect(openProfileFormMock).toHaveBeenCalledWith({ mode: 'create', proxyId: null })
})

it('renders a Button Group with primary button and ArchiveIcon dropdown menu opening batch create', async () => {
  await act(async () => {
    root.render(<NewProfileButton split />)
  })

  const group = host.querySelector('[role="group"]')
  expect(group).not.toBeNull()
  const buttons = group!.querySelectorAll('button')
  expect(buttons).toHaveLength(2)

  const primaryBtn = buttons[0]!
  const triggerBtn = buttons[1]!
  expect(primaryBtn.textContent).toContain('新建配置')
  expect(triggerBtn.getAttribute('aria-haspopup')).toBe('menu')
  expect(triggerBtn.getAttribute('aria-expanded')).toBe('false')
  expect(triggerBtn.querySelector('[data-icon="archive"]')).not.toBeNull()

  // Primary button still opens single profile creation.
  await act(async () => {
    primaryBtn.click()
  })
  expect(openProfileFormMock).toHaveBeenCalledWith({ mode: 'create', proxyId: null })
  openProfileFormMock.mockReset()

  // Opening dropdown trigger reveals the batch create action.
  await act(async () => {
    triggerBtn.click()
  })
  expect(triggerBtn.getAttribute('aria-expanded')).toBe('true')

  const menu = document.body.querySelector('[role="menu"]')
  expect(menu).not.toBeNull()
  const items = menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
  expect(items).toHaveLength(1)
  expect(items[0]!.textContent).toContain('批量添加')

  await act(async () => {
    items[0]!.click()
  })
  expect(openProfileFormMock).toHaveBeenCalledWith({
    mode: 'create',
    batch: true,
    proxyId: null,
  })
})

it('disables both buttons in the group when profile creation is blocked', async () => {
  blockedReason = '请先启动比特浏览器'
  await act(async () => {
    root.render(<NewProfileButton split />)
  })

  const buttons = host.querySelectorAll('button')
  expect(buttons).toHaveLength(2)
  expect(buttons[0]!.getAttribute('aria-disabled')).toBe('true')
  expect(buttons[1]!.getAttribute('aria-disabled')).toBe('true')

  await act(async () => {
    buttons[1]!.click()
  })
  expect(document.body.querySelector('[role="menu"]')).toBeNull()
  expect(openProfileFormMock).not.toHaveBeenCalled()
})
