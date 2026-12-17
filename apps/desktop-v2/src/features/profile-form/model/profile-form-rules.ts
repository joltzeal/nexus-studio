import { launchArgsProblem } from '../../../raccoon/launch-args.ts'

/** Fields that only CloakBrowser's profile form edits. */
export type CloakProfileFields = {
  platform: 'Vinted' | 'Poshmark' | '其他'
  /** "__latest" while creating; an installed version, or the bound one, otherwise. */
  kernel: string
  geoip: boolean
  timezone: string
  locale: string
  viewport: 'default' | '1440x900' | '1920x1080'
  seed: string
  platformIdentity: '' | 'windows' | 'macos' | 'linux'
  gpuVendor: '' | 'nvidia' | 'intel'
  hardwareConcurrency: string
  deviceMemory: string
  screenWidth: string
  screenHeight: string
  platformVersion: string
  storageQuota: string
  taskbarHeight: string
  webrtcIp: string
  noiseOff: boolean
  allowThirdPartyCookies: boolean
  sapiVoicesOff: boolean
  maxTouchPoints: string
  searchEngine: string
  transparentProxy: boolean
  transparentProxyDns: string
  portableCookies: boolean
  nativeFingerprint: boolean
  humanize: boolean
  humanPreset: 'default' | 'careful'
  licenseRoute: 'auto' | 'direct' | 'proxy'
  colorScheme: '' | 'light' | 'dark' | 'no-preference'
  extensionPaths: string[]
  extraLaunchArgs: string
  startUrl: string
}

export type CloakProblems = Partial<Record<keyof CloakProfileFields, string>>

export const CLOAK_FORM_TABS = ['basics', 'proxy', 'fingerprint', 'extensions'] as const

export type CloakFormTab = (typeof CLOAK_FORM_TABS)[number]

const CLOAK_FINGERPRINT_FIELDS = [
  'viewport',
  'seed',
  'geoip',
  'timezone',
  'locale',
  'platformIdentity',
  'gpuVendor',
  'hardwareConcurrency',
  'deviceMemory',
  'screenWidth',
  'screenHeight',
  'platformVersion',
  'storageQuota',
  'taskbarHeight',
  'webrtcIp',
  'noiseOff',
  'allowThirdPartyCookies',
  'sapiVoicesOff',
  'maxTouchPoints',
  'searchEngine',
  'transparentProxy',
  'transparentProxyDns',
  'portableCookies',
  'nativeFingerprint',
  'humanize',
  'humanPreset',
  'colorScheme',
] as const satisfies readonly (keyof CloakProfileFields)[]

const CLOAK_PROXY_FIELDS = [
  'licenseRoute',
] as const satisfies readonly (keyof CloakProfileFields)[]

const CLOAK_BASICS_FIELDS = [
  'kernel',
  'startUrl',
  'extensionPaths',
  'extraLaunchArgs',
] as const satisfies readonly (keyof CloakProfileFields)[]

function validIanaTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function validLocaleList(value: string): boolean {
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0 || parts.length > 8) return false
  return parts.every((tag) => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag))
}

function validExtensionPath(value: string): boolean {
  if (!value || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) return false
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) return false
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
}

