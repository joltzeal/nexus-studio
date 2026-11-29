import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC_ROOT = fileURLToPath(new URL('.', import.meta.url))
const UI_KIT_ROOT = resolve(SRC_ROOT, '../ui-kit/src')
const MAIN_TS = resolve(SRC_ROOT, 'main.ts')
const RACCOON_ENTRY = resolve(SRC_ROOT, 'raccoon/main.tsx')

const FORBIDDEN_MARKERS = [
  'raccoon-preview/workspaces',
  '__shardxMock',
  'shardx-mock-state',
  '__shardxToast',
  'launcher_update_check',
]

const FORBIDDEN_PATH_PREFIXES = [
  'dev/',
  'raccoon-preview/main.tsx',
  'widgets/Sidebar/Sidebar.tsx',
  'features/join-team/ui/',
  'features/create-team/ui/',
]

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

const SPECIFIER_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g

const CANDIDATE_SUFFIXES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let rawBase: string | null = null
  if (specifier.startsWith('.')) {
    rawBase = resolve(dirname(fromFile), specifier)
  } else if (specifier.startsWith('@/')) {
    const baseRoot = fromFile.startsWith(UI_KIT_ROOT) ? UI_KIT_ROOT : SRC_ROOT
    rawBase = resolve(baseRoot, specifier.slice(2))
  } else if (specifier === '@proxyshard/shardx-ui-kit') {
    rawBase = resolve(UI_KIT_ROOT, 'index')
  } else if (specifier === '@proxyshard/shardx-ui-kit/icons') {
    rawBase = resolve(UI_KIT_ROOT, 'icons/index')
  }
  if (!rawBase) return null

  const strippedBase = rawBase.replace(/\.(?:ts|tsx)$/, '')
  for (const base of [rawBase, strippedBase]) {
    for (const suffix of CANDIDATE_SUFFIXES) {
      const candidate = base + suffix
      if (
        /\.(?:ts|tsx)$/.test(candidate) &&
        existsSync(candidate) &&
        statSync(candidate).isFile()
      ) {
        return candidate
      }
    }
  }
  return null
}

test('src/main.ts gates raccoon-preview behind DEV or VITE_MOCK', () => {
  const code = stripComments(readFileSync(MAIN_TS, 'utf8'))
  const previewImports = [
    ...code.matchAll(/import\s*\(\s*['"]\.\/raccoon-preview\/main['"]\s*\)/g),
  ]
  assert.equal(
    previewImports.length,
    1,
    'expected exactly one ./raccoon-preview/main dynamic import',
  )

  assert.match(
    code,
    /else\s+if\s*\(\s*import\.meta\.env\.DEV\s*\|\|\s*import\.meta\.env\.VITE_MOCK\s*===\s*['"]1['"]\s*\)\s*\{\s*await\s+import\s*\(\s*['"]\.\/raccoon-preview\/main['"]\s*\)\s*\}/,
  )
  assert.doesNotMatch(
    code,
    /\belse\s*\{\s*await\s+import\s*\(\s*['"]\.\/raccoon-preview\/main['"]\s*\)/,
  )
})

test('production raccoon/main.tsx graph reaches zero dev/mock or dead upstream shell modules', () => {
  const visited = new Set<string>()
  const queue: string[] = [RACCOON_ENTRY]
  const violations: string[] = []

  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)

    const relPath = relative(SRC_ROOT, current).replaceAll('\\', '/')
    for (const forbidden of FORBIDDEN_PATH_PREFIXES) {
      if (relPath === forbidden || relPath.startsWith(forbidden)) {
        violations.push(
          `${relPath}: forbidden module reachable from production entry (${forbidden})`,
        )
      }
    }

    const raw = readFileSync(current, 'utf8')
    for (const marker of FORBIDDEN_MARKERS) {
      if (raw.includes(marker)) {
        violations.push(`${relPath}: contains forbidden marker "${marker}"`)
      }
    }

    const code = stripComments(raw)
    for (const match of code.matchAll(SPECIFIER_RE)) {
      if (/^\s*(?:import|export)\s+type\b/.test(match[0])) continue
      const specifier = match[1] ?? match[2]
      if (!specifier) continue
      if (specifier.includes('raccoon-preview/workspaces')) {
        violations.push(`${relPath}: imports "${specifier}"`)
      }
      const resolved = resolveLocalModule(current, specifier)
      if (resolved && !visited.has(resolved)) {
        queue.push(resolved)
      }
    }
  }

  assert.ok(
    visited.size > 400,
    `expected full production module graph, visited ${visited.size}`,
  )
  assert.deepEqual(violations, [])
})
