import { beforeEach, expect, it, vi } from 'vitest'
import { nativeApi } from '../../../raccoon/api'
import { callPlugin } from '../../../raccoon/plugins/call'
import { listAllProxies, proxyPoolApi } from '../../../raccoon/plugins/proxy-pool/api'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import {
  EMPTY_QUERY,
  PROXY_PLUGIN_ID,
  type ProxyQuery,
  type ProxyRow,
} from '../../../raccoon/plugins/proxy-pool/model'

vi.mock('../../../raccoon/plugins/call', () => ({ callPlugin: vi.fn() }))
vi.mock('../../../raccoon/api', () => ({ nativeApi: { call: vi.fn() } }))
vi.mock('../../../raccoon/runtime', () => ({ isNativeRaccoon: vi.fn(() => false) }))

function row(id: number): ProxyRow {
  return {
    id: String(id),
    name: `代理 ${id}`,
    host: `proxy-${id}.example.test`,
    port: 8000,
    schemes: ['http'],
    username: 'fixture',
    enabled: true,
    udp: false,
    hasPassword: false,
    password: null,
    groupId: null,
    checkStatus: 'unknown',
    checkedScheme: null,
    checkedAt: null,
    exitIp: null,
    previousExitIp: null,
    previousExitIpCheckedAt: null,
    exitIpChanged: false,
    geo: null,
    reputation: null,
    latencyMs: null,
    checkError: null,
  }
}

const page = (
  offset: number,
  limit: number,
  total: number,
  parse: (value: unknown) => unknown,
) => parse({
  total,
  offset,
  limit,
  items: Array.from(
    { length: Math.max(0, Math.min(limit, total - offset)) },
    (_, index) => row(offset + index + 1),
  ),
})

beforeEach(() => {
  vi.mocked(callPlugin).mockReset()
  vi.mocked(nativeApi.call).mockReset()
  vi.mocked(isNativeRaccoon).mockReturnValue(false)
})

it('reads every page of the filtered inventory', async () => {
  vi.mocked(callPlugin).mockImplementation(async (
    _id,
    _capability,
    method,
    payload,
    parse,
  ) => {
    if (method !== 'proxy.list') throw new Error(`unexpected method ${method}`)
    const query = payload as ProxyQuery
    return page(query.offset, query.limit, 501, parse) as never
  })

  const items = await listAllProxies(
    { ...EMPTY_QUERY, keyword: '代理' },
    { advanced: true },
  )

  expect(items).toHaveLength(501)
  expect(items.at(-1)?.id).toBe('501')
  expect(vi.mocked(callPlugin).mock.calls.map(([, , , payload]) => {
    const query = payload as ProxyQuery
    return [query.offset, query.limit, query.keyword]
  })).toEqual([
    [0, 500, '代理'],
    [500, 500, '代理'],
  ])
})

it('rejects a snapshot that changes between pages', async () => {
  vi.mocked(callPlugin).mockImplementation(async (
    _id,
    _capability,
    method,
    payload,
    parse,
  ) => {
    if (method !== 'proxy.list') throw new Error(`unexpected method ${method}`)
    const query = payload as ProxyQuery
    return page(query.offset, query.limit, query.offset === 0 ? 501 : 502, parse) as never
  })

  await expect(listAllProxies()).rejects.toThrow('库存读取期间发生变化')
})

it('queries browser_plugin_proxy_usage in native mode and returns empty in preview', async () => {
  await expect(proxyPoolApi.usage([7])).resolves.toEqual([])
  expect(nativeApi.call).not.toHaveBeenCalled()

  vi.mocked(isNativeRaccoon).mockReturnValue(true)
  vi.mocked(nativeApi.call).mockResolvedValue([
    {
      id: 'p-1',
      name: 'Shop 1',
      connectionId: 'conn-1',
      endpoint: 7,
      followsDefault: false,
    },
  ])
  await expect(proxyPoolApi.usage([7])).resolves.toEqual([
    {
      id: 'p-1',
      name: 'Shop 1',
      connectionId: 'conn-1',
      endpoint: 7,
      followsDefault: false,
    },
  ])
  expect(nativeApi.call).toHaveBeenCalledWith('browser_plugin_proxy_usage', {
    pluginId: PROXY_PLUGIN_ID,
    endpoints: [7],
  })
})
