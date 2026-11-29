import type { ProxyEndpointOrigin, ProxyIpObservation } from '@nexus/plugin-contracts/proxy-pool'

export const PROXY_PLUGIN_ID = 'studio.proxy-pool'
export const SCHEMES = ['http', 'https', 'socks5', 'socks5h'] as const
export type Scheme = (typeof SCHEMES)[number]
export const REPUTATION_SOURCES = ['proxycheck.io', 'ippure'] as const
export type ReputationSource = (typeof REPUTATION_SOURCES)[number]

export type Geo = {
  status: string
  country: string | null
  countryCode: string | null
  region: string | null
  city: string | null
  postalCode: string | null
  timezone: string | null
  isp: string | null
  error: string | null
}
export type Reputation = {
  status: string
  source: string | null
  confidence: number | null
  tor: boolean | null
  compromised: boolean | null
  scraper: boolean | null
  residential: boolean | null
  broadcast: boolean | null
  checkedAt: string | null
  cached: boolean
  risk: number | null
  proxy: boolean | null
  vpn: boolean | null
  hosting: boolean | null
  networkType: string | null
  provider: string | null
  asn: string | null
  error: string | null
}
export type ProxyRow = {
  id: string
  origin?: ProxyEndpointOrigin | null
  name: string
  groupId: string | null
  schemes: Scheme[]
  host: string
  port: number
  username: string
  enabled: boolean
  udp: boolean
  hasPassword: boolean
  /** Plaintext saved password, returned by the private plugin for display and copy. */
  password: string | null
  checkStatus: 'unknown' | 'ok' | 'failed'
  checkedScheme: Scheme | null
  checkedAt: string | null
  exitIp: string | null
  exitIpCheckedAt?: string | null
  previousExitIp: string | null
  previousExitIpCheckedAt: string | null
  ipHistory?: ProxyIpObservation[]
  exitIpChanged: boolean
  geo: Geo | null
  reputation: Reputation | null
  latencyMs: number | null
  checkError: string | null
}
export type ProxyGroup = { id: number; name: string; createdAt: string }
export type ProxyConfig = {
  defaultEndpointId: string | null
  risk: {
    enabled: boolean
    source: ReputationSource
    cacheSeconds: number
    hasApiKey: boolean
  }
}
export type ProxyQuery = {
  keyword: string
  scheme: Scheme | null
  enabled: boolean | null
  groupId: number | null
  ungrouped: boolean
  countryCode: string | null
  city: string | null
  postalCode: string | null
  isp: string | null
  asn: string | null
  networkType: string | null
  isProxy: boolean | null
  isVpn: boolean | null
  isHosting: boolean | null
  isTor: boolean | null
  scoreMin: number | null
  scoreMax: number | null
  limit: number
  offset: number
}
export const EMPTY_QUERY: ProxyQuery = {
  keyword: '',
  scheme: null,
  enabled: null,
  groupId: null,
  ungrouped: false,
  countryCode: null,
  city: null,
  postalCode: null,
  isp: null,
  asn: null,
  networkType: null,
  isProxy: null,
  isVpn: null,
  isHosting: null,
  isTor: null,
  scoreMin: null,
  scoreMax: null,
  limit: 50,
  offset: 0,
}
export type ProxyFacet = {
  value: string
  label: string
  count: number
  hint?: string | null
}
export type ProxyFacets = {
  countries: ProxyFacet[]
  cities: ProxyFacet[]
  postalCodes: ProxyFacet[]
  isps: ProxyFacet[]
  asns: ProxyFacet[]
  networkTypes: ProxyFacet[]
}
export const EMPTY_FACETS: ProxyFacets = {
  countries: [],
  cities: [],
  postalCodes: [],
  isps: [],
  asns: [],
  networkTypes: [],
}
export type ProxyInput = {
  name: string
  host: string
  port: number
  schemes: Scheme[]
  username: string
  password?: string
  enabled: boolean
  udp: boolean
  groupId: number | null
}
export type BatchResult = {
  requested: number
  created: number
  duplicates: number
  merged: number
}
export type Subscription = {
  id: string
  name: string
  enabled: boolean
  sourceMode: 'selected' | 'groups'
  groupName: string
  includeDirect: boolean
  preferredScheme: Scheme | null
  memberCount: number
  createdAt: string
  updatedAt: string
}
export type SubscriptionInput = {
  name: string
  enabled: boolean
  sourceMode: 'selected' | 'groups'
  proxyIds: number[]
  groupIds: number[]
  groupName: string
  includeDirect: boolean
  preferredScheme: Scheme | null
}

