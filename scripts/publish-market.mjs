import { spawnSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveBuildSecret } from './lib/build-secrets.mjs'

/**
 * Uploads `market/` to an R2 bucket through the official Cloudflare CLI (`cf`).
 *
 * Packages go first and the selected catalog last: an interrupted run leaves the
 * published catalog pointing only at files that already exist.
 *
 * `cf` targets remote Cloudflare R2 by default (`--local` defaults to `false`).
 */
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const CF_BIN = process.env.CF_CLI_BIN || 'cf'
const CATALOG = 'catalog-v2.json'

function parseArgs(argv) {
  const options = {
    bucket: 'nexus-studio-market',
    market: join(root, 'market'),
    catalog: CATALOG,
    profile: null,
    dryRun: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--bucket') options.bucket = argv[++index]
    else if (argument === '--market') options.market = resolve(argv[++index])
    else if (argument === '--catalog') options.catalog = argv[++index]
    else if (argument === '--profile') options.profile = argv[++index] ?? null
    else if (argument === '--dry-run') options.dryRun = true
    else if (argument !== '--') throw new Error(`未知参数：${argument}`)
  }
  if (!/^[\w-]+(?:\.[\w-]+)*\.json$/.test(options.catalog ?? '')) {
    throw new Error('--catalog 需要市场目录下的 JSON 文件名')
  }
  return options
}

function catalogEntries(outer, filename) {
  const { publicKey, payload, signature } = outer.signed ?? {}
  if (
    outer.schemaVersion !== 2 ||
    typeof publicKey !== 'string' ||
    typeof payload !== 'string' ||
    typeof signature !== 'string'
  ) {
    throw new Error('无效的市场目录版本或签名结构')
  }
  const bytes = Buffer.from(payload, 'base64')
  const verifier = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(publicKey, 'base64').toString('base64url'),
    },
  })
  if (!verify(null, bytes, verifier, Buffer.from(signature, 'base64'))) {
    throw new Error('市场目录签名无效')
  }
  const signed = JSON.parse(bytes)
  const url = new URL(signed.market?.catalogUrl)
  if (
    signed.schemaVersion !== 2 ||
    url.protocol !== 'https:' ||
    url.pathname !== `/${filename}` ||
    !Array.isArray(signed.plugins)
  ) {
    throw new Error('签名目录声明与发布文件名不一致')
  }
  return signed.plugins
}

async function packageFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await packageFiles(path)))
    else if (entry.name.endsWith('.nexuspkg')) files.push(path)
  }
  return files
}

function keyFor(market, file) {
  return relative(market, file).split(sep).join('/')
}

function detectMacSystemHttpProxy() {
  if (process.platform !== 'darwin') return ''
  const out = spawnSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  if (out.status !== 0 || !out.stdout) return ''
  const httpsEnabled = /\bHTTPSEnable\s*:\s*1\b/.test(out.stdout)
  const httpsHost = /\bHTTPSProxy\s*:\s*(\S+)/.exec(out.stdout)?.[1]
  const httpsPort = /\bHTTPSPort\s*:\s*(\d+)/.exec(out.stdout)?.[1]
  if (httpsEnabled && httpsHost && httpsPort) {
    return `http://${httpsHost}:${httpsPort}`
  }
  const httpEnabled = /\bHTTPEnable\s*:\s*1\b/.test(out.stdout)
  const httpHost = /\bHTTPProxy\s*:\s*(\S+)/.exec(out.stdout)?.[1]
  const httpPort = /\bHTTPPort\s*:\s*(\d+)/.exec(out.stdout)?.[1]
  if (httpEnabled && httpHost && httpPort) {
    return `http://${httpHost}:${httpPort}`
  }
  return ''
}

