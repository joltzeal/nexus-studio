import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolvePackagedRuntime, verifyPackagedRuntime } from './packaged-runtime.mjs'

describe('packaged runtime paths', () => {
  it('resolves the separately signed Node helper and runtime resources inside a macOS app bundle', () => {
    expect(
      resolvePackagedRuntime({
        platform: 'darwin',
        bundlePath: '/Applications/Raccoon.app',
      }),
    ).toEqual({
      appBundle: '/Applications/Raccoon.app',
      appExecutable: '/Applications/Raccoon.app/Contents/MacOS/nexus-desktop',
      node: '/Applications/Raccoon.app/Contents/Helpers/node',
      networkPreload:
        '/Applications/Raccoon.app/Contents/Resources/runtime/browser-runtime/dist/network-preload.js',
      browserModule:
        '/Applications/Raccoon.app/Contents/Resources/runtime/browser-runtime/dist/profile-runtime.js',
      assistantModule:
        '/Applications/Raccoon.app/Contents/Resources/runtime/assistant-runtime/dist/worker.js',
    })
  })

  it('resolves the sidecar and runtime resources from a Windows install directory', () => {
    expect(
      resolvePackagedRuntime({
        platform: 'win32',
        bundlePath: String.raw`C:\Program Files\Raccoon`,
      }),
    ).toEqual({
      node: String.raw`C:\Program Files\Raccoon\node.exe`,
      networkPreload: String.raw`C:\Program Files\Raccoon\runtime\browser-runtime\dist\network-preload.js`,
      browserModule: String.raw`C:\Program Files\Raccoon\runtime\browser-runtime\dist\profile-runtime.js`,
      assistantModule: String.raw`C:\Program Files\Raccoon\runtime\assistant-runtime\dist\worker.js`,
    })
  })
})

describe('packaged runtime dependencies', () => {
  it.each([true, false])(
    'executes the dependency guard before accepting the packaged runtime (peers present=%s)',
    (available) => {
      const temporary = mkdtempSync(join(tmpdir(), 'nexus-runtime-dependencies-'))
      const paths = {
        node: process.execPath,
        networkPreload: join(temporary, 'network-preload.mjs'),
        browserModule: join(temporary, 'profile-runtime.mjs'),
        assistantModule: join(temporary, 'worker.mjs'),
      }
      writeFileSync(paths.networkPreload, '')
      writeFileSync(
        paths.browserModule,
        `export async function verifySdkDependencies() {
          ${available ? '' : 'throw new Error("BROWSER_RUNTIME_DEPENDENCY_MISSING")'}
        }`,
      )
      writeFileSync(paths.assistantModule, 'export class AssistantWorkerHost {}')
      try {
        const verify = () => verifyPackagedRuntime(paths, { platform: 'win32' })
        if (available) expect(verify).not.toThrow()
        else expect(verify).toThrow('BROWSER_RUNTIME_DEPENDENCY_MISSING')
      } finally {
        rmSync(temporary, { recursive: true, force: true })
      }
    },
  )
})

