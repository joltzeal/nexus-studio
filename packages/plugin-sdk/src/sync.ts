import { z } from 'zod'

/**
 * Host-private plugin synchronization RPC methods.
 * Like `transfer.*`, the native host invokes these directly on authorized plugin processes
 * and blocks generic WebView `plugin_call` access.
 */
export const PLUGIN_SYNC_METHODS = [
  'sync.collections',
  'sync.records.list',
  'sync.records.get',
  'sync.records.apply',
  'sync.records.delete',
  'sync.blobs.read',
  'sync.blobs.write',
] as const

export type PluginSyncMethod = (typeof PLUGIN_SYNC_METHODS)[number]

const namespacePattern = /^(?:core|sync|plugin:(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,119})$/
const collectionPattern = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,63}$/
const recordIdPattern = /^(?!\.{1,2}$)[^\p{Cc}/\\#?\0]{1,128}$/u
const sha256Pattern = /^[0-9a-f]{64}$/
const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

export const MAX_SYNC_RECORD_JSON_CHARS = 512 * 1024
export const MAX_SYNC_BATCH_GET = 100

export const SyncConflictStrategySchema = z.enum(['server_wins', 'keep_both'])
export type SyncConflictStrategy = z.infer<typeof SyncConflictStrategySchema>

export const SyncEntityLinkSchema = z.strictObject({
  namespace: z.string().regex(namespacePattern),
  collection: z.string().regex(collectionPattern),
  id: z.string().regex(recordIdPattern),
  role: z.string().max(64).optional(),
})
export type SyncEntityLink = z.infer<typeof SyncEntityLinkSchema>

export const SyncBlobLinkSchema = z.strictObject({
  kind: z.string().regex(collectionPattern),
  id: z.string().regex(recordIdPattern),
  sha256: z.string().regex(sha256Pattern).optional(),
  size: z.number().int().min(0).optional(),
})
export type SyncBlobLink = z.infer<typeof SyncBlobLinkSchema>

export const SyncEncryptionModeSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('server_vault'),
  }),
  z.strictObject({
    mode: z.literal('client_sealed'),
    scheme: z.string().trim().min(1).max(64),
    key_hint: z.string().max(128).optional(),
  }),
])
export type SyncEncryptionMode = z.infer<typeof SyncEncryptionModeSchema>

/**
 * Non-secret metadata envelope aligned 1:1 with Rust `raccoon_sync_model::RecordSummary`.
 */
export const SyncRecordSummarySchema = z
  .strictObject({
    workspace_id: z.string().regex(recordIdPattern).optional(),
    folder_id: z.string().regex(recordIdPattern).optional(),
    provider_id: z.string().regex(collectionPattern).optional(),
    parent_id: z.string().regex(recordIdPattern).optional(),
    color: z.string().max(32).optional(),
    notes: z.string().max(2000).optional(),
    tags: z.array(z.string().min(1).max(64)).max(64).optional(),
    schema_version: z.number().int().min(1).optional(),
    plugin_version: z.string().max(64).regex(semverPattern).optional(),
    content_hash: z.string().max(128).optional(),
    encryption: SyncEncryptionModeSchema.optional(),
    refs: z.array(SyncEntityLinkSchema).max(128).optional(),
    blobs: z.array(SyncBlobLinkSchema).max(128).optional(),
  })
  .superRefine((summary, ctx) => {
    for (const [index, blob] of (summary.blobs ?? []).entries()) {
      if (blob.kind === 'cas' && !sha256Pattern.test(blob.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['blobs', index, 'id'],
          message: 'CAS blob id must be its 64-character lowercase hex SHA-256 digest',
        })
      }
    }
  })
export type SyncRecordSummary = z.infer<typeof SyncRecordSummarySchema>

export const SyncCollectionDescriptorSchema = z.strictObject({
  collection: z.string().regex(collectionPattern),
  label: z.string().trim().min(1).max(80),
  schemaVersion: z.number().int().min(1),
  pluginVersion: z.string().max(64).regex(semverPattern).optional(),
  conflictStrategy: SyncConflictStrategySchema,
  supportsBlobs: z.boolean(),
})
export type SyncCollectionDescriptor = z.infer<typeof SyncCollectionDescriptorSchema>

