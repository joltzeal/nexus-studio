// SPDX-License-Identifier: MIT
// Automation tool names and Node MCP SDK structure adapted from
// ProxyShard/ShardBrowser mcp/index.js at 99e780e2e685e5b3b5357c5baee8796e10b3ce1e.
// Copyright (c) 2026 ShardBrowser. See LICENSE.upstream.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

const connectionId = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      value.trim() === value &&
      Array.from(value).every(
        (character) => character.codePointAt(0) >= 32 && character.codePointAt(0) !== 127,
      ),
    'Use an explicit connectionId',
  )
const id = z.string().uuid()
const tagId = z.string().min(1).max(128)
const moduleId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/)
const object = z.record(z.string(), z.unknown())
const projectPath = (id) => `/automation/projects/${encodeURIComponent(id)}`
const modulePath = (id) => `/automation/modules/${encodeURIComponent(id)}`
const profilePath = (id) => `/profiles/${encodeURIComponent(id)}`
const trashPath = (id) => `/trash/${encodeURIComponent(id)}`
const folderPath = (id) => `/folders/${encodeURIComponent(id)}`
const tagPath = (id) => `/tags/${encodeURIComponent(id)}`
const templatePath = (id) => `/templates/${encodeURIComponent(id)}`
const hasNoControlChars = (value) =>
  Array.from(value).every(
    (character) => character.codePointAt(0) >= 32 && character.codePointAt(0) !== 127,
  )
const nullableText = z.union([z.string(), z.null()])
const proxyId = z
  .string()
  .min(1)
  .max(128)
  .refine(hasNoControlChars, 'Invalid proxyId')
  .nullable()
  .optional()
