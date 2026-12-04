import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  KernelAutoUpdater,
  compareAliasModeChromiumVersions,
  compareAliasModeFirefoxVersions,
  compareCamoufoxVersions,
  compareKernelVersions,
  highestKernelVersion,
  isAliasModeChromiumKernelVersion,
  isAliasModeFirefoxKernelVersion,
  isCamoufoxKernelVersion,
  resolveKernelUpdate,
  type KernelUpdateApi,
} from './kernel-update.ts'
import type { CloakKernelStatus, KernelStatus } from './api.ts'

function shardStatus(
  installed: string[],
  phase: 'idle' | 'preparing' | 'downloading' | 'ready' | 'cancelled' | 'failed' = 'idle',
  error: string | null = null,
): KernelStatus {
  return {
    platform: 'supported',
    installed: installed.map((version) => ({
      version,
      binaryPath: `/engines/${version}`,
    })),
    downloading: ['preparing', 'downloading'].includes(phase),
    download: {
      phase,
      label: phase === 'idle' ? null : 'ShardX browser',
      receivedBytes: phase === 'downloading' ? 10 : 0,
      totalBytes: phase === 'downloading' ? 100 : null,
      percent: phase === 'downloading' ? 10 : null,
      error,
    },
  }
}

function cloakStatus(
  installed: string[],
  activationConfigured = true,
): CloakKernelStatus {
  return {
    cacheDir: '/synthetic/cloakbrowser',
    platform: 'darwin-arm64',
    activationConfigured,
    installed: installed.map((version) => ({
      version,
      binaryPath: `/cloakbrowser/chromium-${version}-pro/browser`,
    })),
    download: {
      phase: 'idle',
      percent: null,
      downloadedMb: null,
      totalMb: null,
      attempt: null,
      version: null,
      requestedVersion: null,
      error: null,
    },
  }
}

function updater(call: KernelUpdateApi['call'], now = 1_800_000_000_000) {
  return new KernelAutoUpdater({ call }, { now: () => now, storage: null })
}

test('compares dotted kernel versions numerically and treats a newer local build as current', () => {
  assert.equal(compareKernelVersions('157.0.8103.50', '157.0.8103.9'), 1)
  assert.equal(compareKernelVersions('157.0.8103.50', '157.0.8103.50.0'), 0)
  assert.equal(compareKernelVersions('157.0.8103.50', '157.0.8103.51'), -1)
  assert.equal(compareKernelVersions('latest', '157.0.8103.50'), null)
  assert.equal(resolveKernelUpdate(['157.0.8103.50'], '157.0.8103.50'), 'up_to_date')
  assert.equal(resolveKernelUpdate(['157.0.8103.51'], '157.0.8103.50'), 'up_to_date')
  assert.equal(
    resolveKernelUpdate(['157.0.8103.49'], '157.0.8103.50'),
    'update_available',
  )
  assert.equal(highestKernelVersion(['157.0.8103.9', '157.0.8103.50']), '157.0.8103.50')
})

test('does not start a download when the checked latest version is already installed', async () => {
  const calls: string[] = []
  const update = updater(async (command) => {
    calls.push(command)
    if (command === 'shardbrowser_kernel_status') return shardStatus(['157.0.8103.50'])
    if (command === 'shardbrowser_kernel_check_latest')
      return {
        version: '157.0.8103.50',
        platform: 'macos-aarch64',
        checkedAt: 1_800_000_000_000,
      }
    if (command === 'shardbrowser_kernel_download') return undefined
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'shardbrowser', enabled: true }])

  assert.equal(update.snapshot('shardbrowser').phase, 'up_to_date')
  assert.equal(update.snapshot('shardbrowser').installedVersion, '157.0.8103.50')
  assert.equal(calls.includes('shardbrowser_kernel_download'), false)
})

