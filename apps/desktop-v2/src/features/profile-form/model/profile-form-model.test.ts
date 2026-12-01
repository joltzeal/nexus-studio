import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  adspowerChangedTabs,
  adspowerProblems,
  ALIAS_FORM_TABS,
  aliasChangedTabs,
  aliasProblems,
  BIT_FORM_TABS,
  bitChangedTabs,
  bitProblems,
  CAMOUFOX_FORM_TABS,
  camoufoxChangedTabs,
  camoufoxProblems,
  camoufoxTabProblems,
  CLOAK_FORM_TABS,
  cloakChanged,
  cloakChangedTabs,
  cloakProblems,
  type AliasProfileFields,
  type BitProfileFields,
  type CamoufoxProfileFields,
  type CloakProfileFields,
} from './profile-form-rules.ts'

const cloak = (changes: Partial<CloakProfileFields> = {}): CloakProfileFields => ({
  platform: '其他',
  kernel: '__latest',
  geoip: true,
  timezone: '',
  locale: '',
  viewport: 'default',
  seed: '',
  platformIdentity: '',
  gpuVendor: '',
  hardwareConcurrency: '',
  deviceMemory: '',
  screenWidth: '',
  screenHeight: '',
  platformVersion: '',
  storageQuota: '',
  taskbarHeight: '',
  webrtcIp: '',
  noiseOff: false,
  allowThirdPartyCookies: false,
  sapiVoicesOff: false,
  maxTouchPoints: '',
  searchEngine: '',
  transparentProxy: false,
  transparentProxyDns: '',
  portableCookies: false,
  nativeFingerprint: false,
  humanize: false,
  humanPreset: 'default',
  licenseRoute: 'auto',
  colorScheme: '',
  extensionPaths: [],
  extraLaunchArgs: '',
  startUrl: '',
  ...changes,
})

test('CloakBrowser has Basics, Proxy and Fingerprint tabs', () => {
  assert.deepEqual(CLOAK_FORM_TABS, ['basics', 'proxy', 'fingerprint'])
})

test('CloakBrowser validation covers the provider fields', () => {
  assert.equal(cloakProblems(cloak({ kernel: '' })).kernel, '请选择内核版本')
  for (const seed of ['9999', '100000', '1.5', 'abc']) {
    assert.ok(cloakProblems(cloak({ seed })).seed, seed)
  }
  assert.ok(cloakProblems(cloak({ startUrl: 'ftp://example.com' })).startUrl)
  assert.ok(cloakProblems(cloak({ startUrl: 'https://user:pass@example.com' })).startUrl)
  assert.deepEqual(
    cloakProblems(cloak({ seed: '10000', startUrl: 'https://example.com' })),
    {},
  )
})

test('CloakBrowser validates explicit fingerprint overrides', () => {
  assert.ok(cloakProblems(cloak({ hardwareConcurrency: '0' })).hardwareConcurrency)
  assert.ok(cloakProblems(cloak({ screenWidth: '799' })).screenWidth)
  assert.ok(cloakProblems(cloak({ screenHeight: '4321' })).screenHeight)
  assert.ok(cloakProblems(cloak({ platformVersion: '10..0' })).platformVersion)
  assert.ok(cloakProblems(cloak({ webrtcIp: 'not-an-ip' })).webrtcIp)
  assert.ok(cloakProblems(cloak({ searchEngine: 'ftp://example.com' })).searchEngine)
  assert.ok(cloakProblems(cloak({ transparentProxyDns: 'dns' })).transparentProxyDns)
  assert.ok(cloakProblems(cloak({ screenWidth: '1920' })).screenHeight)
  assert.ok(cloakProblems(cloak({ timezone: 'Not/A_Timezone' })).timezone)
  assert.ok(cloakProblems(cloak({ locale: '!!!' })).locale)
  assert.ok(cloakProblems(cloak({ licenseRoute: 'proxy' }), false).licenseRoute)
  assert.ok(
    cloakProblems(cloak({ extraLaunchArgs: '--fingerprint=12345' })).extraLaunchArgs,
  )
  assert.deepEqual(
    cloakProblems(
      cloak({
        hardwareConcurrency: '12',
        screenWidth: '2560',
        screenHeight: '1440',
        platformVersion: '15.0.0',
        webrtcIp: 'auto',
        searchEngine: 'https://search.example/?q=%s',
        transparentProxyDns: 'local',
        timezone: 'Europe/London',
        locale: 'en-US, el-GR',
        humanize: true,
        humanPreset: 'careful',
        licenseRoute: 'proxy',
        colorScheme: 'dark',
        extensionPaths: ['/opt/extensions/ublock'],
        extraLaunchArgs: '--disable-http2',
      }),
      true,
    ),
    {},
  )
})

