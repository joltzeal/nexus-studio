import { z } from 'zod'

export const BrowserProviderIdSchema = z.enum([
  'cloakbrowser',
  'adspower',
  'bitbrowser',
  'aliasmode',
  'shardbrowser',
  'camoufox',
])
export const WindowStateSchema = z.enum([
  'stopped',
  'starting',
  'running',
  'stopping',
  'unknown',
  'missing',
])
export const ProxyModeSchema = z.enum(['direct', 'manual', 'plugin', 'provider'])

export const BrowserProxyEntrySchema = z.strictObject({
  id: z.string().max(128),
  name: z.string(),
  kind: z.enum(['http', 'https', 'socks5']),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535),
  username: z.string(),
  password: z.string(),
  country: z.string(),
  notes: z.string(),
})

export const BrowserProxyTestSnapshotSchema = z.strictObject({
  first_seen: z.string(),
  last_seen: z.string(),
  ip: z.string(),
  country_code: z.string(),
  country: z.string(),
  region: z.string(),
  city: z.string(),
  isp: z.string(),
  timezone: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  tcp_ms: z.number().int().nonnegative().nullable(),
  udp_ms: z.number().int().nonnegative().nullable(),
  udp_error: z.string().nullable(),
  geo_error: z.string().nullable(),
  provider: z.string(),
})

export const BrowserProxyUsageSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  connectionId: z.string().min(1),
  proxyId: z.string().min(1),
})

export const BrowserProxyChangeIpResultSchema = z.strictObject({
  before: z.string(),
  ip: z.string(),
  country: z.string(),
  city: z.string(),
  changed: z.boolean(),
})

export const BrowserPluginProxyUsageSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  connectionId: z.string().min(1),
  endpoint: z.number().int().positive().nullable(),
  followsDefault: z.boolean(),
})

export type BrowserProxyEntry = z.infer<typeof BrowserProxyEntrySchema>
export type BrowserProxyTestSnapshot = z.infer<typeof BrowserProxyTestSnapshotSchema>
export type BrowserProxyUsage = z.infer<typeof BrowserProxyUsageSchema>
export type BrowserProxyChangeIpResult = z.infer<typeof BrowserProxyChangeIpResultSchema>
export type BrowserPluginProxyUsage = z.infer<typeof BrowserPluginProxyUsageSchema>

const hasControlChars = (value: string) =>
  Array.from(value).some((ch) => {
    const code = ch.codePointAt(0) ?? 0
    return code < 32 || code === 127
  })

const id = z.string().min(1)
const timestamp = z.number().int().nonnegative()
const kernelVersion = z.string().min(1).nullable()

export const CloakFingerprintSchema = z
  .strictObject({
    nativeFingerprint: z.boolean().optional(),
    platform: z.enum(['windows', 'macos', 'linux']).optional(),
    gpuVendor: z.enum(['nvidia', 'intel']).optional(),
    hardwareConcurrency: z.number().int().min(1).max(64).optional(),
    deviceMemory: z.number().int().min(1).max(64).optional(),
    screenWidth: z.number().int().min(800).max(7680).optional(),
    screenHeight: z.number().int().min(600).max(4320).optional(),
    platformVersion: z
      .string()
      .max(32)
      .regex(/^\d+(?:\.\d+)*$/)
      .optional(),
    storageQuota: z.number().int().min(1024).max(1_048_576).optional(),
    taskbarHeight: z.number().int().min(0).max(200).optional(),
    webrtcIp: z
      .string()
      .max(45)
      .refine((value) => value === 'auto' || /^[0-9a-f:.]+$/i.test(value))
      .optional(),
    noise: z.boolean().optional(),
    allowThirdPartyCookies: z.boolean().optional(),
    sapiVoices: z.boolean().optional(),
    maxTouchPoints: z.number().int().min(0).max(10).optional(),
    searchEngine: z
      .string()
      .max(512)
      .refine(
        (value) =>
          ['google', 'bing', 'duckduckgo', 'none'].includes(value) ||
          /^https?:\/\/[^/\s]+/i.test(value),
      )
      .optional(),
    transparentProxy: z.boolean().optional(),
    transparentProxyDns: z
      .string()
      .max(512)
      .refine((value) => value === 'local' || /^https?:\/\/[^/\s]+/i.test(value))
      .optional(),
    portableCookies: z.boolean().optional(),
    humanize: z.boolean().optional(),
    humanPreset: z.enum(['default', 'careful']).optional(),
    licenseRoute: z.enum(['auto', 'direct', 'proxy']).optional(),
    colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
    extensionPaths: z
      .array(
        z
          .string()
          .min(1)
          .max(1024)
          .refine((value) => !hasControlChars(value)),
      )
      .max(16)
      .optional(),
  })
  .refine(
    (value) => (value.screenWidth === undefined) === (value.screenHeight === undefined),
    { message: 'screenWidth and screenHeight must be set together' },
  )

