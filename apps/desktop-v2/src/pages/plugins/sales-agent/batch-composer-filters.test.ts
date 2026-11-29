import type { DependencyList, EffectCallback, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button, LabeledSelect } from './controls'
import { Checkbox, Input } from '@proxyshard/shardx-ui-kit'
import { PluginBulkBar } from '../PluginControls'

import {
  components,
  elements,
  flushPromises,
  KernelHookHarness,
  text,
} from './test-support'
import {
  checkAgentPreflight,
  createAgentBatch,
  listAgentTargets,
  type AgentTarget,
} from './api'
import { confirmModal } from '../../../shared/lib/confirm'
import {
  addDraftProducts,
  assignDraftProducts,
  emptyAgentDraft,
  setDraftWindows,
  type AgentDraft,
} from './assignment'
import { BatchComposer } from './batch-composer'
import { batch, now, product, target } from './test-data'

const state = vi.hoisted(() => ({ hooks: null as KernelHookHarness | null }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) =>
      state.hooks ? state.hooks.state(initial) : react.useState(initial),
    useEffect: (effect: EffectCallback, deps?: DependencyList) =>
      state.hooks ? state.hooks.effect(effect, deps) : react.useEffect(effect, deps),
  }
})
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  checkAgentPreflight: vi.fn(),
  createAgentBatch: vi.fn(),
  listAgentTargets: vi.fn(),
}))
vi.mock('../../../shared/lib/confirm', () => ({
  confirmModal: vi.fn(),
}))

function windowTarget(
  id: string,
  status: NonNullable<AgentTarget['account']>['status'] | null,
  overrides: Partial<AgentTarget> = {},
): AgentTarget {
  return {
    ...target,
    id,
    name: id,
    account: status ? { ...target.account!, id: `account-${id}`, status } : null,
    unavailable:
      status === 'blocked'
        ? '账号已封禁（blocked），禁止创建任务。'
        : status === null
          ? '账号未关联或资料不可见。'
          : null,
    ...overrides,
  }
}

