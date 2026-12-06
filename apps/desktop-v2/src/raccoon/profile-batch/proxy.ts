import type {
  BrowserCapabilities,
  BrowserProxyEntry,
  BrowserWindow,
  CreateBrowserWindowInput,
} from '@nexus/contracts/browser'
import { isPoolProxyChoice, profileProxyBinding } from '../profile-proxy.ts'

export type ProxySnapshot = Pick<
  CreateBrowserWindowInput,
  'proxyMode' | 'proxy' | 'proxyId' | 'proxyPlugin' | 'proxyEndpoint'
>
type ProxySource = Pick<
  BrowserWindow,
  'proxyMode' | 'proxy' | 'proxyPlugin' | 'proxyEndpoint'
> &
  Pick<BrowserWindow, 'proxyId'>

export function templateProxyChoice(source: Pick<BrowserWindow, 'proxyMode'>): string {
  return source.proxyMode === 'direct' ? '' : '__template'
}

export function batchProxySnapshot(
  choice: string,
  source: ProxySource | null | undefined,
  proxies: readonly BrowserProxyEntry[],
  capabilities: Pick<BrowserCapabilities, 'manualProxy' | 'proxyPlugin'>,
): ProxySnapshot {
  if (choice === '__template') {
    if (!source || source.proxyMode === 'provider')
      throw new Error('厂商管理的模板代理无法直接复制，请明确选择代理或直连')
    if (
      source.proxyMode === 'manual' &&
      (!capabilities.manualProxy || (!source.proxyId && !source.proxy))
    )
      throw new Error('原 Profile 的手动代理无法用于本批创建')
    if (
      source.proxyMode === 'plugin' &&
      (!capabilities.proxyPlugin || !source.proxyPlugin || !source.proxyEndpoint)
    )
      throw new Error('原 Profile 的插件代理未固定具体端点，无法用于本批创建')
    return {
      proxyMode: source.proxyMode,
      proxy: source.proxy,
      proxyId: source.proxyId ?? null,
      proxyPlugin: source.proxyPlugin,
      proxyEndpoint: source.proxyEndpoint,
    }
  }
  if (!choice) return profileProxyBinding(null)
  if (isPoolProxyChoice(choice)) {
    if (!capabilities.proxyPlugin) throw new Error('此浏览器接入不支持代理池')
    return profileProxyBinding(choice)
  }
  if (!proxies.some((item) => item.id === choice) || !capabilities.manualProxy)
    throw new Error('所选代理不存在或此 Provider 不支持手动代理')
  return profileProxyBinding(choice)
}

export function toggleBatchProxyChoice(
  current: readonly string[],
  choice: string,
  checked: boolean,
  maxCount: number,
): string[] {
  const limit = Math.max(1, maxCount)
  if (!choice) return []
  if (choice === '__template') return checked ? ['__template'] : []
  const concrete = current.filter((item) => Boolean(item) && item !== '__template')
  if (!checked) return concrete.filter((item) => item !== choice)
  if (concrete.includes(choice)) return concrete
  if (limit === 1) return [choice]
  if (concrete.length >= limit) return concrete
  return [...concrete, choice]
}

export function fillIdleBatchProxyChoices(
  current: readonly string[],
  candidates: readonly string[],
  maxCount: number,
): string[] {
  const limit = Math.max(1, maxCount)
  const next = current.filter((item) => Boolean(item) && item !== '__template').slice(0, limit)
  const seen = new Set(next)
  for (const candidate of candidates) {
    if (next.length >= limit) break
    if (!candidate || candidate === '__template' || seen.has(candidate)) continue
    seen.add(candidate)
    next.push(candidate)
  }
  return next
}

export function planBatchProxySnapshots(
  choices: readonly string[],
  count: number,
  source: ProxySource | null | undefined,
  proxies: readonly BrowserProxyEntry[],
  capabilities: Pick<BrowserCapabilities, 'manualProxy' | 'proxyPlugin'>,
): ProxySnapshot[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('批量创建数量无效')
  }
  const list = choices.filter(Boolean)
  if (list.length === 0) {
    return Array.from({ length: count }, () => profileProxyBinding(null))
  }
  if (list.includes('__template')) {
    if (list.length > 1) {
      throw new Error('不能同时混用配置模板代理与多选代理')
    }
    const inherited = batchProxySnapshot('__template', source, proxies, capabilities)
    return Array.from({ length: count }, () => structuredClone(inherited))
  }
  if (new Set(list).size !== list.length) {
    throw new Error('所选代理包含重复项')
  }
  if (list.length > count) {
    throw new Error(`所选代理数量（${list.length}）超过创建数量（${count}）`)
  }
  const resolved = list.map((choice) =>
    batchProxySnapshot(choice, source, proxies, capabilities),
  )
  return Array.from({ length: count }, (_, index) =>
    structuredClone(resolved[index % resolved.length]!),
  )
}