export const SyncRecordIndexItemSchema = z.strictObject({
  id: z.string().regex(recordIdPattern),
  name: z.string().max(200),
  contentHash: z.string().regex(sha256Pattern),
  createdAt: z.number().int().min(0).optional(),
  summary: SyncRecordSummarySchema,
})
export type SyncRecordIndexItem = z.infer<typeof SyncRecordIndexItemSchema>

export const SyncRecordEnvelopeSchema = z.strictObject({
  id: z.string().regex(recordIdPattern),
  name: z.string().max(200),
  schemaVersion: z.number().int().min(1),
  contentHash: z.string().regex(sha256Pattern),
  createdAt: z.number().int().min(0).optional(),
  summary: SyncRecordSummarySchema,
  data: z.unknown(),
})
export type SyncRecordEnvelope = z.infer<typeof SyncRecordEnvelopeSchema>

const ListPayloadSchema = z.strictObject({
  collection: z.string().regex(collectionPattern),
})

const GetPayloadSchema = z.strictObject({
  collection: z.string().regex(collectionPattern),
  ids: z.array(z.string().regex(recordIdPattern)).min(1).max(MAX_SYNC_BATCH_GET),
})

const ApplyPayloadSchema = z.strictObject({
  collection: z.string().regex(collectionPattern),
  id: z.string().regex(recordIdPattern),
  name: z.string().max(200),
  schemaVersion: z.number().int().min(1),
  summary: SyncRecordSummarySchema.optional(),
  data: z.unknown(),
  mode: z.enum(['upsert', 'conflict_copy']).default('upsert'),
})

const DeletePayloadSchema = z.strictObject({
  collection: z.string().regex(collectionPattern),
  id: z.string().regex(recordIdPattern),
})

const BlobReadPayloadSchema = z.strictObject({
  sha256: z.string().regex(sha256Pattern),
  stagingPath: z.string().min(1).max(4096),
})

const BlobWritePayloadSchema = z.strictObject({
  sha256: z.string().regex(sha256Pattern),
  stagingPath: z.string().min(1).max(4096),
  size: z.number().int().min(0),
})

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeValue(item)))
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const sorted: Record<string, unknown> = {}
    for (const [key, val] of entries) {
      sorted[key] = canonicalizeValue(val)
    }
    return sorted
  }
  return value
}

/**
 * Deterministic canonical JSON string with lexicographically sorted object keys.
 */
export function canonicalSyncJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value))
}

/**
 * Compute a deterministic 64-char lowercase hex SHA-256 digest over canonical JSON.
 */
export async function canonicalSyncDigest(value: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(canonicalSyncJson(value))
  const buffer = await globalThis.crypto.subtle.digest('SHA-256', encoded)
  const bytes = new Uint8Array(buffer)
  let hex = ''
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0')
  }
  return hex
}

export interface PluginSyncSourceRecord<T> {
  readonly id: string
  readonly name: string
  readonly data: T
  readonly createdAt?: number
  readonly summary?: SyncRecordSummary
}

export interface PluginSyncCollectionDefinition<T = unknown> {
  readonly collection: string
  readonly label: string
  readonly schemaVersion: number
  readonly conflictStrategy?: SyncConflictStrategy
  readonly schema: z.ZodType<T>
  /** Strip machine-local timestamps or transient counters before computing `contentHash`. */
  normalizeForHash?(data: T): unknown
  list(): Promise<readonly PluginSyncSourceRecord<T>[]>
  getMany?(ids: readonly string[]): Promise<readonly PluginSyncSourceRecord<T>[]>
  upsert(input: {
    readonly id: string
    readonly name: string
    readonly data: T
    readonly summary: SyncRecordSummary | undefined
  }): Promise<void>
  makeConflictCopy?(input: {
    readonly sourceId: string
    readonly name: string
    readonly data: T
    readonly summary: SyncRecordSummary | undefined
  }): Promise<{ readonly copyId: string }>
  remove(id: string): Promise<void>
}

export interface PluginSyncBlobStore {
  /** Export a CAS attachment verified by `sha256` to a host-controlled `stagingPath`. */
  exportToFile(input: {
    readonly sha256: string
    readonly stagingPath: string
  }): Promise<{ readonly size: number }>
  /** Import a CAS attachment verified by the host at `stagingPath` into plugin private storage. */
  importFromFile(input: {
    readonly sha256: string
    readonly stagingPath: string
    readonly size: number
  }): Promise<void>
}

