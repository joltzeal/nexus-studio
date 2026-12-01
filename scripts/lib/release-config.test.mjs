import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../..')

describe('desktop release configuration', () => {
  it('keeps the v2 app, Rust host, and updater channel on the same release version', () => {
    const appConfig = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.v2.conf.json'), 'utf8'),
    )
    const cargoManifest = readFileSync(
      resolve(root, 'apps/desktop/src-tauri/Cargo.toml'),
      'utf8',
    )
    const cargoVersion = cargoManifest.match(/^version = "([^"]+)"$/m)?.[1]

    expect(cargoVersion).toBe(appConfig.version)
  })

  it('keeps installed application and MSI upgrade identities isolated between 0.1 and 0.2', () => {
    const config = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    )
    const v2Config = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.v2.conf.json'), 'utf8'),
    )

    expect(config.productName).toBe('Raccoon')
    expect(config.identifier).toBe('com.nexusstudio.desktop')
    expect(config.bundle.windows.wix.upgradeCode).toBe(
      '2e3e2263-4519-5724-8aaa-441e824cdcc7',
    )
    expect(v2Config.identifier).toBe('com.raccoon.desktop')
    expect(v2Config.bundle.windows.wix.upgradeCode).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(v2Config.bundle.windows.wix.upgradeCode).not.toBe(
      config.bundle.windows.wix.upgradeCode,
    )
    expect(v2Config.bundle.windows.nsis.template).toBe('installers/windows.v2.nsi')
    const v2Nsis = readFileSync(
      resolve(root, 'apps/desktop/src-tauri/installers/windows.v2.nsi'),
      'utf8',
    )
    expect(v2Nsis).toContain(
      '!define UNINSTKEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${BUNDLEID}"',
    )
    expect(v2Nsis).toContain('!define MANUPRODUCTKEY "${MANUKEY}\\${BUNDLEID}"')
    expect(config.plugins['deep-link'].desktop.schemes).toEqual(['nexus'])
    expect(v2Config.plugins['deep-link'].desktop.schemes).toEqual(['raccoon'])
  })

  it('allows packaged OTP audio to be fetched from the application origin without unsafe-eval in production', () => {
    const config = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    )
    const v2Config = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.v2.conf.json'), 'utf8'),
    )
    for (const policy of [
      config.app.security.csp,
      config.app.security.devCsp,
      v2Config.app.security.csp,
      v2Config.app.security.devCsp,
    ]) {
      const connect = policy
        .split(';')
        .map((directive) => directive.trim())
        .find((directive) => directive.startsWith('connect-src '))
      expect(connect?.split(/\s+/)).toContain("'self'")
    }
    expect(v2Config.app.security.csp).not.toContain("'unsafe-eval'")
  })

  it('isolates 0.1 and 0.2 updater manifest endpoints on the public repository', () => {
    const legacyConfig = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    )
    const v2Config = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.v2.conf.json'), 'utf8'),
    )

    expect(legacyConfig.plugins.updater.endpoints).toEqual([
      'https://github.com/joltzeal/nexus-studio/releases/latest/download/latest.json',
    ])
    expect(v2Config.plugins.updater.endpoints).toEqual([
      'https://github.com/joltzeal/nexus-studio/releases/download/raccoon-v2/latest.json',
    ])
    expect(v2Config.plugins.updater.endpoints).not.toEqual(
      legacyConfig.plugins.updater.endpoints,
    )
  })

  it('does not grant Node JIT entitlements to the macOS application process', () => {
    const releaseConfig = JSON.parse(
      readFileSync(
        resolve(root, 'apps/desktop/src-tauri/tauri.release.conf.json'),
        'utf8',
      ),
    )

    expect(releaseConfig.bundle.macOS?.entitlements).toBeUndefined()
  })

  it('packages the separately signed Node binary as a macOS helper and grants media device entitlements to the app bundle', () => {
    const v2Config = JSON.parse(
      readFileSync(resolve(root, 'apps/desktop/src-tauri/tauri.v2.conf.json'), 'utf8'),
    )
    const macConfig = JSON.parse(
      readFileSync(
        resolve(root, 'apps/desktop/src-tauri/tauri.release.macos.conf.json'),
        'utf8',
      ),
    )
    const appEntitlements = readFileSync(
      resolve(root, 'apps/desktop/src-tauri/AppEntitlements.plist'),
      'utf8',
    )

    expect(v2Config.bundle.macOS.entitlements).toBe('AppEntitlements.plist')
    expect(macConfig.bundle.externalBin).toEqual([])
    expect(macConfig.bundle.macOS.entitlements).toBe('AppEntitlements.plist')
    expect(macConfig.bundle.macOS.files).toEqual({
      'Helpers/node': 'binaries/node-helper',
    })
    expect(macConfig.build.beforeBundleCommand).toBe(
      'node ../../scripts/prepare-macos-node.mjs',
    )
    expect(appEntitlements).toContain('<key>com.apple.security.device.camera</key>')
    expect(appEntitlements).toContain('<key>com.apple.security.device.audio-input</key>')
    expect(appEntitlements).not.toContain('com.apple.security.cs.allow-jit')
    expect(appEntitlements).not.toContain(
      'com.apple.security.cs.allow-unsigned-executable-memory',
    )
  })

  it('passes the bundle path to pnpm without forwarding a separator as data and scopes macOS config to macOS runners', () => {
    const workflow = readFileSync(resolve(root, '.github/workflows/release.yml'), 'utf8')

    expect(workflow).toContain(
      'pnpm run runtime:verify-packaged apps/desktop/src-tauri/target/release/bundle/macos/Raccoon.app',
    )
    expect(workflow).not.toContain('pnpm run runtime:verify-packaged -- ')
    expect(workflow).toContain(
      "${{ runner.os == 'macOS' && '--config src-tauri/tauri.release.macos.conf.json' || '' }}",
    )
    expect(workflow).toContain('target: aarch64-apple-darwin')
    expect(workflow).toContain('target: x86_64-apple-darwin')
    expect(workflow).toContain('target: x86_64-pc-windows-msvc')
  })
})
