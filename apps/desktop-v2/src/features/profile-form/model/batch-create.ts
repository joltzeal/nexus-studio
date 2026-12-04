import { matchesOs } from '../../../shared/constants/index.ts'
import type {
  AliasProfileFields,
  BitProfileFields,
  CamoufoxProfileFields,
  CloakProfileFields,
} from './profile-form-rules.ts'

export const MIN_BATCH_CREATE = 1
export const MAX_BATCH_CREATE = 100
export const DEFAULT_BATCH_CREATE = 5
export const MAX_BATCH_PREFIX_LEN = 36
const MAX_PROFILE_NAME_LEN = 40
const MAX_SEED = 2_147_483_647
const CLOAK_MIN_SEED = 10_000
const CLOAK_MAX_SEED = 99_999

export const NAME_ADJECTIVES = [
  'Amber',
  'Bright',
  'Calm',
  'Clever',
  'Coral',
  'Dawn',
  'Golden',
  'Ivory',
  'Lucky',
  'Misty',
  'Quiet',
  'Silver',
  'Sunny',
  'Swift',
  'Velvet',
  'Wild',
] as const

export const NAME_NOUNS = [
  'Badger',
  'Cedar',
  'Comet',
  'Falcon',
  'Fox',
  'Harbor',
  'Juniper',
  'Maple',
  'Meadow',
  'Orchid',
  'Otter',
  'Panda',
  'Pine',
  'Robin',
  'Sparrow',
  'Willow',
] as const

export type SeededProvider = 'shardbrowser' | 'cloakbrowser' | 'aliasmode' | 'camoufox'

export type BatchInputProblems = {
  count?: string
  prefix?: string
}

export type EnrichPicks = {
  hardware_concurrency?: number
  device_memory?: number
  platform_version?: string
}

export function cryptoUint32(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1)
    crypto.getRandomValues(buf)
    return buf[0]!
  }
  return Math.floor(Math.random() * 0x1_0000_0000) >>> 0
}

export function defaultRandomIndex(
  length: number,
  randomUint32: () => number = cryptoUint32,
): number {
  if (length <= 1) return 0
  return (randomUint32() >>> 0) % length
}

export function parseBatchCount(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_BATCH_CREATE ||
    value > MAX_BATCH_CREATE
  ) {
    return null
  }
  return value
}

export function batchInputProblems(
  countRaw: string,
  prefixRaw: string,
): BatchInputProblems {
  const out: BatchInputProblems = {}
  if (parseBatchCount(countRaw) === null) {
    out.count = `请输入 ${MIN_BATCH_CREATE} 到 ${MAX_BATCH_CREATE} 之间的整数`
  }
  if (Array.from(prefixRaw.trim()).length > MAX_BATCH_PREFIX_LEN) {
    out.prefix = `名称前缀最多 ${MAX_BATCH_PREFIX_LEN} 个字符`
  }
  return out
}

function uniqueCaseInsensitiveName(base: string, used: Set<string>): string {
  const stem = Array.from(base.trim() || 'Profile')
    .slice(0, MAX_PROFILE_NAME_LEN)
    .join('')
  let candidate = stem
  for (let suffix = 2; used.has(candidate.toLocaleLowerCase()); suffix++) {
    const tail = `-${suffix}`
    candidate =
      Array.from(stem)
        .slice(0, MAX_PROFILE_NAME_LEN - tail.length)
        .join('') + tail
  }
  used.add(candidate.toLocaleLowerCase())
  return candidate
}

/**
 * Generates `count` unique profile names avoiding both `existingNames` and
 * earlier items in this batch (case-insensitive, <= 40 chars).
 */