export interface PluginSyncContext {
  readonly method: string
  readonly payload: unknown
  assertAlive(): void
}

export interface PluginSyncAdapter {
  call(context: PluginSyncContext): Promise<unknown>
}

/**
 * Build a validated, zero-hardcoding sync RPC adapter for a Raccoon plugin.
 * Collections are declared in dependency order (for example `platforms` -> `accounts` -> `bindings`).
 */
export function createPluginSyncAdapter(options: {
  readonly pluginVersion?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly collections: readonly PluginSyncCollectionDefinition<any>[]
  readonly blobs?: PluginSyncBlobStore
  readonly invalid?: (message: string) => Error
}): PluginSyncAdapter {
  const invalid = options.invalid ?? ((message: string) => new Error(message))
  if (
    options.pluginVersion !== undefined &&
    (options.pluginVersion.length > 64 || !semverPattern.test(options.pluginVersion))
  ) {
    throw new Error(`Invalid sync pluginVersion: ${options.pluginVersion}`)
  }
  const byName = new Map<string, PluginSyncCollectionDefinition<unknown>>()

  for (const def of options.collections) {
    const parsedDescriptor = SyncCollectionDescriptorSchema.safeParse({
      collection: def.collection,
      label: def.label,
      schemaVersion: def.schemaVersion,
      ...(options.pluginVersion === undefined
        ? {}
        : { pluginVersion: options.pluginVersion }),
      conflictStrategy: def.conflictStrategy ?? 'server_wins',
      supportsBlobs: options.blobs !== undefined,
    })
    if (!parsedDescriptor.success) {
      throw new Error(`Invalid sync collection declaration: ${def.collection}`)
    }
    if (byName.has(def.collection)) {
      throw new Error(`Duplicate sync collection declaration: ${def.collection}`)
    }
    byName.set(def.collection, def as PluginSyncCollectionDefinition<unknown>)
  }

  function resolveCollection(name: string): PluginSyncCollectionDefinition<unknown> {
    const found = byName.get(name)
    if (!found) throw invalid(`不支持的插件同步集合：${name}`)
    return found
  }

  async function buildEnvelope(
    def: PluginSyncCollectionDefinition<unknown>,
    record: PluginSyncSourceRecord<unknown>,
  ): Promise<SyncRecordEnvelope> {
    const parsedData = def.schema.safeParse(record.data)
    if (!parsedData.success) {
      throw invalid(`插件同步记录数据无效：${def.collection}/${record.id}`)
    }
    const serialized = JSON.stringify(parsedData.data)
    if (serialized.length > MAX_SYNC_RECORD_JSON_CHARS) {
      throw invalid(`插件同步单条记录超出大小上限：${def.collection}/${record.id}`)
    }
    const normalized = def.normalizeForHash
      ? def.normalizeForHash(parsedData.data)
      : parsedData.data
    const baseSummary = SyncRecordSummarySchema.parse(record.summary ?? {})
    const contentHash = await canonicalSyncDigest({
      name: record.name,
      schemaVersion: def.schemaVersion,
      data: normalized,
      refs: baseSummary.refs ?? [],
      blobs: baseSummary.blobs ?? [],
    })
    const summary: SyncRecordSummary = {
      ...baseSummary,
      schema_version: def.schemaVersion,
      ...(options.pluginVersion === undefined
        ? {}
        : { plugin_version: options.pluginVersion }),
      content_hash: contentHash,
    }
    const envelope: SyncRecordEnvelope = {
      id: record.id,
      name: record.name,
      schemaVersion: def.schemaVersion,
      contentHash,
      summary,
      data: parsedData.data,
      ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
    }
    return SyncRecordEnvelopeSchema.parse(envelope)
  }

  return {
    async call(context: PluginSyncContext): Promise<unknown> {
      context.assertAlive()
      switch (context.method) {
        case 'sync.collections': {
          if (!z.strictObject({}).safeParse(context.payload).success) {
            throw invalid('同步集合查询参数无效')
          }
          return options.collections.map((def): SyncCollectionDescriptor => ({
            collection: def.collection,
            label: def.label,
            schemaVersion: def.schemaVersion,
            ...(options.pluginVersion === undefined
              ? {}
              : { pluginVersion: options.pluginVersion }),
            conflictStrategy: def.conflictStrategy ?? 'server_wins',
            supportsBlobs: options.blobs !== undefined,
          }))
        }

        case 'sync.records.list': {
          const parsed = ListPayloadSchema.safeParse(context.payload)
          if (!parsed.success) throw invalid('同步记录列表参数无效')
          const def = resolveCollection(parsed.data.collection)
          const records = await def.list()
          context.assertAlive()
          const out: SyncRecordIndexItem[] = []
          for (const rec of records) {
            const env = await buildEnvelope(def, rec)
            out.push({
              id: env.id,
              name: env.name,
              contentHash: env.contentHash,
              summary: env.summary,
              ...(env.createdAt === undefined ? {} : { createdAt: env.createdAt }),
            })
          }
          return out
        }

        case 'sync.records.get': {
          const parsed = GetPayloadSchema.safeParse(context.payload)
          if (!parsed.success) throw invalid('同步记录读取参数无效')
          const def = resolveCollection(parsed.data.collection)
          const wanted = new Set(parsed.data.ids)
          const source = def.getMany
            ? await def.getMany(parsed.data.ids)
            : (await def.list()).filter((item) => wanted.has(item.id))
          context.assertAlive()
          const out: SyncRecordEnvelope[] = []
          for (const rec of source) {
            if (wanted.has(rec.id)) {
              out.push(await buildEnvelope(def, rec))
            }
          }
          return out
        }

        case 'sync.records.apply': {
          const parsed = ApplyPayloadSchema.safeParse(context.payload)
          if (!parsed.success) throw invalid('同步写入参数格式无效')
          const def = resolveCollection(parsed.data.collection)
          if (parsed.data.schemaVersion !== def.schemaVersion) {
            throw invalid('插件同步记录版本不兼容')
          }
          let serializedLen: number
          try {
            serializedLen = JSON.stringify(parsed.data.data).length
          } catch {
            throw invalid('插件同步记录无法序列化')
          }
          if (serializedLen > MAX_SYNC_RECORD_JSON_CHARS) {
            throw invalid('插件同步单条记录超出大小上限')
          }
          const validatedData = def.schema.safeParse(parsed.data.data)
          if (!validatedData.success) {
            throw invalid('插件同步记录数据校验失败')
          }
          context.assertAlive()
          let appliedId = parsed.data.id
          if (parsed.data.mode === 'conflict_copy') {
            if (!def.makeConflictCopy) {
              throw invalid(`集合 ${def.collection} 不支持冲突副本创建`)
            }
            const res = await def.makeConflictCopy({
              sourceId: parsed.data.id,
              name: parsed.data.name,
              data: validatedData.data,
              summary: parsed.data.summary,
            })
            appliedId = res.copyId
          } else {
            await def.upsert({
              id: parsed.data.id,
              name: parsed.data.name,
              data: validatedData.data,
              summary: parsed.data.summary,
            })
          }
          const normalized = def.normalizeForHash
            ? def.normalizeForHash(validatedData.data)
            : validatedData.data
          const contentHash = await canonicalSyncDigest({
            name: parsed.data.name,
            schemaVersion: def.schemaVersion,
            data: normalized,
            refs: parsed.data.summary?.refs ?? [],
            blobs: parsed.data.summary?.blobs ?? [],
          })
          return { appliedId, contentHash }
        }

        case 'sync.records.delete': {
          const parsed = DeletePayloadSchema.safeParse(context.payload)
          if (!parsed.success) throw invalid('同步删除参数无效')
          const def = resolveCollection(parsed.data.collection)
          context.assertAlive()
          await def.remove(parsed.data.id)
          return { deleted: true }
        }

        case 'sync.blobs.read': {
          if (!options.blobs) throw invalid('当前插件未声明二进制附件同步')
          const parsed = BlobReadPayloadSchema.safeParse(context.payload)
          if (!parsed.success) throw invalid('同步附件读取参数无效')
          context.assertAlive()
          const result = await options.blobs.exportToFile(parsed.data)
          return { sha256: parsed.data.sha256, size: result.size }
        }

        case 'sync.blobs.write': {
          if (!options.blobs) throw invalid('当前插件未声明二进制附件同步')
          const parsed = BlobWritePayloadSchema.safeParse(context.payload)
          if (!parsed.success) throw invalid('同步附件写入参数无效')
          context.assertAlive()
          await options.blobs.importFromFile(parsed.data)
          return { imported: true }
        }

        default:
          throw invalid(`不支持的同步方法：${context.method}`)
      }
    },
  }
}