const switchValue = z.enum(['0', '1'])

export const BitBrowserFingerprintSchema = z.strictObject({
  coreProduct: z.enum(['chrome', 'firefox']).optional(),
  version: z.string().max(32).optional(),
  userAgent: z.string().max(512).optional(),
  ostype: z.enum(['PC', 'Android', 'IOS']).optional(),
  os: z.string().max(32).optional(),
  osVersion: z.string().max(32).optional(),
  webglManufacturer: z.string().max(128).optional(),
  webglRender: z.string().max(256).optional(),
  webGLMeta: switchValue.optional(),
  hardwareConcurrency: z.number().int().min(1).max(64).optional(),
  deviceMemory: z.number().int().min(1).max(8).optional(),
  resolutionWidth: z.number().int().min(800).max(7680).optional(),
  resolutionHeight: z.number().int().min(600).max(4320).optional(),
  devicePixelRatio: z
    .string()
    .regex(/^(?:1|1\.5|2|2\.5|3)$/)
    .optional(),
  canvas: switchValue.optional(),
  webGL: switchValue.optional(),
  audioContext: switchValue.optional(),
  mediaDevice: switchValue.optional(),
  speechVoices: switchValue.optional(),
  webRTC: z.enum(['0', '1', '2', '3']).optional(),
  ignoreHttpsErrors: z.boolean().optional(),
  position: z.enum(['0', '1', '2']).optional(),
  isIpCreatePosition: z.boolean().optional(),
  lat: z.string().optional(),
  lng: z.string().optional(),
  precisionData: z.string().optional(),
  isIpCreateDisplayLanguage: z.boolean().optional(),
  displayLanguages: z.string().max(256).optional(),
  resolutionType: switchValue.optional(),
  windowSizeLimit: z.boolean().optional(),
  fontType: z.enum(['0', '2']).optional(),
  doNotTrack: switchValue.optional(),
  clientRectNoiseEnabled: z.boolean().optional(),
  portScanProtect: switchValue.optional(),
  portWhiteList: z.string().max(512).optional(),
  deviceInfoEnabled: z.boolean().optional(),
  computerName: z.string().max(64).optional(),
  macAddr: z.string().max(64).optional(),
  hostIP: z.string().max(45).optional(),
  disableSslCipherSuitesFlag: z.boolean().optional(),
  disableSslCipherSuites: z.string().max(1024).optional(),
  enablePlugins: z.boolean().optional(),
  plugins: z.string().max(8192).optional(),
  launchArgs: z.string().max(1024).optional(),
  timezoneOffset: z.number().int().min(-840).max(840).optional(),
  randomFingerprint: z.boolean().optional(),
})

const validDecimalInRange = (value: string, min: number, max: number) => {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return false
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= min && parsed <= max
}

export const CamoufoxFingerprintSchema = z
  .strictObject({
    webglVendor: z
      .string()
      .min(1)
      .max(128)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    webglRenderer: z
      .string()
      .min(1)
      .max(256)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    screenWidth: z.number().int().min(800).max(7680).optional(),
    screenHeight: z.number().int().min(600).max(4320).optional(),
    devicePixelRatio: z.enum(['1', '1.5', '2']).optional(),
    webrtc: z.enum(['auto', 'block']).optional(),
    canvasNoise: z.enum(['auto', 'on', 'off']).optional(),
    fontSpacingSeed: z.boolean().optional(),
    doNotTrack: z.boolean().optional(),
    globalPrivacyControl: z.boolean().optional(),
    latitude: z
      .string()
      .min(1)
      .max(32)
      .refine((v) => validDecimalInRange(v, -90, 90))
      .optional(),
    longitude: z
      .string()
      .min(1)
      .max(32)
      .refine((v) => validDecimalInRange(v, -180, 180))
      .optional(),
    accuracy: z.number().int().min(1).max(100_000).optional(),
    ublockOrigin: z.boolean().optional(),
  })
  .refine(
    (v) =>
      (v.webglVendor !== undefined) === (v.webglRenderer !== undefined) &&
      (v.screenWidth !== undefined) === (v.screenHeight !== undefined) &&
      (v.latitude !== undefined) === (v.longitude !== undefined),
  )

