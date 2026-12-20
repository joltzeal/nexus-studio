import { createHmac } from 'node:crypto'
import type { AssistantWebhookKind } from '@nexus/contracts/assistant'
import { createScopedProviderFetch } from './providers.js'
import { assertPublicHttpUrl } from './web/tools.js'

export interface WebhookSendParams {
  kind: AssistantWebhookKind
  url: string
  secret?: string | null
  chatId?: string | null
  title: string
  content: string
  level?: 'info' | 'warning' | 'error' | 'success'
  proxyUrl?: string | null
  timeoutMs?: number
}

export interface WebhookSendResult {
  ok: boolean
  statusCode: number | null
  latencyMs: number
  message: string
}

function buildFeishuPayload(
  title: string,
  content: string,
  secret?: string | null,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      header: {
        title: { tag: 'plain_text', content: title },
      },
      elements: [
        {
          tag: 'markdown',
          content,
        },
      ],
    },
  }
  const cleanSecret = secret?.trim()
  if (cleanSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    // Feishu official webhook sign spec: HMAC-SHA256 with key = "${timestamp}\n${secret}" and empty message.
    const sign = createHmac('sha256', `${timestamp}\n${cleanSecret}`)
      .update('')
      .digest('base64')
    payload.timestamp = timestamp
    payload.sign = sign
  }
  return payload
}

function appendDingTalkSignature(url: string, secret?: string | null): string {
  const cleanSecret = secret?.trim()
  if (!cleanSecret) return url
  const timestamp = String(Date.now())
  const stringToSign = `${timestamp}\n${cleanSecret}`
  const sign = createHmac('sha256', cleanSecret).update(stringToSign).digest('base64')
  const parsed = new URL(url)
  parsed.searchParams.set('timestamp', timestamp)
  parsed.searchParams.set('sign', sign)
  return parsed.toString()
}

export async function sendWebhookNotification(
  params: WebhookSendParams,
  customFetch?: typeof globalThis.fetch,
): Promise<WebhookSendResult> {
  const started = Date.now()
  const proxyUrl = params.proxyUrl?.trim() || null
  const skipDnsCheck = Boolean(proxyUrl) || Boolean(customFetch)
  const validated = await assertPublicHttpUrl(params.url, {
    requireHttps: true,
    skipDnsCheck,
  })
  const scopedFetch = customFetch ?? createScopedProviderFetch(proxyUrl)
  const timeoutMs = Math.min(30_000, Math.max(3_000, params.timeoutMs ?? 15_000))

  const title = params.title.trim() || 'Raccoon AI 助手通知'
  const content = params.content.trim()
  const level = params.level ?? 'info'

  let targetUrl = validated.toString()
  let body: Record<string, unknown>

  switch (params.kind) {
    case 'feishu':
      body = buildFeishuPayload(title, content, params.secret)
      break
    case 'wecom':
      body = {
        msgtype: 'markdown',
        markdown: {
          content: `**${title}**\n${content}`,
        },
      }
      break
    case 'dingtalk':
      targetUrl = appendDingTalkSignature(targetUrl, params.secret)
      body = {
        msgtype: 'markdown',
        markdown: {
          title,
          text: `### ${title}\n\n${content}`,
        },
      }
      break
    case 'telegram': {
      const chatId = params.chatId?.trim()
      if (!chatId) {
        throw new Error('Telegram 通知必须配置 Chat ID')
      }
      body = {
        chat_id: chatId,
        text: `${title}\n\n${content}`,
        disable_web_page_preview: true,
      }
      break
    }
    case 'slack':
      body = {
        text: `*${title}*\n${content}`,
      }
      break
    case 'generic':
      body = {
        source: 'raccoon-assistant',
        level,
        title,
        content,
        timestamp: new Date().toISOString(),
      }
      break
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await scopedFetch(targetUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(params.kind === 'generic' && params.secret?.trim()
          ? { Authorization: `Bearer ${params.secret.trim()}` }
          : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    const latencyMs = Math.max(0, Date.now() - started)
    const text = (await res.text().catch(() => '')).slice(0, 400)
    if (!res.ok) {
      return {
        ok: false,
        statusCode: res.status,
        latencyMs,
        message: `Webhook 返回 HTTP ${res.status}`,
      }
    }

    // Check common JSON error codes for Feishu / WeCom / DingTalk / Telegram
    if (text.trim().startsWith('{')) {
      try {
        const json = JSON.parse(text) as Record<string, unknown>
        if (typeof json.code === 'number' && json.code !== 0) {
          return {
            ok: false,
            statusCode: res.status,
            latencyMs,
            message:
              `Webhook 接口返回错误（code=${json.code}）：${String(json.msg ?? json.message ?? '')}`.slice(
                0,
                300,
              ),
          }
        }
        if (typeof json.errcode === 'number' && json.errcode !== 0) {
          return {
            ok: false,
            statusCode: res.status,
            latencyMs,
            message:
              `Webhook 接口返回错误（errcode=${json.errcode}）：${String(json.errmsg ?? '')}`.slice(
                0,
                300,
              ),
          }
        }
        if (json.ok === false) {
          return {
            ok: false,
            statusCode: res.status,
            latencyMs,
            message: `Webhook 接口返回失败：${String(json.description ?? '')}`.slice(
              0,
              300,
            ),
          }
        }
      } catch {
        // Non-JSON 200 response is still ok (e.g. Slack returns "ok").
      }
    }

    return {
      ok: true,
      statusCode: res.status,
      latencyMs,
      message: '通知发送成功',
    }
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - started)
    const msg =
      error instanceof Error && error.name === 'AbortError'
        ? 'Webhook 发送超时'
        : 'Webhook 网络请求失败'
    return {
      ok: false,
      statusCode: null,
      latencyMs,
      message: msg,
    }
  } finally {
    clearTimeout(timer)
  }
}