/** Why the CloakBrowser-only fields cannot be saved; empty when they can. */
export function cloakProblems(
  cloak: CloakProfileFields,
  hasProxy = true,
): CloakProblems {
  const out: CloakProblems = {}
  const integer = (
    field: keyof CloakProfileFields,
    value: string,
    low: number,
    high: number,
  ) => {
    if (!value.trim()) return
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < low || parsed > high)
      out[field] = `应为 ${low} 至 ${high} 的整数`
  }
  if (!cloak.kernel) out.kernel = '请选择内核版本'
  if (cloak.seed.trim() !== '') {
    const seed = Number(cloak.seed)
    if (!Number.isInteger(seed) || seed < 10_000 || seed > 99_999)
      out.seed = '应为 10000 至 99999 的整数'
  }
  integer('hardwareConcurrency', cloak.hardwareConcurrency, 1, 64)
  integer('deviceMemory', cloak.deviceMemory, 1, 64)
  integer('screenWidth', cloak.screenWidth, 800, 7680)
  integer('screenHeight', cloak.screenHeight, 600, 4320)
  if (!!cloak.screenWidth.trim() !== !!cloak.screenHeight.trim()) {
    if (!cloak.screenWidth.trim()) out.screenWidth = '请同时填写屏幕宽'
    if (!cloak.screenHeight.trim()) out.screenHeight = '请同时填写屏幕高'
  }
  integer('storageQuota', cloak.storageQuota, 1024, 1_048_576)
  integer('taskbarHeight', cloak.taskbarHeight, 0, 200)
  integer('maxTouchPoints', cloak.maxTouchPoints, 0, 10)
  if (cloak.platformVersion && !/^\d+(?:\.\d+)*$/.test(cloak.platformVersion))
    out.platformVersion = '应为数字和点，例如 10.0.0'
  if (
    cloak.webrtcIp &&
    cloak.webrtcIp !== 'auto' &&
    !/^[0-9a-f:.]+$/i.test(cloak.webrtcIp)
  )
    out.webrtcIp = '应为 auto 或 IP 地址'
  if (
    cloak.searchEngine &&
    !['google', 'bing', 'duckduckgo', 'none'].includes(cloak.searchEngine) &&
    !isHttpUrl(cloak.searchEngine)
  )
    out.searchEngine = '应为 google、bing、duckduckgo、none 或网址'
  if (
    cloak.transparentProxyDns &&
    cloak.transparentProxyDns !== 'local' &&
    !isHttpUrl(cloak.transparentProxyDns)
  )
    out.transparentProxyDns = '应为 local 或 DoH 网址'
  if (Array.from(cloak.timezone).length > 128) out.timezone = '最多 128 个字符'
  else if (cloak.timezone.trim() && !validIanaTimezone(cloak.timezone.trim()))
    out.timezone = '请输入有效的 IANA 时区，例如 Europe/London'
  if (Array.from(cloak.locale).length > 64) out.locale = '最多 64 个字符'
  else if (cloak.locale.trim() && !validLocaleList(cloak.locale.trim()))
    out.locale = '请输入有效语言标签，多语言用逗号分隔，例如 en-US, el-GR'
  if (cloak.licenseRoute === 'proxy' && !hasProxy)
    out.licenseRoute = '使用代理转发授权流量时请先配置代理'
  if (cloak.extensionPaths.length > 16)
    out.extensionPaths = '最多挂载 16 个 Chrome 扩展目录'
  else if (cloak.extensionPaths.some((entry) => !validExtensionPath(entry)))
    out.extensionPaths = '扩展目录须为本机绝对路径且不含 ..'
  const argsProblem = launchArgsProblem(cloak.extraLaunchArgs)
  if (argsProblem) out.extraLaunchArgs = argsProblem
  if (cloak.startUrl) {
    try {
      const url = new URL(cloak.startUrl)
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password
      ) {
        out.startUrl = '须为不含账号密码的 http:// 或 https:// 网址'
      }
    } catch {
      out.startUrl = '不是有效网址'
    }
  }
  return out
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname
  } catch {
    return false
  }
}

/** Whether provider-only fields differ between the draft and what it opened with. */
export function cloakChanged(
  draft: CloakProfileFields,
  opened: CloakProfileFields,
): boolean {
  return JSON.stringify(draft) !== JSON.stringify(opened)
}

/** The Cloak form tabs holding provider-only changes. */
export function cloakChangedTabs(
  draft: CloakProfileFields,
  opened: CloakProfileFields,
): Set<CloakFormTab> {
  const out = new Set<CloakFormTab>()
  if (
    CLOAK_BASICS_FIELDS.some(
      (key) => JSON.stringify(draft[key]) !== JSON.stringify(opened[key]),
    )
  )
    out.add('basics')
  if (CLOAK_PROXY_FIELDS.some((key) => draft[key] !== opened[key])) out.add('proxy')
  if (CLOAK_FINGERPRINT_FIELDS.some((key) => draft[key] !== opened[key]))
    out.add('fingerprint')
  return out
}

/** Provider-only problems that belong to a tab. */
export function cloakTabProblems(problems: CloakProblems, tab: CloakFormTab): boolean {
  const fields: readonly (keyof CloakProfileFields)[] =
    tab === 'fingerprint'
      ? CLOAK_FINGERPRINT_FIELDS
      : tab === 'proxy'
        ? CLOAK_PROXY_FIELDS
        : tab === 'basics'
          ? CLOAK_BASICS_FIELDS
          : []
  return fields.some((key) => !!problems[key])
}