export const ALIASMODE_GPU_ANCHORS = [
  'windows-d3d11-intel-79dfeb5b4f99',
  'windows-d3d11-nvidia-0947761dfbe9',
  'windows-d3d11-qualcomm-6388f9914f3f',
  'macos-metal-apple-850a91233555',
  'linux-vulkan-nvidia-adf287b8f0ee',
  'linux-swiftshader-google-6922d61bab83',
] as const

const validPortList = (value: string) => {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 256) return false
  const parts = trimmed.split(',')
  if (parts.length > 32) return false
  return parts.every((raw) => {
    const item = raw.trim()
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(item)
    if (!match) return false
    const start = Number(match[1])
    const end = match[2] !== undefined ? Number(match[2]) : start
    return start >= 1 && start <= 65_535 && end >= start && end <= 65_535
  })
}

export const AliasModeFingerprintSchema = z
  .strictObject({
    // Shared fields (Chromium & Firefox)
    screenWidth: z.number().int().min(800).max(7680).optional(),
    screenHeight: z.number().int().min(600).max(4320).optional(),
    latitude: z
      .string()
      .min(1)
      .max(32)
      .refine((v) => validDecimalInRange(v, -90, 90))
      .optional(),
    longitude: z
      .string()
      .min(1)
      .max(32)
      .refine((v) => validDecimalInRange(v, -180, 180))
      .optional(),
    accuracy: z.number().int().min(1).max(100_000).optional(),
    windowLabel: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    // Chromium-only fields
    nativeFingerprint: z.boolean().optional(),
    gpuMode: z.enum(['auto', 'host', 'anchor']).optional(),
    gpuAnchor: z.enum(ALIASMODE_GPU_ANCHORS).optional(),
    gpuVendor: z
      .string()
      .min(1)
      .max(128)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    gpuRenderer: z
      .string()
      .min(1)
      .max(256)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    deviceMemory: z.number().int().min(1).max(64).optional(),
    noise: z.boolean().optional(),
    webrtcIp: z
      .string()
      .max(45)
      .refine((value) => value === 'auto' || /^[0-9a-f:.]+$/i.test(value))
      .optional(),
    webrtcUdp: z.enum(['direct', 'block']).optional(),
    closedLoopbackPorts: z.string().min(1).max(256).refine(validPortList).optional(),
    extensionPaths: z
      .array(
        z
          .string()
          .min(1)
          .max(1024)
          .refine((value) => !hasControlChars(value)),
      )
      .max(16)
      .optional(),
    // Firefox-only fields
    webglVendor: z
      .string()
      .min(1)
      .max(128)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    webglRenderer: z
      .string()
      .min(1)
      .max(256)
      .refine((v) => v.trim().length > 0 && !hasControlChars(v))
      .optional(),
    devicePixelRatio: z.enum(['1', '1.5', '2']).optional(),
    webrtc: z.enum(['auto', 'block']).optional(),
    doNotTrack: z.boolean().optional(),
    blockMedia: z.boolean().optional(),
  })
  .refine(
    (v) =>
      (v.screenWidth !== undefined) === (v.screenHeight !== undefined) &&
      (v.latitude !== undefined) === (v.longitude !== undefined) &&
      (v.webglVendor !== undefined) === (v.webglRenderer !== undefined) &&
      !(v.gpuMode === 'host' && v.gpuAnchor !== undefined) &&
      !(
        v.nativeFingerprint === true &&
        ((v.gpuMode !== undefined && v.gpuMode !== 'auto') ||
          v.gpuAnchor !== undefined ||
          v.gpuVendor !== undefined ||
          v.gpuRenderer !== undefined ||
          v.deviceMemory !== undefined)
      ),
  )

