import { mapsBuildKey } from './build-config.ts'
import {
  ADDRESS_PLUGIN_ID,
  ADDRESS_CAPABILITY,
  addressKey,
  type Address,
  type Profile,
  type SavedProfile,
} from './model.ts'
import {
  bool,
  integer,
  invalid,
  object,
  parseAddress,
  parseCatalog,
  parseProfile,
  parseSaved,
  parseSavedPage,
  text,
} from './parse.ts'

type Rpc = <T>(
  id: string,
  capability: string,
  method: string,
  payload: unknown,
  parse: (value: unknown) => T,
) => Promise<T>
export function createAddressApi(call: Rpc) {
  const request = <T>(method: string, payload: unknown, parse: (value: unknown) => T) =>
    call(ADDRESS_PLUGIN_ID, ADDRESS_CAPABILITY, method, payload, parse)
  return {
    catalog: () => request('address.catalog', {}, parseCatalog),
    config: () =>
      request('address.config.get', {}, (value) => {
        const row = object(value)
        const hasApiKey = bool(row.hasApiKey)
        const storageDurable = bool(row.storageDurable)
        const apiKey =
          row.apiKey === null || row.apiKey === undefined
            ? null
            : mapsBuildKey(row.apiKey)
        if (hasApiKey && apiKey === null) throw invalid()
        return { hasApiKey, apiKey, storageDurable }
      }),
    profile: (address: Address) => {
      const input = parseAddress(address)
      if (input.source !== 'map') throw new Error('请在地图上选择地址')
      return request('address.profile', { address: input }, (value) => {
        const profile = parseProfile(object(value).item)
        if (profile.source !== 'map' || addressKey(profile) !== addressKey(input))
          throw invalid()
        return profile
      })
    },
    list: (query = '', page = 1) =>
      request('address.saved.list', { query, page, pageSize: 20 }, (value) => {
        const result = parseSavedPage(value)
        if (
          result.pageSize !== 20 ||
          result.page !== Math.min(page, Math.max(1, Math.ceil(result.total / 20)))
        )
          throw invalid()
        return result
      }),
    async listAll(query = '') {
      const first = await this.list(query, 1)
      const items = [...first.items]
      const seen = new Set(items.map((item) => item.id))
      const pages = Math.max(1, Math.ceil(first.total / first.pageSize))
      for (let page = 2; page <= pages; page += 1) {
        const next = await this.list(query, page)
        if (
          next.total !== first.total ||
          next.storageDurable !== first.storageDurable
        )
          throw new Error('已保存地址在读取期间发生变化，请刷新重试')
        for (const item of next.items) {
          if (seen.has(item.id)) throw invalid()
          seen.add(item.id)
          items.push(item)
        }
      }
      return {
        items,
        total: first.total,
        storageDurable: first.storageDurable,
      }
    },
    save: (profile: Profile | SavedProfile) => {
      const input = parseProfile(profile)
      return request('address.saved.save', { profile: input }, (value) => {
        const row = object(value)
        const item = parseSaved(row.item)
        const created = bool(row.created)
        if (addressKey(item) !== addressKey(input) || (created && item.id !== input.id))
          throw invalid()
        return { item, created, storageDurable: bool(row.storageDurable) }
      })
    },
    remove: (id: string) =>
      request('address.saved.remove', { id }, (value) => ({
        removed: bool(object(value).removed),
      })),
    csv: (items: Profile[]) =>
      request('address.csv', { items: items.map(parseProfile) }, (value) => {
        const row = object(value)
        if (integer(row.count, 1, 50) !== items.length) throw invalid()
        return text(row.text, 256 * 1024, 1)
      }),
    export: (items: Profile[]) =>
      request('address.export', { items: items.map(parseProfile) }, (value) => {
        const row = object(value)
        if (integer(row.count, 1, 50) !== items.length) throw invalid()
        return text(row.path, 4096, 1)
      }),
  }
}