/** Fingerprint fields BitBrowser forwards to its own kernel. */
export type BitProfileFields = {
  kernel: string
  geoip: boolean
  timezone: string
  locale: string
  viewport: 'default' | '1440x900' | '1920x1080'
  startUrl: string
  coreProduct: '' | 'chrome' | 'firefox'
  version: string
  userAgent: string
  ostype: '' | 'PC' | 'Android' | 'IOS'
  os: string
  osVersion: string
  gpuVendor: string
  gpuRenderer: string
  hardwareConcurrency: string
  deviceMemory: string
  screenWidth: string
  screenHeight: string
  devicePixelRatio: '' | '1' | '1.5' | '2' | '2.5' | '3'
  resolutionType: '' | '0' | '1'
  windowSizeLimit: '' | '0' | '1'
  canvas: '0' | '1'
  webgl: '0' | '1'
  audioContext: '0' | '1'
  mediaDevice: '0' | '1'
  speechVoices: '0' | '1'
  webRtc: '' | '0' | '1' | '2' | '3'
  ignoreHttpsErrors: '' | '0' | '1'
  position: '' | '0' | '1' | '2'
  isIpCreatePosition: '' | '0' | '1'
  lat: string
  lng: string
  precisionData: string
  isIpCreateDisplayLanguage: '' | '0' | '1'
  displayLanguages: string
  fontType: '' | '0' | '2'
  doNotTrack: '' | '0' | '1'
  clientRectNoiseEnabled: '' | '0' | '1'
  portScanProtect: '' | '0' | '1'
  portWhiteList: string
  deviceInfoEnabled: '' | '0' | '1'
  computerName: string
  macAddr: string
  hostIp: string
  disableSslCipherSuitesFlag: '' | '0' | '1'
  disableSslCipherSuites: string
  enablePlugins: '' | '0' | '1'
  plugins: string
  launchArgs: string
  randomFingerprint: boolean
}

export type BitProblems = Partial<Record<keyof BitProfileFields, string>>

export const BIT_FORM_TABS = ['basics', 'proxy', 'fingerprint'] as const
export type BitFormTab = (typeof BIT_FORM_TABS)[number]

const BIT_BASICS_FIELDS = [
  'kernel',
  'startUrl',
] as const satisfies readonly (keyof BitProfileFields)[]
const BIT_FINGERPRINT_FIELDS = [
  'viewport',
  'geoip',
  'timezone',
  'locale',
  'coreProduct',
  'version',
  'userAgent',
  'ostype',
  'os',
  'osVersion',
  'gpuVendor',
  'gpuRenderer',
  'hardwareConcurrency',
  'deviceMemory',
  'screenWidth',
  'screenHeight',
  'devicePixelRatio',
  'resolutionType',
  'windowSizeLimit',
  'canvas',
  'webgl',
  'audioContext',
  'mediaDevice',
  'speechVoices',
  'webRtc',
  'ignoreHttpsErrors',
  'position',
  'isIpCreatePosition',
  'lat',
  'lng',
  'precisionData',
  'isIpCreateDisplayLanguage',
  'displayLanguages',
  'fontType',
  'doNotTrack',
  'clientRectNoiseEnabled',
  'portScanProtect',
  'portWhiteList',
  'deviceInfoEnabled',
  'computerName',
  'macAddr',
  'hostIp',
  'disableSslCipherSuitesFlag',
  'disableSslCipherSuites',
  'enablePlugins',
  'plugins',
  'launchArgs',
  'randomFingerprint',
] as const satisfies readonly (keyof BitProfileFields)[]