describe('packaged macOS signatures', () => {
  it('rejects a bundle when the application process receives Node JIT entitlements', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'nexus-runtime-test-'))
    const paths = {
      appBundle: temporary,
      appExecutable: join(temporary, 'nexus-desktop'),
      node: process.execPath,
      networkPreload: join(temporary, 'network-preload.js'),
      browserModule: join(temporary, 'profile-runtime.js'),
      assistantModule: join(temporary, 'worker.js'),
    }
    for (const path of [
      paths.appExecutable,
      paths.networkPreload,
      paths.browserModule,
      paths.assistantModule,
    ]) {
      writeFileSync(path, '')
    }
    const spawn = (command, args) => {
      if (command === paths.node) {
        return {
          status: 0,
          stdout: 'NEXUS_PACKAGED_RUNTIME_OK\n',
          stderr: '',
        }
      }
      if (args.includes('--entitlements')) {
        return {
          status: 0,
          stdout: '',
          stderr:
            args.at(-1) === paths.node
              ? '[Key] com.apple.security.cs.allow-jit\n[Value]\n[Bool] true\n[Key] com.apple.security.cs.allow-unsigned-executable-memory\n[Value]\n[Bool] true'
              : '[Key] com.apple.security.cs.allow-jit\n[Value]\n[Bool] true',
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    try {
      expect(() =>
        verifyPackagedRuntime(paths, {
          platform: 'darwin',
          spawn,
        }),
      ).toThrow('application must not receive Node JIT entitlements')
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it('rejects a Node JIT entitlement whose value is false', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'nexus-runtime-test-'))
    const paths = {
      appBundle: temporary,
      appExecutable: join(temporary, 'nexus-desktop'),
      node: process.execPath,
      networkPreload: join(temporary, 'network-preload.js'),
      browserModule: join(temporary, 'profile-runtime.js'),
      assistantModule: join(temporary, 'worker.js'),
    }
    for (const path of [
      paths.appExecutable,
      paths.networkPreload,
      paths.browserModule,
      paths.assistantModule,
    ]) {
      writeFileSync(path, '')
    }
    const spawn = (command, args) => {
      if (command === paths.node) {
        return {
          status: 0,
          stdout: 'NEXUS_PACKAGED_RUNTIME_OK\n',
          stderr: '',
        }
      }
      if (args.includes('--entitlements')) {
        return {
          status: 0,
          stdout: '',
          stderr:
            args.at(-1) === paths.node
              ? '[Key] com.apple.security.cs.allow-jit\n[Value]\n[Bool] false\n[Key] com.apple.security.cs.allow-unsigned-executable-memory\n[Value]\n[Bool] true'
              : '',
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    try {
      expect(() =>
        verifyPackagedRuntime(paths, {
          platform: 'darwin',
          spawn,
        }),
      ).toThrow('Packaged Node entitlement must be true: com.apple.security.cs.allow-jit')
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it('requires camera and microphone Hardened Runtime entitlements on the macOS application process', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'nexus-runtime-test-'))
    const paths = {
      appBundle: temporary,
      appExecutable: join(temporary, 'nexus-desktop'),
      node: process.execPath,
      networkPreload: join(temporary, 'network-preload.js'),
      browserModule: join(temporary, 'profile-runtime.js'),
      assistantModule: join(temporary, 'worker.js'),
    }
    for (const path of [
      paths.appExecutable,
      paths.networkPreload,
      paths.browserModule,
      paths.assistantModule,
    ]) {
      writeFileSync(path, '')
    }
    const makeSpawn = (appEntitlementsOutput) => (command, args) => {
      if (command === paths.node) {
        return {
          status: 0,
          stdout: 'NEXUS_PACKAGED_RUNTIME_OK\n',
          stderr: '',
        }
      }
      if (args.includes('--entitlements')) {
        return {
          status: 0,
          stdout: '',
          stderr:
            args.at(-1) === paths.node
              ? '[Key] com.apple.security.cs.allow-jit\n[Value]\n[Bool] true\n[Key] com.apple.security.cs.allow-unsigned-executable-memory\n[Value]\n[Bool] true'
              : appEntitlementsOutput,
        }
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    try {
      expect(() =>
        verifyPackagedRuntime(paths, {
          platform: 'darwin',
          spawn: makeSpawn(''),
        }),
      ).toThrow(
        'Packaged application entitlement must be true: com.apple.security.device.camera',
      )

      expect(() =>
        verifyPackagedRuntime(paths, {
          platform: 'darwin',
          spawn: makeSpawn(
            '[Key] com.apple.security.device.camera\n[Value]\n[Bool] true',
          ),
        }),
      ).toThrow(
        'Packaged application entitlement must be true: com.apple.security.device.audio-input',
      )

      expect(() =>
        verifyPackagedRuntime(paths, {
          platform: 'darwin',
          spawn: makeSpawn(
            '[Key] com.apple.security.device.camera\n[Value]\n[Bool] true\n[Key] com.apple.security.device.audio-input\n[Value]\n[Bool] true',
          ),
        }),
      ).not.toThrow()
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  })
})
