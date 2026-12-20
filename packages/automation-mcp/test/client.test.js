import assert from 'node:assert/strict'
import test from 'node:test'
import { createApiClient } from '../client.js'

const configuration = { endpoint: 'http://127.0.0.1:43123', token: 'test-token' }

test('accepts only an explicit local origin and a nonempty token', () => {
  for (const endpoint of [
    undefined,
    'http://localhost:1234',
    'https://127.0.0.1:1234',
    'http://192.0.2.1',
    'http://127.0.0.1/path',
    'http://user:pass@127.0.0.1',
    'http://127.0.0.1?token=value',
  ]) {
    assert.throws(() => createApiClient({ ...configuration, endpoint }))
  }
  for (const token of [undefined, '', ' ', 'a b', 'a\nb']) {
    assert.throws(() => createApiClient({ ...configuration, token }))
  }
})

test('requires explicit scope before sending and keeps concurrent connections separate', async () => {
  const requests = []
  const api = createApiClient({
    ...configuration,
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return Response.json({ connectionId: url.searchParams.get('connectionId') })
    },
  })
  for (const connectionId of [undefined, '', ' ', 'a\nb', 'a'.repeat(257)]) {
    await assert.rejects(api('/automation/projects', { connectionId }), /connectionId/)
  }
  assert.equal(requests.length, 0)
  const results = await Promise.all([
    api('/automation/projects', { connectionId: 'connection-a' }),
    api('/automation/runs', { connectionId: 'connection-b' }),
  ])
  assert.deepEqual(results, [
    { connectionId: 'connection-a' },
    { connectionId: 'connection-b' },
  ])
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token')
  assert.equal(requests[0].options.redirect, 'error')
})

test('lists configured connections across Workspaces without a connectionId query', async () => {
  const requests = []
  const api = createApiClient({
    ...configuration,
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return Response.json({
        items: [
          { id: 'builtin-shardbrowser', providerId: 'shardbrowser', enabled: true },
        ],
      })
    },
  })
  const listed = await api.listConnections()
  assert.equal(listed.items.length, 1)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url.pathname, '/connections')
  assert.equal(requests[0].url.search, '')
  assert.equal(requests[0].options.method, 'GET')
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token')
  assert.equal(requests[0].options.redirect, 'error')
  await assert.rejects(
    api('/connections', { connectionId: 'connection-a' }),
    /Invalid automation query/,
  )
  await assert.rejects(
    api('/connections', { method: 'POST' }),
    /Invalid automation query/,
  )
})

test('accepts profile lifecycle routes and rejects unrelated local paths', async () => {
  const requests = []
  const api = createApiClient({
    ...configuration,
    fetchImpl: async (url) => {
      requests.push(url.pathname)
      return Response.json({ ok: true })
    },
  })
  for (const path of [
    '/profiles',
    '/profiles/temporary',
    '/profiles/11111111-1111-4111-8111-111111111111',
    '/profiles/11111111-1111-4111-8111-111111111111/start',
    '/profiles/11111111-1111-4111-8111-111111111111/cdp',
    '/profiles/11111111-1111-4111-8111-111111111111/stop',
    '/profiles/11111111-1111-4111-8111-111111111111/launch-cancel',
    '/profiles/11111111-1111-4111-8111-111111111111/cookies',
    '/profiles/11111111-1111-4111-8111-111111111111/clear-data',
    '/profiles/11111111-1111-4111-8111-111111111111/tags',
    '/running',
    '/trash',
    '/trash/11111111-1111-4111-8111-111111111111',
    '/trash/11111111-1111-4111-8111-111111111111/restore',
    '/folders',
    '/folders/11111111-1111-4111-8111-111111111111',
    '/folders/11111111-1111-4111-8111-111111111111/profiles',
    '/tags',
    '/tags/tag-a',
    '/templates',
    '/templates/11111111-1111-4111-8111-111111111111',
    '/templates/11111111-1111-4111-8111-111111111111/profiles',
    '/fingerprints',
    '/fingerprint/new',
    '/fingerprint/new/windows',
    '/proxies',
    '/proxies/proxy-a',
    '/proxies/proxy-a/change-ip',
    '/extensions',
    '/extensions/extension-a',
    '/extensions/updates',
    '/extensions/updates/check',
    '/extensions/updates/apply',
    '/bookmarks',
    '/bookmarks/bookmark-a',
  ]) {
    await api(path, { connectionId: 'connection-a' })
  }
  assert.deepEqual(requests, [
    '/profiles',
    '/profiles/temporary',
    '/profiles/11111111-1111-4111-8111-111111111111',
    '/profiles/11111111-1111-4111-8111-111111111111/start',
    '/profiles/11111111-1111-4111-8111-111111111111/cdp',
    '/profiles/11111111-1111-4111-8111-111111111111/stop',
    '/profiles/11111111-1111-4111-8111-111111111111/launch-cancel',
    '/profiles/11111111-1111-4111-8111-111111111111/cookies',
    '/profiles/11111111-1111-4111-8111-111111111111/clear-data',
    '/profiles/11111111-1111-4111-8111-111111111111/tags',
    '/running',
    '/trash',
    '/trash/11111111-1111-4111-8111-111111111111',
    '/trash/11111111-1111-4111-8111-111111111111/restore',
    '/folders',
    '/folders/11111111-1111-4111-8111-111111111111',
    '/folders/11111111-1111-4111-8111-111111111111/profiles',
    '/tags',
    '/tags/tag-a',
    '/templates',
    '/templates/11111111-1111-4111-8111-111111111111',
    '/templates/11111111-1111-4111-8111-111111111111/profiles',
    '/fingerprints',
    '/fingerprint/new',
    '/fingerprint/new/windows',
    '/proxies',
    '/proxies/proxy-a',
    '/proxies/proxy-a/change-ip',
    '/extensions',
    '/extensions/extension-a',
    '/extensions/updates',
    '/extensions/updates/check',
    '/extensions/updates/apply',
    '/bookmarks',
    '/bookmarks/bookmark-a',
  ])
  for (const path of [
    '/',
    '/health',
    '/profiles/../automation/projects',
    '/profiles/id/start/extra',
    '/trash/id/restore/extra',
    '/folders/id/unknown',
    '/tags/id/extra',
    '/templates/id/extra',
  ]) {
    await assert.rejects(api(path, { connectionId: 'connection-a' }), /Invalid/)
  }
  assert.equal(requests.length, 35)
})

