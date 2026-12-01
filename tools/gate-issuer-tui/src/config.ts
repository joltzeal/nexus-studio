import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type GateKind = 'laboratory' | 'plugin'

export interface GateOperatorConfig {
  gate: GateKind
  title: string
  configDir: string
  origin: string
  adminToken: string
  proxy: string | null
  hasAdminToken: boolean
}

export const DEFAULT_ORIGINS: Record<GateKind, string> = {
  laboratory: 'https://raccoon-lab-license.maridar.workers.dev',
  plugin: 'https://raccoon-plugin-license.maridar.workers.dev',
}

const SUBDIRS: Record<GateKind, { dir: string; title: string }> = {
  laboratory: {
    dir: 'lab-license-worker',
    title: '实验室门禁 (raccoon-lab-license / RLAB-)',
  },
  plugin: {
    dir: 'license-worker',
    title: '插件门禁 (raccoon-plugin-license / RAC-)',
  },
}

async function readTrimmed(filePath: string): Promise<string | null> {
  try {
    const raw = (await readFile(filePath, 'utf8')).trim()
    return raw.length > 0 ? raw : null
  } catch {
    return null
  }
}

export function raccoonOperatorRoot(customHome?: string): string {
  return join(customHome ?? homedir(), '.config/raccoon')
}

export async function loadGateConfig(
  gate: GateKind,
  customHome?: string,
): Promise<GateOperatorConfig> {
  const meta = SUBDIRS[gate]
  const configDir = join(raccoonOperatorRoot(customHome), meta.dir)
  const origin = (await readTrimmed(join(configDir, 'ORIGIN'))) ?? DEFAULT_ORIGINS[gate]
  const adminToken = (await readTrimmed(join(configDir, 'ADMIN_TOKEN'))) ?? ''
  const proxy = await readTrimmed(join(configDir, 'PROXY'))

  const parsed = URL.parse(origin)
  if (!parsed || parsed.protocol !== 'https:') {
    throw new Error(`${meta.title} 的 ORIGIN 必须是有效的 https:// 地址`)
  }

  return {
    gate,
    title: meta.title,
    configDir,
    origin: parsed.origin,
    adminToken,
    proxy,
    hasAdminToken: adminToken.length > 0,
  }
}

export async function saveGateProxy(
  gate: GateKind,
  proxyUrl: string | null,
  customHome?: string,
): Promise<void> {
  const meta = SUBDIRS[gate]
  const configDir = join(raccoonOperatorRoot(customHome), meta.dir)
  await mkdir(configDir, { recursive: true, mode: 0o700 })
  await chmod(configDir, 0o700)
  const target = join(configDir, 'PROXY')
  const cleaned = proxyUrl?.trim() ?? ''
  if (!cleaned) {
    await rm(target, { force: true })
    return
  }
  const parsed = URL.parse(cleaned)
  if (!parsed || !['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
    throw new Error('代理地址需以 http://、https://、socks5:// 或 socks5h:// 开头')
  }
  await writeFile(target, `${cleaned}\n`, { mode: 0o600 })
}