export const WindowSettingsSchema = z.strictObject({
  platform: z.enum(['Vinted', 'Poshmark', '其他']),
  note: z.string().refine((value) => Array.from(value).length <= 120),
  geoip: z.boolean(),
  timezone: z.string(),
  locale: z.string(),
  viewport: z.enum(['default', '1440x900', '1920x1080']),
  fingerprintSeed: z.number().int().min(1).max(2_147_483_647).nullable(),
  aliasEngine: z.enum(['chromium', 'firefox']).nullable(),
  operatingSystem: z.enum(['host', 'windows', 'macos', 'linux']),
  cpuCores: z.number().int().min(1).max(64).nullable(),
  startUrl: z.string(),
  extraLaunchArgs: z.string().max(8192).default(''),
  shardbrowserCamera: z.enum(['virtual', 'obs', 'host']).nullable().optional(),
  shardbrowser: z.record(z.string(), z.json()).nullable().optional(),
  cloakbrowser: CloakFingerprintSchema.nullable().optional(),
  bitbrowser: BitBrowserFingerprintSchema.nullable().optional(),
  camoufox: CamoufoxFingerprintSchema.nullable().optional(),
  aliasmode: AliasModeFingerprintSchema.nullable().optional(),
})

const TemplateNoiseSchema = z.enum(['real', 'auto'])

/** The settings a named Profile template may carry. Identity, notes,
 *  cookies and passwords never belong here. */
export const BrowserProfileTemplateSettingsSchema = z.strictObject({
  timezone: z.string().max(128).optional(),
  language: z.string().max(64).optional(),
  uiLanguage: z.enum(['system', 'profile']).optional(),
  webrtc: z.enum(['auto', 'tcp_only', 'block']).optional(),
  doNotTrack: z.boolean().optional(),
  noiseCanvas: TemplateNoiseSchema.optional(),
  noiseWebgl: TemplateNoiseSchema.optional(),
  noiseAudio: TemplateNoiseSchema.optional(),
  noiseClientRects: TemplateNoiseSchema.optional(),
  noiseSensors: TemplateNoiseSchema.optional(),
  noiseFonts: TemplateNoiseSchema.optional(),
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
  refreshRate: z.number().int().min(1).max(1_000).optional(),
  keepFocus: z.boolean().optional(),
  maximized: z.boolean().optional(),
  proxyId: z
    .string()
    .max(128)
    .refine((value) =>
      Array.from(value).every((ch) => {
        const code = ch.codePointAt(0) ?? 0
        return code >= 32 && code !== 127
      }),
    )
    .optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i)
    .optional(),
  extensions: z.array(z.string().min(1).max(128)).max(128).optional(),
  androidMedia: z.boolean().optional(),
  extraLaunchArgs: z.string().max(8192).optional(),
})

export const BrowserProfileTemplateSchema = z.strictObject({
  id: z.uuid(),
  connectionId: id,
  name: z.string().min(1).max(64),
  isDefault: z.boolean(),
  folderId: z.uuid().nullable(),
  tagIds: z.array(z.string().min(1).max(128)).max(64),
  sourcePresetId: z.string().min(1).max(128).nullable(),
  sourceOs: z.enum(['macOS', 'Windows', 'Linux', 'Android']).nullable(),
  settings: BrowserProfileTemplateSettingsSchema,
  updatedAt: timestamp,
})

export const SaveBrowserProfileTemplateInputSchema = z.strictObject({
  id: z.uuid().nullable(),
  name: z.string().min(1).max(64),
  isDefault: z.boolean(),
  folderId: z.uuid().nullable(),
  tagIds: z.array(z.string().min(1).max(128)).max(64),
  sourcePresetId: z.string().min(1).max(128).nullable(),
  sourceOs: z.enum(['macOS', 'Windows', 'Linux', 'Android']).nullable(),
  settings: BrowserProfileTemplateSettingsSchema,
})

export const BrowserCapabilitiesSchema = z.strictObject({
  create: z.boolean(),
  update: z.boolean(),
  deleteEnvironment: z.boolean(),
  attach: z.boolean(),
  manualProxy: z.boolean(),
  proxyPlugin: z.boolean(),
  geoip: z.boolean(),
  fingerprintSeed: z.boolean(),
  kernelSelection: z.boolean(),
  transfer: z.boolean(),
  bookmarks: z.boolean().default(false),
  extensions: z.boolean().default(false),
})

