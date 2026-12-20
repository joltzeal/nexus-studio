import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer } from '../server.js'

test('MCP tools enforce connectionId and route the full automation surface', async () => {
  const calls = []
  const server = createServer(async (path, options) => {
    calls.push({ path, ...options })
    return { ok: true }
  })
  const client = new Client({ name: 'raccoon-automation-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const { tools } = await client.listTools()
    assert.equal(tools.length, 68)
    const appScopedTools = new Set(['list_connections', 'list_plugins', 'call_plugin'])
    for (const tool of tools) {
      if (appScopedTools.has(tool.name)) {
        assert.ok(!tool.inputSchema.required?.includes('connectionId'), tool.name)
      } else {
        assert.ok(tool.inputSchema.required.includes('connectionId'), tool.name)
      }
    }
    const connectionsResult = await client.callTool({
      name: 'list_connections',
      arguments: {},
    })
    assert.equal(connectionsResult.isError, undefined)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, '/connections')
    assert.equal(calls[0].connectionId, undefined)
    calls.length = 0

    const pluginsResult = await client.callTool({
      name: 'list_plugins',
      arguments: {},
    })
    assert.equal(pluginsResult.isError, undefined)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, '/plugins')
    assert.equal(calls[0].connectionId, undefined)
    calls.length = 0

    const callPluginResult = await client.callTool({
      name: 'call_plugin',
      arguments: {
        pluginId: 'studio.email',
        method: 'email.accounts.list',
        payload: { offset: 0, limit: 20 },
        deadlineMs: 15_000,
      },
    })
    assert.equal(callPluginResult.isError, undefined)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, '/plugins/studio.email/call')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].connectionId, undefined)
    assert.deepEqual(calls[0].body, {
      method: 'email.accounts.list',
      payload: { offset: 0, limit: 20 },
      deadlineMs: 15_000,
    })
    calls.length = 0

    const badPluginCall = await client.callTool({
      name: 'call_plugin',
      arguments: {
        pluginId: '../evil',
        method: 'email.accounts.list',
      },
    })
    assert.equal(badPluginCall.isError, true)
    assert.equal(calls.length, 0)

    const missingScope = await client.callTool({
      name: 'list_automation_projects',
      arguments: {},
    })
    assert.equal(missingScope.isError, true)
    assert.equal(calls.length, 0)

    const id = '11111111-1111-4111-8111-111111111111'
    const connectionId = 'connection-a'
    const cases = [
      ['list_automation_projects', {}, '/automation/projects', 'GET'],
      ['get_automation_project', { id }, `/automation/projects/${id}`, 'GET'],
      ['create_automation_project', { name: 'Project' }, '/automation/projects', 'POST'],
      [
        'save_automation_project',
        { id, project: { name: 'Edited' } },
        `/automation/projects/${id}`,
        'PUT',
      ],
      ['delete_automation_project', { id }, `/automation/projects/${id}`, 'DELETE'],
      [
        'duplicate_automation_project',
        { id },
        `/automation/projects/${id}/duplicate`,
        'POST',
      ],
      ['export_automation_project', { id }, `/automation/projects/${id}/export`, 'GET'],
      [
        'import_automation_project',
        { bundle: { format: 1 } },
        '/automation/import',
        'POST',
      ],
      [
        'run_automation_project',
        { id, operationId: 'operation-1', confirmDirect: true },
        `/automation/projects/${id}/run`,
        'POST',
      ],
      ['stop_automation_project', { id }, `/automation/projects/${id}/stop`, 'POST'],
      [
        'reconcile_automation_project',
        { id },
        `/automation/projects/${id}/reconcile`,
        'POST',
      ],
      ['automation_status', { id }, `/automation/projects/${id}/status`, 'GET'],
      ['list_automation_runs', {}, '/automation/runs', 'GET'],
      ['list_automation_modules', {}, '/automation/modules', 'GET'],
      [
        'install_automation_module',
        { path: '/controlled/module.wasm' },
        '/automation/modules',
        'POST',
      ],
      [
        'remove_automation_module',
        { id: 'module-a' },
        '/automation/modules/module-a',
        'DELETE',
      ],
      [
        'automation_module_permissions',
        { id: 'module-a' },
        '/automation/modules/module-a/permissions',
        'GET',
      ],
      [
        'grant_automation_module',
        { id: 'module-a', modules: [], flows: [id] },
        '/automation/modules/module-a/grant',
        'POST',
      ],
      ['list_fingerprints', {}, '/fingerprints', 'GET'],
      ['new_fingerprint', {}, '/fingerprint/new', 'GET'],
      ['new_fingerprint', { platform: 'windows' }, '/fingerprint/new/windows', 'GET'],
      ['list_proxies', {}, '/proxies', 'GET'],
      [
        'add_proxy',
        {
          host: '127.0.0.1',
          port: 1080,
          kind: 'socks5',
          name: 'Local',
          changeIpUrl: 'https://proxy.example.test/rotate',
        },
        '/proxies',
        'POST',
      ],
      ['delete_proxy', { id: 'proxy-a' }, '/proxies/proxy-a', 'DELETE'],
      ['change_proxy_ip', { id: 'proxy-a' }, '/proxies/proxy-a/change-ip', 'POST'],
      ['list_extensions', {}, '/extensions', 'GET'],
      [
        'add_extension',
        { url: 'https://chromewebstore.google.com/detail/example/abcdefghijklmnop' },
        '/extensions',
        'POST',
      ],
      ['delete_extension', { id: 'extension-a' }, '/extensions/extension-a', 'DELETE'],
      ['list_extension_updates', {}, '/extensions/updates', 'GET'],
      ['check_extension_updates', {}, '/extensions/updates/check', 'POST'],
      [
        'apply_extension_updates',
        { id: 'extension-a', confirmed: true },
        '/extensions/updates/apply',
        'POST',
      ],
      ['list_bookmarks', {}, '/bookmarks', 'GET'],
      [
        'save_bookmark',
        { url: 'example.com', title: 'Example', folder: 'Work' },
        '/bookmarks',
        'POST',
      ],
      ['delete_bookmark', { id: 'bookmark-a' }, '/bookmarks/bookmark-a', 'DELETE'],
      ['list_profiles', {}, '/profiles', 'GET'],
      ['get_profile', { id }, `/profiles/${id}`, 'GET'],
      [
        'create_profile',
        { operationId: 'create-operation', name: 'Profile A' },
        '/profiles',
        'POST',
      ],
      [
        'create_profile_from_payload',
        {
          operationId: 'payload-operation',
          fingerprint: { navigator: { platform: 'Windows' } },
          name: 'Payload Profile',
          notes: 'Official flat fields',
          color: '#2fcb80',
          extensions: ['extension-a'],
          refresh_rate: 120,
        },
        '/profiles',
        'POST',
      ],
      [
        'create_temporary_profile',
        {
          operationId: 'temp-operation',
          platform: 'windows',
          noise: { canvas: true },
          refreshRate: 120,
        },
        '/profiles/temporary',
        'POST',
      ],
      ['update_profile', { id, name: 'Renamed' }, `/profiles/${id}`, 'PATCH'],
      [
        'update_profile_payload',
        {
          id,
          name: 'Renamed with payload',
          notes: 'Updated notes',
          folder: '',
          color: '',
          extensions: [],
          tags: ['Priority'],
          refresh_rate: 90,
        },
        `/profiles/${id}`,
        'PATCH',
      ],
      ['delete_profile', { id }, `/profiles/${id}`, 'DELETE'],
      [
        'start_profile',
        { id, password: 'profile-secret', headless: true },
        `/profiles/${id}/start`,
        'POST',
      ],
      ['cancel_profile_launch', { id }, `/profiles/${id}/launch-cancel`, 'POST'],
      [
        'stop_profile',
        { id, password: 'profile-secret' },
        `/profiles/${id}/stop`,
        'POST',
      ],
      ['get_profile_cdp', { id }, `/profiles/${id}/cdp`, 'GET'],
      ['list_running_profiles', {}, '/running', 'GET'],
      ['list_trash', {}, '/trash', 'GET'],
      ['restore_trash_profile', { id }, `/trash/${id}/restore`, 'POST'],
      ['purge_trash_profile', { id }, `/trash/${id}`, 'DELETE'],
      ['list_folders', {}, '/folders', 'GET'],
      ['get_folder', { id }, `/folders/${id}`, 'GET'],
      ['create_folder', { name: 'Work' }, '/folders', 'POST'],
      ['update_folder', { id, name: 'Renamed' }, `/folders/${id}`, 'PATCH'],
      ['delete_folder', { id, deleteProfiles: true }, `/folders/${id}`, 'DELETE'],
      ['list_tags', {}, '/tags', 'GET'],
      ['save_tag', { name: 'Priority', color: 'red' }, '/tags', 'POST'],
      ['delete_tag', { tagId: 'tag-a' }, '/tags/tag-a', 'DELETE'],
      ['set_profile_tags', { id, tags: ['tag-a'] }, `/profiles/${id}/tags`, 'PUT'],
      ['list_templates', {}, '/templates', 'GET'],
      ['save_template', { name: 'Base', isDefault: true }, '/templates', 'POST'],
      ['delete_template', { id }, `/templates/${id}`, 'DELETE'],
      [
        'create_profile_from_template',
        { templateId: id, operationId: 'template-operation', folderId: null },
        `/templates/${id}/profiles`,
        'POST',
      ],
      ['export_profile_cookies', { id }, `/profiles/${id}/cookies`, 'GET'],
      [
        'import_profile_cookies',
        {
          id,
          cookies: [{ domain: '.example.com', name: 'session', value: 'x' }],
        },
        `/profiles/${id}/cookies`,
        'POST',
      ],
      [
        'clear_profile_local_data',
        { id, cookies: true, cache: true, siteData: true, history: false },
        `/profiles/${id}/clear-data`,
        'POST',
      ],
    ]
    for (const [name, args, path, method] of cases) {
      const result = await client.callTool({ name, arguments: { connectionId, ...args } })
      assert.equal(result.isError, undefined, name)
      const call = calls.at(-1)
      assert.equal(call.path, path, name)
      assert.equal(call.method ?? 'GET', method, name)
      assert.equal(call.connectionId, connectionId, name)
    }
    assert.deepEqual(calls.find((call) => call.path.endsWith('/run')).body, {
      operationId: 'operation-1',
      confirmDirect: true,
    })
    assert.deepEqual(calls.find((call) => call.path.endsWith('/reconcile')).body, {
      confirmed: false,
    })
    assert.deepEqual(calls.find((call) => call.path.endsWith('/clear-data')).body, {
      cookies: true,
      cache: true,
      siteData: true,
      history: false,
    })
    const emptyClearCallCount = calls.length
    const emptyClear = await client.callTool({
      name: 'clear_profile_local_data',
      arguments: { connectionId, id },
    })
    assert.equal(emptyClear.isError, true)
    assert.equal(calls.length, emptyClearCallCount)
    const created = calls.find(
      (call) => call.path === '/profiles' && call.method === 'POST',
    )
    assert.equal(created.body.connectionId, connectionId)
    assert.equal(created.body.operationId, 'create-operation')
    assert.equal(created.body.proxyMode, 'direct')
    assert.deepEqual(created.body.settings, {
      platform: '其他',
      note: '',
      geoip: true,
      timezone: '',
      locale: '',
      viewport: 'default',
      operatingSystem: 'host',
      startUrl: '',
    })
    assert.deepEqual(
      calls.find((call) => call.path === `/profiles/${id}` && call.method === 'PATCH')
        .body,
      { name: 'Renamed' },
    )
    assert.deepEqual(
      calls.find(
        (call) =>
          call.path === '/profiles' &&
          call.method === 'POST' &&
          call.body?.operationId === 'payload-operation',
      ).body,
      {
        operationId: 'payload-operation',
        fingerprint: { navigator: { platform: 'Windows' } },
        name: 'Payload Profile',
        notes: 'Official flat fields',
        color: '#2fcb80',
        extensions: ['extension-a'],
        refresh_rate: 120,
      },
    )
    assert.deepEqual(
      calls.find(
        (call) =>
          call.path === `/profiles/${id}` &&
          call.method === 'PATCH' &&
          call.body?.name === 'Renamed with payload',
      ).body,
      {
        name: 'Renamed with payload',
        notes: 'Updated notes',
        folder: '',
        color: '',
        extensions: [],
        tags: ['Priority'],
        refresh_rate: 90,
      },
    )
    assert.deepEqual(
      calls.find(
        (call) => call.path === `/profiles/${id}/start` && call.method === 'POST',
      ).body,
      { password: 'profile-secret', headless: true },
    )
    assert.deepEqual(
      calls.find((call) => call.path === `/folders/${id}` && call.method === 'DELETE')
        .query,
      { deleteProfiles: true },
    )
    assert.deepEqual(
      calls.find((call) => call.path === '/profiles/temporary' && call.method === 'POST')
        .body,
      {
        operationId: 'temp-operation',
        platform: 'windows',
        noise: { canvas: true },
        refreshRate: 120,
      },
    )
    assert.deepEqual(
      calls.find(
        (call) => call.path === `/templates/${id}/profiles` && call.method === 'POST',
      ).body,
      {
        operationId: 'template-operation',
        folderId: null,
      },
    )
    const importedCookies = calls.find(
      (call) => call.path === `/profiles/${id}/cookies` && call.method === 'POST',
    )
    assert.deepEqual(importedCookies.body, {
      cookies: [
        {
          domain: '.example.com',
          name: 'session',
          value: 'x',
          path: '/',
          secure: false,
          httpOnly: false,
        },
      ],
    })
    const missingOperation = await client.callTool({
      name: 'run_automation_project',
      arguments: { connectionId, id },
    })
    assert.equal(missingOperation.isError, true)
    assert.equal(calls.length, cases.length)
    const confirmed = await client.callTool({
      name: 'reconcile_automation_project',
      arguments: { connectionId, id, confirmed: true },
    })
    assert.equal(confirmed.isError, undefined)
    assert.deepEqual(calls.at(-1), {
      path: `/automation/projects/${id}/reconcile`,
      connectionId,
      method: 'POST',
      body: { confirmed: true },
    })
    const invalidConfirmation = await client.callTool({
      name: 'reconcile_automation_project',
      arguments: { connectionId, id, confirmed: 'true' },
    })
    assert.equal(invalidConfirmation.isError, true)
    assert.equal(calls.length, cases.length + 1)
    await client.callTool({
      name: 'list_automation_projects',
      arguments: { connectionId: 'connection-b' },
    })
    assert.equal(calls.at(-1).connectionId, 'connection-b')

    const richCreate = await client.callTool({
      name: 'create_profile',
      arguments: {
        connectionId,
        operationId: 'rich-create-op',
        name: 'Profile B',
        proxyMode: 'manual',
        proxyId: 'proxy-lib-1',
        color: '#2fcb80',
        pinned: true,
        tagIds: ['tag-a', 'tag-b'],
        settings: {
          fingerprintSeed: 2_147_483_647,
          cpuCores: 64,
          extraLaunchArgs: '--mute-audio',
          shardbrowserCamera: 'virtual',
        },
      },
    })
    assert.equal(richCreate.isError, undefined)
    assert.equal(calls.at(-1).body.proxyId, 'proxy-lib-1')
    assert.equal(calls.at(-1).body.color, '#2fcb80')
    assert.equal(calls.at(-1).body.pinned, true)
    assert.deepEqual(calls.at(-1).body.tagIds, ['tag-a', 'tag-b'])
    assert.equal(calls.at(-1).body.settings.fingerprintSeed, 2_147_483_647)
    assert.equal(calls.at(-1).body.settings.cpuCores, 64)
    assert.equal(calls.at(-1).body.settings.extraLaunchArgs, '--mute-audio')
    assert.equal(calls.at(-1).body.settings.shardbrowserCamera, 'virtual')

    const richPatch = await client.callTool({
      name: 'update_profile',
      arguments: {
        connectionId,
        id,
        proxyMode: 'direct',
        proxyId: null,
        color: null,
        pinned: false,
        tagIds: [],
      },
    })
    assert.equal(richPatch.isError, undefined)
    assert.deepEqual(calls.at(-1).body, {
      proxyMode: 'direct',
      proxyId: null,
      color: null,
      pinned: false,
      tagIds: [],
    })

    for (const badFields of [
      { color: '' },
      { color: '#1234' },
      { pinned: 'true' },
      { tagIds: [''] },
      { tagIds: ['bad\ntag'] },
      { tagIds: Array.from({ length: 65 }, (_, index) => `tag-${index}`) },
    ]) {
      const invalidCreate = await client.callTool({
        name: 'create_profile',
        arguments: {
          connectionId,
          operationId: 'bad-fields-op',
          name: 'Invalid',
          ...badFields,
        },
      })
      assert.equal(invalidCreate.isError, true)
      const invalidPatch = await client.callTool({
        name: 'update_profile',
        arguments: {
          connectionId,
          id,
          ...badFields,
        },
      })
      assert.equal(invalidPatch.isError, true)
    }

    for (const badSettings of [
      { fingerprintSeed: 0 },
      { fingerprintSeed: 2_147_483_648 },
      { cpuCores: 65 },
      { shardbrowserCamera: 'invalid-camera' },
      { extraLaunchArgs: 'x'.repeat(8193) },
    ]) {
      const invalidCreate = await client.callTool({
        name: 'create_profile',
        arguments: {
          connectionId,
          operationId: 'bad-settings-op',
          name: 'Invalid',
          settings: badSettings,
        },
      })
      assert.equal(invalidCreate.isError, true)
    }

    for (const validRate of [1, 1000]) {
      const okTemplate = await client.callTool({
        name: 'save_template',
        arguments: {
          connectionId,
          name: `Rate ${validRate}`,
          settings: {
            refreshRate: validRate,
            proxyId: 'plugin:studio.proxy-pool:default',
            shardbrowserCamera: validRate === 1 ? 'obs' : 'host',
            extraLaunchArgs: '--disable-sync',
          },
        },
      })
      assert.equal(okTemplate.isError, undefined)
    }
    for (const invalidRate of [0, 1001]) {
      const badTemplate = await client.callTool({
        name: 'save_template',
        arguments: {
          connectionId,
          name: 'Bad rate',
          settings: { refreshRate: invalidRate },
        },
      })
      assert.equal(badTemplate.isError, true)
    }
  } finally {
    await client.close()
    await server.close()
  }
})