describe('execution window account status filters', () => {
  let hooks: KernelHookHarness
  let draft: AgentDraft
  const render = (): ReactNode =>
    hooks.render(() =>
      BatchComposer({
        draft,
        setDraft: (next) => {
          draft = typeof next === 'function' ? next(draft) : next
        },
        accountsUnavailable: null,
        productsUnavailable: null,
        settingsUnavailable: null,
        onCreated: vi.fn(),
        onRuns: vi.fn(),
      }),
    )
  const settle = async () => {
    render()
    hooks.flushEffects()
    await flushPromises()
  }
  const select = (label: string, value: string) => {
    const control = components(render(), LabeledSelect).find(
      (node) => node.props.ariaLabel === label,
    )
    expect(control, `Missing select ${label}`).toBeDefined()
    expect(control!.props.options.some((option) => option.value === value)).toBe(true)
    control!.props.onValueChange(value)
  }
  const button = (label: string) =>
    components(render(), Button).find(
      (node) => node.props['aria-label'] === label || text(node.props.children) === label,
    )
  const click = (label: string) =>
    button(label)!.props.onClick?.({} as React.MouseEvent<HTMLButtonElement>)
  const visibleWindows = () =>
    components(render(), Checkbox)
      .filter((node) => node.props['aria-label']?.startsWith('选择Profile '))
      .map((node) => node.props['aria-label']!.replace('选择Profile ', ''))
  const search = (value: string) =>
    components(render(), Input)
      .find((node) => node.props['aria-label'] === '搜索执行Profile')!
      .props.onChange?.({ target: { value } } as React.ChangeEvent<HTMLInputElement>)

  beforeEach(() => {
    vi.clearAllMocks()
    hooks = new KernelHookHarness(state)
    draft = { ...emptyAgentDraft(), preset: 'inspect_accounts' }
    vi.mocked(listAgentTargets).mockResolvedValue([
      windowTarget('Active', 'active'),
      windowTarget('Pending', 'pending'),
      windowTarget('Limited', 'limited'),
      windowTarget('Blocked', 'blocked'),
      windowTarget('Unlinked', null),
      windowTarget('Unknown browser', 'active', {
        state: 'unknown',
        unavailable: 'Profile状态未知，请先核对。',
      }),
    ])
  })
  afterEach(() => hooks.dispose())

  it.each<[string, string[]]>([
    ['all', ['Active', 'Pending', 'Limited', 'Blocked', 'Unlinked', 'Unknown browser']],
    ['active', ['Active', 'Unknown browser']],
    ['pending', ['Pending']],
    ['limited', ['Limited']],
    ['blocked', ['Blocked']],
    ['unknown', ['Unlinked']],
  ])(
    'filters %s using account status independently of browser availability',
    async (status, expected) => {
      await settle()
      select('执行Profile账号状态筛选', status)
      expect(visibleWindows()).toEqual(expected)
      expect(draft.windowIds).toEqual([])
    },
  )

  it('shows the full filtered list without pagination controls across status and search changes', async () => {
    vi.mocked(listAgentTargets).mockResolvedValue(
      Array.from({ length: 45 }, (_, index) =>
        windowTarget(
          `Window ${String(index).padStart(2, '0')}`,
          index % 2 === 0 ? 'active' : 'blocked',
        ),
      ),
    )
    await settle()
    expect(visibleWindows()).toHaveLength(45)
    expect(button('上一页执行Profile')).toBeUndefined()
    expect(button('下一页执行Profile')).toBeUndefined()
    select('执行Profile账号状态筛选', 'blocked')
    expect(visibleWindows()).toHaveLength(22)
    expect(visibleWindows()[0]).toBe('Window 01')
    expect(visibleWindows()[21]).toBe('Window 43')
    expect(text(render())).toContain('共 22 个匹配 Profile')
    search('window 4')
    expect(visibleWindows()).toEqual(['Window 41', 'Window 43'])
    expect(text(render())).toContain('共 2 个匹配 Profile')
    search('no match')
    expect(text(render())).toContain('没有匹配Profile')
    expect(text(render())).toContain('共 0 个匹配 Profile')
  })

  it('preserves assignments, messages, bulk bar state and selections across combined filters', async () => {
    const rows = Array.from({ length: 25 }, (_, index) =>
      windowTarget(`Window ${index}`, index === 1 ? 'blocked' : 'active'),
    )
    vi.mocked(listAgentTargets).mockResolvedValue(rows)
    draft = {
      ...assignDraftProducts(
        setDraftWindows(addDraftProducts(emptyAgentDraft(), [product]), ['Window 24']),
        [product.id],
        'Window 24',
      ),
      messages: { 'Window 24': { conversationId: '123', text: 'Hello.' } },
    }
    await settle()
    select('执行Profile账号状态筛选', 'active')
    click('选择可用Profile')
    expect(draft.windowIds).toHaveLength(24)
    expect(draft.windowIds).not.toContain('Window 1')
    expect(draft.windowIds).toContain('Window 24')
    const selectedIds = [...draft.windowIds]
    select('执行Profile账号状态筛选', 'blocked')
    expect(visibleWindows()).toEqual(['Window 1'])
    expect(button('选择可用Profile')!.props.disabled).toBe(true)
    select('执行Profile筛选', 'selected')
    expect(visibleWindows()).toEqual([])
    select('执行Profile账号状态筛选', 'active')
    expect(visibleWindows()).toHaveLength(24)
    search('Window 24')
    expect(visibleWindows()).toEqual(['Window 24'])

    components(render(), Checkbox)
      .find((node) => node.props['aria-label'] === `勾选 ${product.name}`)!
      .props.onCheckedChange?.(true)
    expect(components(render(), PluginBulkBar)[0]?.props.count).toBe(1)

    expect(draft.windowIds).toEqual(selectedIds)
    expect(draft.assignments).toEqual({ [product.id]: 'Window 24' })
    expect(draft.messages).toEqual({
      'Window 24': { conversationId: '123', text: 'Hello.' },
    })
  })

  it('keeps a newly blocked selected window visible without enabling assignment or dispatch', async () => {
    const blocked = windowTarget('Blocked', 'blocked')
    vi.mocked(listAgentTargets).mockResolvedValue([windowTarget('Blocked', 'active')])
    draft = assignDraftProducts(
      setDraftWindows(addDraftProducts(emptyAgentDraft(), [product]), [blocked.id]),
      [product.id],
      blocked.id,
    )
    await settle()
    vi.mocked(listAgentTargets).mockResolvedValue([
      blocked,
      windowTarget('Other blocked', 'blocked'),
    ])
    click('刷新Profile')
    await settle()
    select('执行Profile账号状态筛选', 'blocked')
    expect(visibleWindows()).toEqual(['Blocked', 'Other blocked'])
    components(render(), Checkbox)
      .find((node) => node.props['aria-label'] === `勾选 ${product.name}`)!
      .props.onCheckedChange?.(true)
    expect(button('分配到 Blocked')!.props.disabled).toBe(true)
    expect(button('选择可用Profile')!.props.disabled).toBe(true)
    expect(button('检查并创建批次')!.props.disabled).toBe(true)
    expect(
      components(render(), Checkbox).find(
        (node) => node.props['aria-label'] === '选择Profile Other blocked',
      )!.props.disabled,
    ).toBe(true)
    const card = elements(render()).find(
      (node) => node.type === 'article' && node.props['data-blocked'] === true,
    )!
    const drop = card.props.onDrop as React.DragEventHandler
    drop({
      preventDefault: vi.fn(),
      dataTransfer: { getData: () => JSON.stringify([product.id]) },
    } as unknown as React.DragEvent)
    select('执行Profile账号状态筛选', 'active')
    expect(visibleWindows()).toEqual([])
    expect(draft.windowIds).toEqual(['Blocked'])
    expect(draft.assignments).toEqual({ [product.id]: 'Blocked' })
  })

  it('prompts for direct-launch confirmation only when the provider is shardbrowser', async () => {
    vi.mocked(checkAgentPreflight).mockResolvedValue({
      ready: true,
      checkedAt: now,
      checks: [],
    })
    vi.mocked(createAgentBatch).mockResolvedValue(batch)
    vi.mocked(confirmModal).mockResolvedValue(true)

    for (const provider of ['bitbrowser', 'cloakbrowser', 'adspower', 'aliasmode']) {
      vi.clearAllMocks()
      vi.mocked(checkAgentPreflight).mockResolvedValue({
        ready: true,
        checkedAt: now,
        checks: [],
      })
      vi.mocked(createAgentBatch).mockResolvedValue(batch)
      vi.mocked(confirmModal).mockResolvedValue(true)
      const directOther = windowTarget(target.id, 'active', {
        provider,
        direct: true,
      })
      vi.mocked(listAgentTargets).mockResolvedValue([directOther])
      draft = {
        ...emptyAgentDraft(),
        preset: 'inspect_accounts',
        windowIds: [target.id],
      }
      hooks.dispose()
      hooks = new KernelHookHarness(state)
      await settle()
      click('检查并创建批次')
      await settle()
      click('确认并创建')
      await flushPromises()
      expect(confirmModal).not.toHaveBeenCalled()
      expect(createAgentBatch).toHaveBeenCalledOnce()
      expect(vi.mocked(createAgentBatch).mock.calls[0]![0].confirmDirect).toBe(false)
    }

    vi.clearAllMocks()
    vi.mocked(checkAgentPreflight).mockResolvedValue({
      ready: true,
      checkedAt: now,
      checks: [],
    })
    vi.mocked(createAgentBatch).mockResolvedValue(batch)
    vi.mocked(confirmModal).mockResolvedValue(true)
    const directShard = windowTarget(target.id, 'active', {
      provider: 'shardbrowser',
      direct: true,
    })
    vi.mocked(listAgentTargets).mockResolvedValue([directShard])
    draft = {
      ...emptyAgentDraft(),
      preset: 'inspect_accounts',
      windowIds: [target.id],
    }
    hooks.dispose()
    hooks = new KernelHookHarness(state)
    await settle()
    click('检查并创建批次')
    await settle()
    click('确认并创建')
    await flushPromises()
    expect(confirmModal).toHaveBeenCalledOnce()
    expect(createAgentBatch).toHaveBeenCalledOnce()
    expect(vi.mocked(createAgentBatch).mock.calls[0]![0].confirmDirect).toBe(true)
  })
})

vi.mock('./scope', async () => {
  const react = await import('react')
  const { RequestScope } = await import('./state')
  return {
    useAgentConnection: () => 'local',
    useAgentRequestScope: () => {
      const [scope] = react.useState(() => new RequestScope())
      react.useEffect(() => () => scope.invalidate(), [scope])
      return scope
    },
  }
})
