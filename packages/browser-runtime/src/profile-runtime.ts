import {
  CloakBrowserLicenseError,
  ensureBinary,
  launchPersistentContext,
  licenseDenial,
  validateLicense,
} from 'cloakbrowser'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readlink, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserContext, Page } from 'playwright-core'
import {
  compareKernelVersions,
  inspectKernelCache,
  isKernelVersion,
  type InstalledKernel,
} from './kernel-cache.js'
import { retryKernelPreparation, type KernelProgress } from './kernel-install.js'
import { checkLatestKernel, refreshKernelLookup } from './kernel-release.js'
import {
  parsePortableState,
  restorePortableState,
  type PortableState,
} from './portable-state.js'
import { withinProfileDeadline } from './profile-deadline.js'
import { initializeStoredOrigins } from './stored-origins.js'
import { prepareBrowserProxy } from './browser-proxy.js'
import { parseRuntimeWindow, type RuntimeWindow } from './runtime-window.js'
import { AutomationActor, automationCommandLoop } from './automation.js'

export { verifySdkDependencies } from './sdk-dependencies.js'
export { parseRuntimeWindow, type RuntimeWindow } from './runtime-window.js'

const execFileAsync = promisify(execFile)

const BLOCKED_OPERATOR_SWITCHES = new Set([
  '--user-data-dir',
  '--fingerprint',
  '--fingerprint-profile',
  '--proxy-server',
  '--proxy-bypass-list',
  '--no-proxy-server',
  '--proxy-pac-url',
  '--proxy-auto-detect',
  '--remote-debugging-port',
  '--remote-debugging-address',
  '--remote-debugging-pipe',
  '--load-extension',
  '--disable-extensions-except',
  '--headless',
  '--restore-last-session',
  '--ozone-platform',
  '--use-mock-keychain',
  '--password-store',
  '--lang',
  '--window-size',
  '--start-maximized',
  '--renderer-cmd-prefix',
  '--gpu-launcher',
  '--utility-cmd-prefix',
  '--ppapi-plugin-launcher',
  '--browser-subprocess-path',
  '--nacl-loader-cmd-prefix',
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu-sandbox',
  '--no-zygote',
  '--host-resolver-rules',
  '--host-rules',
  '--ignore-certificate-errors',
  '--ignore-certificate-errors-spki-list',
  '--allow-running-insecure-content',
  '--disable-web-security',
  '--disk-cache-dir',
  '--media-cache-dir',
  '--log-net-log',
  '--net-log-capture-mode',
  '--sslkeylogfile',
  '--ssl-key-log-file',
  '--license-route',
  '--raccoon-session-id',
])

export function parseOperatorLaunchArgs(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return []
  if (Buffer.byteLength(raw, 'utf8') > 8192) throw new Error('PROFILE_RECORD_INVALID')
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (quote || (current && tokens.length >= 64)) throw new Error('PROFILE_RECORD_INVALID')
  if (current) tokens.push(current)
  if (tokens.length > 64) throw new Error('PROFILE_RECORD_INVALID')

  const hasAsciiControl = (s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i)
      if (code <= 0x1f || code === 0x7f) return true
    }
    return false
  }

  for (const token of tokens) {
    if (
      !token.startsWith('--') ||
      token.startsWith('---') ||
      token.length > 2048 ||
      hasAsciiControl(token)
    ) {
      throw new Error('PROFILE_RECORD_INVALID')
    }
    const name = token.slice(2).split('=')[0] ?? ''
    if (!/^[A-Za-z0-9]/.test(name)) throw new Error('PROFILE_RECORD_INVALID')
    const normalized = `--${name.toLowerCase()}`
    if (
      BLOCKED_OPERATOR_SWITCHES.has(normalized) ||
      normalized.startsWith('--fingerprint-') ||
      normalized.startsWith('--proxy-') ||
      normalized.startsWith('--remote-debugging-') ||
      normalized.startsWith('--shardx-')
    ) {
      throw new Error('PROFILE_RECORD_INVALID')
    }
  }
  return tokens
}

