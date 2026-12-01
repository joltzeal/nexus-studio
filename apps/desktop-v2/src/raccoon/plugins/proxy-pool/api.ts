import { nativeApi } from '../../api'
import { isNativeRaccoon } from '../../runtime'
import { callPlugin } from '../call'
import { invalidateProxyPoolCache } from './pool-cache'
import {
  PROXY_PLUGIN_ID,
  EMPTY_QUERY,
  type ProxyInput,
  type ProxyQuery,
  type ProxyRow,
  type ReputationSource,
  type Scheme,
  type SubscriptionInput,
} from './model'
import {
  array,
  boolean,
  integer,
  object,
  parseConfig,
  parseFacets,
  parseList,
  parseProxy,
  parseSubscription,
  text,
} from './parse'

const call = <T>(
  method: string,
  payload: unknown,
  parse: (value: unknown) => T,
  deadlineMs?: number,
) => callPlugin(PROXY_PLUGIN_ID, 'proxy.provider', method, payload, parse, deadlineMs)

const LIST_PAGE_SIZE = 500

const selection = (ids: string[]) =>
  ids.map((id) => {
    const numeric = Number(id)
    if (!Number.isSafeInteger(numeric) || numeric < 1) throw new Error('代理标识无效')
    return numeric
  })
const batch = (value: unknown) => {
  const row = object(value)
  return {
    requested: integer(row.requested),
    created: integer(row.created),
    duplicates: integer(row.duplicates),
    merged: integer(row.merged),
  }
}

export type PluginProxyUsage = {
  id: string
  name: string
  connectionId: string
  endpoint: number | null
  followsDefault: boolean
}