export function planBatchNames(
  count: number,
  prefix: string,
  existingNames: Iterable<string>,
  randomIndexFn: (length: number) => number = defaultRandomIndex,
): string[] {
  if (!Number.isInteger(count) || count < MIN_BATCH_CREATE || count > MAX_BATCH_CREATE) {
    throw new Error(`每批创建数量须为 ${MIN_BATCH_CREATE}–${MAX_BATCH_CREATE} 的整数`)
  }
  const trimmedPrefix = prefix.trim()
  if (Array.from(trimmedPrefix).length > MAX_BATCH_PREFIX_LEN) {
    throw new Error(`名称前缀最多 ${MAX_BATCH_PREFIX_LEN} 个字符`)
  }
  const used = new Set<string>()
  for (const name of existingNames) {
    const clean = name.trim().toLocaleLowerCase()
    if (clean) used.add(clean)
  }

  const out: string[] = []
  const padWidth = count >= 100 ? 3 : 2
  for (let i = 0; i < count; i++) {
    if (trimmedPrefix) {
      const candidate = `${trimmedPrefix}-${String(i + 1).padStart(padWidth, '0')}`
      out.push(uniqueCaseInsensitiveName(candidate, used))
      continue
    }
    let picked: string | null = null
    for (let attempt = 0; attempt < 24; attempt++) {
      const adj = NAME_ADJECTIVES[randomIndexFn(NAME_ADJECTIVES.length)]!
      const noun = NAME_NOUNS[randomIndexFn(NAME_NOUNS.length)]!
      const candidate = `${adj} ${noun}`
      if (!used.has(candidate.toLocaleLowerCase())) {
        picked = candidate
        break
      }
    }
    if (!picked) {
      const adj = NAME_ADJECTIVES[randomIndexFn(NAME_ADJECTIVES.length)]!
      const noun = NAME_NOUNS[randomIndexFn(NAME_NOUNS.length)]!
      const base = `${adj} ${noun}`
      let suffix = 2
      while (used.has(`${base} ${suffix}`.toLocaleLowerCase())) suffix++
      picked = `${base} ${suffix}`
    }
    used.add(picked.toLocaleLowerCase())
    out.push(picked)
  }
  return out
}

function seedBounds(provider: SeededProvider): { min: number; max: number } {
  return provider === 'cloakbrowser'
    ? { min: CLOAK_MIN_SEED, max: CLOAK_MAX_SEED }
    : { min: 1, max: MAX_SEED }
}

/**
 * Allocates `count` unique random fingerprint seeds for a managed provider,
 * avoiding both existing Workspace seeds and duplicates within this batch.
 */
export function allocateUniqueSeeds(
  provider: SeededProvider,
  count: number,
  existingSeeds: Iterable<number | null | undefined>,
  randomUint32: () => number = cryptoUint32,
): number[] {
  if (!Number.isInteger(count) || count < MIN_BATCH_CREATE || count > MAX_BATCH_CREATE) {
    throw new Error(`每批创建数量须为 ${MIN_BATCH_CREATE}–${MAX_BATCH_CREATE} 的整数`)
  }
  const { min, max } = seedBounds(provider)
  const range = max - min + 1
  const used = new Set<number>()
  for (const seed of existingSeeds) {
    if (typeof seed === 'number' && Number.isInteger(seed) && seed >= min && seed <= max) {
      used.add(seed)
    }
  }
  if (used.size + count > range) {
    throw new Error('此 Workspace 的可用指纹种子已用完')
  }
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    let seed = min + ((randomUint32() >>> 0) % range)
    while (used.has(seed)) {
      seed = seed >= max ? min : seed + 1
    }
    used.add(seed)
    out.push(seed)
  }
  return out
}

function shuffleCopy<T>(items: readonly T[], randomUint32: () => number): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = (randomUint32() >>> 0) % (i + 1)
    const tmp = copy[i]!
    copy[i] = copy[j]!
    copy[j] = tmp
  }
  return copy
}

/**
 * Picks `count` random fingerprints for ShardBrowser batch creation without
 * replacement across the compatible OS pool (prioritizing presets not yet used
 * in the Workspace). If `count` exceeds the pool size, reshuffles fresh decks
 * while avoiding consecutive repeats so distribution stays balanced.
 */
