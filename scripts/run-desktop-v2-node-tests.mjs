import { spawnSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const appRoot = resolve(import.meta.dirname, '../apps/desktop-v2')
const hasUpstreamRustTree = existsSync(resolve(appRoot, 'src-tauri/src/space'))
const UPSTREAM_SPACE_RUST_TESTS = new Set([
  'src/entities/extension/model/updates.test.ts',
  'src/entities/profile/lib/lock.test.ts',
  'src/shared/api/automationRefusals.test.ts',
  'src/shared/api/backendWarnings.test.ts',
  'src/shared/api/epochWrites.test.ts',
  'src/shared/api/teamRefusals.test.ts',
])

const candidates = globSync('src/**/*.test.ts', { cwd: appRoot })
  .map((relativePath) => relativePath.replaceAll('\\', '/'))
  .filter((relativePath) => {
    if (!hasUpstreamRustTree && UPSTREAM_SPACE_RUST_TESTS.has(relativePath)) {
      return false
    }
    const source = readFileSync(resolve(appRoot, relativePath), 'utf8')
    return /from\s+['"]node:test['"]/.test(source)
  })
  .map((relativePath) => resolve(appRoot, relativePath))
  .sort()

if (candidates.length === 0) {
  console.error('No node:test unit test files found in apps/desktop-v2/src.')
  process.exit(1)
}

const concurrency = process.env.NODE_TEST_CONCURRENCY || '2'
const result = spawnSync(
  process.execPath,
  [
    '--conditions=development',
    `--test-concurrency=${concurrency}`,
    '--test',
    ...candidates,
  ],
  {
    cwd: appRoot,
    stdio: 'inherit',
  },
)
process.exit(result.status ?? 1)