const editableFields = {
  name: z.string().min(1),
  proxyMode: ProxyModeSchema,
  proxy: z.string().nullable(),
  proxyId: id.nullable().optional(),
  proxyPlugin: id.nullable(),
  proxyEndpoint: z.number().int().positive().nullable(),
  settings: WindowSettingsSchema,
  groupId: id.nullable(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i)
    .nullable()
    .optional(),
  pinned: z.boolean().optional(),
  tagIds: z
    .array(
      z
        .string()
        .min(1)
        .max(128)
        .refine((v) => !hasControlChars(v)),
    )
    .max(64)
    .optional(),
  extensionIds: z
    .array(
      z
        .string()
        .min(1)
        .max(128)
        .refine((v) => !hasControlChars(v)),
    )
    .max(256)
    .optional(),
}

export const BrowserWindowSchema = z.strictObject({
  id,
  ...editableFields,
  name: z.string(),
  protected: z.boolean(),
  temporary: z.boolean(),
  providerId: BrowserProviderIdSchema,
  connectionId: id,
  providerProfileId: id,
  origin: z.enum(['created', 'attached']),
  state: WindowStateSchema,
  version: z.string(),
  // An external browser may report a vendor-specific kernel label.
  kernelVersion: z.string().nullable(),
  createdAt: timestamp,
  lastOpenedAt: timestamp.nullable(),
  sortOrder: z.number().int().nonnegative(),
  activity: z
    .object({
      launches: z.number().int().nonnegative(),
      totalRuntimeMs: z.number().int().nonnegative(),
    })
    .optional(),
})

export const CreateBrowserWindowInputSchema = z.strictObject({
  operationId: z.uuid(),
  connectionId: id,
  ...editableFields,
  kernelVersion,
})
export const UpdateBrowserWindowInputSchema = z.strictObject({
  id,
  ...editableFields,
})
export const MoveBrowserWindowsGroupInputSchema = z.strictObject({
  connectionId: id,
  ids: z
    .array(z.uuid())
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, '窗口不能重复'),
  groupId: z.uuid().nullable(),
})

export const BrowserConnectionSchema = z.strictObject({
  id,
  providerId: BrowserProviderIdSchema,
  name: z.string().min(1),
  endpoint: z.string(),
  apiKey: z.string().nullable(),
  defaultGroupId: id.nullable(),
  scopeLabel: z.string(),
  scopeId: id.nullable(),
  scopeConfirmed: z.boolean(),
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  capabilities: BrowserCapabilitiesSchema,
})