test('lists and calls installed plugins across Workspaces without connectionId', async () => {
  const requests = []
  const api = createApiClient({
    ...configuration,
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return Response.json({ ok: true })
    },
  })
  await api.listPlugins()
  await api.callPlugin('studio.email', {
    method: 'email.accounts.list',
    payload: { offset: 0, limit: 10 },
  })
  await api('/plugins/studio.sim8/call', {
    method: 'POST',
    body: { method: 'sim8.records.list' },
  })
  assert.equal(requests.length, 3)
  assert.equal(requests[0].url.pathname, '/plugins')
  assert.equal(requests[0].url.search, '')
  assert.equal(requests[0].options.method, 'GET')
  assert.equal(requests[1].url.pathname, '/plugins/studio.email/call')
  assert.equal(requests[1].url.search, '')
  assert.equal(requests[1].options.method, 'POST')
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    method: 'email.accounts.list',
    payload: { offset: 0, limit: 10 },
  })
  assert.equal(requests[2].url.pathname, '/plugins/studio.sim8/call')

  await assert.rejects(
    api('/plugins', { connectionId: 'connection-a' }),
    /Invalid automation query/,
  )
  await assert.rejects(api('/plugins', { method: 'POST' }), /Invalid automation query/)
  await assert.rejects(
    api('/plugins/studio.email/call', {
      connectionId: 'connection-a',
      method: 'POST',
      body: { method: 'email.accounts.list' },
    }),
    /Invalid automation query/,
  )
  await assert.rejects(
    api('/plugins/studio.email/call', { method: 'GET' }),
    /Invalid automation query/,
  )
  await assert.rejects(
    api.callPlugin('../evil', { method: 'email.accounts.list' }),
    /Invalid plugin id/,
  )
  await assert.rejects(api.callPlugin('studio.email', null), /Invalid plugin call body/)
})

test('serializes only explicit primitive query values', async () => {
  const requests = []
  const api = createApiClient({
    ...configuration,
    fetchImpl: async (url) => {
      requests.push(url)
      return Response.json({ ok: true })
    },
  })
  await api('/folders/id', {
    connectionId: 'connection-a',
    method: 'DELETE',
    query: { deleteProfiles: true },
  })
  assert.equal(requests[0].searchParams.get('deleteProfiles'), 'true')
  await assert.rejects(
    api('/folders/id', {
      connectionId: 'connection-a',
      query: { connectionId: 'other' },
    }),
    /Invalid automation query/,
  )
  await assert.rejects(
    api('/folders/id', {
      connectionId: 'connection-a',
      query: { nested: { value: true } },
    }),
    /Invalid automation query/,
  )
})

test('serializes stable run operation identity without retrying uncertain writes', async () => {
  let attempts = 0
  const api = createApiClient({
    ...configuration,
    fetchImpl: async (url, options) => {
      attempts++
      assert.equal(url.searchParams.get('connectionId'), 'connection-a')
      assert.deepEqual(JSON.parse(options.body), { operationId: 'stable-operation' })
      throw new Error('transport failed with private details')
    },
  })
  await assert.rejects(
    api('/automation/projects/id/run', {
      connectionId: 'connection-a',
      method: 'POST',
      body: { operationId: 'stable-operation' },
    }),
    /Reconcile/,
  )
  assert.equal(attempts, 1)
})

test('surfaces structured service errors and invalid response errors', async () => {
  const api = createApiClient({
    ...configuration,
    fetchImpl: async () =>
      Response.json(
        { code: 'scope_mismatch', error: 'Resource belongs to another Workspace' },
        { status: 403 },
      ),
  })
  await assert.rejects(
    api('/automation/projects', { connectionId: 'a' }),
    /scope_mismatch/,
  )
  const invalid = createApiClient({
    ...configuration,
    fetchImpl: async () => new Response('bad gateway', { status: 502 }),
  })
  await assert.rejects(
    invalid('/automation/projects', { connectionId: 'a' }),
    /invalid response/,
  )
})
