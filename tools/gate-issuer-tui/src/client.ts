import { spawnSync } from 'node:child_process'
import type { GateOperatorConfig } from './config.ts'

export interface HttpResult {
  status: number
  bodyText: string
  durationMs: number
}

export type HttpTransport = (input: {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
  proxy?: string | null
}) => Promise<HttpResult>

export const curlTransport: HttpTransport = async ({
  url,
  method,
  headers,
  body,
  proxy,
}) => {
  const started = Date.now()
  const lines = [`url = ${JSON.stringify(url)}`, `request = ${JSON.stringify(method)}`]
  for (const [key, value] of Object.entries(headers)) {
    lines.push(`header = ${JSON.stringify(`${key}: ${value}`)}`)
  }
  if (body !== undefined) {
    lines.push(`data-raw = ${JSON.stringify(body)}`)
  }
  if (proxy) {
    lines.push(`proxy = ${JSON.stringify(proxy)}`, 'noproxy = ""')
  }

  const result = spawnSync(
    'curl',
    [
      '-q',
      '--silent',
      '--show-error',
      '--max-time',
      '20',
      '--write-out',
      '\\n%{http_code}',
      '--config',
      '-',
    ],
    {
      input: lines.join('\n'),
      encoding: 'utf8',
      maxBuffer: 256 * 1024,
    },
  )

  if (result.status !== 0 || result.error) {
    const detail = (result.stderr || result.error?.message || '').trim()
    throw new Error(`网络请求失败${detail ? `：${detail}` : ''}`)
  }

  const delimiter = result.stdout.lastIndexOf('\n')
  const status = Number(result.stdout.slice(delimiter + 1))
  const bodyText = delimiter >= 0 ? result.stdout.slice(0, delimiter) : result.stdout
  return {
    status,
    bodyText,
    durationMs: Date.now() - started,
  }
}

export interface GateHealthStatus {
  ok: boolean
  gate: string
  durationMs: number
}

export interface LabSku {
  sku: string
  label: string
  durationDays: number | null
  durationMonths: number | null
  priceCny: number
}

export interface PluginProduct {
  sku: string
  pluginId: string
  durationMonths: number
  priceCny: number
}

export const PLUGIN_LABELS: Record<string, string> = {
  'studio.address-generator': '地址生成器',
  'studio.ai-image': 'AI 生图',
  'studio.email': '邮箱管理',
  'studio.products': '商品管理',
  'studio.proxy-pool': '代理池',
  'studio.sales-agent': 'Ecom Agent',
  'studio.shared-supply': '共享货源',
  'studio.sim8': 'SIM8 接码',
  'studio.vinted-accounts': 'Vinted 账号池',
  'studio.vinted-monitor': 'Vinted 监控',
  'studio.virtual-cards': '虚拟卡',
  'studio.window-sync': '窗口同步',
}

export const ALL_PLUGIN_SLUGS = [
  'address-generator',
  'ai-image',
  'email',
  'products',
  'proxy-pool',
  'sales-agent',
  'shared-supply',
  'sim8',
  'vinted-accounts',
  'vinted-monitor',
  'virtual-cards',
  'window-sync',
] as const

function parseJsonObject(text: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('服务端返回了非 JSON 响应')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('服务端返回格式无效')
  }
  return parsed as Record<string, unknown>
}

function requireToken(config: GateOperatorConfig): string {
  if (!config.hasAdminToken) {
    throw new Error(`未找到 ${config.configDir}/ADMIN_TOKEN，无法调用管理员接口`)
  }
  return config.adminToken
}

export async function checkGateHealth(
  config: GateOperatorConfig,
  transport: HttpTransport = curlTransport,
): Promise<GateHealthStatus> {
  const res = await transport({
    url: `${config.origin}/health`,
    method: 'GET',
    headers: { accept: 'application/json' },
    proxy: config.proxy,
  })
  if (res.status !== 200) {
    throw new Error(`健康检查返回 HTTP ${res.status}`)
  }
  const body = parseJsonObject(res.bodyText)
  return {
    ok: body.ok === true,
    gate: typeof body.gate === 'string' ? body.gate : config.gate,
    durationMs: res.durationMs,
  }
}

export async function listLabSkus(
  config: GateOperatorConfig,
  transport: HttpTransport = curlTransport,
): Promise<LabSku[]> {
  const token = requireToken(config)
  const res = await transport({
    url: `${config.origin}/v1/admin/skus`,
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    proxy: config.proxy,
  })
  if (res.status !== 200) {
    throw new Error(`读取实验室套餐失败 (HTTP ${res.status})`)
  }
  const body = parseJsonObject(res.bodyText)
  if (!Array.isArray(body.skus)) throw new Error('实验室套餐列表格式无效')
  return body.skus as LabSku[]
}