export function bitProblems(bit: BitProfileFields): BitProblems {
  const out: BitProblems = {}
  const integer = (
    field: keyof BitProfileFields,
    value: string,
    low: number,
    high: number,
  ) => {
    if (!value.trim()) return
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < low || parsed > high)
      out[field] = `应为 ${low} 至 ${high} 的整数`
  }
  if (!bit.kernel) out.kernel = '请选择内核版本'
  else if (!/^\d+(?:\.\d+)*$/.test(bit.kernel) || bit.kernel.length > 12)
    out.kernel = '应为数字版本号，例如 130'
  if (bit.os && !/^[A-Za-z0-9 _.-]+$/.test(bit.os))
    out.os = '只能包含字母、数字、空格和 _ . -'
  if (bit.osVersion && !/^[\d., ]+$/.test(bit.osVersion))
    out.osVersion = '应为版本号，多个用逗号分隔'
  if (bit.version && (!/^\d+(?:\.\d+)*$/.test(bit.version) || bit.version.length > 32))
    out.version = '应为数字版本号，例如 130.0.6723.58'
  if (bit.userAgent && bit.userAgent.length > 512) out.userAgent = '最多 512 个字符'
  if (bit.gpuVendor && Array.from(bit.gpuVendor).length > 128)
    out.gpuVendor = '最多 128 个字符'
  if (bit.gpuRenderer && Array.from(bit.gpuRenderer).length > 256)
    out.gpuRenderer = '最多 256 个字符'
  integer('hardwareConcurrency', bit.hardwareConcurrency, 1, 64)
  integer('deviceMemory', bit.deviceMemory, 1, 8)
  integer('screenWidth', bit.screenWidth, 800, 7680)
  integer('screenHeight', bit.screenHeight, 600, 4320)
  if (!!bit.screenWidth.trim() !== !!bit.screenHeight.trim()) {
    if (!bit.screenWidth.trim()) out.screenWidth = '请同时填写屏幕高'
    if (!bit.screenHeight.trim()) out.screenHeight = '请同时填写屏幕宽'
  }
  if (bit.resolutionType === '1' && !bit.screenWidth.trim())
    out.screenWidth = '自定义分辨率时请填写屏幕宽'
  const decimal = (value: string) => value.trim() !== '' && Number.isFinite(Number(value))
  if (bit.lat && (!decimal(bit.lat) || Number(bit.lat) < -90 || Number(bit.lat) > 90))
    out.lat = '应为 -90 至 90 的数字'
  if (bit.lng && (!decimal(bit.lng) || Number(bit.lng) < -180 || Number(bit.lng) > 180))
    out.lng = '应为 -180 至 180 的数字'
  if (!!bit.lat.trim() !== !!bit.lng.trim()) {
    if (!bit.lat.trim()) out.lat = '请同时填写经度'
    if (!bit.lng.trim()) out.lng = '请同时填写纬度'
  }
  if (
    bit.precisionData &&
    (!decimal(bit.precisionData) ||
      Number(bit.precisionData) < 0 ||
      Number(bit.precisionData) > 1_000_000)
  )
    out.precisionData = '应为非负数字'
  if (bit.displayLanguages && bit.displayLanguages.length > 256)
    out.displayLanguages = '最多 256 个字符'
  if (
    bit.portWhiteList &&
    bit.portWhiteList
      .split(',')
      .some((part) => !/^\d+$/.test(part.trim()) || Number(part.trim()) > 65535)
  )
    out.portWhiteList = '应为逗号分隔的端口号'
  if (bit.computerName && bit.computerName.length > 64)
    out.computerName = '最多 64 个字符'
  if (bit.macAddr && bit.macAddr.length > 64) out.macAddr = '最多 64 个字符'
  if (bit.hostIp) {
    const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bit.hostIp)
      ? bit.hostIp.split('.').every((part) => Number(part) <= 255)
      : false
    if (!ipv4 && !(bit.hostIp.includes(':') && /^[0-9a-fA-F:]+$/.test(bit.hostIp)))
      out.hostIp = '应为 IPv4 或 IPv6 地址'
  }
  if (bit.disableSslCipherSuites && bit.disableSslCipherSuites.length > 1024)
    out.disableSslCipherSuites = '最多 1024 个字符'
  if (bit.plugins && bit.plugins.length > 8192) out.plugins = '最多 8192 个字符'
  if (bit.launchArgs && Array.from(bit.launchArgs).length > 1024)
    out.launchArgs = '最多 1024 个字符'
  if (bit.startUrl) {
    try {
      const url = new URL(bit.startUrl)
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password
      )
        out.startUrl = '须为不含账号密码的 http:// 或 https:// 网址'
    } catch {
      out.startUrl = '不是有效网址'
    }
  }
  return out
}

export function bitChangedTabs(
  draft: BitProfileFields,
  opened: BitProfileFields,
): Set<BitFormTab> {
  const out = new Set<BitFormTab>()
  if (BIT_BASICS_FIELDS.some((key) => draft[key] !== opened[key])) out.add('basics')
  if (BIT_FINGERPRINT_FIELDS.some((key) => draft[key] !== opened[key]))
    out.add('fingerprint')
  return out
}