test('CloakBrowser comparisons see provider-only changes', () => {
  const opened = cloak()
  assert.equal(cloakChanged(opened, opened), false)
  assert.equal(cloakChanged(cloak({ seed: '42069' }), opened), true)
  assert.equal(cloakChanged(cloak({ geoip: false }), opened), true)
  assert.equal(cloakChanged(cloak({ kernel: '155.0.8059.39.2' }), opened), true)
})

test('CloakBrowser changes belong to the tab that shows them', () => {
  const opened = cloak()
  assert.deepEqual(
    cloakChangedTabs(cloak({ seed: '42069' }), opened),
    new Set(['fingerprint']),
  )
  assert.deepEqual(
    cloakChangedTabs(cloak({ geoip: false }), opened),
    new Set(['fingerprint']),
  )
  assert.deepEqual(
    cloakChangedTabs(cloak({ timezone: 'Asia/Tokyo' }), opened),
    new Set(['fingerprint']),
  )
  assert.deepEqual(
    cloakChangedTabs(cloak({ kernel: '155.0.8059.39.2' }), opened),
    new Set(['basics']),
  )
  assert.deepEqual(
    cloakChangedTabs(cloak({ startUrl: 'https://example.com' }), opened),
    new Set(['basics']),
  )
  assert.equal(cloakChangedTabs(cloak({ platform: 'Vinted' }), opened).size, 0)
  assert.equal(cloakChangedTabs(opened, opened).size, 0)
})

const bit = (changes: Partial<BitProfileFields> = {}): BitProfileFields => ({
  kernel: '130',
  geoip: true,
  timezone: '',
  locale: '',
  viewport: 'default',
  startUrl: '',
  coreProduct: 'chrome',
  version: '',
  userAgent: '',
  ostype: 'PC',
  os: '',
  osVersion: '',
  gpuVendor: '',
  gpuRenderer: '',
  hardwareConcurrency: '',
  deviceMemory: '',
  screenWidth: '',
  screenHeight: '',
  devicePixelRatio: '',
  resolutionType: '',
  windowSizeLimit: '',
  canvas: '0',
  webgl: '0',
  audioContext: '0',
  mediaDevice: '0',
  speechVoices: '0',
  webRtc: '',
  ignoreHttpsErrors: '',
  position: '',
  isIpCreatePosition: '',
  lat: '',
  lng: '',
  precisionData: '',
  isIpCreateDisplayLanguage: '',
  displayLanguages: '',
  fontType: '',
  doNotTrack: '',
  clientRectNoiseEnabled: '',
  portScanProtect: '',
  portWhiteList: '',
  deviceInfoEnabled: '',
  computerName: '',
  macAddr: '',
  hostIp: '',
  disableSslCipherSuitesFlag: '',
  disableSslCipherSuites: '',
  enablePlugins: '',
  plugins: '',
  launchArgs: '',
  randomFingerprint: false,
  ...changes,
})

test('BitBrowser has Basics, Proxy and Fingerprint tabs', () => {
  assert.deepEqual(BIT_FORM_TABS, ['basics', 'proxy', 'fingerprint'])
})

test('BitBrowser validation keeps kernel and screen pairs bounded', () => {
  assert.equal(bitProblems(bit({ kernel: '' })).kernel, '请选择内核版本')
  assert.ok(bitProblems(bit({ kernel: 'latest' })).kernel)
  assert.ok(bitProblems(bit({ screenWidth: '1920' })).screenHeight)
  assert.ok(bitProblems(bit({ screenHeight: '1080' })).screenWidth)
  assert.ok(bitProblems(bit({ resolutionType: '1' })).screenWidth)
  assert.ok(bitProblems(bit({ lat: '51.5' })).lng)
  assert.ok(bitProblems(bit({ lng: '-0.1' })).lat)
  assert.ok(bitProblems(bit({ lat: '91', lng: '0' })).lat)
  assert.ok(bitProblems(bit({ hostIp: '300.1.1.1' })).hostIp)
  assert.ok(bitProblems(bit({ portWhiteList: '9222,abc' })).portWhiteList)
  assert.ok(bitProblems(bit({ deviceMemory: '16' })).deviceMemory)
  assert.deepEqual(
    bitProblems(
      bit({
        screenWidth: '1920',
        screenHeight: '1080',
        resolutionType: '1',
        deviceMemory: '8',
        lat: '51.5269',
        lng: '-0.0991',
        hostIp: '192.168.1.20',
        portWhiteList: '9222,3000',
        startUrl: 'https://example.com',
      }),
    ),
    {},
  )
})

test('BitBrowser fingerprint changes stay on the Fingerprint tab', () => {
  const opened = bit()
  assert.deepEqual(
    bitChangedTabs(bit({ gpuVendor: 'Google Inc.' }), opened),
    new Set(['fingerprint']),
  )
  assert.deepEqual(bitChangedTabs(bit({ kernel: '128' }), opened), new Set(['basics']))
  assert.equal(bitChangedTabs(opened, opened).size, 0)
})

