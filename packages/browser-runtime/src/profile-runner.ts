import { parseRuntimeWindow } from './runtime-window.js'
import { validatePortableStateFiles } from './portable-state.js'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { inspectKernelCache } from './kernel-cache.js'
import {
  kernelFailure,
  kernelProgressFromLog,
  type KernelProgress,
} from './kernel-install.js'

const reportProgress = (progress: KernelProgress): void => {
  process.stderr.write(`NEXUS_KERNEL_PROGRESS ${JSON.stringify(progress)}\n`)
}

async function prepare(download: boolean): Promise<void> {
  const { prepareBinary, downloadBinary } = await import('./profile-runtime.js')
  // The SDK reports observed bytes and stages on stderr, rather than a progress API.
  const log = console.error
  console.error = (...args: unknown[]) => {
    log(...args)
    for (const line of format(...args).split('\n')) {
      const progress = kernelProgressFromLog(line)
      if (progress !== null) reportProgress(progress)
    }
  }
  try {
    const channel =
      process.env.CLOAKBROWSER_RELEASE_CHANNEL === 'preview' ? 'preview' : 'stable'
    const binary = download
      ? await downloadBinary(
          process.env.CLOAKBROWSER_LICENSE_KEY,
          process.env.CLOAKBROWSER_VERSION,
          reportProgress,
          channel,
        )
      : await prepareBinary(
          process.env.CLOAKBROWSER_LICENSE_KEY,
          process.env.CLOAKBROWSER_VERSION,
          reportProgress,
          channel,
        )
    process.stdout.write(`${JSON.stringify(binary)}\n`)
  } finally {
    console.error = log
  }
}