test('downloads a missing latest version once and keeps the attempt in downloading state', async () => {
  let downloads = 0
  const update = updater(async (command) => {
    if (command === 'shardbrowser_kernel_status') return shardStatus(['157.0.8103.49'])
    if (command === 'shardbrowser_kernel_check_latest')
      return {
        version: '157.0.8103.50',
        platform: 'macos-aarch64',
        checkedAt: 1_800_000_000_000,
      }
    if (command === 'shardbrowser_kernel_download') {
      downloads += 1
      return new Promise(() => {})
    }
    throw new Error(`unexpected ${command}`)
  })
  const connections = [{ providerId: 'shardbrowser' as const, enabled: true }]

  await update.sync(connections)
  await update.sync(connections)

  assert.equal(downloads, 1)
  assert.equal(update.snapshot('shardbrowser').phase, 'downloading')
  assert.equal(update.snapshot('shardbrowser').latestVersion, '157.0.8103.50')
})

test('CloakBrowser never checks or downloads without a validated activation', async () => {
  const calls: string[] = []
  const update = updater(async (command) => {
    calls.push(command)
    if (command === 'kernel_status') return cloakStatus([], false)
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'cloakbrowser', enabled: true }])

  assert.equal(update.snapshot('cloakbrowser').phase, 'activation_required')
  assert.deepEqual(calls, ['kernel_status'])
})

test('CloakBrowser treats an installed latest package as current', async () => {
  const calls: string[] = []
  const update = updater(async (command) => {
    calls.push(command)
    if (command === 'kernel_status') return cloakStatus(['155.0.8059.39.2'], true)
    if (command === 'kernel_check_latest')
      return {
        version: '155.0.8059.39.2',
        platform: 'darwin-arm64',
        checkedAt: '2026-11-25T10:00:00.000Z',
      }
    if (command === 'kernel_download')
      throw new Error('already current must not download')
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'cloakbrowser', enabled: true }])

  assert.equal(update.snapshot('cloakbrowser').phase, 'up_to_date')
  assert.equal(calls.includes('kernel_download'), false)
})

test('a failed latest check is never displayed as up to date', async () => {
  const update = updater(async (command) => {
    if (command === 'shardbrowser_kernel_status') return shardStatus(['157.0.8103.49'])
    if (command === 'shardbrowser_kernel_check_latest')
      throw new Error('network unavailable')
    if (command === 'shardbrowser_kernel_download')
      throw new Error('download must not start')
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'shardbrowser', enabled: true }])

  assert.equal(update.snapshot('shardbrowser').phase, 'failed')
  assert.match(update.snapshot('shardbrowser').error ?? '', /network unavailable/)
})

test('clears a provider snapshot when its connection is disabled', async () => {
  const update = updater(async (command) => {
    if (command === 'shardbrowser_kernel_status') return shardStatus(['157.0.8103.50'])
    if (command === 'shardbrowser_kernel_check_latest')
      return {
        version: '157.0.8103.50',
        platform: 'macos-aarch64',
        checkedAt: 1_800_000_000_000,
      }
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'shardbrowser', enabled: true }])
  assert.equal(update.snapshot('shardbrowser').phase, 'up_to_date')

  await update.sync([{ providerId: 'shardbrowser', enabled: false }])

  assert.equal(update.snapshot('shardbrowser').phase, 'idle')
  assert.equal(update.snapshot('shardbrowser').latestVersion, null)
})

test('ignores a late check result after the provider is disabled', async () => {
  let finish!: (value: { version: string; platform: string; checkedAt: number }) => void
  let started!: () => void
  const latestStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const update = updater(async (command) => {
    if (command === 'shardbrowser_kernel_status') return shardStatus(['157.0.8103.49'])
    if (command === 'shardbrowser_kernel_check_latest')
      return new Promise((resolve) => {
        started()
        finish = resolve
      })
    throw new Error(`unexpected ${command}`)
  })

  const pending = update.sync([{ providerId: 'shardbrowser', enabled: true }])
  await latestStarted
  await update.sync([{ providerId: 'shardbrowser', enabled: false }])
  assert.equal(update.snapshot('shardbrowser').phase, 'idle')

  finish({
    version: '157.0.8103.50',
    platform: 'macos-aarch64',
    checkedAt: 1_800_000_000_000,
  })
  await pending

  assert.equal(update.snapshot('shardbrowser').phase, 'idle')
})

