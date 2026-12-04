import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_BATCH_CREATE,
  MAX_BATCH_CREATE,
  MAX_BATCH_PREFIX_LEN,
  MIN_BATCH_CREATE,
  allocateUniqueSeeds,
  batchInputProblems,
  parseBatchCount,
  pickUniqueEnrichedHardware,
  planBatchNames,
  sanitizeAliasFieldsForBatch,
  sanitizeBitFieldsForBatch,
  sanitizeCamoufoxFieldsForBatch,
  sanitizeCloakFieldsForBatch,
  selectBatchFingerprints,
} from './batch-create.ts'
import type {
  AliasProfileFields,
  BitProfileFields,
  CamoufoxProfileFields,
  CloakProfileFields,
} from './profile-form-rules.ts'

test('parseBatchCount and batchInputProblems enforce 1..100 count and <=36 prefix', () => {
  assert.equal(parseBatchCount(String(DEFAULT_BATCH_CREATE)), DEFAULT_BATCH_CREATE)
  assert.equal(parseBatchCount(String(MIN_BATCH_CREATE)), 1)
  assert.equal(parseBatchCount(String(MAX_BATCH_CREATE)), 100)
  for (const invalid of ['', '0', '-1', '101', '2.5', 'abc', '10px']) {
    assert.equal(parseBatchCount(invalid), null, invalid)
    assert.ok(batchInputProblems(invalid, '').count, invalid)
  }
  assert.deepEqual(batchInputProblems('10', ''), {})
  assert.deepEqual(batchInputProblems('10', 'a'.repeat(MAX_BATCH_PREFIX_LEN)), {})
  assert.ok(batchInputProblems('10', 'a'.repeat(MAX_BATCH_PREFIX_LEN + 1)).prefix)
})

test('planBatchNames generates unique prefix-numbered names avoiding existing collisions', () => {
  const names = planBatchNames(4, 'Shop', ['shop-01', 'SHOP-02', 'shop-02-2'])
  assert.deepEqual(names, ['Shop-01-2', 'Shop-02-3', 'Shop-03', 'Shop-04'])
  assert.equal(new Set(names.map((n) => n.toLocaleLowerCase())).size, 4)
  for (const name of names) {
    assert.ok(Array.from(name).length <= 40)
  }
})

test('planBatchNames truncates long prefix+suffix safely to <=40 codepoints', () => {
  const longPrefix = '配'.repeat(36)
  const names = planBatchNames(2, longPrefix, [`${longPrefix}-01`])
  assert.equal(names.length, 2)
  assert.equal(new Set(names).size, 2)
  for (const name of names) {
    assert.ok(Array.from(name).length <= 40, `${name} length=${Array.from(name).length}`)
  }
})

test('planBatchNames generates unique random names even when RNG always collides', () => {
  const existing = ['Amber Badger', 'amber badger 2']
  const names = planBatchNames(5, '', existing, () => 0)
  assert.deepEqual(names, [
    'Amber Badger 3',
    'Amber Badger 4',
    'Amber Badger 5',
    'Amber Badger 6',
    'Amber Badger 7',
  ])
})

test('allocateUniqueSeeds avoids existing seeds and in-batch collisions', () => {
  const cloakSeeds = allocateUniqueSeeds(
    'cloakbrowser',
    5,
    [10_000, 10_001, 99_999, null, undefined],
    () => 0,
  )
  assert.deepEqual(cloakSeeds, [10_002, 10_003, 10_004, 10_005, 10_006])
  assert.equal(new Set(cloakSeeds).size, 5)

  const shardSeeds = allocateUniqueSeeds('shardbrowser', 4, [1, 2], () => 0)
  assert.deepEqual(shardSeeds, [3, 4, 5, 6])
  for (const seed of shardSeeds) {
    assert.ok(seed >= 1 && seed <= 2_147_483_647)
  }

  const aliasSeeds = allocateUniqueSeeds('aliasmode', 3, [500], () => 499)
  assert.deepEqual(aliasSeeds, [501, 502, 503])

  const camoufoxSeeds = allocateUniqueSeeds('camoufox', 3, [1], () => 0)
  assert.deepEqual(camoufoxSeeds, [2, 3, 4])
})

