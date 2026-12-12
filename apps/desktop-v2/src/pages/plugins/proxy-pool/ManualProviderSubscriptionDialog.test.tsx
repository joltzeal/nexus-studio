import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderSubscription } from '@nexus/plugin-contracts/proxy-pool'
import { ManualProviderSubscriptionDialog } from './ManualProviderSubscriptionDialog'

const native = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }))

const accountId = '23d4283e-3867-445e-b54e-ba78240ab051'
const subscription: ProviderSubscription = {
  id: '9784c74b-fcbc-46d9-b65d-f74dbdbb0dfc',
  accountId,
  providerId: 'decodo',
  name: 'Decodo 数据中心',
  productType: 'datacenter',
  source: 'manual',
  scheme: 'http',
  expiresAt: '2026-12-22T05:10:00.000Z',
  createdAt: '2026-11-21T00:00:00.000Z',
  updatedAt: '2026-11-21T00:00:00.000Z',
  enabled: true,
  expired: false,
  memberCount: 1,
}
const onSaved = vi.fn()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  native.invoke.mockResolvedValue({ subscription, created: 1, updated: 0, withdrawn: 0 })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function open(editing: ProviderSubscription | null, providerId?: string, providerName = 'Decodo') {
  await act(async () =>
    root.render(
      <ManualProviderSubscriptionDialog
        accountId={accountId}
        providerId={providerId}
        providerName={providerName}
        products={['datacenter', 'isp', 'residential']}
        editing={editing}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    ),
  )
}

async function input(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      value,
    )
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pickOption(selectTriggerLabel: string, optionLabel: string) {
  const label = [...document.querySelectorAll('[id$="-label"]')].find(
    (el) => el.textContent?.trim() === selectTriggerLabel,
  )
  const trigger = label?.id
    ? document.querySelector<HTMLElement>(`[aria-labelledby="${label.id}"]`)
    : document.querySelector<HTMLElement>(`[aria-label="${selectTriggerLabel}"]`)
  expect(trigger).toBeTruthy()
  await act(async () => trigger!.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent?.trim() === optionLabel,
  )
  expect(option).toBeTruthy()
  await act(async () => option!.click())
}

async function pickExpiryDateTime(year: number, month: number, day: number, hour: string, minute: string) {
  const trigger = document.querySelector<HTMLButtonElement>('[data-expiry-trigger]')!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())

  for (let guard = 0; guard < 24; guard += 1) {
    const heading = [...document.querySelectorAll('span')].find((el) =>
      /\d{4} 年 \d{2} 月/.test(el.textContent ?? ''),
    )
    const match = /(\d{4}) 年 (\d{2}) 月/.exec(heading?.textContent ?? '')
    if (!match) break
    const curYear = Number(match[1])
    const curMonth = Number(match[2])
    const diff = (year - curYear) * 12 + (month - curMonth)
    if (diff === 0) break
    const navBtn = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${diff > 0 ? '下个月' : '上个月'}"]`,
    )!
    await act(async () => navBtn.click())
  }

  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const dayButton = document.querySelector<HTMLButtonElement>(
    `button[data-calendar-date="${dateKey}"]`,
  )!
  expect(dayButton).toBeTruthy()
  await act(async () => dayButton.click())

  await pickOption('到期小时', `${hour} 时`)
  await pickOption('到期分钟', `${minute} 分`)

  const done = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === '完成',
  )!
  await act(async () => done.click())
}

async function upload(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const field = document.querySelector<HTMLInputElement>('input[type="file"]')!
  const file = new File([bytes], name)
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
  Object.defineProperty(field, 'files', { configurable: true, value: [file] })
  await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })))
}

async function save() {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === '保存订阅',
  )!
  await act(async () => button.click())
}

