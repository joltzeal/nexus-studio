import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Strips accidental `KEY=` prefixes and matching surrounding quotes that often
 * sneak into CI secrets or local operator secret files.
 */
export function normalizeEnvSecret(raw, envNames = []) {
  if (typeof raw !== 'string') return ''
  let value = raw.trim()
  if (!value) return ''

  for (const name of envNames) {
    if (name && value.startsWith(`${name}=`)) {
      value = value.slice(name.length + 1).trim()
      break
    }
  }
  if (/^(?:export\s+)?[A-Z][A-Z0-9_]*=/.test(value)) {
    value = value.replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*=/, '').trim()
  }

  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim()
  }

  return value
}

export function readDotEnvSecret(root, envNames = []) {
  if (!root || envNames.length === 0) return ''
  const targetNames = new Set(envNames)
  for (const fileName of ['.env.local', '.env']) {
    const filePath = join(root, fileName)
    if (!existsSync(filePath)) continue
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/)
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
      if (!match) continue
      const [, key, rawValue] = match
      if (!targetNames.has(key)) continue
      const cleaned = normalizeEnvSecret(rawValue, envNames)
      if (cleaned) return cleaned
    }
  }
  return ''
}

export function resolveBuildSecret({
  root = null,
  envNames = [],
  operatorSlot = null,
  env = process.env,
  homeDir = homedir(),
} = {}) {
  for (const name of envNames) {
    const cleaned = normalizeEnvSecret(env[name], envNames)
    if (cleaned) return cleaned
  }
  const fromDotEnv = readDotEnvSecret(root, envNames)
  if (fromDotEnv) return fromDotEnv
  if (operatorSlot && homeDir) {
    const slotPath = join(homeDir, '.config/raccoon', operatorSlot)
    if (existsSync(slotPath)) {
      const cleaned = normalizeEnvSecret(readFileSync(slotPath, 'utf8'), envNames)
      if (cleaned) return cleaned
    }
  }
  return ''
}
