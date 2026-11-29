import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, parseFacets, parseList, parseProxy } from './parse.ts'

const row = {
  id: '1',
  name: 'Test endpoint',
  groupId: null,
  schemes: ['http'],
  host: 'proxy.example.com',
  port: 8080,
  username: '',
  enabled: true,
  udp: true,
  hasPassword: false,
  password: null,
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

test('rejects malformed endpoint IDs, schemes and status values before rendering', () => {
  assert.equal(parseProxy(row).id, '1')
  for (const patch of [
    { id: '1e3' },
    { port: 65536 },
    { schemes: [] },
    { checkStatus: 'ready' },
    { enabled: 'true' },
  ]) {
    assert.throws(() => parseProxy({ ...row, ...patch }))
  }
})

test('rejects duplicate and missing inventory pages while permitting an empty last page after deletion', () => {
  assert.throws(() => parseList({ total: 2, limit: 50, offset: 0, items: [] }))
  assert.throws(() => parseList({ total: 2, limit: 50, offset: 0, items: [row, row] }))
  assert.equal(parseList({ total: 0, limit: 50, offset: 50, items: [] }).items.length, 0)
})

test('keeps the plaintext password available for display and copy', () => {
  assert.equal(parseProxy({ ...row, hasPassword: true, password: 'fixture-pass' }).password, 'fixture-pass')
  assert.equal(parseProxy(row).password, null)
  assert.equal(parseProxy(row).reputation, null)
  assert.throws(() =>
    parseConfig({
      defaultEndpointId: '1',
      risk: {
        enabled: true,
        source: 'proxycheck.io',
        cacheSeconds: -1,
        hasApiKey: false,
      },
    }),
  )
  assert.equal(
    parseConfig({
      defaultEndpointId: null,
      risk: { enabled: true, cacheSeconds: 3600, hasApiKey: false },
    }).risk.source,
    'proxycheck.io',
  )
  assert.equal(
    parseConfig({
      defaultEndpointId: null,
      risk: {
        enabled: true,
        source: 'ippure',
        cacheSeconds: 3600,
        hasApiKey: false,
      },
    }).risk.source,
    'ippure',
  )
})

test('preserves provider origin on inventory endpoints and validates its identifiers', () => {
  const origin = {
    accountId: '23d4283e-3867-445e-b54e-ba78240ab051',
    subscriptionId: '9784c74b-fcbc-46d9-b65d-f74dbdbb0dfc',
  }
  assert.deepEqual(parseProxy({ ...row, origin }).origin, origin)
  assert.equal(parseProxy({ ...row, origin: null }).origin, null)
  assert.throws(() => parseProxy({ ...row, origin: { ...origin, accountId: '7' } }))
})

test('parses postal code, timezone and security flags from the plugin', () => {
  const parsed = parseProxy({
    ...row,
    geo: {
      status: 'ok',
      country: 'Germany',
      countryCode: 'DE',
      region: 'Berlin',
      city: 'Berlin',
      postalCode: '10115',
      timezone: 'Europe/Berlin',
      isp: 'Berlin Fiber',
      error: null,
    },
    reputation: {
      status: 'ok',
      source: 'proxycheck.io',
      confidence: 92,
      residential: null,
      broadcast: null,
      tor: false,
      compromised: false,
      scraper: false,
      checkedAt: '2026-11-24T00:00:00.000Z',
      cached: false,
      risk: 4,
      proxy: true,
      vpn: false,
      hosting: false,
      networkType: 'Residential',
      provider: 'Berlin Fiber',
      asn: 'AS64500',
      error: null,
    },
  })
  assert.equal(parsed.geo?.postalCode, '10115')
  assert.equal(parsed.geo?.timezone, 'Europe/Berlin')
  assert.equal(parsed.reputation?.tor, false)
  assert.equal(parsed.reputation?.confidence, 92)
})

test('parses ippure-specific risk traits', () => {
  const parsed = parseProxy({
    ...row,
    reputation: {
      status: 'ok',
      source: 'ippure',
      confidence: null,
      tor: null,
      compromised: null,
      scraper: null,
      residential: false,
      broadcast: false,
      checkedAt: '2026-11-24T00:00:00.000Z',
      cached: false,
      risk: 75,
      proxy: null,
      vpn: null,
      hosting: null,
      networkType: null,
      provider: 'Example Hosting',
      asn: 'AS64500',
      error: null,
    },
  })
  assert.equal(parsed.reputation?.source, 'ippure')
  assert.equal(parsed.reputation?.residential, false)
  assert.equal(parsed.reputation?.broadcast, false)
  assert.equal(parsed.reputation?.risk, 75)
})

test('parses facet counts and rejects malformed options', () => {
  const facets = parseFacets({
    countries: [{ value: 'DE', label: 'Germany', count: 2, hint: null }],
    cities: [],
    postalCodes: [{ value: '10115', label: '10115', count: 1 }],
    isps: [],
    asns: [],
    networkTypes: [],
  })
  assert.equal(facets.countries[0]?.count, 2)
  assert.equal(facets.postalCodes[0]?.hint, null)
  assert.throws(() => parseFacets({
    countries: [{ value: 'DE', label: 'Germany', count: -1 }],
    cities: [],
    postalCodes: [],
    isps: [],
    asns: [],
    networkTypes: [],
  }))
})