export function bitTabProblems(problems: BitProblems, tab: BitFormTab): boolean {
  const fields: readonly (keyof BitProfileFields)[] =
    tab === 'fingerprint'
      ? BIT_FINGERPRINT_FIELDS
      : tab === 'basics'
        ? BIT_BASICS_FIELDS
        : []
  return fields.some((key) => !!problems[key])
}

export type AdspowerProfileFields = {
  startUrl: string
}

export type AdspowerProblems = Partial<Record<keyof AdspowerProfileFields, string>>

export const ADSPOWER_FORM_TABS = ['basics', 'proxy'] as const
export type AdspowerFormTab = (typeof ADSPOWER_FORM_TABS)[number]

function startUrlProblem(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > 4096) return '起始网址最多 4096 个字符'
  try {
    const url = new URL(trimmed)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return '须为不含账号密码的 http:// 或 https:// 网址'
    }
    return null
  } catch {
    return '不是有效网址'
  }
}

export function adspowerProblems(fields: AdspowerProfileFields): AdspowerProblems {
  const out: AdspowerProblems = {}
  const urlErr = startUrlProblem(fields.startUrl)
  if (urlErr) out.startUrl = urlErr
  return out
}

export function adspowerChangedTabs(
  draft: AdspowerProfileFields,
  opened: AdspowerProfileFields,
): Set<AdspowerFormTab> {
  const out = new Set<AdspowerFormTab>()
  if (draft.startUrl !== opened.startUrl) out.add('basics')
  return out
}

export function adspowerTabProblems(
  problems: AdspowerProblems,
  tab: AdspowerFormTab,
): boolean {
  return tab === 'basics' && !!problems.startUrl
}

export type AliasGpuAnchorOption =
  | ''
  | 'windows-d3d11-intel-79dfeb5b4f99'
  | 'windows-d3d11-nvidia-0947761dfbe9'
  | 'windows-d3d11-qualcomm-6388f9914f3f'
  | 'macos-metal-apple-850a91233555'
  | 'linux-vulkan-nvidia-adf287b8f0ee'
  | 'linux-swiftshader-google-6922d61bab83'

export type AliasProfileFields = {
  aliasEngine: 'chromium' | 'firefox'
  kernel: string
  operatingSystem: 'host' | 'windows' | 'macos' | 'linux'
  viewport: 'default' | '1440x900' | '1920x1080'
  cpuCores: string
  seed: string
  startUrl: string
  geoip: boolean
  timezone: string
  locale: string
  // Shared fingerprint/window fields
  screenWidth: string
  screenHeight: string
  latitude: string
  longitude: string
  accuracy: string
  windowLabel: string
  // Chromium-only fields
  nativeFingerprint: boolean
  gpuMode: 'auto' | 'host' | 'anchor'
  gpuAnchor: AliasGpuAnchorOption
  gpuVendor: string
  gpuRenderer: string
  deviceMemory: string
  noise: boolean
  webrtcIp: string
  webrtcUdp: '' | 'direct' | 'block'
  closedLoopbackPorts: string
  extensionPaths: string[]
  extraLaunchArgs: string
  // Firefox-only fields
  webglVendor: string
  webglRenderer: string
  devicePixelRatio: '' | '1' | '1.5' | '2'
  webrtc: 'auto' | 'block'
  doNotTrack: boolean
  blockMedia: boolean
}

export type AliasProblems = Partial<Record<keyof AliasProfileFields, string>>

export const ALIAS_FORM_TABS = ['basics', 'proxy', 'fingerprint', 'extensions'] as const
export const ALIAS_FIREFOX_FORM_TABS = ['basics', 'proxy', 'fingerprint'] as const
export type AliasFormTab = (typeof ALIAS_FORM_TABS)[number]

const ALIAS_BASICS_FIELDS = [
  'aliasEngine',
  'kernel',
  'startUrl',
  'windowLabel',
  'extensionPaths',
  'extraLaunchArgs',
  'blockMedia',
] as const satisfies readonly (keyof AliasProfileFields)[]

const ALIAS_FINGERPRINT_FIELDS = [
  'operatingSystem',
  'viewport',
  'cpuCores',
  'seed',
  'geoip',
  'timezone',
  'locale',
  'screenWidth',
  'screenHeight',
  'latitude',
  'longitude',
  'accuracy',
  'nativeFingerprint',
  'gpuMode',
  'gpuAnchor',
  'gpuVendor',
  'gpuRenderer',
  'deviceMemory',
  'noise',
  'webrtcIp',
  'webrtcUdp',
  'closedLoopbackPorts',
  'webglVendor',
  'webglRenderer',
  'devicePixelRatio',
  'webrtc',
  'doNotTrack',
] as const satisfies readonly (keyof AliasProfileFields)[]