function buildCfChildEnv() {
  const apiToken = resolveBuildSecret({
    root,
    envNames: ['CLOUDFLARE_API_TOKEN'],
    operatorSlot: 'market/CLOUDFLARE_API_TOKEN',
  })
  const accountId = resolveBuildSecret({
    root,
    envNames: ['CLOUDFLARE_ACCOUNT_ID'],
    operatorSlot: 'market/CLOUDFLARE_ACCOUNT_ID',
  })
  const explicitHttpProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ''
  const allProxy = process.env.ALL_PROXY || process.env.all_proxy || ''
  const bridgedProxy =
    explicitHttpProxy ||
    (/^https?:\/\//i.test(allProxy) ? allProxy : '') ||
    detectMacSystemHttpProxy()

  return {
    ...process.env,
    ...(apiToken ? { CLOUDFLARE_API_TOKEN: apiToken } : {}),
    ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}),
    ...(bridgedProxy
      ? {
          NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY || '1',
          HTTPS_PROXY: process.env.HTTPS_PROXY || bridgedProxy,
          HTTP_PROXY: process.env.HTTP_PROXY || bridgedProxy,
        }
      : {}),
  }
}

const cfEnv = buildCfChildEnv()

function put({ bucket, market, file, contentType, profile, dryRun }) {
  const objectKey = keyFor(market, file)
  const args = [
    ...(profile ? ['--profile', profile] : []),
    '-q',
    'r2',
    'buckets',
    'objects',
    'upload',
    objectKey,
    '--bucket-name',
    bucket,
    '--content-type',
    contentType,
    '--file',
    file,
  ]
  if (dryRun) {
    const quoted = args.map((argument) =>
      argument.includes(' ') ? JSON.stringify(argument) : argument,
    )
    console.log(`${CF_BIN} ${quoted.join(' ')}`)
    return 0
  }
  const result = spawnSync(CF_BIN, args, {
    cwd: root,
    stdio: 'inherit',
    env: cfEnv,
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

const options = parseArgs(process.argv.slice(2))
const catalogPath = join(options.market, options.catalog)
if (!existsSync(catalogPath)) {
  console.error(`没有找到 ${catalogPath}，先使用 scripts/sign-market.mjs 生成签名目录`)
  process.exit(1)
}
const catalog = JSON.parse(await readFile(catalogPath, 'utf8'))
const published = new Map(
  catalogEntries(catalog, options.catalog).map((entry) => [
    entry.package.url,
    entry.package,
  ]),
)
const packages = await packageFiles(options.market)

// Only upload what the catalog still points at; old versions can stay in the
// bucket, but packing a directory should not silently re-publish them either.
const wanted = packages.filter((file) => published.has(keyFor(options.market, file)))
const sizes = new Map()
for (const [path, reference] of published) {
  const file = wanted.find((file) => keyFor(options.market, file) === path)
  if (!file) {
    console.error(`catalog 引用了不存在的包：${path}`)
    process.exit(1)
  }
  const bytes = await readFile(file)
  if (
    createHash('sha256').update(bytes).digest('hex') !== reference.sha256 ||
    (reference.size != null && bytes.length !== reference.size)
  ) {
    console.error(`包大小或 SHA-256 与目录不一致：${path}`)
    process.exit(1)
  }
  sizes.set(file, bytes.length)
}

console.log(`桶 ${options.bucket}，${wanted.length} 个包 + ${options.catalog}`)
for (const file of wanted.sort()) {
  const size = sizes.get(file)
  console.log(`↑ ${keyFor(options.market, file)} (${Math.round(size / 1024)} KB)`)
  const status = put({
    ...options,
    file,
    contentType: 'application/octet-stream',
  })
  if (status !== 0) {
    console.error('上传失败。先确认已登录：cf auth login（并可通过 cf auth whoami 核对）')
    process.exit(status)
  }
}

console.log(`↑ ${options.catalog}`)
const status = put({
  ...options,
  file: catalogPath,
  contentType: 'application/json',
})
if (status !== 0) process.exit(status)
console.log(`完成。商店中填写 ${options.catalog} 的完整公开 HTTPS 地址`)