export function addressOf(row: Pick<ProxyRow, 'host' | 'port'>) {
  return `${row.host.includes(':') ? `[${row.host}]` : row.host}:${row.port}`
}

export function dateTime(value: string | null) {
  if (!value) return '未检测'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '时间未知'
    : date.toLocaleString('zh-CN', { hour12: false })
}

export function reputationSourceLabel(source: string | null | undefined) {
  return source || '未知来源'
}

export function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : '操作失败，请重试'
}

export function activeFilterCount(query: ProxyQuery) {
  return [
    query.keyword !== '',
    query.scheme !== null,
    query.enabled !== null,
    query.groupId !== null || query.ungrouped,
    query.countryCode !== null,
    query.city !== null,
    query.postalCode !== null,
    query.isp !== null,
    query.asn !== null,
    query.networkType !== null,
    query.isProxy !== null,
    query.isVpn !== null,
    query.isHosting !== null,
    query.isTor !== null,
    query.scoreMin !== null || query.scoreMax !== null,
  ].filter(Boolean).length
}

/** The exit score is the inverse of the provider's risk score: 100 is clean. */
export function exitScore(reputation: Reputation | null | undefined): number | null {
  if (reputation?.status !== 'ok' || reputation.risk === null) return null
  return Math.max(0, Math.min(100, 100 - reputation.risk))
}

export function scoreTone(score: number | null): 'success' | 'warning' | 'error' | 'gray' {
  if (score === null) return 'gray'
  return score >= 80 ? 'success' : score >= 50 ? 'warning' : 'error'
}

export type FacetFilter = {
  countryCode: string | null
  city: string | null
  postalCode: string | null
  isp: string | null
  asn: string | null
  networkType: string | null
  isProxy: boolean | null
  isVpn: boolean | null
  isHosting: boolean | null
  isTor: boolean | null
  scoreMin: number | null
  scoreMax: number | null
}

export const EMPTY_FACET_FILTER: FacetFilter = {
  countryCode: null,
  city: null,
  postalCode: null,
  isp: null,
  asn: null,
  networkType: null,
  isProxy: null,
  isVpn: null,
  isHosting: null,
  isTor: null,
  scoreMin: null,
  scoreMax: null,
}

export function facetFilterCount(query: Pick<ProxyQuery, keyof FacetFilter>): number {
  return [
    query.countryCode !== null,
    query.city !== null,
    query.postalCode !== null,
    query.isp !== null,
    query.asn !== null,
    query.networkType !== null,
    query.isProxy !== null,
    query.isVpn !== null,
    query.isHosting !== null,
    query.isTor !== null,
    query.scoreMin !== null || query.scoreMax !== null,
  ].filter(Boolean).length
}

/** Facets for the preview and for an older plugin without `proxy.facets`. */
export function deriveFacets(rows: readonly ProxyRow[]): ProxyFacets {
  const facets: ProxyFacets = {
    countries: [],
    cities: [],
    postalCodes: [],
    isps: [],
    asns: [],
    networkTypes: [],
  }
  const add = (
    list: ProxyFacet[],
    value: string | null | undefined,
    label: string | null | undefined,
    hint?: string | null,
  ) => {
    const key = value?.trim()
    if (!key) return
    const existing = list.find((item) => item.value === key)
    if (existing) {
      existing.count += 1
      return
    }
    list.push({ value: key, label: label?.trim() || key, count: 1, hint: hint ?? null })
  }
  for (const row of rows) {
    add(facets.countries, row.geo?.countryCode, row.geo?.country, row.geo?.countryCode)
    add(facets.cities, row.geo?.city, row.geo?.city, row.geo?.countryCode)
    add(facets.postalCodes, row.geo?.postalCode, row.geo?.postalCode, row.geo?.city)
    add(facets.isps, row.geo?.isp ?? row.reputation?.provider, row.geo?.isp ?? row.reputation?.provider, row.reputation?.asn)
    add(facets.asns, row.reputation?.asn, row.reputation?.asn, row.reputation?.provider)
    add(facets.networkTypes, row.reputation?.networkType, row.reputation?.networkType, null)
  }
  for (const list of Object.values(facets)) {
    list.sort((left, right) => right.count - left.count || left.label.localeCompare(right.label))
  }
  return facets
}