export function browserOptionsForWindow(
  userDataDir: string,
  record: Pick<RuntimeWindow, 'proxy' | 'proxy_plugin' | 'settings'>,
  automationDebugging = false,
  hostPlatform: NodeJS.Platform = process.platform,
  headless = false,
): Parameters<typeof launchPersistentContext>[0] {
  if (record.proxy_plugin && !record.proxy?.trim()) {
    throw new Error('PROFILE_PROXY_MISSING')
  }
  const settings = record.settings
  const cloak = settings.cloakbrowser
  const hasProxy = Boolean(record.proxy?.trim())
  const operatorArgs = parseOperatorLaunchArgs(settings.extraLaunchArgs)
  const debugArgs = automationDebugging
    ? ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']
    : []

  const rawTimezone = settings.timezone.trim()
  const rawLocale = settings.locale.trim()
  const localeParts = rawLocale
    ? rawLocale
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
    : []
  const singleLocale = localeParts.length === 1 ? localeParts[0] : undefined
  const multiLocaleArgs =
    localeParts.length > 1
      ? [`--lang=${localeParts[0]!}`, `--fingerprint-locale=${localeParts.join(',')}`]
      : []

  const licenseRouteArg =
    cloak?.licenseRoute && (cloak.licenseRoute !== 'proxy' || hasProxy)
      ? [`--license-route=${cloak.licenseRoute}`]
      : []
  const commonExtras = {
    ...(cloak?.colorScheme ? { colorScheme: cloak.colorScheme } : {}),
    ...(cloak?.humanize
      ? {
          humanize: true,
          ...(cloak.humanPreset ? { humanPreset: cloak.humanPreset } : {}),
        }
      : {}),
    ...(cloak?.extensionPaths?.length ? { extensionPaths: cloak.extensionPaths } : {}),
  }

  if (cloak?.nativeFingerprint) {
    return {
      userDataDir,
      headless,
      stealthArgs: false,
      ...(record.proxy ? { proxy: record.proxy } : {}),
      ...(rawTimezone ? { timezone: rawTimezone } : {}),
      ...(singleLocale ? { locale: singleLocale } : {}),
      ...commonExtras,
      args: [
        '--no-sandbox',
        '--fingerprint=off',
        ...licenseRouteArg,
        ...multiLocaleArgs,
        ...debugArgs,
        ...operatorArgs,
      ],
    }
  }

  // Headed launches must never pass Playwright `viewport` (which enables detectable
  // CDP Emulation.setDeviceMetricsOverride and suppresses --start-maximized).
  // Legacy non-default window presets map to a real OS --window-size instead.
  const windowSizeArg =
    !headless && settings.viewport === '1440x900'
      ? ['--window-size=1440,900']
      : !headless && settings.viewport === '1920x1080'
        ? ['--window-size=1920,1080']
        : []

  const args = [
    `--fingerprint=${settings.fingerprintSeed}`,
    ...licenseRouteArg,
    ...multiLocaleArgs,
    ...fingerprintArgs(settings, hasProxy, hostPlatform),
    ...windowSizeArg,
    ...debugArgs,
    ...operatorArgs,
  ]
  return {
    userDataDir,
    headless,
    ...(record.proxy ? { proxy: record.proxy } : {}),
    ...(hasProxy && settings.geoip ? { geoip: true } : {}),
    ...(rawTimezone ? { timezone: rawTimezone } : {}),
    ...(singleLocale ? { locale: singleLocale } : {}),
    ...commonExtras,
    args,
  }
}

