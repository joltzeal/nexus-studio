import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  canonicalSyncDigest,
  canonicalSyncJson,
  createPluginSyncAdapter,
  type SyncRecordEnvelope,
  type SyncRecordIndexItem,
} from './sync.js'

const AccountSchema = z.strictObject({
  platformId: z.string().min(1),
  username: z.string().min(1),
  secret: z.string(),
  localCheckedAt: z.number().int().optional(),
})
type Account = z.infer<typeof AccountSchema>

describe('canonicalSyncDigest', () => {
  it('produces identical SHA-256 digests regardless of object key insertion order', async () => {
    const a = { z: 1, nested: { b: 'two', a: 'one' }, list: [{ y: 2, x: 1 }] }
    const b = { list: [{ x: 1, y: 2 }], nested: { a: 'one', b: 'two' }, z: 1 }
    expect(canonicalSyncJson(a)).toBe(canonicalSyncJson(b))
    expect(await canonicalSyncDigest(a)).toBe(await canonicalSyncDigest(b))
  })
})

describe('createPluginSyncAdapter', () => {
  it('lists collections, computes normalized hashes with refs/blobs, and applies upserts & conflict copies', async () => {
    const store = new Map<string, { name: string; data: Account }>()
    store.set('acc-1', {
      name: 'Vinted DE #1',
      data: {
        platformId: 'plat-vinted',
        username: 'seller_de',
        secret: 'pw-123',
        localCheckedAt: 100,
      },
    })

    const exportedBlobs = vi.fn().mockResolvedValue({ size: 2048 })
    const importedBlobs = vi.fn().mockResolvedValue(undefined)
    const imageSha = 'a'.repeat(64)

    const adapter = createPluginSyncAdapter({
      pluginVersion: '1.3.0',
      collections: [
        {
          collection: 'accounts',
          label: '账号列表',
          schemaVersion: 1,
          conflictStrategy: 'keep_both',
          schema: AccountSchema,
          normalizeForHash: (item) => ({
            platformId: item.platformId,
            username: item.username,
            secret: item.secret,
          }),
          async list() {
            return [...store.entries()].map(([id, row]) => ({
              id,
              name: row.name,
              data: row.data,
              createdAt: 1_700_000_000,
              summary: {
                refs: [
                  {
                    namespace: 'core',
                    collection: 'profiles',
                    id: '550e8400-e29b-41d4-a716-446655440000',
                    role: 'profile',
                  },
                ],
                blobs: [
                  {
                    kind: 'cas',
                    id: imageSha,
                    sha256: imageSha,
                    size: 2048,
                  },
                ],
              },
            }))
          },
          async upsert({ id, name, data }) {
            store.set(id, { name, data })
          },
          async makeConflictCopy({ sourceId, name, data }) {
            const copyId = `${sourceId}-conflict`
            store.set(copyId, { name: `${name} (conflict copy)`, data })
            return { copyId }
          },
          async remove(id) {
            store.delete(id)
          },
        },
      ],
      blobs: {
        exportToFile: exportedBlobs,
        importFromFile: importedBlobs,
      },
    })

    const alive = () => undefined

    const collections = await adapter.call({
      method: 'sync.collections',
      payload: {},
      assertAlive: alive,
    })
    expect(collections).toEqual([
      {
        collection: 'accounts',
        label: '账号列表',
        schemaVersion: 1,
        pluginVersion: '1.3.0',
        conflictStrategy: 'keep_both',
        supportsBlobs: true,
      },
    ])

    const indexBefore = (await adapter.call({
      method: 'sync.records.list',
      payload: { collection: 'accounts' },
      assertAlive: alive,
    })) as SyncRecordIndexItem[]
    expect(indexBefore).toHaveLength(1)
    expect(indexBefore[0]?.summary.plugin_version).toBe('1.3.0')
    const hashBefore = indexBefore[0]?.contentHash

    // Changing local-only `localCheckedAt` must not alter `contentHash`
    store.set('acc-1', {
      name: 'Vinted DE #1',
      data: {
        platformId: 'plat-vinted',
        username: 'seller_de',
        secret: 'pw-123',
        localCheckedAt: 999_999,
      },
    })
    const fetched = (await adapter.call({
      method: 'sync.records.get',
      payload: { collection: 'accounts', ids: ['acc-1'] },
      assertAlive: alive,
    })) as SyncRecordEnvelope[]
    expect(fetched[0]?.contentHash).toBe(hashBefore)
    expect(fetched[0]?.summary.refs?.[0]?.namespace).toBe('core')

    // Apply conflict_copy mode
    const copyRes = await adapter.call({
      method: 'sync.records.apply',
      payload: {
        collection: 'accounts',
        id: 'acc-1',
        name: 'Vinted DE #1',
        schemaVersion: 1,
        mode: 'conflict_copy',
        data: {
          platformId: 'plat-vinted',
          username: 'seller_de_edited',
          secret: 'pw-456',
        },
      },
      assertAlive: alive,
    })
    expect(copyRes).toMatchObject({ appliedId: 'acc-1-conflict' })
    expect(store.get('acc-1-conflict')?.name).toBe('Vinted DE #1 (conflict copy)')

    // CAS blob staging read/write
    await expect(
      adapter.call({
        method: 'sync.blobs.read',
        payload: { sha256: imageSha, stagingPath: '/tmp/stage-out.bin' },
        assertAlive: alive,
      }),
    ).resolves.toEqual({ sha256: imageSha, size: 2048 })

    await expect(
      adapter.call({
        method: 'sync.blobs.write',
        payload: { sha256: imageSha, stagingPath: '/tmp/stage-in.bin', size: 2048 },
        assertAlive: alive,
      }),
    ).resolves.toEqual({ imported: true })

    // Delete record
    await expect(
      adapter.call({
        method: 'sync.records.delete',
        payload: { collection: 'accounts', id: 'acc-1' },
        assertAlive: alive,
      }),
    ).resolves.toEqual({ deleted: true })
    expect(store.has('acc-1')).toBe(false)
  })

  it('rejects incompatible schema versions, malformed CAS digests, and cancelled calls before mutating storage', async () => {
    const upsert = vi.fn()
    const adapter = createPluginSyncAdapter({
      pluginVersion: '1.3.0',
      collections: [
        {
          collection: 'items',
          label: 'Items',
          schemaVersion: 2,
          schema: z.strictObject({ title: z.string() }),
          list: async () => [],
          upsert,
          remove: async () => {},
        },
      ],
    })

    // Wrong schemaVersion
    await expect(
      adapter.call({
        method: 'sync.records.apply',
        payload: {
          collection: 'items',
          id: 'item-1',
          name: 'Hat',
          schemaVersion: 1,
          data: { title: 'Hat' },
        },
        assertAlive() {},
      }),
    ).rejects.toThrow('版本不兼容')

    // Invalid CAS blob link (not a 64-char sha256)
    await expect(
      adapter.call({
        method: 'sync.records.apply',
        payload: {
          collection: 'items',
          id: 'item-1',
          name: 'Hat',
          schemaVersion: 2,
          summary: {
            blobs: [{ kind: 'cas', id: 'not-a-hash' }],
          },
          data: { title: 'Hat' },
        },
        assertAlive() {},
      }),
    ).rejects.toThrow('参数格式无效')

    // Cancelled via assertAlive
    await expect(
      adapter.call({
        method: 'sync.records.apply',
        payload: {
          collection: 'items',
          id: 'item-1',
          name: 'Hat',
          schemaVersion: 2,
          data: { title: 'Hat' },
        },
        assertAlive() {
          throw new Error('rpc cancelled')
        },
      }),
    ).rejects.toThrow('rpc cancelled')

    expect(upsert).not.toHaveBeenCalled()
  })

  it('validates pluginVersion against SemVer 2.0 at adapter creation time', () => {
    expect(() =>
      createPluginSyncAdapter({
        pluginVersion: 'v1.2',
        collections: [],
      }),
    ).toThrow('Invalid sync pluginVersion')
  })
})
