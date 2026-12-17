import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserConnection, BrowserProviderId } from '@nexus/contracts/browser'
import { command } from '../features/commands'
import { formTabs } from '../features/profile-form/model/useProfileForm'
import { nativeCommandReason, nativeCommandVisible } from './command-policy'
import { activateNativeRaccoon } from './runtime'
import {
  chromiumLibraryConnectionId,
  connectionSupportsChromiumBookmarks,
  connectionSupportsChromiumExtensions,
  profileSupportsChromiumExtensions,
} from './shardbrowser-library-api'
import { workspace } from './store'

activateNativeRaccoon()

vi.hoisted(() => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      location: { search: '' },
      __TAURI_INTERNALS__: {},
    }),
  )
})

const initialWorkspace = workspace.state

function makeConnection(providerId: BrowserProviderId): BrowserConnection {
  const chromiumLib =
    providerId === 'shardbrowser' ||
    providerId === 'cloakbrowser' ||
    providerId === 'aliasmode'
  return {
    id: `conn-${providerId}`,
    providerId,
    name: providerId,
    endpoint: '',
    apiKey: null,
    defaultGroupId: null,
    scopeLabel: '',
    scopeId: `conn-${providerId}`,
    scopeConfirmed: true,
    enabled: true,
    revision: 1,
    capabilities: {
      create: true,
      update: providerId !== 'adspower',
      deleteEnvironment: true,
      attach: providerId === 'bitbrowser' || providerId === 'adspower',
      manualProxy: true,
      proxyPlugin: providerId !== 'adspower',
      geoip: true,
      fingerprintSeed: chromiumLib || providerId === 'camoufox',
      kernelSelection: providerId !== 'adspower',
      transfer: providerId === 'cloakbrowser',
      bookmarks: chromiumLib,
      extensions: chromiumLib,
    },
  }
}

afterEach(() => {
  workspace.state = initialWorkspace
})

describe('Chromium bookmarks & global extensions workspace scope', () => {
  it('enables bookmarks and extensions for ShardBrowser, CloakBrowser, and AliasMode while excluding Camoufox, BitBrowser, and AdsPower', () => {
    for (const providerId of ['shardbrowser', 'cloakbrowser', 'aliasmode'] as const) {
      const conn = makeConnection(providerId)
      workspace.state = {
        ...initialWorkspace,
        connections: [conn],
        connectionId: conn.id,
        profiles: [],
      }
      expect(connectionSupportsChromiumBookmarks(conn)).toBe(true)
      expect(connectionSupportsChromiumExtensions(conn)).toBe(true)
      expect(chromiumLibraryConnectionId('bookmarks')).toBe(conn.id)
      expect(chromiumLibraryConnectionId('extensions')).toBe(conn.id)

      expect(nativeCommandVisible(command('nav.bookmarks'))).toBe(true)
      expect(nativeCommandVisible(command('nav.extensions'))).toBe(true)
      expect(nativeCommandVisible(command('bookmark.new'))).toBe(true)
      expect(nativeCommandReason(command('nav.bookmarks'), { ids: [] })).toBeNull()
      expect(nativeCommandReason(command('nav.extensions'), { ids: [] })).toBeNull()
      expect(nativeCommandReason(command('bookmark.new'), { ids: [] })).toBeNull()

      // Fingerprints remain ShardBrowser-only.
      expect(nativeCommandVisible(command('nav.fingerprints'))).toBe(
        providerId === 'shardbrowser',
      )
      expect(
        nativeCommandReason(command('nav.fingerprints'), { ids: [] }) === null,
      ).toBe(providerId === 'shardbrowser')
    }

    for (const providerId of ['camoufox', 'bitbrowser', 'adspower'] as const) {
      const conn = makeConnection(providerId)
      workspace.state = {
        ...initialWorkspace,
        connections: [conn],
        connectionId: conn.id,
        profiles: [],
      }
      expect(connectionSupportsChromiumBookmarks(conn)).toBe(false)
      expect(connectionSupportsChromiumExtensions(conn)).toBe(false)
      expect(() => chromiumLibraryConnectionId('bookmarks')).toThrow()
      expect(() => chromiumLibraryConnectionId('extensions')).toThrow()

      expect(nativeCommandVisible(command('nav.bookmarks'))).toBe(false)
      expect(nativeCommandVisible(command('nav.extensions'))).toBe(false)
      expect(nativeCommandVisible(command('bookmark.new'))).toBe(false)
      expect(nativeCommandReason(command('nav.bookmarks'), { ids: [] })).toBeTruthy()
      expect(nativeCommandReason(command('nav.extensions'), { ids: [] })).toBeTruthy()
      expect(nativeCommandReason(command('bookmark.new'), { ids: [] })).toBeTruthy()
    }
  })

  it('restricts profile-level extensions to Chromium engines (excluding AliasMode Firefox)', () => {
    expect(profileSupportsChromiumExtensions('shardbrowser')).toBe(true)
    expect(profileSupportsChromiumExtensions('cloakbrowser')).toBe(true)
    expect(profileSupportsChromiumExtensions('aliasmode', 'chromium')).toBe(true)
    expect(profileSupportsChromiumExtensions('aliasmode', 'firefox')).toBe(false)
    expect(profileSupportsChromiumExtensions('camoufox')).toBe(false)
    expect(profileSupportsChromiumExtensions('bitbrowser')).toBe(false)
    expect(profileSupportsChromiumExtensions('adspower')).toBe(false)

    expect(formTabs('cloakbrowser')).toContain('extensions')
    expect(formTabs('aliasmode', 'chromium')).toContain('extensions')
    expect(formTabs('aliasmode', 'firefox')).not.toContain('extensions')
    expect(formTabs('camoufox')).not.toContain('extensions')
    expect(formTabs('bitbrowser')).not.toContain('extensions')
    expect(formTabs('adspower')).not.toContain('extensions')
  })
})