function fingerprintArgs(
  settings: RuntimeWindow['settings'],
  hasProxy: boolean,
  hostPlatform: NodeJS.Platform,
): string[] {
  const cloak = settings.cloakbrowser
  if (!cloak) return []
  const effectivePlatform =
    cloak.platform ?? (hostPlatform === 'darwin' ? 'macos' : 'windows')
  const pairedScreen = cloak.screenWidth !== undefined && cloak.screenHeight !== undefined
  return [
    ...(cloak.platform ? [`--fingerprint-platform=${cloak.platform}`] : []),
    ...(cloak.gpuVendor
      ? [`--fingerprint-gpu-vendor=${cloak.gpuVendor === 'nvidia' ? 'NVIDIA' : 'Intel'}`]
      : []),
    ...(cloak.hardwareConcurrency
      ? [`--fingerprint-hardware-concurrency=${cloak.hardwareConcurrency}`]
      : []),
    ...(cloak.deviceMemory ? [`--fingerprint-device-memory=${cloak.deviceMemory}`] : []),
    ...(pairedScreen
      ? [
          `--fingerprint-screen-width=${cloak.screenWidth}`,
          `--fingerprint-screen-height=${cloak.screenHeight}`,
        ]
      : []),
    ...(cloak.platformVersion
      ? [`--fingerprint-platform-version=${cloak.platformVersion}`]
      : []),
    ...(cloak.storageQuota ? [`--fingerprint-storage-quota=${cloak.storageQuota}`] : []),
    ...(cloak.taskbarHeight !== undefined
      ? [`--fingerprint-taskbar-height=${cloak.taskbarHeight}`]
      : []),
    ...(cloak.webrtcIp && (cloak.webrtcIp !== 'auto' || hasProxy)
      ? [`--fingerprint-webrtc-ip=${cloak.webrtcIp}`]
      : []),
    ...(cloak.noise === false ? ['--fingerprint-noise=false'] : []),
    ...(cloak.allowThirdPartyCookies === true ? ['--fingerprint-allow-3p-cookies'] : []),
    ...(cloak.sapiVoices === false && effectivePlatform !== 'macos'
      ? ['--fingerprint-sapi-voices=false']
      : []),
    ...(cloak.maxTouchPoints !== undefined
      ? [`--fingerprint-max-touch-points=${cloak.maxTouchPoints}`]
      : []),
    ...(cloak.searchEngine ? [`--fingerprint-search-engine=${cloak.searchEngine}`] : []),
    ...(hasProxy && cloak.transparentProxy === true
      ? ['--fingerprint-transparent-proxy']
      : []),
    ...(hasProxy &&
    cloak.transparentProxy === true &&
    cloak.transparentProxyDns &&
    hostPlatform !== 'darwin'
      ? [`--fingerprint-transparent-proxy-dns=${cloak.transparentProxyDns}`]
      : []),
    ...(cloak.portableCookies === true ? ['--fingerprint-portable-cookies'] : []),
  ]
}

function normalizeLicenseFailure(error: unknown): Error | null {
  if (!(error instanceof CloakBrowserLicenseError)) return null
  const text = error.message.toLowerCase()
  if (text.includes('session limit')) {
    return new Error('PROFILE_LICENSE_SESSION_LIMIT', { cause: error })
  }
  if (text.includes('invalid, expired, or missing')) {
    return new Error('PROFILE_LICENSE_INVALID', { cause: error })
  }
  if (text.includes('unreachable') || text.includes("couldn't verify")) {
    return new Error('PROFILE_LICENSE_UNREACHABLE', { cause: error })
  }
  if (text.includes('local configuration problem')) {
    return new Error('PROFILE_LICENSE_CONFIG_INVALID', { cause: error })
  }
  return error
}

export function parseBrowserVersion(output: string): string {
  const match = output.match(/(?<![\w.])(\d+\.\d+\.\d+\.\d+(?:\.\d+)?)(?![\w.])/)
  if (!match) throw new Error('BINARY_VERSION_UNKNOWN')
  return match[1]!
}

export function assertBinaryVersion(expected: string, actual: string): void {
  // Chromium can omit the package revision in --version. Package identity is
  // checked separately against the explicitly bound full kernel version.
  if (
    expected !== actual &&
    !(actual.split('.').length === 4 && expected.startsWith(`${actual}.`))
  ) {
    throw new Error('PROFILE_ENGINE_MISMATCH')
  }
}