test('leaves busy false during retry cooldown after a settled or cancelled download', async () => {
  let now = 1_800_000_000_000
  let phase: 'idle' | 'cancelled' = 'idle'
  let resolveDownload!: () => void
  const update = new KernelAutoUpdater(
    {
      call: async (command) => {
        if (command === 'shardbrowser_kernel_status')
          return shardStatus(['157.0.8103.49'], phase)
        if (command === 'shardbrowser_kernel_check_latest')
          return {
            version: '157.0.8103.50',
            platform: 'macos-aarch64',
            checkedAt: 1_800_000_000_000,
          }
        if (command === 'shardbrowser_kernel_download')
          return new Promise<void>((resolve) => {
            resolveDownload = resolve
          })
        throw new Error(`unexpected ${command}`)
      },
    },
    { now: () => now, storage: null },
  )

  await update.sync([{ providerId: 'shardbrowser', enabled: true }])
  assert.equal(update.busy(), true)
  const originalCheckedAt = update.snapshot('shardbrowser').checkedAt

  now += 5_000
  resolveDownload()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await update.sync([{ providerId: 'shardbrowser', enabled: true }])

  assert.equal(update.snapshot('shardbrowser').phase, 'idle')
  assert.equal(update.snapshot('shardbrowser').checkedAt, originalCheckedAt)
  assert.equal(update.busy(), false)

  phase = 'cancelled'
  await update.sync([{ providerId: 'shardbrowser', enabled: true }])
  assert.equal(update.snapshot('shardbrowser').phase, 'cancelled')
  assert.equal(update.busy(), false)
})

test('chains a forced checkNow run after an in-flight unforced sync', async () => {
  let latestCalls = 0
  let releaseStatus!: () => void
  let blocked = true
  const now = 1_800_000_000_000
  const storageData = new Map<string, string>([
    [
      'raccoon.kernelUpdates.v1',
      JSON.stringify({
        shardbrowser: { latestVersion: '157.0.8103.50', checkedAt: now - 1_000 },
      }),
    ],
  ])
  const update = new KernelAutoUpdater(
    {
      call: async (command) => {
        if (command === 'shardbrowser_kernel_status') {
          if (blocked) {
            blocked = false
            await new Promise<void>((resolve) => {
              releaseStatus = resolve
            })
          }
          return shardStatus(['157.0.8103.50'])
        }
        if (command === 'shardbrowser_kernel_check_latest') {
          latestCalls += 1
          return {
            version: '157.0.8103.50',
            platform: 'macos-aarch64',
            checkedAt: now,
          }
        }
        if (command === 'shardbrowser_kernel_repair') return undefined
        throw new Error(`unexpected ${command}`)
      },
    },
    {
      now: () => now,
      storage: {
        getItem: (key) => storageData.get(key) ?? null,
        setItem: (key, value) => {
          storageData.set(key, value)
        },
      },
    },
  )

  const unforced = update.sync([{ providerId: 'shardbrowser', enabled: true }])
  const forced = update.checkNow('shardbrowser')
  releaseStatus()
  await Promise.all([unforced, forced])

  assert.equal(latestCalls, 1)
  assert.equal(update.snapshot('shardbrowser').phase, 'up_to_date')
})