const proxyMode = z.enum(['direct', 'manual', 'plugin', 'provider'])
const proxyKind = z.enum(['socks5', 'http', 'https'])
const folderColor = z.enum([
  'blue',
  'violet',
  'magenta',
  'red',
  'orange',
  'yellow',
  'green',
  'sky',
])
const folderIcon = z.enum([
  'folder',
  'briefcase',
  'cart',
  'megaphone',
  'people',
  'globe',
  'star',
  'code',
  'game',
  'wallet',
  'mail',
  'rocket',
])
const tagColor = z.enum([
  'blue',
  'violet',
  'magenta',
  'red',
  'orange',
  'yellow',
  'green',
  'sky',
])
const cookie = z.object({
  domain: z.string().min(1).max(254),
  name: z.string().min(1).max(4096),
  value: z.string().max(4096),
  path: z.string().min(1).max(4096).default('/'),
  expires: z.number().finite().nullable().optional(),
  secure: z.boolean().default(false),
  httpOnly: z.boolean().default(false),
  sameSite: z.string().max(32).nullable().optional(),
})
const windowSettings = z.object({
  platform: z.string().max(64).default('其他'),
  note: z.string().max(120).default(''),
  geoip: z.boolean().default(true),
  timezone: z.string().max(128).default(''),
  locale: z.string().max(64).default(''),
  viewport: z.string().max(64).default('default'),
  fingerprintSeed: z.number().int().min(1).max(2_147_483_647).nullable().optional(),
  aliasEngine: z.string().max(64).nullable().optional(),
  operatingSystem: z.string().max(64).default('host'),
  cpuCores: z.number().int().min(1).max(64).nullable().optional(),
  startUrl: z.string().max(8192).default(''),
  extraLaunchArgs: z.string().max(8192).optional(),
  shardbrowserCamera: z.enum(['virtual', 'obs', 'host']).nullable().optional(),
  shardbrowser: object.nullable().optional(),
  cloakbrowser: object.nullable().optional(),
  bitbrowser: object.nullable().optional(),
})
const operationId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim().length > 0, 'Use a stable operationId')
const password = z.string().min(1).max(1024)
const profileColor = z
  .string()
  .max(7)
  .regex(/^(?:#[0-9A-Fa-f]{3}|#[0-9A-Fa-f]{6})?$/, 'Use #rgb, #rrggbb or an empty string')
const windowColor = z
  .string()
  .regex(/^#[0-9A-Fa-f]{3}(?:[0-9A-Fa-f]{3})?$/, 'Use #rgb, #rrggbb or null')
  .nullable()
  .optional()
const windowTagIds = z
  .array(z.string().min(1).max(128).refine(hasNoControlChars, 'Invalid tagId'))
  .max(64)
  .optional()
const extensionIds = z.array(z.string().min(1).max(128)).max(128)
const refreshRate = z.number().int().min(24).max(480)
const templateNoise = z.enum(['real', 'auto'])
const templateRefreshRate = z.number().int().min(1).max(1_000)
const templateSettings = z.strictObject({
  timezone: z.string().max(128).optional(),
  language: z.string().max(64).optional(),
  uiLanguage: z.enum(['system', 'profile']).optional(),
  webrtc: z.enum(['auto', 'tcp_only', 'block']).optional(),
  doNotTrack: z.boolean().optional(),
  noiseCanvas: templateNoise.optional(),
  noiseWebgl: templateNoise.optional(),
  noiseAudio: templateNoise.optional(),
  noiseClientRects: templateNoise.optional(),
  noiseSensors: templateNoise.optional(),
  noiseFonts: templateNoise.optional(),
  blockedPorts: z.array(z.number().int().min(1).max(65_535)).max(256).optional(),
  geoMode: z.enum(['auto', 'manual']).optional(),
  geoLat: z.number().min(-90).max(90).optional(),
  geoLng: z.number().min(-180).max(180).optional(),
  geoAccuracy: z.number().int().min(0).max(100_000).optional(),
  mediaAudioIn: z.number().int().min(0).max(32).optional(),
  mediaAudioOut: z.number().int().min(0).max(32).optional(),
  mediaVideoIn: z.number().int().min(0).max(32).optional(),
  mediaVideoLabels: z.array(z.string().max(160)).max(32).optional(),
  shardbrowserCamera: z.enum(['virtual', 'obs', 'host']).optional(),
  refreshRate: templateRefreshRate.optional(),
  keepFocus: z.boolean().optional(),
  maximized: z.boolean().optional(),
  proxyId: z.string().max(128).refine(hasNoControlChars).optional(),
  color: profileColor.optional(),
  extensions: extensionIds.optional(),
  androidMedia: z.boolean().optional(),
  extraLaunchArgs: z.string().max(8192).optional(),
})

const pluginId = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) =>
      value.trim() === value &&
      value !== '.' &&
      value !== '..' &&
      !value.includes('/') &&
      !value.includes('\\') &&
      hasNoControlChars(value),
    'Use a valid pluginId',
  )
const pluginMethod = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => value.trim() === value && hasNoControlChars(value),
    'Use a valid plugin method name',
  )
const pluginCapability = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (value) => value.trim() === value && hasNoControlChars(value),
    'Use a valid plugin capability name',
  )
const pluginIdentity = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) => value.trim().length > 0 && hasNoControlChars(value),
    'Use a valid expectedIdentity',
  )

const text = (value) => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
})

