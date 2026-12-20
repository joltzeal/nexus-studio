import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(
  resolve(import.meta.dirname, '../../.github/workflows/release.yml'),
  'utf8',
)
const ciWorkflow = readFileSync(
  resolve(import.meta.dirname, '../../.github/workflows/ci.yml'),
  'utf8',
)

describe('desktop release workflow', () => {
  it('builds the v2 macOS and Windows targets with their runtime', () => {
    expect(workflow).toContain('target: aarch64-apple-darwin')
    expect(workflow).toContain('target: x86_64-apple-darwin')
    expect(workflow).toContain('os: windows-latest')
    expect(workflow).toContain('target: x86_64-pc-windows-msvc')
    expect(workflow).toContain('pnpm build:v2')
    expect(workflow).toContain('--config src-tauri/tauri.v2.conf.json')
    expect(workflow).toContain('--config src-tauri/tauri.release.v2.conf.json')
    expect(workflow).toContain(
      "${{ runner.os == 'macOS' && '--config src-tauri/tauri.release.macos.conf.json' || '' }}",
    )
    expect(workflow).toContain(
      'test -f "apps/desktop/src-tauri/binaries/node-${{ matrix.target }}.exe"',
    )
    expect(workflow).toContain('pnpm install --frozen-lockfile')
    expect(workflow).toContain('pnpm runtime:stage')
    expect(workflow).toContain('pnpm rust:test')
    expect(workflow).toContain('pnpm rust:lint')
    expect(workflow).toContain('Verify staged runtime')
    expect(workflow).toContain('Swatinem/rust-cache@v2')
    expect(ciWorkflow).toContain('Swatinem/rust-cache@v2')
    expect(workflow).toContain('Verify signed macOS runtime')
  })

  it('restores source loader dependencies before native tests after production deploy', () => {
    for (const source of [workflow, ciWorkflow]) {
      const stage = source.indexOf('pnpm runtime:stage')
      const restore = source.indexOf('pnpm install --frozen-lockfile --prod=false')
      const tests = source.indexOf('pnpm rust:test')
      expect(stage).toBeGreaterThan(-1)
      expect(restore).toBeGreaterThan(stage)
      expect(tests).toBeGreaterThan(restore)
    }
  })

  it('publishes only after all desktop artifacts are packaged', () => {
    const publish = workflow.split('  publish:\n')[1]
    expect(publish).toContain('needs: [package, verify]')
    expect(publish).toMatch(
      /gh release edit "\$RELEASE_TAG" --draft=false --latest(?:\s|$)/,
    )
    expect(publish).toContain(
      'has("darwin-aarch64") and has("darwin-x86_64") and has("windows-x86_64")',
    )
    expect(workflow).toContain('includeUpdaterJson: true')
    expect(workflow).toContain('TAURI_SIGNING_PRIVATE_KEY')
  })

  it('prepares a draft for the verified remote tag before starting the build matrix', () => {
    const [prepare, packageJob] = workflow.split('  package:\n')
    expect(prepare).toContain('test "$GITHUB_REF_NAME" = "v$version"')
    expect(prepare).toContain('gh release create "$RELEASE_TAG" --verify-tag --draft')
    expect(prepare).not.toContain('--target')
    expect(packageJob).toContain('needs: [prepare]')
    expect(packageJob).toContain('releaseId: ${{ needs.prepare.outputs.release-id }}')
    expect(packageJob).toContain('tagName: ${{ github.ref_name }}')
    expect(packageJob).not.toContain('releaseName:')
  })

  it('also serves the new manifest to previously installed 0.2 versions', () => {
    const publish = workflow.split('  publish:\n')[1]
    expect(publish).toContain('gh release download "$RELEASE_TAG" --pattern latest.json')
    expect(publish).toContain(
      'gh release upload raccoon-v2 "$RUNNER_TEMP/v2-update-channel/latest.json" --clobber',
    )
  })

  it('keeps private plugin builds and packages out of GitHub Actions', () => {
    expect(workflow).not.toContain('@nexus/plugin-ai-image')
    expect(workflow).not.toContain('scripts/pack-plugin.mjs')
    expect(workflow).not.toMatch(/^\s+plugins:/m)
    expect(workflow).toContain('插件包独立发布至 R2')
  })

  it('keeps release tags out of the legacy desktop CI build', () => {
    expect(ciWorkflow).toContain("branches: ['**']")
  })
})
