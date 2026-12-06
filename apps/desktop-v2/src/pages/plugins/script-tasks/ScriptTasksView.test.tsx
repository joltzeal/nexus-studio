import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { loadLang, useLang } from '../../../shared/i18n'
import { useToastStore } from '../../../shared/model/toast'
import { workspace } from '../../../raccoon/store'
import { PluginsPage } from '../index'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}))

const samplePack = {
  id: 'raccoon.sample-pack',
  name: 'Raccoon 示例脚本包',
  version: '0.1.0',
  description: '标准 CDP 示例脚本集合',
  source: 'workspace' as const,
  rootDir: '/repo/scripts/cdp-tasks/sample-pack',
  installedAt: '2026-12-05T00:00:00.000Z',
  updatedAt: '2026-12-05T00:00:00.000Z',
  tasks: [
    {
      id: 'local-form-dryrun',
      name: '受控表单填写与回读预演',
      description: '表单预演示例',
      category: 'form' as const,
      driver: 'cdp' as const,
      entry: 'tasks/local-form.mjs',
      dryRunDefault: true,
      fields: [
        {
          name: 'email',
          label: '邮箱 (Email)',
          type: 'text' as const,
          required: true,
          secret: false,
          defaultValue: 'alex@example.test',
          pluginHint: {
            pluginId: 'studio.email',
            method: 'email.accounts.list',
            path: 'items.0.email',
          },
        },
        {
          name: 'password',
          label: '密码 (Password)',
          type: 'password' as const,
          required: true,
          secret: true,
          defaultValue: 'DemoPass2026',
        },
      ],
    },
  ],
}

let root: Root
let container: HTMLDivElement
let runCalls: unknown[]

describe('Plugin Center Script Tasks Tab', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await loadLang('zh')
    useLang.getState().setLang('zh')
    useToastStore.setState({ items: [] })
    vi.mocked(isTauri).mockReturnValue(true)
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )

    workspace.state = {
      ...workspace.state,
      connectionId: 'conn-shard-1',
      profiles: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'US-Profile-01',
          providerId: 'shardbrowser',
          binding: {
            providerId: 'shardbrowser',
            connectionId: 'conn-shard-1',
            providerWindowId: 'p-1',
          },
          state: 'running',
          proxyMode: 'manual',
          proxySummary: 'socks5://127.0.0.1:1080',
          groupId: null,
          settings: {
            homepage: '',
            note: '',
            locale: 'en-US',
            timezone: 'America/New_York',
            webrtc: 'altered',
            doNotTrack: false,
            startMaximized: false,
            extraLaunchArgs: [],
          },
          createdAt: 1,
          updatedAt: 1,
        } as never,
      ],
    }

    runCalls = []
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'plugin_catalog') return []
      if (command === 'plugin_market_status') {
        return {
          storeUrl: null,
          catalogUrl: null,
          lastCheckedAt: null,
          lastError: null,
          entries: [],
        }
      }
      if (command === 'plugin_license_status') return {}
      if (command === 'script_task_catalog') return structuredClone([samplePack])
      if (command === 'script_task_runs') return []
      if (command === 'script_task_run') {
        runCalls.push(args)
        const req = (args as { request: Record<string, unknown> }).request
        return {
          runId: 'run-demo-1',
          operationId: req.operationId,
          packId: 'raccoon.sample-pack',
          packName: 'Raccoon 示例脚本包',
          taskId: 'local-form-dryrun',
          taskName: '受控表单填写与回读预演',
          driver: 'cdp',
          connectionId: 'conn-shard-1',
          profileId: '11111111-1111-4111-8111-111111111111',
          profileName: 'US-Profile-01',
          dryRun: true,
          status: 'dry_run_ok',
          startedAt: '2026-12-05T00:00:00.000Z',
          finishedAt: '2026-12-05T00:00:01.000Z',
          durationMs: 820,
          reusedCdp: true,
          profileStopped: false,
          currentUrl: 'http://127.0.0.1:4173/sample-form',
          logs: ['verified all fields without clicking submit'],
          output: { submitReady: true },
          error: null,
        }
      }
      throw new Error(`Unexpected command: ${command}`)
    })

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  function findButton(label: string) {
    const btn = [...document.body.querySelectorAll('button,[role="tab"]')].find(
      (el) =>
        el.textContent?.includes(label) ||
        el.getAttribute('aria-label')?.includes(label),
    ) as HTMLElement | undefined
    expect(btn, `Expected button/tab containing "${label}"`).toBeDefined()
    return btn!
  }

  it('switches to the Script tasks tab in Plugin Center and runs a CDP task with Workspace-isolated Profile and plugin binding', async () => {
    await act(async () => {
      root.render(<PluginsPage />)
    })

    await act(async () => {
      findButton('脚本任务').click()
    })

    expect(document.body.textContent).toContain('受控表单填写与回读预演')
    expect(document.body.textContent).toContain('导入脚本包')

    await act(async () => {
      findButton('运行').click()
    })

    expect(document.body.textContent).toContain('US-Profile-01（运行中，直接复用 CDP）')

    // Enable runtime plugin binding for email
    const bindingCheckbox = [...document.body.querySelectorAll('label')].find((el) =>
      el.textContent?.includes('studio.email'),
    )
    expect(bindingCheckbox).toBeDefined()
    await act(async () => {
      bindingCheckbox!.click()
    })

    await act(async () => {
      findButton('开始预演').click()
    })

    expect(runCalls).toHaveLength(1)
    const sent = (runCalls[0] as { request: Record<string, unknown> }).request
    expect(sent).toMatchObject({
      packId: 'raccoon.sample-pack',
      taskId: 'local-form-dryrun',
      connectionId: 'conn-shard-1',
      profileId: '11111111-1111-4111-8111-111111111111',
      dryRun: true,
      bindings: {
        email: {
          pluginId: 'studio.email',
          method: 'email.accounts.list',
          path: 'items.0.email',
        },
      },
    })
  })
})