export async function binaryVersion(binaryPath: string): Promise<string> {
  const options = { timeout: 10_000, windowsHide: true }
  if (process.platform === 'win32') {
    // Windows Chromium can ignore --version and start a licensed session.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NEXUS_CLOAK_VERSION_BINARY: binaryPath,
    }
    delete env.CLOAKBROWSER_LICENSE_KEY
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$ErrorActionPreference = "Stop"; [System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:NEXUS_CLOAK_VERSION_BINARY).ProductVersion',
      ],
      { ...options, env },
    )
    return parseBrowserVersion(stdout)
  }
  const { stdout } = await execFileAsync(binaryPath, ['--version'], options)
  return parseBrowserVersion(stdout)
}

function requireActivation(licenseKey: string | undefined): string {
  const key = licenseKey?.trim()
  if (!key) throw new Error('ACTIVATION_REQUIRED')
  return key
}

async function installedKernel(binaryPath: string): Promise<InstalledKernel> {
  const cacheDir = process.env.CLOAKBROWSER_CACHE_DIR
  if (!cacheDir) throw new Error('KERNEL_CACHE_UNCONFIGURED')
  const inventory = await inspectKernelCache(cacheDir)
  const kernel = inventory.installed.find(
    (entry) => resolve(entry.binaryPath) === resolve(binaryPath),
  )
  if (!kernel) throw new Error('PROFILE_ENGINE_UNSUPPORTED')
  return kernel
}

export async function prepareBinary(
  licenseKey: string | undefined,
  browserVersion?: string,
  report?: (progress: KernelProgress) => void,
  releaseChannel: 'stable' | 'preview' = 'stable',
): Promise<{
  version: string
  binary_path: string
}> {
  if (browserVersion !== undefined && !isKernelVersion(browserVersion)) {
    throw new Error('KERNEL_VERSION_INVALID')
  }
  const key = requireActivation(licenseKey)
  return retryKernelPreparation(async () => {
    const binary_path = await ensureBinary(key, browserVersion, releaseChannel)
    const kernel = await installedKernel(binary_path)
    if (browserVersion && kernel.version !== browserVersion) {
      throw new Error('PROFILE_ENGINE_MISMATCH')
    }
    const version = await binaryVersion(binary_path)
    assertBinaryVersion(kernel.version, version)
    return { binary_path, version }
  }, report)
}

export async function downloadBinary(
  licenseKey: string | undefined,
  browserVersion?: string,
  report?: (progress: KernelProgress) => void,
  releaseChannel: 'stable' | 'preview' = 'stable',
): ReturnType<typeof prepareBinary> {
  return browserVersion === undefined
    ? downloadLatestBinary(licenseKey, report, releaseChannel)
    : prepareBinary(licenseKey, browserVersion, report, releaseChannel)
}

export async function downloadLatestBinary(
  licenseKey: string | undefined,
  report?: (progress: KernelProgress) => void,
  releaseChannel: 'stable' | 'preview' = 'stable',
): ReturnType<typeof prepareBinary> {
  const key = requireActivation(licenseKey)
  const cacheDir = process.env.CLOAKBROWSER_CACHE_DIR
  if (!cacheDir) throw new Error('KERNEL_CACHE_UNCONFIGURED')
  const latest = await checkLatestKernel(process.platform, process.arch, releaseChannel)
  await refreshKernelLookup(cacheDir)
  const binary = await prepareBinary(key, undefined, report, releaseChannel)
  const installed = await installedKernel(binary.binary_path)
  if (compareKernelVersions(installed.version, latest.version) < 0) {
    throw new Error('KERNEL_LATEST_UNAVAILABLE')
  }
  return binary
}

export async function validateBrowserLicense(licenseKey: string): Promise<{
  valid: boolean
  plan: string
  expires: string | null
} | null> {
  return validateLicense(licenseKey)
}