test('selectBatchFingerprints picks distinct compatible OS presets and prefers unused workspace presets', () => {
  const library = [
    { id: 'win-1', platform: 'Win32' },
    { id: 'win-2', platform: 'Win32' },
    { id: 'win-3', platform: 'Win32' },
    { id: 'win-bad', platform: 'Win32' },
    { id: 'mac-1', platform: 'MacIntel' },
  ]
  const compatById = {
    'win-bad': { compatible: false },
  }
  // deterministic RNG
  let step = 0
  const rand = () => (step++ * 7 + 3) >>> 0

  const picked = selectBatchFingerprints(library, 3, {
    os: 'Windows',
    compatById,
    existingPresetIds: ['win-1'],
    randomUint32: rand,
  })
  assert.equal(picked.length, 3)
  assert.equal(new Set(picked.map((p) => p.id)).size, 3)
  assert.ok(!picked.some((p) => p.id === 'win-bad'))
  assert.ok(!picked.some((p) => p.id === 'mac-1'))
  // Unused presets (win-2, win-3) must come before the already-used win-1.
  assert.equal(picked[2]!.id, 'win-1')
})

test('selectBatchFingerprints balances overflow cleanly with no consecutive duplicates', () => {
  const library = [
    { id: 'mac-1', platform: 'MacIntel' },
    { id: 'mac-2', platform: 'MacIntel' },
    { id: 'mac-3', platform: 'MacIntel' },
  ]
  let seed = 1
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed
  }
  const picked = selectBatchFingerprints(library, 7, {
    os: 'macOS',
    randomUint32: rand,
  })
  assert.equal(picked.length, 7)
  // First 3 items are all 3 distinct presets without repetition.
  assert.equal(new Set(picked.slice(0, 3).map((p) => p.id)).size, 3)
  // No consecutive items share the same preset.
  for (let i = 1; i < picked.length; i++) {
    assert.notEqual(picked[i]!.id, picked[i - 1]!.id)
  }
})

test('pickUniqueEnrichedHardware retries colliding hardware tuples for the same preset', async () => {
  const used = new Set<string>(['win-1|8|16|10.0.0'])
  let calls = 0
  const picks = await pickUniqueEnrichedHardware(
    'win-1',
    used,
    async () => {
      calls++
      return calls === 1
        ? { hardware_concurrency: 8, device_memory: 16, platform_version: '10.0.0' }
        : { hardware_concurrency: 12, device_memory: 32, platform_version: '15.0.0' }
    },
    { hardware_concurrency: 4, device_memory: 8, platform_version: '10.0.0' },
  )
  assert.equal(calls, 2)
  assert.deepEqual(picks, {
    hardware_concurrency: 12,
    device_memory: 32,
    platform_version: '15.0.0',
  })
  assert.ok(used.has('win-1|12|32|15.0.0'))
})