export const SaveBrowserConnectionInputSchema = z.strictObject({
  id: id.optional(),
  providerId: BrowserProviderIdSchema,
  name: z.string().trim().min(1),
  endpoint: z.string(),
  apiKey: z.string().nullable(),
  defaultGroupId: id.nullable(),
  scopeLabel: z.string(),
})
export const BrowserConnectionProbeSchema = z.strictObject({
  connected: z.boolean(),
  message: z.string(),
  scopeId: id.nullable(),
  capabilities: BrowserCapabilitiesSchema,
})
export const CopyDispositionSchema = z.enum([
  'direct',
  'transformed',
  'regenerated',
  'deferred',
  'unsupported',
])
export const CopyFieldReportSchema = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1),
  disposition: CopyDispositionSchema,
  detail: z.string(),
})
export const CopyDeferredSchema = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1),
  reason: z.string(),
})
export const CopyFolderModeSchema = z.enum(['root', 'existing', 'recreate'])
export const CopyFolderPlanSchema = z.strictObject({
  mode: CopyFolderModeSchema,
  sourceName: z.string().optional(),
  targetId: id.optional(),
  targetName: z.string().optional(),
})
export const CopyTagSchema = z.strictObject({
  id: id,
  name: z.string().min(1),
  color: z.enum(['blue', 'violet', 'magenta', 'red', 'orange', 'yellow', 'green', 'sky']),
})
export const CopyProxySchema = z.strictObject({
  mode: ProxyModeSchema,
  label: z.string(),
})
export const CopySourceSchema = z.strictObject({
  id,
  name: z.string(),
  providerId: BrowserProviderIdSchema,
  connectionId: id,
  connectionName: z.string(),
  state: WindowStateSchema,
  kernelVersion: z.string().min(1).optional(),
})
export const CopyTargetSchema = z.strictObject({
  connectionId: id,
  providerId: BrowserProviderIdSchema,
  connectionName: z.string(),
  kernelVersion: z.string().min(1),
  fingerprintId: id,
  fingerprintLabel: z.string(),
  fingerprintPlatform: z.string(),
  fingerprintGpu: z.string(),
})
export const CopyPlanSchema = z.strictObject({
  planId: z.uuid(),
  expiresAt: timestamp,
  source: CopySourceSchema,
  target: CopyTargetSchema,
  name: z.string().min(1),
  notes: z.string(),
  folder: CopyFolderPlanSchema,
  tags: z.array(CopyTagSchema),
  proxy: CopyProxySchema,
  includeCookies: z.boolean(),
  fields: z.array(CopyFieldReportSchema),
  deferred: z.array(CopyDeferredSchema),
  warnings: z.array(z.string()),
})
export const CopyProfileOptionsSchema = z.strictObject({
  name: z.string().max(40).nullable().optional(),
  folderId: id.nullable().optional(),
  recreateFolder: z.boolean().default(false),
  includeCookies: z.boolean().default(false),
  kernelVersion: z.string().min(1).nullable().optional(),
})
export const PrepareCopyProfileInputSchema = z.strictObject({
  sourceId: id,
  targetConnectionId: id,
  options: CopyProfileOptionsSchema,
})
export const ExecuteCopyProfileInputSchema = z.strictObject({
  planId: z.uuid(),
})
export const RemoteProfileSchema = z.strictObject({
  id,
  name: z.string(),
  kernelVersion: z.string().nullable(),
  createdAt: timestamp.nullable(),
  providerConfig: z.record(z.string(), z.unknown()),
})
export const ProviderGroupSchema = z.strictObject({ id, name: z.string() })
export const BrowserOperationSchema = z.strictObject({
  id: z.uuid(),
  windowId: id,
  connectionId: id,
  kind: z.string().min(1),
  phase: z.string().min(1),
  message: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export const ResolveBrowserOperationInputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    id: z.uuid(),
    action: z.literal('associate'),
    providerProfileId: id,
    confirmed: z.literal(true),
  }),
  z.strictObject({
    id: z.uuid(),
    action: z.literal('abandon'),
    confirmed: z.literal(true),
  }),
])
export const BrowserErrorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string().min(1),
  retryable: z.boolean(),
})

export const PaymentGatewaySchema = z.enum(['stripe', 'paypal', 'all'])
export const PaymentEndpointStatusSchema = z.enum([
  'ok',
  'proxy_blocked_403',
  'proxy_blocked_ruleset',
  'proxy_auth_failed',
  'proxy_tunnel_aborted',
  'timeout',
  'unreachable',
  'error',
])
export const PaymentEndpointCheckSchema = z.strictObject({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535),
  role: z.string().min(1),
  required: z.boolean(),
  status: PaymentEndpointStatusSchema,
  httpStatus: z.number().int().nullable(),
  socksReply: z.number().int().nullable(),
  latencyMs: z.number().int().nonnegative().nullable(),
  detail: z.string(),
})
export const PaymentVerdictSchema = z.enum([
  'pass',
  'blocked',
  'auth_failed',
  'failed',
  'unsupported_provider_proxy',
])
export const PaymentProxyVerifyResultSchema = z.strictObject({
  proxyId: id,
  proxyName: z.string(),
  proxyKind: z.enum(['http', 'https', 'socks5']),
  proxyAddress: z.string().min(1),
  gateway: PaymentGatewaySchema,
  verdict: PaymentVerdictSchema,
  summary: z.string(),
  checkedAt: timestamp,
  endpoints: z.array(PaymentEndpointCheckSchema),
})
export const PaymentLiveFailureSchema = z.strictObject({
  url: z.string(),
  errorText: z.string(),
})
export const PaymentLiveCheckSchema = z.strictObject({
  ready: z.boolean(),
  loadError: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  failedRequests: z.array(PaymentLiveFailureSchema),
  summary: z.string(),
})
export const PaymentProfileVerifyResultSchema = z.strictObject({
  profileId: id,
  profileName: z.string(),
  connectionId: id,
  providerId: BrowserProviderIdSchema,
  proxyMode: ProxyModeSchema,
  proxyLabel: z.string(),
  gateway: PaymentGatewaySchema,
  mode: z.enum(['fast', 'live']),
  verdict: PaymentVerdictSchema,
  summary: z.string(),
  checkedAt: timestamp,
  endpoints: z.array(PaymentEndpointCheckSchema),
  live: PaymentLiveCheckSchema.nullable(),
  supportsLiveCdp: z.boolean(),
})