async function launchProfileContext(
  userDataDir: string,
  record: RuntimeWindow,
  snapshot = false,
  sessionId?: string,
): Promise<BrowserContext> {
  parseRuntimeWindow(record)
  const licenseKey = requireActivation(process.env.CLOAKBROWSER_LICENSE_KEY)
  const kernel = await installedKernel(record.binary_path)
  if (kernel.version !== record.kernel_version) {
    throw new Error('PROFILE_ENGINE_MISMATCH')
  }
  assertBinaryVersion(record.kernel_version, await binaryVersion(record.binary_path))
  process.env.CLOAKBROWSER_BINARY_PATH = record.binary_path
  if (!snapshot && !record.settings.cloakbrowser?.nativeFingerprint) {
    await writeFile(
      join(userDataDir, '.cloakbrowser-seed'),
      `${record.settings.fingerprintSeed}\n`,
      { flag: 'wx', mode: 0o600 },
    ).catch(() => {})
  }
  const controller = new AbortController()
  const originalFetch = globalThis.fetch
  // Each runner owns one launch. Keep SDK network requests inside its lifetime
  // while retaining existing signals and the application network dispatcher.
  const launchFetch: typeof fetch = (input, init) => {
    const inherited = init?.signal ?? (input instanceof Request ? input.signal : null)
    return originalFetch(input, {
      ...init,
      signal: inherited
        ? AbortSignal.any([inherited, controller.signal])
        : controller.signal,
    })
  }
  globalThis.fetch = launchFetch
  let expired = false
  let acquired = false
  const headless = snapshot || process.env.NEXUS_CLOAK_HEADLESS === '1'
  try {
    const windowOptions = browserOptionsForWindow(
      userDataDir,
      snapshot ? { ...record, proxy: null, proxy_plugin: null } : record,
      !snapshot,
      process.platform,
      headless,
    )
    if (snapshot) {
      delete windowOptions.extensionPaths
    }
    const options = {
      ...windowOptions,
      licenseKey,
      browserVersion: record.kernel_version,
      releaseChannel: 'stable' as const,
      launchOptions: { timeout: 60_000, executablePath: record.binary_path },
      contextOptions: {
        offline: true,
        ...(snapshot ? { serviceWorkers: 'block' as const } : {}),
      },
      ...(snapshot
        ? {
            headless: true,
            geoip: false,
            humanize: false,
          }
        : {}),
    }
    if (sessionId)
      options.args = [...(options.args ?? []), `--raccoon-session-id=${sessionId}`]
    const launch = (async () => {
      try {
        return await launchPersistentContext(
          await prepareBrowserProxy(options, controller.signal),
        )
      } catch (error) {
        throw normalizeLicenseFailure(error) ?? error
      }
    })().then(async (context) => {
      const denial = licenseDenial(context)
      if (denial) {
        await context.close().catch(() => {})
        throw normalizeLicenseFailure(denial) ?? denial
      }
      if (expired) {
        await context.close()
        throw new Error('PROFILE_LAUNCH_TIMEOUT')
      }
      acquired = true
      context.once('close', () => controller.abort())
      return context
    })
    return await withinProfileDeadline(launch, 60_000, 'PROFILE_LAUNCH_TIMEOUT', () => {
      expired = true
      controller.abort()
    })
  } finally {
    if (!acquired) controller.abort()
    if (globalThis.fetch === launchFetch) globalThis.fetch = originalFetch
  }
}

export async function snapshotProfile(
  userDataDir: string,
  record: RuntimeWindow,
): Promise<PortableState> {
  const context = await launchProfileContext(userDataDir, record, true)
  try {
    await context.route('**/*', (route) => route.abort())
    await context.setOffline(true)
    const storageState = await withinProfileDeadline(
      (async () => {
        await restorePortableState(context, userDataDir, false)
        const indexedDB = await initializeStoredOrigins(context)
        const state = await context.storageState({ indexedDB: true, opfs: true })
        const capturedOrigins = new Set(state.origins.map((origin) => origin.origin))
        if (
          [...indexedDB].some(
            ([origin, databases]) => databases.length > 0 && !capturedOrigins.has(origin),
          )
        ) {
          throw new Error('PORTABLE_STATE_ORIGIN_NOT_CAPTURED')
        }
        return {
          ...state,
          origins: state.origins.map((origin) => ({
            ...origin,
            indexedDB: indexedDB.get(origin.origin) ?? [],
          })),
        }
      })(),
      30_000,
      'PORTABLE_STATE_CAPTURE_TIMEOUT',
    )
    return parsePortableState({ schemaVersion: 1, storageState })
  } catch (error) {
    throw normalizeLicenseFailure(error) ?? error
  } finally {
    await context.close()
  }
}