async function main(): Promise<void> {
  const [action, userDataDir, sessionId] = process.argv.slice(2)
  if (action === 'validate-state') {
    await validatePortableStateFiles(process.argv.slice(3))
    process.stdout.write('{"valid":true}\n')
  } else if (action === 'prepare' || action === 'download') {
    await prepare(action === 'download')
  } else if (action === 'latest') {
    const { checkLatestKernel } = await import('./kernel-release.js')
    const channel =
      process.env.CLOAKBROWSER_RELEASE_CHANNEL === 'preview' ? 'preview' : 'stable'
    process.stdout.write(
      `${JSON.stringify(await checkLatestKernel(process.platform, process.arch, channel))}\n`,
    )
  } else if (action === 'license-claim-start') {
    const licenseModule = new URL('./license.js', import.meta.resolve('cloakbrowser'))
    const { getClaimCode, claimLink } = (await import(licenseModule.href)) as {
      getClaimCode: () => string
      claimLink: (code: string) => string
    }
    const code = getClaimCode()
    process.stdout.write(`${JSON.stringify({ url: claimLink(code) })}\n`)
  } else if (action === 'license-claim-poll') {
    const licenseModule = new URL('./license.js', import.meta.resolve('cloakbrowser'))
    const { getClaimCode, checkClaim, FreeKeyAlreadyHeld } = (await import(
      licenseModule.href
    )) as {
      getClaimCode: () => string
      checkClaim: (code: string) => Promise<string | undefined>
      FreeKeyAlreadyHeld: new () => Error
    }
    try {
      const key = await checkClaim(getClaimCode())
      process.stdout.write(
        `${JSON.stringify(key ? { status: 'issued', key } : { status: 'pending' })}\n`,
      )
    } catch (error) {
      if (
        error instanceof FreeKeyAlreadyHeld ||
        (error instanceof Error && error.name === 'FreeKeyAlreadyHeld')
      ) {
        process.stdout.write(`${JSON.stringify({ status: 'already_held' })}\n`)
      } else {
        throw error
      }
    }
  } else if (action === 'version' && userDataDir) {
    const { binaryVersion } = await import('./profile-runtime.js')
    process.stdout.write(
      `${JSON.stringify({
        version: await binaryVersion(userDataDir),
        binary_path: userDataDir,
      })}\n`,
    )
  } else if (action === 'inventory') {
    process.stdout.write(
      `${JSON.stringify(
        await inspectKernelCache(
          process.env.CLOAKBROWSER_CACHE_DIR ?? join(homedir(), '.cloakbrowser'),
          process.platform,
          process.arch,
        ),
      )}\n`,
    )
  } else if (action === 'validate-license') {
    const { validateBrowserLicense } = await import('./profile-runtime.js')
    const key = process.env.CLOAKBROWSER_LICENSE_KEY
    if (!key) throw new Error('License key is required')
    process.stdout.write(`${JSON.stringify(await validateBrowserLicense(key))}\n`)
  } else if (action === 'license-seats') {
    const key = process.env.CLOAKBROWSER_LICENSE_KEY
    if (!key) throw new Error('ACTIVATION_REQUIRED')
    try {
      // The pinned SDK's CLI uses this same read-only lookup. Full `info`
      // also probes the installed binary, which can interfere with sessions.
      const licenseModule = new URL('./license.js', import.meta.resolve('cloakbrowser'))
      const { getSessionSeats } = (await import(licenseModule.href)) as {
        getSessionSeats: (key: string) => Promise<{ active: unknown; limit: unknown }>
      }
      const seats = await getSessionSeats(key)
      const count = (value: unknown) =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
          ? value
          : null
      process.stdout.write(
        `${JSON.stringify({ active: count(seats.active), limit: count(seats.limit) })}\n`,
      )
    } catch {
      throw new Error('LICENSE_SEATS_UNAVAILABLE')
    }
  } else if (action === 'automation-cdp') {
    const input = createInterface({ input: process.stdin })
    try {
      const commands = input[Symbol.asyncIterator]()
      const first = await commands.next()
      if (first.done || Buffer.byteLength(first.value) > 4096) {
        throw new Error('AUTOMATION_CDP_INVALID')
      }
      let endpoint: unknown
      try {
        const config = JSON.parse(first.value) as Record<string, unknown>
        if (Object.keys(config).join(',') !== 'endpoint') throw new Error()
        endpoint = config.endpoint
      } catch {
        throw new Error('AUTOMATION_CDP_INVALID')
      }
      const { AutomationActor, automationCommandLoop, validateCdpEndpoint } =
        await import('./automation.js')
      const vetted = validateCdpEndpoint(endpoint)
      const { chromium } = await import('playwright-core')
      const browser = await chromium.connectOverCDP(vetted, { timeout: 30_000 })
      const contexts = browser.contexts()
      if (contexts.length !== 1) throw new Error('AUTOMATION_CONTEXT_AMBIGUOUS')
      const actor = new AutomationActor(contexts[0]!)
      process.stdout.write('NEXUS_READY\n')
      await Promise.race([
        new Promise<void>((resolve) => browser.once('disconnected', () => resolve())),
        automationCommandLoop(actor, commands),
      ])
    } finally {
      input.close()
      // Closing the process drops its CDP socket without sending Browser.close.
      // Provider-managed browser processes and user pages remain alive.
    }
  } else if ((action === 'launch' || action === 'snapshot') && userDataDir) {
    const input = createInterface({ input: process.stdin })
    try {
      const commands = input[Symbol.asyncIterator]()
      const first = await commands.next()
      if (first.done) throw new Error('Profile configuration missing')
      let payload: unknown
      try {
        payload = JSON.parse(first.value)
      } catch {
        throw new Error('PROFILE_RECORD_INVALID')
      }
      const record = parseRuntimeWindow(payload)
      const { snapshotProfile, openProfile, openManualProfile } = await import(
        './profile-runtime.js'
      )
      if (action === 'snapshot') {
        const state = await snapshotProfile(userDataDir, record)
        process.stdout.write(`${JSON.stringify(state)}\n`)
      } else {
        if (sessionId && !/^[a-f0-9]{32}$/.test(sessionId))
          throw new Error('PROFILE_SESSION_INVALID')
        if (process.env.NEXUS_CLOAK_MANUAL === '1') {
          await openManualProfile(userDataDir, record, commands, sessionId)
        } else {
          await openProfile(userDataDir, record, commands, sessionId)
        }
      }
    } finally {
      input.close()
    }
  } else {
    throw new Error('Unknown profile action')
  }
}

void main()
  .then(() => {
    if (process.argv[2] === 'automation-cdp') process.exit(0)
  })
  .catch((error: unknown) => {
    if (['prepare', 'download', 'latest'].includes(process.argv[2] ?? '')) {
      process.stderr.write(`NEXUS_KERNEL_ERROR ${JSON.stringify(kernelFailure(error))}\n`)
    } else if (process.argv[2] === 'automation-cdp') {
      console.error('AUTOMATION_CDP_FAILED')
      process.exit(1)
    } else {
      console.error(error instanceof Error ? error.message : 'Profile runtime failed')
    }
    process.exitCode = 1
  })