test('service refusals remain MCP tool errors', async () => {
  const server = createServer(async () => {
    throw new Error('operation_uncertain: reconcile the original intent')
  })
  const client = new Client({ name: 'error-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const result = await client.callTool({
      name: 'list_automation_runs',
      arguments: { connectionId: 'connection-a' },
    })
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /operation_uncertain/)
  } finally {
    await client.close()
    await server.close()
  }
})

test('reconciliation preserves service state, null results and pending errors', async () => {
  const state = { connectionId: 'connection-a', status: 'interrupted', running: false }
  const results = [state, null, new Error('operation_pending: engine is stopping')]
  const server = createServer(async () => {
    const result = results.shift()
    if (result instanceof Error) throw result
    return result
  })
  const client = new Client({ name: 'reconcile-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const args = {
      connectionId: 'connection-a',
      id: '11111111-1111-4111-8111-111111111111',
    }
    for (const expected of [state, null]) {
      const result = await client.callTool({
        name: 'reconcile_automation_project',
        arguments: args,
      })
      assert.equal(result.isError, undefined)
      assert.deepEqual(JSON.parse(result.content[0].text), expected)
    }
    const pending = await client.callTool({
      name: 'reconcile_automation_project',
      arguments: args,
    })
    assert.equal(pending.isError, true)
    assert.match(pending.content[0].text, /operation_pending/)
  } finally {
    await client.close()
    await server.close()
  }
})