async function isChromiumSingletonLocked(
  userDataDir: string,
  pid: number | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (!pid || pid <= 0) return false
  if (platform === 'win32') {
    return stat(join(userDataDir, 'lockfile'))
      .then(() => true)
      .catch(() =>
        stat(join(userDataDir, 'SingletonLock'))
          .then(() => true)
          .catch(() => false),
      )
  }
  return readlink(join(userDataDir, 'SingletonLock'))
    .then((target) => target.endsWith(`-${pid}`))
    .catch(() => false)
}

async function seedManualWidevineHint(
  userDataDir: string,
  binaryPath: string,
): Promise<void> {
  if (process.platform !== 'linux') return
  try {
    const widevineModule = new URL('./widevine.js', import.meta.resolve('cloakbrowser'))
    const { seedWidevineHint } = (await import(widevineModule.href)) as {
      seedWidevineHint?: (udd: string, bin: string) => void
    }
    seedWidevineHint?.(userDataDir, binaryPath)
  } catch {
    // Best-effort Linux Widevine hint seeding must never block manual launch.
  }
}

export async function openManualProfile(
  userDataDir: string,
  record: RuntimeWindow,
  commands: AsyncIterable<string>,
  sessionId?: string,
): Promise<void> {
  parseRuntimeWindow(record)
  const licenseKey = requireActivation(process.env.CLOAKBROWSER_LICENSE_KEY)
  const kernel = await installedKernel(record.binary_path)
  if (kernel.version !== record.kernel_version) {
    throw new Error('PROFILE_ENGINE_MISMATCH')
  }
  assertBinaryVersion(record.kernel_version, await binaryVersion(record.binary_path))
  process.env.CLOAKBROWSER_BINARY_PATH = record.binary_path

  // One-time post-import portable state sidecar is restored offline before opening manually.
  const hasPendingPortableState = await stat(
    join(dirname(userDataDir), 'portable-state.json'),
  )
    .then(() => true)
    .catch(() => false)
  if (hasPendingPortableState) {
    const restoreCtx = await launchProfileContext(userDataDir, record, true)
    try {
      await restoreCtx.route('**/*', (route) => route.abort())
      await restoreCtx.setOffline(true)
      await restorePortableState(restoreCtx, userDataDir)
    } finally {
      await restoreCtx.close()
    }
  }

  const windowOptions = browserOptionsForWindow(
    userDataDir,
    record,
    false,
    process.platform,
    false,
  )
  await mkdir(userDataDir, { recursive: true })
  if (!record.settings.cloakbrowser?.nativeFingerprint) {
    await writeFile(
      join(userDataDir, '.cloakbrowser-seed'),
      `${record.settings.fingerprintSeed}\n`,
      { flag: 'wx', mode: 0o600 },
    ).catch(() => {})
  }
  await rm(join(userDataDir, 'DevToolsActivePort'), { force: true }).catch(() => {})
  if (process.platform === 'win32') {
    await rm(join(userDataDir, 'lockfile'), { force: true }).catch(() => {})
  }

  const controller = new AbortController()
  const originalFetch = globalThis.fetch
  const launchFetch: typeof fetch = (input, init) => {
    const inherited = init?.signal ?? (input instanceof Request ? input.signal : null)
    return originalFetch(input, {
      ...init,
      signal: inherited
        ? AbortSignal.any([inherited, controller.signal])
        : controller.signal,
    })
  }
  globalThis.fetch = launchFetch

  let expired = false
  let denialPath: string | undefined
  let child: ChildProcess | undefined
  let childExited = false
  let childClosedPromise: Promise<void> | undefined

  const killAndWait = async (proc: ChildProcess, closedPromise: Promise<void>) => {
    if (childExited) return
    try {
      proc.kill('SIGTERM')
    } catch {
      return
    }
    const graceful = await Promise.race([
      closedPromise.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 8_000)),
    ])
    if (!graceful && !childExited) {
      try {
        proc.kill('SIGKILL')
      } catch {
        // Ignore ESRCH if child exited concurrently.
      }
      await Promise.race([closedPromise, new Promise<void>((r) => setTimeout(r, 2_000))])
    }
  }

  try {
    await withinProfileDeadline(
      (async () => {
        const { buildLaunchOptions, licenseErrorFrom } = await import('cloakbrowser')
        const prepared = await prepareBrowserProxy(
          {
            ...windowOptions,
            licenseKey,
            browserVersion: record.kernel_version,
            releaseChannel: 'stable' as const,
            launchOptions: { timeout: 60_000, executablePath: record.binary_path },
          },
          controller.signal,
        )
        const built = await buildLaunchOptions(prepared)
        const executablePath = built.executablePath ?? record.binary_path
        const builtEnv = built.env as Record<string, string | undefined> | undefined
        denialPath = builtEnv?.CLOAKBROWSER_LICENSE_STATUS_FILE
        await seedManualWidevineHint(userDataDir, executablePath)

        const builtArgs = (built.args ?? []).filter(
          (arg) =>
            !arg.startsWith('--remote-debugging-') && arg !== '--enable-automation',
        )
        const inlineProxyArgs =
          built.proxy && !builtArgs.some((arg) => arg.startsWith('--proxy-server='))
            ? [
                `--proxy-server=${built.proxy.server}`,
                ...(built.proxy.bypass
                  ? [`--proxy-bypass-list=${built.proxy.bypass}`]
                  : []),
              ]
            : []

        // Keep `--user-data-dir` and `--raccoon-session-id` immediately followed by
        // `--no-first-run` so native process inspection boundary checks always match.
        const argv = [
          `--user-data-dir=${userDataDir}`,
          ...(sessionId ? [`--raccoon-session-id=${sessionId}`] : []),
          '--no-first-run',
          '--no-default-browser-check',
          ...(process.platform === 'darwin'
            ? ['--use-mock-keychain']
            : process.platform === 'linux'
              ? ['--password-store=basic']
              : []),
          ...(record.settings.cloakbrowser?.colorScheme === 'dark'
            ? ['--force-dark-mode']
            : []),
          ...inlineProxyArgs,
          ...builtArgs,
          ...(record.settings.startUrl ? [record.settings.startUrl] : []),
        ]

        const spawned = spawn(executablePath, argv, {
          env: { ...process.env, ...(builtEnv ?? {}) },
          stdio: 'ignore',
          windowsHide: false,
        })
        child = spawned
        let spawnFailed: Error | undefined
        childClosedPromise = new Promise<void>((resolveClose) => {
          spawned.once('error', (err: Error) => {
            spawnFailed = err instanceof Error ? err : new Error(String(err))
            childExited = true
            controller.abort()
            resolveClose()
          })
          spawned.once('exit', () => {
            childExited = true
            controller.abort()
            resolveClose()
          })
        })

        while (!expired) {
          if (spawnFailed) throw spawnFailed
          if (childExited) {
            const denial = licenseErrorFrom(new Error('Target closed'), denialPath)
            if (denial) throw normalizeLicenseFailure(denial) ?? denial
            throw new Error('PROFILE_LAUNCH_FAILED')
          }
          if (await isChromiumSingletonLocked(userDataDir, spawned.pid)) {
            await new Promise((r) => setTimeout(r, 200))
            if (childExited) {
              const denial = licenseErrorFrom(new Error('Target closed'), denialPath)
              if (denial) throw normalizeLicenseFailure(denial) ?? denial
              throw new Error('PROFILE_LAUNCH_FAILED')
            }
            const denial = licenseErrorFrom(new Error('Target closed'), denialPath)
            if (denial) {
              await killAndWait(spawned, childClosedPromise)
              throw normalizeLicenseFailure(denial) ?? denial
            }
            return
          }
          await new Promise((r) => setTimeout(r, 100))
        }
        throw new Error('PROFILE_LAUNCH_TIMEOUT')
      })(),
      60_000,
      'PROFILE_LAUNCH_TIMEOUT',
      () => {
        expired = true
        controller.abort()
      },
    )
  } catch (error) {
    if (child && childClosedPromise && !childExited) {
      await killAndWait(child, childClosedPromise)
    }
    throw normalizeLicenseFailure(error) ?? error
  } finally {
    if (globalThis.fetch === launchFetch) globalThis.fetch = originalFetch
  }

  if (!child || !childClosedPromise) {
    throw new Error('PROFILE_LAUNCH_FAILED')
  }

  try {
    process.stdout.write('NEXUS_READY\n')
    const stopRequested = (async () => {
      for await (const cmd of commands) {
        if (cmd === 'stop') return 'stop' as const
      }
      return 'eof' as const
    })()
    const outcome = await Promise.race([
      childClosedPromise.then(() => 'exited' as const),
      stopRequested,
    ])
    if (outcome === 'stop' && !childExited) {
      await killAndWait(child, childClosedPromise)
    } else if (outcome === 'eof' && !childExited) {
      await childClosedPromise
    }
  } finally {
    controller.abort()
    if (!childExited) {
      await killAndWait(child, childClosedPromise)
    }
    if (denialPath) {
      await rm(denialPath, { force: true }).catch(() => {})
    }
  }
}

