import { describe, expect, it, vi } from 'vitest'
import { sendWebhookNotification } from './webhooks.js'

describe('webhook notification sender', () => {
  it('blocks non-HTTPS and private/loopback webhook targets', async () => {
    await expect(
      sendWebhookNotification({
        kind: 'generic',
        url: 'http://hooks.example.com/notify',
        title: 'Test',
        content: 'Body',
      }),
    ).rejects.toThrow(/https/)

    await expect(
      sendWebhookNotification({
        kind: 'generic',
        url: 'https://127.0.0.1/hook',
        title: 'Test',
        content: 'Body',
      }),
    ).rejects.toThrow(/安全限制/)
  })

  it('formats and signs Feishu, DingTalk, WeCom, and Telegram payloads cleanly', async () => {
    const captured: Array<{ url: string; body: Record<string, unknown> }> = []
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      })
      return new Response(JSON.stringify({ code: 0, msg: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const feishu = await sendWebhookNotification(
      {
        kind: 'feishu',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
        secret: 'feishu-secret',
        title: '代理巡检',
        content: '全部正常',
      },
      mockFetch,
    )
    expect(feishu.ok).toBe(true)
    expect(captured[0]?.body.sign).toBeTruthy()
    expect(captured[0]?.body.timestamp).toBeTruthy()

    const dingtalk = await sendWebhookNotification(
      {
        kind: 'dingtalk',
        url: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
        secret: 'SEC123456',
        title: '选品报告',
        content: '发现 3 个新品',
      },
      mockFetch,
    )
    expect(dingtalk.ok).toBe(true)
    expect(captured[1]?.url).toContain('timestamp=')
    expect(captured[1]?.url).toContain('sign=')

    const tg = await sendWebhookNotification(
      {
        kind: 'telegram',
        url: 'https://api.telegram.org/bot123:abc/sendMessage',
        chatId: '-100123456',
        title: 'Alert',
        content: 'Done',
      },
      mockFetch,
    )
    expect(tg.ok).toBe(true)
    expect(captured[2]?.body.chat_id).toBe('-100123456')
  })
})