test('provider batch sanitizers strip fixed single-identity fields while preserving shared config', () => {
  const cloak: CloakProfileFields = {
    platform: 'Vinted',
    kernel: '__latest',
    geoip: true,
    timezone: 'Europe/London',
    locale: 'en-GB',
    viewport: '1440x900',
    seed: '42069',
    platformIdentity: 'windows',
    gpuVendor: 'nvidia',
    hardwareConcurrency: '8',
    deviceMemory: '16',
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
    nativeFingerprint: true,
    humanize: true,
    humanPreset: 'careful',
    licenseRoute: 'auto',
    colorScheme: 'dark',
    extensionPaths: [],
    extraLaunchArgs: '--mute-audio',
    startUrl: 'https://example.com',
  }
  const cleanCloak = sanitizeCloakFieldsForBatch(cloak)
  assert.equal(cleanCloak.seed, '')
  assert.equal(cleanCloak.nativeFingerprint, false)
  assert.equal(cleanCloak.timezone, 'Europe/London')
  assert.equal(cleanCloak.humanize, true)

  const bit: BitProfileFields = {
    kernel: '130',
    geoip: true,
    timezone: 'Europe/Berlin',
    locale: 'de-DE',
    viewport: '1920x1080',
    startUrl: 'https://example.com',
    coreProduct: 'chrome',
    version: '130',
    userAgent: 'Mozilla/5.0 Fixed',
    ostype: 'PC',
    os: 'Win32',
    osVersion: '10',
    gpuVendor: 'NVIDIA',
    gpuRenderer: 'RTX 4090',
    hardwareConcurrency: '8',
    deviceMemory: '8',
    screenWidth: '1920',
    screenHeight: '1080',
    devicePixelRatio: '1',
    resolutionType: '1',
    windowSizeLimit: '1',
    canvas: '0',
    webgl: '0',
    audioContext: '0',
    mediaDevice: '0',
    speechVoices: '0',
    webRtc: '0',
    ignoreHttpsErrors: '',
    position: '',
    isIpCreatePosition: '',
    lat: '',
    lng: '',
    precisionData: '',
    isIpCreateDisplayLanguage: '',
    displayLanguages: '',
    fontType: '2',
    doNotTrack: '',
    clientRectNoiseEnabled: '',
    portScanProtect: '',
    portWhiteList: '',
    deviceInfoEnabled: '1',
    computerName: 'DESKTOP-FIXED',
    macAddr: '00:11:22:33:44:55',
    hostIp: '192.168.1.99',
    disableSslCipherSuitesFlag: '',
    disableSslCipherSuites: '',
    enablePlugins: '',
    plugins: '',
    launchArgs: '',
    randomFingerprint: false,
  }
  const cleanBit = sanitizeBitFieldsForBatch(bit)
  assert.equal(cleanBit.userAgent, '')
  assert.equal(cleanBit.gpuVendor, '')
  assert.equal(cleanBit.gpuRenderer, '')
  assert.equal(cleanBit.computerName, '')
  assert.equal(cleanBit.macAddr, '')
  assert.equal(cleanBit.hostIp, '')
  assert.equal(cleanBit.timezone, 'Europe/Berlin')
  assert.equal(cleanBit.os, 'Win32')

  const alias: AliasProfileFields = {
    aliasEngine: 'chromium',
    kernel: '__latest',
    operatingSystem: 'windows',
    viewport: 'default',
    cpuCores: '8',
    seed: '12345',
    startUrl: 'https://example.com',
    geoip: true,
    timezone: '',
    locale: '',
    screenWidth: '',
    screenHeight: '',
    latitude: '',
    longitude: '',
    accuracy: '',
    windowLabel: '',
    nativeFingerprint: true,
    gpuMode: 'auto',
    gpuAnchor: '',
    gpuVendor: 'NVIDIA',
    gpuRenderer: 'RTX 4080',
    deviceMemory: '16',
    noise: true,
    webrtcIp: '',
    webrtcUdp: '',
    closedLoopbackPorts: '',
    extensionPaths: [],
    extraLaunchArgs: '',
    webglVendor: 'Intel',
    webglRenderer: 'Iris',
    devicePixelRatio: '',
    webrtc: 'auto',
    doNotTrack: false,
    blockMedia: false,
  }
  const cleanAlias = sanitizeAliasFieldsForBatch(alias)
  assert.equal(cleanAlias.seed, '')
  assert.equal(cleanAlias.nativeFingerprint, false)
  assert.equal(cleanAlias.gpuVendor, '')
  assert.equal(cleanAlias.gpuRenderer, '')
  assert.equal(cleanAlias.webglVendor, '')
  assert.equal(cleanAlias.webglRenderer, '')
  assert.equal(cleanAlias.operatingSystem, 'windows')

  const camoufox: CamoufoxProfileFields = {
    kernel: '__latest',
    operatingSystem: 'linux',
    viewport: 'default',
    cpuCores: '4',
    seed: '999',
    startUrl: 'https://example.com',
    geoip: true,
    timezone: '',
    locale: '',
    webglVendor: 'Mesa',
    webglRenderer: 'Radeon',
    screenWidth: '',
    screenHeight: '',
    devicePixelRatio: '',
    webrtc: 'block',
    canvasNoise: 'on',
    fontSpacingSeed: true,
    doNotTrack: true,
    globalPrivacyControl: false,
    latitude: '',
    longitude: '',
    accuracy: '',
    ublockOrigin: true,
  }
  const cleanCamoufox = sanitizeCamoufoxFieldsForBatch(camoufox)
  assert.equal(cleanCamoufox.seed, '')
  assert.equal(cleanCamoufox.webglVendor, '')
  assert.equal(cleanCamoufox.webglRenderer, '')
  assert.equal(cleanCamoufox.webrtc, 'block')
  assert.equal(cleanCamoufox.operatingSystem, 'linux')
})