export function createServer(api) {
  const server = new McpServer({ name: 'raccoon-automation', version: '0.1.0' })
  function appTool(name, description, inputSchema, handler) {
    server.registerTool(name, { description, inputSchema }, async (args) => {
      try {
        return text(await handler(args))
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: error instanceof Error ? error.message : 'Automation request failed',
            },
          ],
        }
      }
    })
  }
  function tool(name, description, schema, handler) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: { connectionId, ...schema },
      },
      async (args) => {
        try {
          return text(await handler(args))
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text:
                  error instanceof Error ? error.message : 'Automation request failed',
              },
            ],
          }
        }
      },
    )
  }

  appTool(
    'list_connections',
    'List configured browser connections across Workspaces so the client can select an explicit connectionId.',
    {},
    () =>
      typeof api.listConnections === 'function'
        ? api.listConnections()
        : api('/connections'),
  )
  appTool(
    'list_plugins',
    'List installed application-level Raccoon plugins, their runtime state, granted capabilities and HTTP-callable RPC methods.',
    {},
    () => (typeof api.listPlugins === 'function' ? api.listPlugins() : api('/plugins')),
  )
  appTool(
    'call_plugin',
    'Invoke an installed Raccoon plugin RPC method (for example studio.email or studio.sim8) through the host permission and license boundary. Omit capability only when the plugin has a single granted capability.',
    {
      pluginId,
      method: pluginMethod,
      capability: pluginCapability.optional(),
      payload: z.unknown().optional(),
      deadlineMs: z.number().int().min(1_000).max(120_000).optional(),
      expectedIdentity: pluginIdentity.optional(),
    },
    ({ pluginId, method, capability, payload, deadlineMs, expectedIdentity }) => {
      const body = {
        method,
        ...(capability !== undefined ? { capability } : {}),
        ...(payload !== undefined ? { payload } : {}),
        ...(deadlineMs !== undefined ? { deadlineMs } : {}),
        ...(expectedIdentity !== undefined ? { expectedIdentity } : {}),
      }
      return typeof api.callPlugin === 'function'
        ? api.callPlugin(pluginId, body)
        : api(`/plugins/${encodeURIComponent(pluginId)}/call`, { method: 'POST', body })
    },
  )

  tool(
    'list_automation_projects',
    "List the Workspace's automation projects, blocks and run settings.",
    {},
    ({ connectionId }) => api('/automation/projects', { connectionId }),
  )
  tool(
    'get_automation_project',
    'Read one project from the specified Workspace.',
    { id },
    ({ connectionId, id }) => api(projectPath(id), { connectionId }),
  )
  tool(
    'create_automation_project',
    'Create an empty project in the specified Workspace.',
    { name: z.string().max(1024).default('') },
    ({ connectionId, name }) =>
      api('/automation/projects', { connectionId, method: 'POST', body: { name } }),
  )
  tool(
    'save_automation_project',
    'Replace the project with its edited payload including the current revision. The path supplies the project UUID.',
    { id, project: object },
    ({ connectionId, id, project }) =>
      api(projectPath(id), { connectionId, method: 'PUT', body: project }),
  )
  tool(
    'delete_automation_project',
    'Permanently delete a project in this Workspace.',
    { id },
    ({ connectionId, id }) => api(projectPath(id), { connectionId, method: 'DELETE' }),
  )
  tool(
    'duplicate_automation_project',
    'Copy a project within its Workspace.',
    { id },
    ({ connectionId, id }) =>
      api(`${projectPath(id)}/duplicate`, { connectionId, method: 'POST' }),
  )
  tool(
    'export_automation_project',
    'Export a versioned bundle with required modules and secret parameters stripped by the Rust service.',
    { id },
    ({ connectionId, id }) => api(`${projectPath(id)}/export`, { connectionId }),
  )
  tool(
    'import_automation_project',
    'Import a bundle as a new project in the specified Workspace. Resolve its binding issues before running.',
    { bundle: object },
    ({ connectionId, bundle }) =>
      api('/automation/import', { connectionId, method: 'POST', body: bundle }),
  )
  tool(
    'run_automation_project',
    'Submit a run using a stable operationId. Reuse that operationId to reconcile the same request after an uncertain result. A run that launches a Profile without a proxy requires confirmDirect:true; an omitted confirmation is rejected. Poll automation_status for progress.',
    {
      id,
      operationId: z
        .string()
        .min(1)
        .max(256)
        .refine((value) => value.trim().length > 0),
      confirmDirect: z.boolean().optional(),
    },
    ({ connectionId, id, operationId, confirmDirect }) =>
      api(`${projectPath(id)}/run`, {
        connectionId,
        method: 'POST',
        body: {
          operationId,
          ...(confirmDirect === undefined ? {} : { confirmDirect }),
        },
      }),
  )
  tool(
    'reconcile_automation_project',
    'Reconcile interrupted or uncertain runs through the shared service and return the latest state or null. confirmed defaults to false. Set confirmed to true only after the user has inspected browser state and external side effects and explicitly confirmed ending the affected runs.',
    { id, confirmed: z.boolean().default(false) },
    ({ connectionId, id, confirmed }) =>
      api(`${projectPath(id)}/reconcile`, {
        connectionId,
        method: 'POST',
        body: { confirmed },
      }),
  )
  tool(
    'stop_automation_project',
    'Request cancellation through the shared service. Poll status for the final result.',
    { id },
    ({ connectionId, id }) =>
      api(`${projectPath(id)}/stop`, { connectionId, method: 'POST' }),
  )
  tool(
    'automation_status',
    "Read the project's latest persisted run state, including interrupted or uncertain results. Returns null when it has no run.",
    { id },
    ({ connectionId, id }) => api(`${projectPath(id)}/status`, { connectionId }),
  )
  tool(
    'list_automation_runs',
    "Read Fleet's latest persisted run states for this explicit connectionId.",
    {},
    ({ connectionId }) => api('/automation/runs', { connectionId }),
  )
  tool(
    'list_automation_modules',
    'List application-installed WebAssembly modules in a validated Workspace context.',
    {},
    ({ connectionId }) => api('/automation/modules', { connectionId }),
  )
  tool(
    'install_automation_module',
    'Install a WASM file from an absolute path on the Raccoon machine. Module installation affects the application.',
    { path: z.string().min(1) },
    ({ connectionId, path }) =>
      api('/automation/modules', { connectionId, method: 'POST', body: { path } }),
  )
  tool(
    'remove_automation_module',
    'Remove an application-installed module. Projects referencing it may require repair.',
    { id: moduleId },
    ({ connectionId, id }) => api(modulePath(id), { connectionId, method: 'DELETE' }),
  )
  tool(
    'automation_module_permissions',
    "Inspect a module's requested permissions and grants in this Workspace.",
    { id: moduleId },
    ({ connectionId, id }) => api(`${modulePath(id)}/permissions`, { connectionId }),
  )
  tool(
    'grant_automation_module',
    'Set module and flow call grants. Flow IDs must belong to this connectionId.',
    {
      id: moduleId,
      modules: z.array(moduleId),
      flows: z.array(id),
    },
    ({ connectionId, id, modules, flows }) =>
      api(`${modulePath(id)}/grant`, {
        connectionId,
        method: 'POST',
        body: { modules, flows },
      }),
  )
  tool(
    'list_fingerprints',
    'List the ShardBrowser fingerprint library visible to this Workspace. Entries are launcher-owned presets and must not be confused with Profile UUIDs.',
    {},
    ({ connectionId }) => api('/fingerprints', { connectionId }),
  )
  tool(
    'new_fingerprint',
    'Generate an unsaved fingerprint for the host platform, or for an explicit platform such as windows, macos, linux or android.',
    { platform: z.string().min(1).max(64).optional() },
    ({ connectionId, platform }) =>
      api(
        platform
          ? `/fingerprint/new/${encodeURIComponent(platform)}`
          : '/fingerprint/new',
        { connectionId },
      ),
  )
  tool(
    'list_proxies',
    'List stored proxy summaries. Credentials, notes and Change IP links are never returned.',
    {},
    ({ connectionId }) => api('/proxies', { connectionId }),
  )
  tool(
    'add_proxy',
    'Store or reuse a proxy. Supply either a proxy string or host and port. An identical endpoint is reused; changeIpUrl stays local and is never returned.',
    {
      proxy: z.string().min(1).max(8192).optional(),
      kind: proxyKind.default('socks5'),
      host: z.string().min(1).max(253).optional(),
      port: z.number().int().min(1).max(65_535).optional(),
      username: z.string().max(1024).optional(),
      password: z.string().max(1024).optional(),
      name: z.string().max(200).optional(),
      country: z.string().max(128).optional(),
      notes: z.string().max(4096).optional(),
      changeIpUrl: z.string().max(2048).optional(),
    },
    ({ connectionId, ...body }) =>
      api('/proxies', { connectionId, method: 'POST', body }),
  )
  tool(
    'delete_proxy',
    'Delete a stored proxy. A proxy still referenced by a Profile or an uncertain operation is rejected.',
    { id: z.string().min(1).max(128) },
    ({ connectionId, id }) =>
      api(`/proxies/${encodeURIComponent(id)}`, {
        connectionId,
        method: 'DELETE',
      }),
  )
  tool(
    'change_proxy_ip',
    "Run the proxy's local Change IP link and wait up to about 25 seconds for its exit IP to move. Provider refusal is rate-limited and is not retried automatically.",
    { id: z.string().min(1).max(128) },
    ({ connectionId, id }) =>
      api(`/proxies/${encodeURIComponent(id)}/change-ip`, {
        connectionId,
        method: 'POST',
      }),
  )
  tool(
    'list_extensions',
    'List the ShardBrowser extension library. Local package paths and icons are omitted from this listing.',
    {},
    ({ connectionId }) => api('/extensions', { connectionId }),
  )
  tool(
    'add_extension',
    'Add an extension from a Chrome Web Store page/id, a direct CRX/ZIP URL, or an absolute local CRX/ZIP/unpacked directory. Give url or path.',
    {
      url: z.string().min(1).max(8192).optional(),
      path: z.string().min(1).max(4096).optional(),
    },
    ({ connectionId, ...body }) =>
      api('/extensions', { connectionId, method: 'POST', body }),
  )
  tool(
    'delete_extension',
    'Delete an extension from the library. Profiles holding its id stop loading it on their next launch.',
    { id: z.string().min(1).max(128) },
    ({ connectionId, id }) =>
      api(`/extensions/${encodeURIComponent(id)}`, {
        connectionId,
        method: 'DELETE',
      }),
  )
  tool(
    'list_extension_updates',
    'Read extension update records without contacting the Web Store. Supply id to narrow the answer.',
    { id: z.string().min(1).max(128).optional() },
    ({ connectionId, id }) =>
      api('/extensions/updates', {
        connectionId,
        query: id ? { id } : undefined,
      }),
  )
  tool(
    'check_extension_updates',
    'Ask the Chrome Web Store now about store-linked extensions. Nothing is downloaded or installed.',
    { id: z.string().min(1).max(128).optional() },
    ({ connectionId, id }) =>
      api('/extensions/updates/check', {
        connectionId,
        method: 'POST',
        body: id ? { id } : undefined,
      }),
  )
  tool(
    'apply_extension_updates',
    'Apply extension updates through the existing updater. Without id only unflagged available or ready updates are eligible; confirmed requires a single id and accepts newly requested permissions.',
    {
      id: z.string().min(1).max(128).optional(),
      confirmed: z.boolean().default(false),
    },
    ({ connectionId, id, confirmed }) =>
      api('/extensions/updates/apply', {
        connectionId,
        method: 'POST',
        body: { ...(id ? { id } : {}), confirmed },
      }),
  )
  tool(
    'list_bookmarks',
    'List Folder bookmarks that are written into matching Profiles on their next launch.',
    {},
    ({ connectionId }) => api('/bookmarks', { connectionId }),
  )
  tool(
    'save_bookmark',
    'Create or update a Folder bookmark. An empty folder applies to every Profile; root is bookmark_bar, other or synced.',
    {
      id: z.string().min(1).max(128).optional(),
      url: z.string().min(1).max(8192),
      title: z.string().max(1024).optional(),
      folder: z.string().max(64).optional(),
      root: z.enum(['bookmark_bar', 'other', 'synced']).optional(),
      path: z.array(z.string().min(1).max(128)).max(64).optional(),
    },
    ({ connectionId, ...body }) =>
      api('/bookmarks', { connectionId, method: 'POST', body }),
  )
  tool(
    'delete_bookmark',
    'Delete a Folder bookmark. It leaves matching Profile bookmark files on their next launch.',
    { id: z.string().min(1).max(128) },
    ({ connectionId, id }) =>
      api(`/bookmarks/${encodeURIComponent(id)}`, {
        connectionId,
        method: 'DELETE',
      }),
  )
  tool(
    'list_profiles',
    'List every active Profile in the specified Workspace, including observed running state.',
    {},
    ({ connectionId }) => api('/profiles', { connectionId }),
  )
  tool(
    'get_profile',
    'Read one active Profile by its Raccoon UUID. Profiles in Trash return an error.',
    { id },
    ({ connectionId, id }) => api(profilePath(id), { connectionId }),
  )
  tool(
    'create_profile',
    'Create a Profile through the shared Rust service. operationId is durable request identity: after an uncertain result, reuse the same operationId and identical fields instead of generating a new one.',
    {
      operationId,
      name: z.string().min(1).max(100),
      proxyMode: proxyMode.default('direct'),
      proxy: nullableText.optional(),
      proxyId,
      proxyPlugin: nullableText.optional(),
      proxyEndpoint: z.number().int().nullable().optional(),
      groupId: nullableText.optional(),
      color: windowColor,
      pinned: z.boolean().optional(),
      tagIds: windowTagIds,
      kernelVersion: nullableText.optional(),
      settings: windowSettings.default({}),
    },
    ({ connectionId, settings, ...fields }) =>
      api('/profiles', {
        connectionId,
        method: 'POST',
        body: {
          connectionId,
          ...fields,
          settings: windowSettings.parse(settings ?? {}),
        },
      }),
  )
  tool(
    'create_temporary_profile',
    'Create a hidden temporary Profile that is permanently removed when stopped or after its browser closes. operationId is durable request identity; reuse it after an uncertain result. fingerprintId selects a library entry, platform selects one when fingerprintId is absent, proxy is an inline single proxy, and noise accepts booleans or per-vector objects.',
    {
      operationId,
      fingerprintId: z.string().min(1).max(96).optional(),
      platform: z.string().min(1).max(32).optional(),
      proxy: nullableText.optional(),
      name: z.string().min(1).max(100).optional(),
      folderId: nullableText.optional(),
      noise: object.optional(),
      refreshRate: z.number().int().min(24).max(480).optional(),
    },
    ({ connectionId, ...body }) =>
      api('/profiles/temporary', {
        connectionId,
        method: 'POST',
        body,
      }),
  )
  tool(
    'update_profile',
    'Patch an active Profile. settings, when supplied, must be the complete WindowSettings object; the service rejects unknown fields and password-protected Profiles.',
    {
      id,
      name: z.string().min(1).max(100).optional(),
      proxyMode: proxyMode.optional(),
      proxy: nullableText.optional(),
      proxyId,
      proxyPlugin: nullableText.optional(),
      proxyEndpoint: z.number().int().nullable().optional(),
      groupId: nullableText.optional(),
      color: windowColor,
      pinned: z.boolean().optional(),
      tagIds: windowTagIds,
      settings: object.optional(),
    },
    ({ connectionId, id, ...patch }) =>
      api(profilePath(id), { connectionId, method: 'PATCH', body: patch }),
  )
  tool(
    'create_profile_from_payload',
    'Create a ShardBrowser Profile from the official flat payload shape. The fingerprint is stored verbatim; color, extensions and refresh_rate are validated by Rust. operationId is a Raccoon durability extension and must be reused after an uncertain result.',
    {
      operationId,
      fingerprint: object,
      name: z.string().max(100).optional(),
      notes: z.string().max(120).optional(),
      proxy_id: z.string().min(1).max(256).optional(),
      proxy: z.string().min(1).max(8192).optional(),
      folder: z.string().min(1).max(64).optional(),
      color: profileColor.optional(),
      extensions: extensionIds.optional(),
      refresh_rate: refreshRate.optional(),
    },
    ({ connectionId, ...body }) =>
      api('/profiles', { connectionId, method: 'POST', body }),
  )
  tool(
    'update_profile_payload',
    'Patch a ShardBrowser Profile with the official flat payload shape. Omitted fields keep their value; empty folder, proxy_id or color clear the binding. password and rev currently return unsupported instead of being silently ignored.',
    {
      id,
      name: z.string().min(1).max(100).optional(),
      notes: z.string().max(120).optional(),
      folder: z.string().max(64).optional(),
      proxy_id: z.string().max(256).optional(),
      proxy: z.string().min(1).max(8192).optional(),
      color: profileColor.optional(),
      extensions: extensionIds.optional(),
      tags: z.array(z.string().min(1).max(128)).max(64).optional(),
      refresh_rate: refreshRate.optional(),
      fingerprint: object.optional(),
      password: password.optional(),
      rev: z.number().int().min(0).optional(),
    },
    ({ connectionId, id, ...body }) =>
      api(profilePath(id), { connectionId, method: 'PATCH', body }),
  )
  tool(
    'delete_profile',
    'Move an active Profile to Trash. This does not permanently delete browser data; use purge_trash_profile only after explicit confirmation.',
    { id },
    ({ connectionId, id }) => api(profilePath(id), { connectionId, method: 'DELETE' }),
  )
  tool(
    'start_profile',
    'Start a Profile through ShardBrowser. Returns the live CDP endpoint when available. Password-protected Profiles require password. A Profile configured for direct network access requires confirmDirect:true for this launch; the backend rejects an omitted confirmation. headless is supported for ShardBrowser Profiles; cdp:false is rejected because this API always uses CDP.',
    {
      id,
      password: password.optional(),
      cdp: z.boolean().optional(),
      headless: z.boolean().optional(),
      confirmDirect: z.boolean().optional(),
    },
    ({ connectionId, id, ...body }) =>
      api(`${profilePath(id)}/start`, {
        connectionId,
        method: 'POST',
        body,
      }),
  )
  tool(
    'cancel_profile_launch',
    'Request cancellation of a launch that is still before its engine spawn. The start request settles as launch_cancelled when the boundary is observed; a launched browser is not stopped by this call.',
    { id },
    ({ connectionId, id }) =>
      api(`${profilePath(id)}/launch-cancel`, {
        connectionId,
        method: 'POST',
      }),
  )
  tool(
    'stop_profile',
    'Stop a running Profile. Password-protected Profiles require password so their local data can be sealed again.',
    { id, password: password.optional() },
    ({ connectionId, id, ...body }) =>
      api(`${profilePath(id)}/stop`, {
        connectionId,
        method: 'POST',
        body,
      }),
  )
  tool(
    'get_profile_cdp',
    'Read the live CDP endpoint (port, http_url, web_socket_debugger_url) for an already-running Profile in the specified Workspace.',
    { id },
    ({ connectionId, id }) => api(`${profilePath(id)}/cdp`, { connectionId }),
  )
  tool(
    'list_running_profiles',
    'List Profiles observed as running in the specified Workspace.',
    {},
    ({ connectionId }) => api('/running', { connectionId }),
  )
  tool(
    'list_trash',
    'List Profiles currently held in this Workspace Trash.',
    {},
    ({ connectionId }) => api('/trash', { connectionId }),
  )
  tool(
    'restore_trash_profile',
    'Restore a Profile from Trash to its original Workspace.',
    { id },
    ({ connectionId, id }) =>
      api(`${trashPath(id)}/restore`, { connectionId, method: 'POST' }),
  )
  tool(
    'purge_trash_profile',
    'Permanently delete a Profile from Trash and its local browser data. This cannot be undone; call only after explicit user confirmation.',
    { id },
    ({ connectionId, id }) => api(trashPath(id), { connectionId, method: 'DELETE' }),
  )
  tool(
    'list_folders',
    'List the Folders in this Workspace with their Profile counts and appearance.',
    {},
    ({ connectionId }) => api('/folders', { connectionId }),
  )
  tool(
    'get_folder',
    'Read one Folder in this Workspace.',
    { id },
    ({ connectionId, id }) => api(folderPath(id), { connectionId }),
  )
  tool(
    'create_folder',
    'Create a Folder in this Workspace.',
    {
      name: z.string().min(1).max(64),
      note: z.string().max(120).optional(),
      color: folderColor.nullable().optional(),
      icon: folderIcon.optional(),
    },
    ({ connectionId, ...body }) =>
      api('/folders', { connectionId, method: 'POST', body }),
  )
  tool(
    'update_folder',
    'Patch a Folder. Omitted fields keep their current value.',
    {
      id,
      name: z.string().min(1).max(64).optional(),
      note: z.string().max(120).optional(),
      color: folderColor.nullable().optional(),
      icon: folderIcon.optional(),
    },
    ({ connectionId, id, ...body }) =>
      api(folderPath(id), { connectionId, method: 'PATCH', body }),
  )
  tool(
    'delete_folder',
    'Delete a Folder. By default its Profiles are unfiled; set deleteProfiles to move them to Trash instead. This is a destructive move and should be explicitly confirmed.',
    { id, deleteProfiles: z.boolean().default(false) },
    ({ connectionId, id, deleteProfiles }) =>
      api(folderPath(id), {
        connectionId,
        method: 'DELETE',
        query: { deleteProfiles },
      }),
  )
  tool(
    'list_tags',
    'List this Workspace tags and the Profile-to-tag assignments.',
    {},
    ({ connectionId }) => api('/tags', { connectionId }),
  )
  tool(
    'save_tag',
    'Create a tag, or rename/recolor it when id is supplied. New tags default to the blue palette entry only when color is omitted.',
    {
      id: z.string().min(1).max(128).optional(),
      name: z.string().min(1).max(32),
      color: tagColor.optional(),
    },
    ({ connectionId, ...body }) => api('/tags', { connectionId, method: 'POST', body }),
  )
  tool(
    'delete_tag',
    'Delete a tag; Profiles that carried it stay without it.',
    { tagId },
    ({ connectionId, tagId }) => api(tagPath(tagId), { connectionId, method: 'DELETE' }),
  )
  tool(
    'set_profile_tags',
    'Replace a Profile tag set with exactly these tag ids or names. An empty array clears all tags; unknown tags are rejected.',
    { id, tags: z.array(z.string().min(1).max(128)).max(64) },
    ({ connectionId, id, tags }) =>
      api(`${profilePath(id)}/tags`, {
        connectionId,
        method: 'PUT',
        body: { tags },
      }),
  )
  tool(
    'list_templates',
    'List named Profile templates for this Workspace.',
    {},
    ({ connectionId }) => api('/templates', { connectionId }),
  )
  tool(
    'save_template',
    'Create or replace a named Profile template. A supplied template replaces the stored settings as a whole, so include every setting you intend to keep.',
    {
      id: z.string().uuid().optional(),
      name: z.string().min(1).max(64),
      isDefault: z.boolean().default(false),
      folderId: nullableText.optional(),
      tagIds: z.array(z.string().min(1).max(128)).max(64).default([]),
      sourcePresetId: nullableText.optional(),
      sourceOs: z.enum(['macOS', 'Windows', 'Linux', 'Android']).optional(),
      settings: templateSettings.default({}),
    },
    ({ connectionId, ...body }) =>
      api('/templates', { connectionId, method: 'POST', body }),
  )
  tool(
    'delete_template',
    'Delete a named Profile template. Existing Profiles are unchanged.',
    { id },
    ({ connectionId, id }) => api(templatePath(id), { connectionId, method: 'DELETE' }),
  )
  tool(
    'create_profile_from_template',
    'Create a Profile from a named template. A fresh fingerprint is drawn from the template source; missing proxy, extension and tag references are omitted. folderId defaults to the template folder. operationId is durable request identity and must be reused after an uncertain result.',
    {
      templateId: id,
      operationId,
      name: z.string().min(1).max(100).optional(),
      notes: z.string().max(120).optional(),
      folderId: nullableText.optional(),
    },
    ({ connectionId, templateId, ...body }) =>
      api(`${templatePath(templateId)}/profiles`, {
        connectionId,
        method: 'POST',
        body,
      }),
  )
  tool(
    'export_profile_cookies',
    'Read and decrypt the ShardBrowser Cookie store for a Profile. Password-protected Profiles must be unlocked through the desktop UI.',
    { id },
    ({ connectionId, id }) => api(`${profilePath(id)}/cookies`, { connectionId }),
  )
  tool(
    'import_profile_cookies',
    'Write cookies into a stopped ShardBrowser Profile. A running Profile is rejected; stop it first.',
    { id, cookies: z.array(cookie).max(50_000) },
    ({ connectionId, id, cookies }) =>
      api(`${profilePath(id)}/cookies`, {
        connectionId,
        method: 'POST',
        body: { cookies },
      }),
  )
  tool(
    'clear_profile_local_data',
    'Clear selected local browser data (cookies, cache, siteData, history) for a stopped ShardBrowser Profile while preserving fingerprint identity, bookmarks, extensions and Local State. At least one category must be true.',
    {
      id,
      cookies: z.boolean().optional(),
      cache: z.boolean().optional(),
      siteData: z.boolean().optional(),
      history: z.boolean().optional(),
    },
    ({ connectionId, id, cookies, cache, siteData, history }) => {
      const body = {
        cookies: Boolean(cookies),
        cache: Boolean(cache),
        siteData: Boolean(siteData),
        history: Boolean(history),
      }
      if (!body.cookies && !body.cache && !body.siteData && !body.history) {
        throw new Error('Select at least one local data category to clear')
      }
      return api(`${profilePath(id)}/clear-data`, {
        connectionId,
        method: 'POST',
        body,
      })
    },
  )
  return server
}