export async function openProfile(
  userDataDir: string,
  record: RuntimeWindow,
  commands: AsyncIterable<string>,
  sessionId?: string,
): Promise<void> {
  const context = await launchProfileContext(userDataDir, record, false, sessionId)
  let onClose!: () => void
  const closed = new Promise<void>((resolve) => {
    onClose = resolve
    context.once('close', onClose)
  })
  let removePageListeners: (() => void) | undefined
  try {
    await restorePortableState(context, userDataDir)
    const denial = licenseDenial(context)
    if (denial) throw normalizeLicenseFailure(denial) ?? denial
    await context.setOffline(false)
    const lastTabClosed = new Promise<void>((resolve) => {
      const watched = new Set<Page>()
      let timer: ReturnType<typeof setTimeout> | undefined
      const watch = (page: Page) => {
        clearTimeout(timer)
        watched.add(page)
        page.once('close', onTabClose)
      }
      const onTabClose = (page: Page) => {
        watched.delete(page)
        if (context.pages().length !== 0) return
        clearTimeout(timer)
        // Chromium may replace a page while moving it between windows.
        timer = setTimeout(() => {
          if (context.pages().length === 0) resolve()
        }, 250)
      }
      context.on('page', watch)
      for (const page of context.pages()) watch(page)
      removePageListeners = () => {
        clearTimeout(timer)
        context.off('page', watch)
        for (const page of watched) page.off('close', onTabClose)
      }
    })
    process.stdout.write('NEXUS_READY\n')
    let startup: Promise<unknown> | undefined
    if (record.settings.startUrl) {
      // Navigation is independent of browser readiness and of the stop command loop.
      startup = (async () => {
        const page = context.pages()[0] ?? (await context.newPage())
        await page.goto(record.settings.startUrl, {
          timeout: 30_000,
          waitUntil: 'domcontentloaded',
        })
      })().catch(() => {
        process.stderr.write('PROFILE_START_URL_FAILED\n')
      })
    }
    const actor = new AutomationActor(context, startup)
    await Promise.race([closed, lastTabClosed, automationCommandLoop(actor, commands)])
  } catch (error) {
    throw normalizeLicenseFailure(error) ?? error
  } finally {
    removePageListeners?.()
    context.off('close', onClose)
    await context.close()
  }
}