export async function issueLabCodes(
  config: GateOperatorConfig,
  input: { sku?: string; durationDays?: number; count: number; note?: string },
  transport: HttpTransport = curlTransport,
): Promise<{ sku: string; codes: string[] }> {
  const token = requireToken(config)
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 100) {
    throw new Error('单次签发数量需在 1–100 之间')
  }
  const payload: Record<string, unknown> = { count: input.count }
  if (input.sku) payload.sku = input.sku
  if (input.durationDays !== undefined) payload.durationDays = input.durationDays
  if (input.note?.trim()) payload.note = input.note.trim()

  const res = await transport({
    url: `${config.origin}/v1/admin/cards`,
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    proxy: config.proxy,
  })
  if (res.status !== 201) {
    throw new Error(`签发实验室验证码失败 (HTTP ${res.status})`)
  }
  const body = parseJsonObject(res.bodyText)
  const codes = body.codes
  const resolvedSku = typeof body.sku === 'string' ? body.sku : (input.sku ?? 'custom')
  if (
    !Array.isArray(codes) ||
    codes.length !== input.count ||
    !codes.every(
      (code) => typeof code === 'string' && /^RLAB-[A-Z0-9]{16,32}$/.test(code),
    )
  ) {
    throw new Error('服务端返回的 RLAB- 验证码格式校验未通过')
  }
  return { sku: resolvedSku, codes }
}

export async function revokeLabTarget(
  config: GateOperatorConfig,
  target: { code?: string; passId?: string },
  transport: HttpTransport = curlTransport,
): Promise<{ revoked: boolean; passRevoked: boolean }> {
  const token = requireToken(config)
  const payload: Record<string, unknown> = target.code
    ? { code: target.code.trim().toUpperCase() }
    : { passId: target.passId?.trim() }
  const res = await transport({
    url: `${config.origin}/v1/admin/revoke`,
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    proxy: config.proxy,
  })
  if (res.status === 404) {
    throw new Error('未找到对应的实验室验证码或通行租约 ID')
  }
  if (res.status !== 200) {
    throw new Error(`吊销实验室授权失败 (HTTP ${res.status})`)
  }
  const body = parseJsonObject(res.bodyText)
  return {
    revoked: body.revoked === true,
    passRevoked: body.passRevoked === true,
  }
}

export async function listPluginProducts(
  config: GateOperatorConfig,
  transport: HttpTransport = curlTransport,
): Promise<PluginProduct[]> {
  const token = requireToken(config)
  const res = await transport({
    url: `${config.origin}/v1/admin/products`,
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    proxy: config.proxy,
  })
  if (res.status !== 200) {
    throw new Error(`读取插件套餐失败 (HTTP ${res.status})`)
  }
  const body = parseJsonObject(res.bodyText)
  if (!Array.isArray(body.products)) throw new Error('插件套餐列表格式无效')
  return body.products as PluginProduct[]
}

export async function issuePluginCards(
  config: GateOperatorConfig,
  input: { sku: string; count: number },
  transport: HttpTransport = curlTransport,
): Promise<string[]> {
  const token = requireToken(config)
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 100) {
    throw new Error('单次签发数量需在 1–100 之间')
  }
  const res = await transport({
    url: `${config.origin}/v1/admin/cards`,
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ sku: input.sku, count: input.count }),
    proxy: config.proxy,
  })
  if (res.status !== 201) {
    throw new Error(`签发插件激活码 ${input.sku} 失败 (HTTP ${res.status})`)
  }
  const body = parseJsonObject(res.bodyText)
  const codes = body.codes
  if (
    !Array.isArray(codes) ||
    codes.length !== input.count ||
    !codes.every((code) => typeof code === 'string' && /^RAC-[A-Z0-9]{16,32}$/.test(code))
  ) {
    throw new Error('服务端返回的 RAC- 激活码格式校验未通过')
  }
  return codes
}

export async function revokePluginTarget(
  config: GateOperatorConfig,
  target: { card?: string; licenseId?: string },
  transport: HttpTransport = curlTransport,
): Promise<{ revoked: boolean; licenseRevoked: boolean }> {
  const token = requireToken(config)
  const isCard = Boolean(target.card)
  const path = isCard ? '/v1/admin/cards/revoke' : '/v1/admin/licenses/revoke'
  const payload = isCard
    ? { card: target.card!.trim().toUpperCase() }
    : { licenseId: target.licenseId!.trim() }
  const res = await transport({
    url: `${config.origin}${path}`,
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    proxy: config.proxy,
  })
  if (res.status === 404) {
    throw new Error('未找到对应的插件激活码或活跃许可证 ID')
  }
  if (res.status !== 200) {
    throw new Error(`吊销插件授权失败 (HTTP ${res.status})`)
  }
  const body = parseJsonObject(res.bodyText)
  return {
    revoked: body.revoked === true,
    licenseRevoked: isCard ? body.licenseRevoked === true : true,
  }
}
