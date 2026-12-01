import { invoke, isTauri } from '@tauri-apps/api/core'
import { relaunch } from '@tauri-apps/plugin-process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APP_UPDATE_CHECK_DELAY_MS,
  APP_UPDATE_POLL_INTERVAL_MS,
  resetAppUpdateForTests,
  startAppUpdateChecks,
  useAppUpdate,
} from './update'

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
  isTauri: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }))

afterEach(() => {
  resetAppUpdateForTests()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('app updater cross-process cache, 1-minute polling, and manual retry', () => {
  it('restores a verified cross-process cached package on startup without re-downloading and installs after Profiles stop', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout, setInterval })
    vi.stubEnv('PROD', true)
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(relaunch).mockResolvedValue(undefined)

    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'app_update_restore_cached') {
        return {
          rid: 42,
          currentVersion: '0.2.20',
          version: '0.2.21',
          rawJson: { version: '0.2.21' },
          cached: true,
          unchanged: false,
        }
      }
      if (cmd === 'app_update_check') {
        expect(args).toEqual({ knownVersion: '0.2.21' })
        return {
          rid: 0,
          currentVersion: '0.2.20',
          version: '0.2.21',
          rawJson: { version: '0.2.21' },
          cached: true,
          unchanged: true,
        }
      }
      if (cmd === 'app_update_install') {
        throw { code: 'running_windows' }
      }
      throw new Error(`Unexpected command: ${cmd}`)
    })

    startAppUpdateChecks()
    await Promise.resolve()
    await Promise.resolve()

    // Immediately ready from disk cache before the 10s network check even fires
    expect(useAppUpdate.getState().phase).toBe('ready')
    expect(useAppUpdate.getState().version).toBe('0.2.21')
    expect(useAppUpdate.getState().cached).toBe(true)

    // Scheduled check at 10s sees unchanged version and performs zero downloads
    await vi.advanceTimersByTimeAsync(APP_UPDATE_CHECK_DELAY_MS)
    expect(invoke).not.toHaveBeenCalledWith('app_update_download', expect.anything())
    expect(useAppUpdate.getState().phase).toBe('ready')

    // Running Profiles block installation while preserving the cached ready candidate
    await expect(useAppUpdate.getState().install()).rejects.toThrow(
      '请先停止运行中的 Profile，再重启更新',
    )
    expect(useAppUpdate.getState().phase).toBe('ready')

    // Once Profiles stop, retry installs directly from the cached resource and relaunches
    vi.mocked(invoke).mockImplementationOnce(async (cmd: string, args?: unknown) => {
      expect(cmd).toBe('app_update_install')
      expect(args).toEqual({ rid: 42 })
      return null
    })
    await useAppUpdate.getState().install()
    expect(relaunch).toHaveBeenCalledOnce()
  })

  it('polls every 60 seconds and supports manual check / retry after transient failures', async () => {
    expect(APP_UPDATE_POLL_INTERVAL_MS).toBe(60_000)
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout, setInterval })
    vi.stubEnv('PROD', true)
    vi.mocked(isTauri).mockReturnValue(true)

    let attempt = 0
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'app_update_restore_cached') return null
      if (cmd === 'app_update_check') {
        attempt += 1
        if (attempt === 1) throw { code: 'timeout' }
        if (attempt === 2) {
          return {
            rid: 88,
            currentVersion: '0.2.20',
            version: '0.2.21',
            rawJson: { version: '0.2.21' },
            cached: false,
            unchanged: false,
          }
        }
        return {
          rid: 99,
          currentVersion: '0.2.20',
          version: '0.2.22',
          rawJson: { version: '0.2.22' },
          cached: false,
          unchanged: false,
        }
      }
      if (cmd === 'app_update_download') {
        if (attempt === 2) throw { code: 'network' }
        return null
      }
      throw new Error(`Unexpected command: ${cmd}`)
    })

    startAppUpdateChecks()
    await vi.advanceTimersByTimeAsync(APP_UPDATE_CHECK_DELAY_MS)
    expect(useAppUpdate.getState().phase).toBe('error')
    expect(useAppUpdate.getState().error).toBe('无法连接更新源')

    // Manual retry immediately checks again; when download fails, stays retryable in error phase
    await useAppUpdate.getState().check()
    expect(useAppUpdate.getState().phase).toBe('error')
    expect(useAppUpdate.getState().error).toBe('更新包下载超时或中断，请重试')

    // Next 1-minute poll automatically recovers, downloads v0.2.22, and caches it ready
    await vi.advanceTimersByTimeAsync(APP_UPDATE_POLL_INTERVAL_MS)
    expect(useAppUpdate.getState().phase).toBe('ready')
    expect(useAppUpdate.getState().version).toBe('0.2.22')
    expect(useAppUpdate.getState().cached).toBe(true)
    expect(useAppUpdate.getState().error).toBeNull()
  })

  it('discards candidate and transitions to error if signature verification fails during install', async () => {
    vi.stubEnv('PROD', true)
    vi.mocked(isTauri).mockReturnValue(true)

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'app_update_check') {
        return {
          rid: 55,
          currentVersion: '0.2.20',
          version: '0.2.21',
          rawJson: { version: '0.2.21' },
          cached: true,
          unchanged: false,
        }
      }
      if (cmd === 'app_update_install') {
        throw { code: 'signature' }
      }
      return null
    })

    await useAppUpdate.getState().check()
    expect(useAppUpdate.getState().phase).toBe('ready')

    await expect(useAppUpdate.getState().install()).rejects.toThrow('更新包签名校验失败')
    expect(useAppUpdate.getState().phase).toBe('error')
    expect(useAppUpdate.getState().version).toBeNull()
    expect(useAppUpdate.getState().cached).toBe(false)
  })
})
