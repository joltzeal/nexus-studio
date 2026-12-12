import { useEffect } from 'react'
import { create } from 'zustand'
import type {
  ProviderAccount,
  ProviderSubscription,
  ProxySiteDefinition,
} from '@nexus/plugin-contracts/proxy-pool'
import { usePluginCatalog } from '../catalog'
import { isNativeRaccoon } from '../../runtime'
import { proxyPoolApi } from './api'
import { EMPTY_QUERY, PROXY_PLUGIN_ID, type ProxyRow } from './model'
import { proxySiteApi } from './providers'

const PAGE_SIZE = 200

export const KNOWN_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  decodo: 'Decodo',
  webshare: 'Webshare',
}

export function resolveProviderDisplayName(
  providerId: string,
  providersById?: ReadonlyMap<string, ProxySiteDefinition>,
): string {
  const fromDef = providersById?.get(providerId)?.name
  if (fromDef) return fromDef
  const known = KNOWN_PROVIDER_NAMES[providerId]
  if (known) return known
  return providerId ? providerId[0]!.toUpperCase() + providerId.slice(1) : providerId
}

export function usePoolRuntimeSession() {
  return usePluginCatalog(({ plugins }) => {
    const plugin = plugins.find((item) => item.id === PROXY_PLUGIN_ID)
    if (
      !isNativeRaccoon() ||
      !plugin?.enabled ||
      plugin.state !== 'running' ||
      !plugin.capabilities.includes('proxy.provider') ||
      !plugin.granted.includes('proxy.provider') ||
      !['proxy.list', 'proxy.get', 'proxy.resolve'].every((method) =>
        plugin.methods.includes(method),
      )
    ) {
      return null
    }
    return JSON.stringify([
      plugin.version,
      plugin.installation,
      plugin.runtimeGeneration,
      plugin.methods.includes('proxy.groups.list'),
      plugin.methods.includes('proxy.config.get'),
      plugin.methods.includes('proxy.providers.list'),
      plugin.methods.includes('proxy.providerAccounts.list'),
      plugin.methods.includes('proxy.providerSubscriptions.list'),
    ])
  })
}

type ProxyPoolCacheState = {
  revision: number
  key: string | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  endpointsById: ReadonlyMap<string, ProxyRow>
  groupsById: ReadonlyMap<string, string>
  providersById: ReadonlyMap<string, ProxySiteDefinition>
  accountsById: ReadonlyMap<string, ProviderAccount>
  subscriptionsById: ReadonlyMap<string, ProviderSubscription>
  defaultEndpointId: string | null
}

const EMPTY_ENDPOINTS = new Map<string, ProxyRow>()
const EMPTY_GROUPS = new Map<string, string>()
const EMPTY_PROVIDERS = new Map<string, ProxySiteDefinition>()
const EMPTY_ACCOUNTS = new Map<string, ProviderAccount>()
const EMPTY_SUBSCRIPTIONS = new Map<string, ProviderSubscription>()

export const useProxyPoolCache = create<ProxyPoolCacheState>(() => ({
  revision: 0,
  key: null,
  status: 'idle',
  endpointsById: EMPTY_ENDPOINTS,
  groupsById: EMPTY_GROUPS,
  providersById: EMPTY_PROVIDERS,
  accountsById: EMPTY_ACCOUNTS,
  subscriptionsById: EMPTY_SUBSCRIPTIONS,
  defaultEndpointId: null,
}))

let inflightKey: string | null = null
let inflightPromise: Promise<void> | null = null

export function invalidateProxyPoolCache() {
  inflightKey = null
  inflightPromise = null
  useProxyPoolCache.setState((state) => ({
    revision: state.revision + 1,
    key: null,
    status: 'idle',
  }))
}

export function ensureProxyPoolCacheLoaded(session: string | null): Promise<void> {
  if (!session) return Promise.resolve()
  const state = useProxyPoolCache.getState()
  const targetKey = `${session}#${state.revision}`
  if (state.key === targetKey && state.status === 'ready') {
    return Promise.resolve()
  }
  if (inflightKey === targetKey && inflightPromise) {
    return inflightPromise
  }

  const plugin = usePluginCatalog
    .getState()
    .plugins.find((item) => item.id === PROXY_PLUGIN_ID)
  const methods = new Set(plugin?.methods ?? [])

  inflightKey = targetKey
  useProxyPoolCache.setState({ key: targetKey, status: 'loading' })

  const run = (async () => {
    try {
      const groupsPromise =
        methods.has('proxy.groups.list') && typeof proxyPoolApi.groups === 'function'
          ? proxyPoolApi.groups().catch(() => [])
          : Promise.resolve([])
      const configPromise =
        methods.has('proxy.config.get') && typeof proxyPoolApi.config === 'function'
          ? proxyPoolApi.config().catch(() => null)
          : Promise.resolve(null)
      const providersPromise =
        methods.has('proxy.providers.list') && typeof proxySiteApi.providers === 'function'
          ? proxySiteApi.providers().catch(() => [])
          : Promise.resolve([])
      const accountsPromise =
        methods.has('proxy.providerAccounts.list') &&
        typeof proxySiteApi.accounts === 'function'
          ? proxySiteApi.accounts().catch(() => [])
          : Promise.resolve([])
      const subscriptionsPromise =
        methods.has('proxy.providerSubscriptions.list') &&
        typeof proxySiteApi.subscriptions === 'function'
          ? proxySiteApi.subscriptions().catch(() => [])
          : Promise.resolve([])

      const endpoints = new Map<string, ProxyRow>()
      let end = Number.POSITIVE_INFINITY
      for (let offset = 0; offset < end; offset += PAGE_SIZE) {
        const page = await proxyPoolApi.list({
          ...EMPTY_QUERY,
          limit: PAGE_SIZE,
          offset,
        })
        end = Math.min(end, page.total)
        for (const item of page.items) {
          endpoints.set(item.id, item)
        }
        if (offset + PAGE_SIZE >= end || page.items.length === 0) break
      }

      const [groups, config, providers, accounts, subscriptions] = await Promise.all([
        groupsPromise,
        configPromise,
        providersPromise,
        accountsPromise,
        subscriptionsPromise,
      ])

      if (inflightKey !== targetKey) return
      useProxyPoolCache.setState({
        key: targetKey,
        status: 'ready',
        endpointsById: endpoints,
        groupsById: new Map(groups.map((item) => [String(item.id), item.name])),
        providersById: new Map(providers.map((item) => [item.id, item])),
        accountsById: new Map(accounts.map((item) => [item.id, item])),
        subscriptionsById: new Map(subscriptions.map((item) => [item.id, item])),
        defaultEndpointId: config?.defaultEndpointId ?? null,
      })
    } catch {
      if (inflightKey !== targetKey) return
      useProxyPoolCache.setState({ key: targetKey, status: 'error' })
    } finally {
      if (inflightKey === targetKey) {
        inflightPromise = null
      }
    }
  })()

  inflightPromise = run
  return run
}

export function useEnsureProxyPoolCache(enabled = true) {
  const session = usePoolRuntimeSession()
  const revision = useProxyPoolCache((state) => state.revision)
  useEffect(() => {
    if (!enabled || !session) return
    void ensureProxyPoolCacheLoaded(session)
  }, [enabled, revision, session])
  return session
}
