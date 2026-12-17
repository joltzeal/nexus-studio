import {
  BrowserWindowSchema,
  CreateBrowserWindowInputSchema,
  UpdateBrowserWindowInputSchema,
  type BrowserWindow,
  type CreateBrowserWindowInput,
  type UpdateBrowserWindowInput,
} from '@nexus/contracts/browser'

export type FirstClassProfileMetadata = {
  color?: string | null
  pinned?: boolean
  tagIds?: string[]
  extensionIds?: string[]
}

const HEX_COLOR_RE = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i

export const RaccoonWindowSchema = BrowserWindowSchema
export const RaccoonCreateWindowInputSchema = CreateBrowserWindowInputSchema
export const RaccoonUpdateWindowInputSchema = UpdateBrowserWindowInputSchema

export type RaccoonWindow = BrowserWindow & FirstClassProfileMetadata
export type RaccoonCreateWindowInput = CreateBrowserWindowInput &
  FirstClassProfileMetadata
export type RaccoonUpdateWindowInput = UpdateBrowserWindowInput &
  FirstClassProfileMetadata

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function shardMeta(
  profile: BrowserWindow | null | undefined,
): Record<string, unknown> | null {
  const shard = profile?.settings.shardbrowser
  if (!isRecord(shard) || !isRecord(shard._meta)) return null
  return shard._meta
}

export function normalizeProfileColor(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!HEX_COLOR_RE.test(trimmed)) throw new Error('Profile 颜色格式无效')
  return trimmed
}

export function legacyMetaColor(
  profile: BrowserWindow | null | undefined,
): string | null {
  const meta = shardMeta(profile)
  const raw = meta && typeof meta.color === 'string' ? meta.color.trim() : ''
  return raw && HEX_COLOR_RE.test(raw) ? raw : null
}

export function legacyMetaPinned(profile: BrowserWindow | null | undefined): boolean {
  const meta = shardMeta(profile)
  return meta?.pinned === true
}

export function legacyMetaTagIds(
  profile: BrowserWindow | null | undefined,
): string[] | undefined {
  const meta = shardMeta(profile)
  if (!meta || !Array.isArray(meta.raccoon_tag_ids)) return undefined
  return [
    ...new Set(
      meta.raccoon_tag_ids.filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  ]
}

export function readProfileColor(
  profile: BrowserWindow | null | undefined,
): string | null {
  if (!profile) return null
  const color = (profile as FirstClassProfileMetadata).color
  if (typeof color === 'string') {
    const trimmed = color.trim()
    return trimmed && HEX_COLOR_RE.test(trimmed) ? trimmed : null
  }
  return color ?? legacyMetaColor(profile)
}

export function readProfilePinned(profile: BrowserWindow | null | undefined): boolean {
  if (!profile) return false
  const pinned = (profile as FirstClassProfileMetadata).pinned
  return typeof pinned === 'boolean' ? pinned : legacyMetaPinned(profile)
}

export function readProfileTagIds(
  profile: BrowserWindow | null | undefined,
  byProfile?: Record<string, string[]>,
): string[] | undefined {
  if (!profile) return undefined
  if (byProfile && Object.prototype.hasOwnProperty.call(byProfile, profile.id)) {
    return [...new Set(byProfile[profile.id] ?? [])]
  }
  const tagIds = (profile as FirstClassProfileMetadata).tagIds
  if (Array.isArray(tagIds)) {
    return [
      ...new Set(
        tagIds.filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ]
  }
  return legacyMetaTagIds(profile)
}

export function legacyMetaExtensionIds(
  profile: BrowserWindow | null | undefined,
): string[] {
  const meta = shardMeta(profile)
  if (!meta || !Array.isArray(meta.extensions)) return []
  return [
    ...new Set(
      meta.extensions.filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  ]
}

export function readProfileExtensionIds(
  profile: BrowserWindow | null | undefined,
): string[] {
  if (!profile) return []
  const extensionIds = (profile as FirstClassProfileMetadata).extensionIds
  if (Array.isArray(extensionIds)) {
    return [
      ...new Set(
        extensionIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        ),
      ),
    ]
  }
  return legacyMetaExtensionIds(profile)
}

export function preservedProfileMetadata(
  profile: BrowserWindow,
  byProfile?: Record<string, string[]>,
): FirstClassProfileMetadata {
  const tagIds = readProfileTagIds(profile, byProfile)
  const extensionIds = readProfileExtensionIds(profile)
  return {
    color: readProfileColor(profile),
    pinned: readProfilePinned(profile),
    ...(tagIds !== undefined ? { tagIds } : {}),
    ...(extensionIds.length > 0 ? { extensionIds } : {}),
  }
}