export function selectBatchFingerprints<T extends { id: string; platform: string }>(
  fingerprints: readonly T[],
  count: number,
  opts: {
    os: string
    compatById?: Record<string, { compatible?: boolean } | undefined>
    existingPresetIds?: Iterable<string>
    randomUint32?: () => number
  },
): T[] {
  if (fingerprints.length === 0 || count <= 0) return []
  const rand = opts.randomUint32 ?? cryptoUint32
  const compat = opts.compatById ?? {}
  const sameOs = fingerprints.filter((f) => matchesOs(f.platform, opts.os))
  const base = sameOs.length > 0 ? sameOs : fingerprints
  const fitting = base.filter((f) => compat[f.id]?.compatible !== false)
  const pool = fitting.length > 0 ? fitting : base
  const existing = new Set<string>(opts.existingPresetIds ?? [])

  const freshFirst = shuffleCopy(
    pool.filter((f) => !existing.has(f.id)),
    rand,
  )
  const existingAfter = shuffleCopy(
    pool.filter((f) => existing.has(f.id)),
    rand,
  )
  const firstDeck = [...freshFirst, ...existingAfter]

  const result: T[] = []
  let deck = firstDeck
  let cursor = 0
  while (result.length < count) {
    if (cursor >= deck.length) {
      deck = shuffleCopy(pool, rand)
      const prev = result[result.length - 1]
      if (prev && deck.length > 1 && deck[0]!.id === prev.id) {
        const swapWith = 1 + ((rand() >>> 0) % (deck.length - 1))
        const tmp = deck[0]!
        deck[0] = deck[swapWith]!
        deck[swapWith] = tmp
      }
      cursor = 0
    }
    result.push(deck[cursor++]!)
  }
  return result
}

/**
 * Samples hardware/platform picks for a preset, retrying when the same preset
 * has already appeared in this batch with an identical hardware tuple.
 */
export async function pickUniqueEnrichedHardware(
  presetId: string,
  usedSignatures: Set<string>,
  enrich: (id: string) => Promise<EnrichPicks>,
  fallback: EnrichPicks,
  maxAttempts = 6,
): Promise<EnrichPicks> {
  let chosen: EnrichPicks = fallback
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let picks: EnrichPicks = {}
    try {
      picks = await enrich(presetId)
    } catch {
      picks = {}
    }
    const merged: EnrichPicks = {
      hardware_concurrency: picks.hardware_concurrency ?? fallback.hardware_concurrency,
      device_memory: picks.device_memory ?? fallback.device_memory,
      platform_version: picks.platform_version ?? fallback.platform_version,
    }
    chosen = merged
    const signature = `${presetId}|${merged.hardware_concurrency ?? ''}|${merged.device_memory ?? ''}|${merged.platform_version ?? ''}`
    if (!usedSignatures.has(signature)) {
      usedSignatures.add(signature)
      return merged
    }
  }
  const signature = `${presetId}|${chosen.hardware_concurrency ?? ''}|${chosen.device_memory ?? ''}|${chosen.platform_version ?? ''}`
  usedSignatures.add(signature)
  return chosen
}

export function sanitizeCloakFieldsForBatch(
  fields: CloakProfileFields,
): CloakProfileFields {
  return {
    ...fields,
    seed: '',
    nativeFingerprint: false,
  }
}

export function sanitizeAliasFieldsForBatch(
  fields: AliasProfileFields,
): AliasProfileFields {
  return {
    ...fields,
    seed: '',
    nativeFingerprint: false,
    gpuVendor: '',
    gpuRenderer: '',
    webglVendor: '',
    webglRenderer: '',
  }
}

export function sanitizeCamoufoxFieldsForBatch(
  fields: CamoufoxProfileFields,
): CamoufoxProfileFields {
  return {
    ...fields,
    seed: '',
    webglVendor: '',
    webglRenderer: '',
  }
}

export function sanitizeBitFieldsForBatch(fields: BitProfileFields): BitProfileFields {
  return {
    ...fields,
    userAgent: '',
    gpuVendor: '',
    gpuRenderer: '',
    computerName: '',
    macAddr: '',
    hostIp: '',
  }
}