function validLoopbackPortList(value: string): boolean {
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

export function aliasProblems(
  alias: AliasProfileFields,
  hostOs: 'Windows' | 'macOS' | 'Linux' = 'macOS',
): AliasProblems {
  const out: AliasProblems = {}
  const integer = (
    field: keyof AliasProfileFields,
    value: string,
    low: number,
    high: number,
  ) => {
    if (!value.trim()) return
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < low || parsed > high) {
      out[field] = `应为 ${low} 至 ${high} 的整数`
    }
  }
  if (!alias.kernel.trim()) out.kernel = '请选择内核版本'
  integer('cpuCores', alias.cpuCores, 1, 64)
  integer('seed', alias.seed, 1, 2_147_483_647)
  integer('screenWidth', alias.screenWidth, 800, 7680)
  integer('screenHeight', alias.screenHeight, 600, 4320)
  if (!!alias.screenWidth.trim() !== !!alias.screenHeight.trim()) {
    if (!alias.screenWidth.trim()) out.screenWidth = '请同时填写屏幕宽'
    if (!alias.screenHeight.trim()) out.screenHeight = '请同时填写屏幕高'
  }
  if (Array.from(alias.timezone).length > 128) out.timezone = '最多 128 个字符'
  else if (alias.timezone.trim() && !validIanaTimezone(alias.timezone.trim())) {
    out.timezone = '请输入有效的 IANA 时区，例如 Europe/London'
  }
  if (Array.from(alias.locale).length > 64) out.locale = '最多 64 个字符'
  else if (alias.locale.trim() && !validLocaleList(alias.locale.trim())) {
    out.locale = '请输入有效语言标签，例如 en-US'
  }
  const decimal = (value: string) => value.trim() !== '' && Number.isFinite(Number(value))
  if (
    alias.latitude &&
    (!decimal(alias.latitude) ||
      Number(alias.latitude) < -90 ||
      Number(alias.latitude) > 90)
  ) {
    out.latitude = '应为 -90 至 90 的数字'
  }
  if (
    alias.longitude &&
    (!decimal(alias.longitude) ||
      Number(alias.longitude) < -180 ||
      Number(alias.longitude) > 180)
  ) {
    out.longitude = '应为 -180 至 180 的数字'
  }
  if (!!alias.latitude.trim() !== !!alias.longitude.trim()) {
    if (!alias.latitude.trim()) out.latitude = '请同时填写纬度'
    if (!alias.longitude.trim()) out.longitude = '请同时填写经度'
  }
  integer('accuracy', alias.accuracy, 1, 100_000)
  if (alias.windowLabel && Array.from(alias.windowLabel).length > 64) {
    out.windowLabel = '最多 64 个字符'
  }
  const urlErr = startUrlProblem(alias.startUrl)
  if (urlErr) out.startUrl = urlErr

  const effectiveOs =
    alias.operatingSystem === 'host'
      ? hostOs === 'Windows'
        ? 'windows'
        : hostOs === 'macOS'
          ? 'macos'
          : 'linux'
      : alias.operatingSystem

  if (alias.aliasEngine === 'chromium') {
    if (hostOs === 'Windows' && effectiveOs === 'macos') {
      out.operatingSystem = 'Windows 主机上的 AliasMode Chromium 不支持伪装为 macOS'
    }
    if (!alias.nativeFingerprint) {
      if (alias.gpuMode === 'anchor') {
        if (!alias.gpuAnchor) {
          out.gpuAnchor = '请选择 GPU 锚点'
        } else if (!alias.gpuAnchor.startsWith(`${effectiveOs}-`)) {
          out.gpuAnchor = '所选 GPU 锚点与目标操作系统不匹配'
        }
      }
      if (alias.gpuVendor && Array.from(alias.gpuVendor).length > 128) {
        out.gpuVendor = '最多 128 个字符'
      }
      if (alias.gpuRenderer && Array.from(alias.gpuRenderer).length > 256) {
        out.gpuRenderer = '最多 256 个字符'
      }
      integer('deviceMemory', alias.deviceMemory, 1, 64)
    }
    if (
      alias.webrtcIp &&
      alias.webrtcIp !== 'auto' &&
      !/^[0-9a-f:.]+$/i.test(alias.webrtcIp)
    ) {
      out.webrtcIp = '应为 auto 或 IP 地址'
    }
    if (alias.closedLoopbackPorts.trim() && !validLoopbackPortList(alias.closedLoopbackPorts)) {
      out.closedLoopbackPorts = '应为逗号分隔的端口或端口区间，例如 9222,9333-9340'
    }
    if (alias.extensionPaths.length > 16) {
      out.extensionPaths = '最多挂载 16 个 Chrome 扩展目录'
    } else if (alias.extensionPaths.some((entry) => !validExtensionPath(entry))) {
      out.extensionPaths = '扩展目录须为本机绝对路径且不含 ..'
    }
    const argsProblem = launchArgsProblem(alias.extraLaunchArgs)
    if (argsProblem) out.extraLaunchArgs = argsProblem
  } else {
    if (alias.webglVendor && Array.from(alias.webglVendor).length > 128) {
      out.webglVendor = '最多 128 个字符'
    }
    if (alias.webglRenderer && Array.from(alias.webglRenderer).length > 256) {
      out.webglRenderer = '最多 256 个字符'
    }
    if (!!alias.webglVendor.trim() !== !!alias.webglRenderer.trim()) {
      if (!alias.webglVendor.trim()) out.webglVendor = '请同时填写 WebGL Vendor'
      if (!alias.webglRenderer.trim()) out.webglRenderer = '请同时填写 WebGL Renderer'
    }
  }
  return out
}

