import type { BrowserWindow, CreateBrowserWindowInput } from '@nexus/contracts/browser'
import { PROXY_PLUGIN_ID } from './plugins/proxy-pool/model.ts'

const poolPrefix = 'plugin:studio.proxy-pool:'
const legacyPoolPrefix = '\u0000proxy-pool:'

export const poolDefaultChoice = 'plugin:studio.proxy-pool:default'

export type ProfileProxyBinding = Pick<
  CreateBrowserWindowInput,
  'proxyMode' | 'proxyId' | 'proxy' | 'proxyPlugin' | 'proxyEndpoint'
>

export function poolProxyChoice(endpoint: string | number) {
  const id = Number(endpoint)
  if (!Number.isSafeInteger(id) || id < 1 || String(id) !== String(endpoint))
    throw new Error('代理池端点标识无效')
  return `${poolPrefix}${id}`
}

export function poolProxyEndpoint(choice: string | null | undefined): number | null {
  if (!choice || choice === poolDefaultChoice) return null
  const endpoint = choice.startsWith(poolPrefix)
    ? choice.slice(poolPrefix.length)
    : choice.startsWith(legacyPoolPrefix)
      ? choice.slice(legacyPoolPrefix.length)
      : null
  if (endpoint === null) return null
  poolProxyChoice(endpoint)
  return Number(endpoint)
}

export function isPoolProxyChoice(choice: string | null | undefined): boolean {
  return choice === poolDefaultChoice || poolProxyEndpoint(choice) !== null
}

export function profileProxyChoice(profile: BrowserWindow): string | null {
  if (profile.proxyMode === 'direct' || profile.proxyMode === 'provider') return null
  if (profile.proxyMode === 'plugin' && profile.proxyPlugin === PROXY_PLUGIN_ID) {
    return profile.proxyEndpoint !== null
      ? poolProxyChoice(profile.proxyEndpoint)
      : poolDefaultChoice
  }
  return profile.proxyId ?? null
}

export function profileProxyBinding(
  choice: string | null,
  previous?: BrowserWindow | null,
): ProfileProxyBinding {
  if (previous && choice === profileProxyChoice(previous)) {
    return {
      proxyMode: previous.proxyMode,
      proxyId: previous.proxyId ?? null,
      proxy: previous.proxy,
      proxyPlugin: previous.proxyPlugin,
      proxyEndpoint: previous.proxyEndpoint,
    }
  }
  if (choice === poolDefaultChoice) {
    return {
      proxyMode: 'plugin',
      proxyId: null,
      proxy: null,
      proxyPlugin: PROXY_PLUGIN_ID,
      proxyEndpoint: null,
    }
  }
  const endpoint = poolProxyEndpoint(choice)
  return {
    proxyMode: endpoint !== null ? 'plugin' : choice ? 'manual' : 'direct',
    proxyId: endpoint === null ? choice || null : null,
    proxy: null,
    proxyPlugin: endpoint !== null ? PROXY_PLUGIN_ID : null,
    proxyEndpoint: endpoint,
  }
}