test('compares Camoufox release and beta versions and auto-updates missing builds', async () => {
  assert.equal(isCamoufoxKernelVersion('135.0.1-beta.24'), true)
  assert.equal(isCamoufoxKernelVersion('135.0.1'), true)
  assert.equal(isCamoufoxKernelVersion('v135.0.1'), false)
  assert.equal(compareCamoufoxVersions('135.0.1-beta.24', '135.0.1-beta.9'), 1)
  assert.equal(compareCamoufoxVersions('135.0.1', '135.0.1-beta.24'), 1)

  let downloaded = false
  const update = updater(async (command) => {
    if (command === 'camoufox_kernel_status') return shardStatus(['135.0.1-beta.9'])
    if (command === 'camoufox_kernel_check_latest')
      return {
        version: '135.0.1-beta.24',
        platform: 'mac.arm64',
        checkedAt: 1_800_000_000_000,
      }
    if (command === 'camoufox_kernel_download') {
      downloaded = true
      return new Promise(() => {})
    }
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'camoufox', enabled: true }])

  assert.equal(downloaded, true)
  assert.equal(update.snapshot('camoufox').phase, 'downloading')
  assert.equal(update.snapshot('camoufox').latestVersion, '135.0.1-beta.24')
})

test('compares AliasMode Chromium and Firefox versions and only background-downloads already-installed engines', async () => {
  assert.equal(isAliasModeChromiumKernelVersion('159.0.7812.0-aliasmode.1'), true)
  assert.equal(isAliasModeChromiumKernelVersion('159.0.7812.0'), false)
  assert.equal(
    compareAliasModeChromiumVersions(
      '159.0.7812.0-aliasmode.10',
      '159.0.7812.0-aliasmode.2',
    ),
    1,
  )
  assert.equal(
    isAliasModeFirefoxKernelVersion('aliasmode-runtime-156.0.1-beta.36-r4'),
    true,
  )
  assert.equal(isAliasModeFirefoxKernelVersion('156.0.1-beta.36'), false)
  assert.equal(
    compareAliasModeFirefoxVersions(
      'aliasmode-runtime-156.0.1-beta.36-r10',
      'aliasmode-runtime-156.0.1-beta.36-r4',
    ),
    1,
  )
  assert.equal(
    compareAliasModeFirefoxVersions(
      'aliasmode-runtime-159.0.0-r1',
      'aliasmode-runtime-159.0.0-beta.2-r9',
    ),
    1,
  )

  const downloads: string[] = []
  const update = updater(async (command, args) => {
    const engine = args?.engine as string | undefined
    if (command === 'aliasmode_kernel_status') {
      return engine === 'chromium'
        ? shardStatus(['159.0.7812.0-aliasmode.1'])
        : shardStatus([])
    }
    if (command === 'aliasmode_kernel_check_latest') {
      return engine === 'chromium'
        ? {
            version: '159.0.7812.0-aliasmode.2',
            platform: 'macos-arm64',
            checkedAt: 1_800_000_000_000,
          }
        : {
            version: 'aliasmode-runtime-156.0.1-beta.36-r4',
            platform: 'mac.arm64',
            checkedAt: 1_800_000_000_000,
          }
    }
    if (command === 'aliasmode_kernel_download') {
      downloads.push(engine ?? '')
      return new Promise(() => {})
    }
    throw new Error(`unexpected ${command}`)
  })

  await update.sync([{ providerId: 'aliasmode', enabled: true }])

  assert.deepEqual(downloads, ['chromium'])
  assert.equal(update.snapshot('aliasmode:chromium').phase, 'downloading')
  assert.equal(
    update.snapshot('aliasmode:chromium').latestVersion,
    '159.0.7812.0-aliasmode.2',
  )
  // Uninstalled Firefox engine stays idle in background sync (no forced download)
  assert.equal(update.snapshot('aliasmode:firefox').phase, 'idle')
  assert.equal(
    update.snapshot('aliasmode:firefox').latestVersion,
    'aliasmode-runtime-156.0.1-beta.36-r4',
  )

  // Explicit checkNow reports update availability without forcing a download
  await update.checkNow('aliasmode:firefox')
  assert.deepEqual(downloads, ['chromium'])
  assert.equal(update.snapshot('aliasmode:firefox').phase, 'update_available')
})