export const proxyPoolApi = {
  usage: async (endpoints: number[]): Promise<PluginProxyUsage[]> => {
    const checked = endpoints.map((endpoint) => integer(endpoint, 1))
    if (checked.length === 0 || !isNativeRaccoon()) return []
    const value = await nativeApi.call('browser_plugin_proxy_usage', {
      pluginId: PROXY_PLUGIN_ID,
      endpoints: checked,
    })
    return array(value, (item) => {
      const row = object(item)
      return {
        id: text(row.id),
        name: text(row.name),
        connectionId: text(row.connectionId),
        endpoint:
          row.endpoint === null || row.endpoint === undefined
            ? null
            : integer(row.endpoint, 1),
        followsDefault: boolean(row.followsDefault),
      }
    })
  },
  get: (endpoint: number) =>
    call('proxy.get', { id: endpoint }, (value) => {
      const result = parseProxy(value)
      if (result.id !== String(endpoint)) throw new Error('代理池端点返回无效')
      return result
    }),
  list: async (query: ProxyQuery, options: { advanced?: boolean } = {}) => {
    // A plugin from before `proxy.facets` has a strict list input: send only
    // the fields it knows instead of rejecting the page while it updates.
    const payload = options.advanced === true
      ? query
      : {
          keyword: query.keyword,
          scheme: query.scheme,
          enabled: query.enabled,
          groupId: query.groupId,
          ungrouped: query.ungrouped,
          limit: query.limit,
          offset: query.offset,
        }
    const result = await call('proxy.list', payload, parseList)
    if (result.offset !== query.offset || result.limit !== query.limit)
      throw new Error('代理池分页返回无效')
    return result
  },
  facets: () => call('proxy.facets', {}, parseFacets),
  groups: () =>
    call('proxy.groups.list', {}, (value) =>
      array(object(value).items, (item) => {
        const row = object(item)
        return {
          id: integer(row.id, 1),
          name: text(row.name),
          createdAt: text(row.createdAt),
        }
      }),
    ),
  createGroup: async (name: string) => {
    const result = await call('proxy.groups.create', { name }, (value) => {
      const row = object(value)
      return {
        id: integer(row.id, 1),
        name: text(row.name),
        createdAt: text(row.createdAt),
      }
    })
    invalidateProxyPoolCache()
    return result
  },
  create: async (input: ProxyInput) => {
    const result = await call('proxy.create', input, parseProxy)
    invalidateProxyPoolCache()
    return result
  },
  update: async (id: string, input: ProxyInput) => {
    const result = await call('proxy.update', { id: selection([id])[0], ...input }, parseProxy)
    invalidateProxyPoolCache()
    return result
  },
  remove: async (ids: string[]) => {
    const deleted = await call('proxy.delete', { ids: selection(ids) }, (value) =>
      integer(object(value).deleted),
    )
    invalidateProxyPoolCache()
    return deleted
  },
  import: async (proxyUrls: string, groupId: number | null) => {
    const result = await call('proxy.import', { proxyUrls, groupId }, batch)
    invalidateProxyPoolCache()
    return result
  },
  check: async (id: string, scheme: Scheme | null) => {
    const result = await call(
      'proxy.check',
      { id: selection([id])[0], scheme, singleSchemeFallback: false },
      (value) => {
        const row = object(value)
        if (row.id !== id) throw new Error('代理检测返回标识无效')
        return {
          ok: boolean(row.ok),
          saved: boolean(row.saved),
          row: row.row === undefined || row.row === null ? null : parseProxy(row.row),
        }
      },
      60_000,
    )
    if (result.saved) invalidateProxyPoolCache()
    return result
  },
  exportUrls: (ids: string[], preferredScheme: Scheme | null) =>
    call('proxy.exportUrls', { ids: selection(ids), preferredScheme }, (value) => {
      const row = object(value)
      const urls = array(row.urls, text)
      const count = integer(row.count)
      if (count !== urls.length) throw new Error('代理 URL 返回数量无效')
      return { urls, count, requiresSecret: boolean(row.requiresSecret) }
    }),
  config: () => call('proxy.config.get', {}, parseConfig),
  saveConfig: async (input: {
    defaultEndpointId: string | null
    riskEnabled: boolean
    riskSource?: ReputationSource
    riskCacheSeconds: number
    riskApiKey?: string
  }) => {
    const result = await call(
      'proxy.config.set',
      {
        ...input,
        defaultEndpointId:
          input.defaultEndpointId === null
            ? null
            : selection([input.defaultEndpointId])[0],
      },
      parseConfig,
    )
    invalidateProxyPoolCache()
    return result
  },
  subscriptions: () =>
    call('proxy.subscriptions.list', {}, (value) =>
      array(object(value).items, parseSubscription),
    ),
  createSubscription: (input: SubscriptionInput) =>
    call('proxy.subscriptions.create', input, parseSubscription),
  deleteSubscription: (id: string) =>
    call('proxy.subscriptions.delete', { id: selection([id])[0] }, (value) =>
      integer(object(value).deleted),
    ),
  appendSubscription: (id: string, ids: string[]) =>
    call(
      'proxy.subscriptions.append',
      { id: selection([id])[0], ids: selection(ids) },
      (value) => {
        const row = object(value)
        return {
          added: integer(row.addedCount),
          duplicates: integer(row.duplicateCount),
          total: integer(row.memberCount),
        }
      },
    ),
  previewSubscription: (id: string) =>
    call('proxy.subscriptions.preview', { id: selection([id])[0] }, (value) => {
      const row = object(value)
      if (row.redacted !== true) throw new Error('订阅预览未脱敏，已阻止显示')
      return {
        yaml: text(row.yaml),
        nodeCount: integer(row.nodeCount),
        excludedCount: integer(row.excludedCount),
      }
    }),
  exportSubscription: (id: string) =>
    call('proxy.subscriptions.export', { id: selection([id])[0] }, (value) => {
      const row = object(value)
      return {
        handle: text(row.handle),
        bytes: integer(row.bytes),
        nodeCount: integer(row.nodeCount),
        filename: text(row.filename),
      }
    }),
}

export async function listAllProxies(
  query: ProxyQuery = EMPTY_QUERY,
  options: { advanced?: boolean } = {},
) {
  const items: ProxyRow[] = []
  let offset = 0
  let total = 0
  for (;;) {
    const page = await proxyPoolApi.list(
      { ...query, offset, limit: LIST_PAGE_SIZE },
      options,
    )
    if (offset === 0) total = page.total
    else if (page.total !== total)
      throw new Error('代理池库存读取期间发生变化，请刷新重试')
    items.push(...page.items)
    offset += page.items.length
    if (offset >= total) break
    if (page.items.length === 0) throw new Error('代理池库存读取不完整，请刷新重试')
  }
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new Error('代理池库存读取期间发生变化，请刷新重试')
  return items
}