export type BrowserProviderId = z.infer<typeof BrowserProviderIdSchema>
export type WindowState = z.infer<typeof WindowStateSchema>
export type ProxyMode = z.infer<typeof ProxyModeSchema>
export type CamoufoxFingerprint = z.infer<typeof CamoufoxFingerprintSchema>
export type AliasModeGpuAnchor = (typeof ALIASMODE_GPU_ANCHORS)[number]
export type AliasModeFingerprint = z.infer<typeof AliasModeFingerprintSchema>
export type WindowSettings = z.infer<typeof WindowSettingsSchema>
export type BrowserProfileTemplateSettings = z.infer<
  typeof BrowserProfileTemplateSettingsSchema
>
export type BrowserProfileTemplate = z.infer<typeof BrowserProfileTemplateSchema>
export type SaveBrowserProfileTemplateInput = z.infer<
  typeof SaveBrowserProfileTemplateInputSchema
>
export type BrowserCapabilities = z.infer<typeof BrowserCapabilitiesSchema>
export type BrowserWindow = z.infer<typeof BrowserWindowSchema>
export type CreateBrowserWindowInput = z.infer<typeof CreateBrowserWindowInputSchema>
export type UpdateBrowserWindowInput = z.infer<typeof UpdateBrowserWindowInputSchema>
export type MoveBrowserWindowsGroupInput = z.infer<
  typeof MoveBrowserWindowsGroupInputSchema
>
export type BrowserConnection = z.infer<typeof BrowserConnectionSchema>
export type SaveBrowserConnectionInput = z.infer<typeof SaveBrowserConnectionInputSchema>
export type BrowserConnectionProbe = z.infer<typeof BrowserConnectionProbeSchema>
export type CopyDisposition = z.infer<typeof CopyDispositionSchema>
export type CopyFieldReport = z.infer<typeof CopyFieldReportSchema>
export type CopyDeferred = z.infer<typeof CopyDeferredSchema>
export type CopyFolderMode = z.infer<typeof CopyFolderModeSchema>
export type CopyFolderPlan = z.infer<typeof CopyFolderPlanSchema>
export type CopyTag = z.infer<typeof CopyTagSchema>
export type CopyProxy = z.infer<typeof CopyProxySchema>
export type CopySource = z.infer<typeof CopySourceSchema>
export type CopyTarget = z.infer<typeof CopyTargetSchema>
export type CopyPlan = z.infer<typeof CopyPlanSchema>
export type CopyProfileOptions = z.infer<typeof CopyProfileOptionsSchema>
export type PrepareCopyProfileInput = z.infer<typeof PrepareCopyProfileInputSchema>
export type ExecuteCopyProfileInput = z.infer<typeof ExecuteCopyProfileInputSchema>
export type RemoteProfile = z.infer<typeof RemoteProfileSchema>
export type ProviderGroup = z.infer<typeof ProviderGroupSchema>
export type BrowserOperation = z.infer<typeof BrowserOperationSchema>
export type ResolveBrowserOperationInput = z.infer<
  typeof ResolveBrowserOperationInputSchema
>
export type BrowserError = z.infer<typeof BrowserErrorSchema>
export type PaymentGateway = z.infer<typeof PaymentGatewaySchema>
export type PaymentEndpointStatus = z.infer<typeof PaymentEndpointStatusSchema>
export type PaymentEndpointCheck = z.infer<typeof PaymentEndpointCheckSchema>
export type PaymentVerdict = z.infer<typeof PaymentVerdictSchema>
export type PaymentProxyVerifyResult = z.infer<typeof PaymentProxyVerifyResultSchema>
export type PaymentLiveFailure = z.infer<typeof PaymentLiveFailureSchema>
export type PaymentLiveCheck = z.infer<typeof PaymentLiveCheckSchema>
export type PaymentProfileVerifyResult = z.infer<typeof PaymentProfileVerifyResultSchema>
