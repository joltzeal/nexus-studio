import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const tauri = join(root, 'apps/desktop/src-tauri')
const marker = join(tauri, '.staged-runtime')
const runtime = join(tauri, 'runtime')
const binaries = join(tauri, 'binaries')
const target =
  process.env.NEXUS_TARGET_TRIPLE ??
  execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)?.[1]
const platforms = {
  'aarch64-apple-darwin': ['darwin-arm64', 'tar.xz'],
  'x86_64-apple-darwin': ['darwin-x64', 'tar.xz'],
  'x86_64-pc-windows-msvc': ['win-x64', 'zip'],
}
const platform = platforms[target]
if (!platform) throw new Error(`Unsupported desktop target: ${target}`)
const executable = join(
  binaries,
  `node-${target}${platform[0].startsWith('win-') ? '.exe' : ''}`,
)
const runtimePackage = join(runtime, 'browser-runtime/package.json')

async function hasInterruptedStage() {
  if (!existsSync(executable) || !existsSync(runtimePackage)) return false
  try {
    const [runtimeEntries, binaryEntries, packageJson] = await Promise.all([
      readdir(runtime),
      readdir(binaries),
      readFile(runtimePackage, 'utf8'),
    ])
    const expectedRuntimeDirs = new Set(['browser-runtime', 'assistant-runtime'])
    return (
      runtimeEntries.length >= 1 &&
      runtimeEntries.every((entry) => expectedRuntimeDirs.has(entry)) &&
      binaryEntries.length === 1 &&
      binaryEntries[0] === basename(executable) &&
      JSON.parse(packageJson).name === '@nexus/browser-runtime'
    )
  } catch {
    return false
  }
}

if (
  (await readFile(new URL('../.node-version', import.meta.url), 'utf8')).trim() !==
  '24.18.0'
) {
  throw new Error('Review the bundled Node version before changing .node-version')
}
const interruptedStage = await hasInterruptedStage()
if (
  (existsSync(runtime) || existsSync(binaries)) &&
  !existsSync(marker) &&
  !interruptedStage
) {
  throw new Error('Refusing to replace runtime files not created by this script')
}
if (interruptedStage) {
  await rm(runtime, { recursive: true, force: true })
  await rm(binaries, { recursive: true, force: true })
}

const version = '24.18.0'
const archiveName = `node-v${version}-${platform[0]}.${platform[1]}`
const base = `https://nodejs.org/dist/v${version}`

async function fetchBytesWithRetry(url, attempts = 4) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!res.ok) {
        if (res.status >= 500 && attempt + 1 < attempts) {
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
          continue
        }
        throw new Error(`HTTP ${res.status} fetching ${url}`)
      }
      return Buffer.from(await res.arrayBuffer())
    } catch (error) {
      lastError = error
      if (attempt + 1 < attempts) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
      }
    }
  }
  throw new Error(
    `Could not download the official Node runtime from ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  )
}

const [checksumBytes, bytes] = await Promise.all([
  fetchBytesWithRetry(`${base}/SHASUMS256.txt`),
  fetchBytesWithRetry(`${base}/${archiveName}`),
])
const expected = checksumBytes
  .toString('utf8')
  .split('\n')
  .find((line) => line.endsWith(`  ${archiveName}`))
  ?.split(/\s+/)[0]
if (!expected) throw new Error(`No official SHA256 checksum for ${archiveName}`)
if (createHash('sha256').update(bytes).digest('hex') !== expected) {
  throw new Error('Node runtime checksum mismatch')
}

const staging = join(tmpdir(), `nexus-stage-${process.pid}`)
await mkdir(staging, { recursive: true })
try {
  const archive = join(staging, archiveName)
  await writeFile(archive, bytes)
  const extraction = spawnSync('tar', ['-xf', archive, '-C', staging], {
    stdio: 'inherit',
  })
  if (extraction.status !== 0) throw new Error('Could not extract the Node runtime')
  const source = join(
    staging,
    `node-v${version}-${platform[0]}`,
    platform[0].startsWith('win-') ? 'node.exe' : 'bin/node',
  )
  if (existsSync(marker)) {
    await rm(runtime, { recursive: true, force: true })
    await rm(binaries, { recursive: true, force: true })
  }
  await mkdir(binaries, { recursive: true })
  await copyFile(source, executable)
  if (!platform[0].startsWith('win-')) await chmod(executable, 0o755)
  await mkdir(runtime, { recursive: true })
  const deployEnv = { ...process.env }
  for (const key of Object.keys(deployEnv)) {
    if (key.toLowerCase().startsWith('npm_')) delete deployEnv[key]
  }
  // Plugins are not staged into the app any more: they are published to the
  // plugin store as encrypted packages and installed on demand, so the shipped
  // bundle carries the browser runtime and assistant runtime only.
  for (const [name, destination] of [
    ['@nexus/browser-runtime', join(runtime, 'browser-runtime')],
    ['@nexus/assistant-runtime', join(runtime, 'assistant-runtime')],
  ]) {
    await mkdir(resolve(destination, '..'), { recursive: true })
    const args = [
      '--filter',
      name,
      'deploy',
      '--legacy',
      '--prod',
      '--config.node-linker=hoisted',
      destination,
    ]
    // On Windows a .cmd shim cannot be spawned directly without a shell.
    // A pnpm script provides its JS CLI, which Node can spawn on every platform.
    const pnpmCli = process.env.npm_execpath
    const result = pnpmCli
      ? spawnSync(process.execPath, [pnpmCli, ...args], {
          cwd: root,
          env: deployEnv,
          stdio: 'inherit',
        })
      : spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args, {
          cwd: root,
          env: deployEnv,
          stdio: 'inherit',
          shell: process.platform === 'win32',
        })
    if (result.error)
      throw new Error(`Failed to start pnpm deploy: ${result.error.message}`)
    if (result.status !== 0) throw new Error(`Failed to stage ${name}`)
  }
  const browserModule = pathToFileURL(
    join(runtime, 'browser-runtime/dist/profile-runtime.js'),
  ).href
  const networkModule = pathToFileURL(
    join(runtime, 'browser-runtime/dist/network-preload.js'),
  ).href
  const assistantModule = pathToFileURL(
    join(runtime, 'assistant-runtime/dist/worker.js'),
  ).href
  const smoke = spawnSync(
    executable,
    [
      '--import',
      networkModule,
      '--input-type=module',
      '-e',
      `const runtime = await import(${JSON.stringify(browserModule)}); await runtime.verifySdkDependencies(); const assistant = await import(${JSON.stringify(assistantModule)}); if (typeof assistant.AssistantWorkerHost !== 'function') throw new Error('Missing AssistantWorkerHost')`,
    ],
    { cwd: root, stdio: 'inherit' },
  )
  if (smoke.status !== 0) {
    throw new Error('Bundled Node cannot load the browser adapter')
  }
  await writeFile(marker, `${target}\n`)
  console.log(`Staged desktop runtime for ${target}`)
} finally {
  await rm(staging, { recursive: true, force: true })
}