const alias = (changes: Partial<AliasProfileFields> = {}): AliasProfileFields => ({
  aliasEngine: 'chromium',
  kernel: '156.0.8065.10',
  operatingSystem: 'host',
  viewport: 'default',
  cpuCores: '',
  seed: '',
  startUrl: '',
  geoip: true,
  timezone: '',
  locale: '',
  ...changes,
})

test('AdsPower and AliasMode validation and changed-tab tracking cover provider rules', () => {
  assert.deepEqual(adspowerProblems({ startUrl: '' }), {})
  assert.ok(adspowerProblems({ startUrl: 'ftp://example.com' }).startUrl)
  assert.deepEqual(
    adspowerChangedTabs({ startUrl: 'https://example.com' }, { startUrl: '' }),
    new Set(['basics']),
  )

  assert.deepEqual(ALIAS_FORM_TABS, ['basics', 'proxy', 'fingerprint'])
  assert.ok(aliasProblems(alias({ kernel: '' })).kernel)
  assert.ok(aliasProblems(alias({ cpuCores: '65' })).cpuCores)
  assert.ok(aliasProblems(alias({ seed: '0' })).seed)
  assert.ok(aliasProblems(alias({ timezone: 'bad tz!' })).timezone)
  assert.deepEqual(
    aliasProblems(
      alias({
        cpuCores: '8',
        seed: '42069',
        timezone: 'Europe/Paris',
        locale: 'fr-FR',
        startUrl: 'https://vinted.fr',
      }),
    ),
    {},
  )
  const opened = alias()
  assert.deepEqual(
    aliasChangedTabs(alias({ aliasEngine: 'firefox' }), opened),
    new Set(['basics']),
  )
  assert.deepEqual(
    aliasChangedTabs(alias({ operatingSystem: 'macos' }), opened),
    new Set(['fingerprint']),
  )
})

const camoufox = (
  changes: Partial<CamoufoxProfileFields> = {},
): CamoufoxProfileFields => ({
  kernel: '135.0.1-beta.24',
  operatingSystem: 'host',
  viewport: 'default',
  cpuCores: '',
  seed: '',
  startUrl: '',
  geoip: true,
  timezone: '',
  locale: '',
  webglVendor: '',
  webglRenderer: '',
  screenWidth: '',
  screenHeight: '',
  devicePixelRatio: '',
  webrtc: 'auto',
  canvasNoise: 'auto',
  fontSpacingSeed: false,
  doNotTrack: false,
  globalPrivacyControl: false,
  latitude: '',
  longitude: '',
  accuracy: '',
  ublockOrigin: false,
  ...changes,
})

test('Camoufox validation and changed-tab tracking enforce paired overrides', () => {
  assert.deepEqual(CAMOUFOX_FORM_TABS, ['basics', 'proxy', 'fingerprint'])
  assert.ok(camoufoxProblems(camoufox({ kernel: '' })).kernel)
  assert.ok(camoufoxProblems(camoufox({ cpuCores: '65' })).cpuCores)
  assert.ok(camoufoxProblems(camoufox({ seed: '0' })).seed)
  assert.ok(camoufoxProblems(camoufox({ webglVendor: 'Google Inc.' })).webglRenderer)
  assert.ok(camoufoxProblems(camoufox({ screenWidth: '1920' })).screenHeight)
  assert.ok(camoufoxProblems(camoufox({ latitude: '35.68' })).longitude)
  assert.ok(camoufoxProblems(camoufox({ timezone: 'Not/Zone' })).timezone)
  assert.ok(camoufoxProblems(camoufox({ locale: '!!!' })).locale)
  assert.ok(camoufoxProblems(camoufox({ startUrl: 'ftp://example.com' })).startUrl)

  const badWebgl = camoufoxProblems(camoufox({ webglVendor: 'Google Inc.' }))
  assert.equal(camoufoxTabProblems(badWebgl, 'fingerprint'), true)
  assert.equal(camoufoxTabProblems(badWebgl, 'basics'), false)

  assert.deepEqual(
    camoufoxProblems(
      camoufox({
        cpuCores: '8',
        seed: '102400',
        webglVendor: 'Google Inc. (Apple)',
        webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
        screenWidth: '1920',
        screenHeight: '1080',
        devicePixelRatio: '2',
        timezone: 'Asia/Tokyo',
        locale: 'ja-JP, en-US',
        latitude: '35.6895',
        longitude: '139.6917',
        accuracy: '50',
        startUrl: 'https://example.com',
      }),
    ),
    {},
  )

  const opened = camoufox()
  assert.deepEqual(
    camoufoxChangedTabs(camoufox({ ublockOrigin: true }), opened),
    new Set(['basics']),
  )
  assert.deepEqual(
    camoufoxChangedTabs(camoufox({ webrtc: 'block' }), opened),
    new Set(['fingerprint']),
  )
  assert.equal(camoufoxChangedTabs(opened, opened).size, 0)
})