export function aliasChangedTabs(
  draft: AliasProfileFields,
  opened: AliasProfileFields,
): Set<AliasFormTab> {
  const out = new Set<AliasFormTab>()
  if (
    ALIAS_BASICS_FIELDS.some(
      (key) => JSON.stringify(draft[key]) !== JSON.stringify(opened[key]),
    )
  )
    out.add('basics')
  if (
    ALIAS_FINGERPRINT_FIELDS.some(
      (key) => JSON.stringify(draft[key]) !== JSON.stringify(opened[key]),
    )
  )
    out.add('fingerprint')
  return out
}

export function aliasTabProblems(problems: AliasProblems, tab: AliasFormTab): boolean {
  const fields: readonly (keyof AliasProfileFields)[] =
    tab === 'fingerprint'
      ? ALIAS_FINGERPRINT_FIELDS
      : tab === 'basics'
        ? ALIAS_BASICS_FIELDS
        : []
  return fields.some((key) => !!problems[key])
}

export type CamoufoxProfileFields = {
  kernel: string
  operatingSystem: 'host' | 'windows' | 'macos' | 'linux'
  viewport: 'default' | '1440x900' | '1920x1080'
  cpuCores: string
  seed: string
  startUrl: string
  geoip: boolean
  timezone: string
  locale: string
  webglVendor: string
  webglRenderer: string
  screenWidth: string
  screenHeight: string
  devicePixelRatio: '' | '1' | '1.5' | '2'
  webrtc: 'auto' | 'block'
  canvasNoise: 'auto' | 'on' | 'off'
  fontSpacingSeed: boolean
  doNotTrack: boolean
  globalPrivacyControl: boolean
  latitude: string
  longitude: string
  accuracy: string
  ublockOrigin: boolean
}

export type CamoufoxProblems = Partial<Record<keyof CamoufoxProfileFields, string>>

export const CAMOUFOX_FORM_TABS = ['basics', 'proxy', 'fingerprint'] as const
export type CamoufoxFormTab = (typeof CAMOUFOX_FORM_TABS)[number]

const CAMOUFOX_BASICS_FIELDS = [
  'kernel',
  'startUrl',
  'ublockOrigin',
] as const satisfies readonly (keyof CamoufoxProfileFields)[]

const CAMOUFOX_FINGERPRINT_FIELDS = [
  'operatingSystem',
  'viewport',
  'cpuCores',
  'seed',
  'webglVendor',
  'webglRenderer',
  'screenWidth',
  'screenHeight',
  'devicePixelRatio',
  'webrtc',
  'canvasNoise',
  'fontSpacingSeed',
  'doNotTrack',
  'globalPrivacyControl',
  'geoip',
  'timezone',
  'locale',
  'latitude',
  'longitude',
  'accuracy',
] as const satisfies readonly (keyof CamoufoxProfileFields)[]