it('creates a manual subscription with the selected TXT and an exact local expiry', async () => {
  await open(null)
  await input('input[type="text"]', 'Decodo 数据中心')
  await pickExpiryDateTime(2026, 12, 22, '13', '10')
  const text = 'dc.example.test:8010:fixture:fixture-password\r\n'
  await upload('decodo.txt', new TextEncoder().encode(text))
  expect(document.body.textContent).not.toContain('fixture-password')
  await save()
  expect(native.invoke).toHaveBeenCalledOnce()
  expect(native.invoke).toHaveBeenCalledWith(
    'plugin_call',
    expect.objectContaining({
      input: expect.objectContaining({
        method: 'proxy.providerSubscriptions.manual',
        payload: {
          accountId,
          name: 'Decodo 数据中心',
          productType: 'datacenter',
          expiresAt: new Date(2026, 11, 22, 13, 10, 0, 0).toISOString(),
          enabled: true,
          scheme: 'http',
          text,
        },
      }),
    }),
  )
  expect(onSaved).toHaveBeenCalledOnce()
})

it('rejects invalid UTF-8 without calling the plugin', async () => {
  await open(subscription)
  await upload('invalid.txt', Uint8Array.of(0xff))
  await save()
  expect(document.body.textContent).toContain('UTF-8')
  expect(native.invoke).not.toHaveBeenCalled()
})

it('rejects a TXT batch above 1000 records before the plugin call', async () => {
  await open(null)
  await input('input[type="text"]', 'Decodo 数据中心')
  await pickExpiryDateTime(2026, 12, 22, '13', '10')
  const text = Array.from(
    { length: 1001 },
    (_, index) => `dc.example.test:${8000 + index}`,
  ).join('\n')
  await upload('decodo.txt', new TextEncoder().encode(text))
  await save()
  expect(document.body.textContent).toContain('最多包含 1000 条代理')
  expect(native.invoke).not.toHaveBeenCalled()
})

it('renews the same subscription and allows changing protocol without replacing TXT', async () => {
  await open(subscription)
  await pickOption('代理协议', 'SOCKS5')
  await pickExpiryDateTime(2026, 12, 23, '09', '00')
  await save()
  const payload = native.invoke.mock.calls[0]![1].input.payload
  expect(payload).toMatchObject({
    id: subscription.id,
    accountId,
    scheme: 'socks5',
    expiresAt: new Date(2026, 11, 23, 9, 0, 0, 0).toISOString(),
  })
  expect(payload).not.toHaveProperty('text')
})

it('defaults Webshare manual subscriptions to multiline text paste and submits host:port:user:pass lines', async () => {
  await open(null, 'webshare', 'Webshare')
  await input('input[type="text"]', 'Webshare 静态列表')
  await pickExpiryDateTime(2026, 12, 22, '13', '10')
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!
  expect(textarea).toBeTruthy()
  const text = '203.0.113.10:6367:demo_user:demo_pass\n203.0.113.11:6368:demo_user2:demo_pass2'
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      text,
    )
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await save()
  expect(native.invoke).toHaveBeenCalledWith(
    'plugin_call',
    expect.objectContaining({
      input: expect.objectContaining({
        method: 'proxy.providerSubscriptions.manual',
        payload: expect.objectContaining({
          accountId,
          name: 'Webshare 静态列表',
          text,
        }),
      }),
    }),
  )
})

it('rejects pasted text above 1000 lines before calling the plugin', async () => {
  await open(null)
  await input('input[type="text"]', 'Decodo 数据中心')
  await pickExpiryDateTime(2026, 12, 22, '13', '10')
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (item) => item.textContent === '粘贴多行文本',
  )!
  await act(async () => tab.click())
  const textarea = document.querySelector<HTMLTextAreaElement>('textarea')!
  const text = Array.from(
    { length: 1001 },
    (_, index) => `dc.example.test:${8000 + index}:u:p`,
  ).join('\n')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      text,
    )
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await save()
  expect(document.body.textContent).toContain('最多包含 1000 条代理')
  expect(native.invoke).not.toHaveBeenCalled()
})