export function camoufoxProblems(camoufox: CamoufoxProfileFields): CamoufoxProblems {
  const out: CamoufoxProblems = {}
  const integer = (
    field: keyof CamoufoxProfileFields,
    value: string,
    low: number,
    high: number,
  ) => {
    if (!value.trim()) return
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < low || parsed > high)
      out[field] = `应为 ${low} 至 ${high} 的整数`
  }
  if (!camoufox.kernel.trim()) out.kernel = '请选择内核版本'
  integer('cpuCores', camoufox.cpuCores, 1, 64)
  integer('seed', camoufox.seed, 1, 2_147_483_647)
  if (camoufox.webglVendor && Array.from(camoufox.webglVendor).length > 128)
    out.webglVendor = '最多 128 个字符'
  if (camoufox.webglRenderer && Array.from(camoufox.webglRenderer).length > 256)
    out.webglRenderer = '最多 256 个字符'
  if (!!camoufox.webglVendor.trim() !== !!camoufox.webglRenderer.trim()) {
    if (!camoufox.webglVendor.trim()) out.webglVendor = '请同时填写 WebGL Vendor'
    if (!camoufox.webglRenderer.trim()) out.webglRenderer = '请同时填写 WebGL Renderer'
  }
  integer('screenWidth', camoufox.screenWidth, 800, 7680)
  integer('screenHeight', camoufox.screenHeight, 600, 4320)
  if (!!camoufox.screenWidth.trim() !== !!camoufox.screenHeight.trim()) {
    if (!camoufox.screenWidth.trim()) out.screenWidth = '请同时填写屏幕宽'
    if (!camoufox.screenHeight.trim()) out.screenHeight = '请同时填写屏幕高'
  }
  if (Array.from(camoufox.timezone).length > 128) out.timezone = '最多 128 个字符'
  else if (camoufox.timezone.trim() && !validIanaTimezone(camoufox.timezone.trim()))
    out.timezone = '请输入有效的 IANA 时区，例如 Europe/London'
  if (Array.from(camoufox.locale).length > 64) out.locale = '最多 64 个字符'
  else if (camoufox.locale.trim() && !validLocaleList(camoufox.locale.trim()))
    out.locale = '请输入有效语言标签，例如 en-US'
  const decimal = (value: string) => value.trim() !== '' && Number.isFinite(Number(value))
  if (
    camoufox.latitude &&
    (!decimal(camoufox.latitude) ||
      Number(camoufox.latitude) < -90 ||
      Number(camoufox.latitude) > 90)
  )
    out.latitude = '应为 -90 至 90 的数字'
  if (
    camoufox.longitude &&
    (!decimal(camoufox.longitude) ||
      Number(camoufox.longitude) < -180 ||
      Number(camoufox.longitude) > 180)
  )
    out.longitude = '应为 -180 至 180 的数字'
  if (!!camoufox.latitude.trim() !== !!camoufox.longitude.trim()) {
    if (!camoufox.latitude.trim()) out.latitude = '请同时填写纬度'
    if (!camoufox.longitude.trim()) out.longitude = '请同时填写经度'
  }
  integer('accuracy', camoufox.accuracy, 1, 100_000)
  const urlErr = startUrlProblem(camoufox.startUrl)
  if (urlErr) out.startUrl = urlErr
  return out
}

export function camoufoxChangedTabs(
  draft: CamoufoxProfileFields,
  opened: CamoufoxProfileFields,
): Set<CamoufoxFormTab> {
  const out = new Set<CamoufoxFormTab>()
  if (CAMOUFOX_BASICS_FIELDS.some((key) => draft[key] !== opened[key])) out.add('basics')
  if (CAMOUFOX_FINGERPRINT_FIELDS.some((key) => draft[key] !== opened[key]))
    out.add('fingerprint')
  return out
}

export function camoufoxTabProblems(
  problems: CamoufoxProblems,
  tab: CamoufoxFormTab,
): boolean {
  const fields: readonly (keyof CamoufoxProfileFields)[] =
    tab === 'fingerprint'
      ? CAMOUFOX_FINGERPRINT_FIELDS
      : tab === 'basics'
        ? CAMOUFOX_BASICS_FIELDS
        : []
  return fields.some((key) => !!problems[key])
}
