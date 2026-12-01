import { describe, expect, it } from 'vitest'
import {
  ENTITY_PROVIDER_METHODS,
  EntityRefRecordSchema,
  EntitySummarySchema,
  SafeHttpUrlSchema,
  createEntityRefRecord,
  entityPointerKey,
  supportsEntityProvider,
} from './entity-ref.js'

describe('entity-ref contracts', () => {
  const sampleSummary = {
    pointer: {
      pluginId: 'com.acme.proxy-hub',
      capability: 'proxy.provider',
      entityType: 'proxy.endpoint',
      entityId: '77',
    },
    title: 'US-ISP-04',
    subtitle: 'socks5 / 198.51.100.8:1080',
    group: {
      id: 'sub-1',
      label: 'US Residential',
      tone: 'info' as const,
    },
    status: {
      code: 'ok',
      label: '健康 94',
      tone: 'success' as const,
    },
    badges: [{ label: 'SOCKS5', tone: 'neutral' as const, mono: true }],
    attributes: [
      {
        key: 'exit_ip',
        label: '出口 IP',
        value: '198.51.100.8',
        mono: true,
        copyable: true,
      },
    ],
    shallowRelations: [],
    updatedAt: '2026-11-30T15:00:00Z',
    revision: 'rev-1',
  }

  it('validates canonical EntitySummary and converts to secret-free EntityRefRecord', () => {
    const summary = EntitySummarySchema.parse(sampleSummary)
    expect(entityPointerKey(summary.pointer)).toBe('com.acme.proxy-hub:proxy.endpoint:77')

    const ref = createEntityRefRecord(summary, '2026-11-30T15:05:00Z')
    expect(ref.snapshot).toEqual({
      title: 'US-ISP-04',
      subtitle: 'socks5 / 198.51.100.8:1080',
      groupLabel: 'US Residential',
      groupTone: 'info',
      status: { code: 'ok', label: '健康 94', tone: 'success' },
    })
  })

  it('rejects unknown fields or embedded credentials in URLs', () => {
    expect(SafeHttpUrlSchema.safeParse('https://user:pass@example.com/a').success).toBe(
      false,
    )
    expect(SafeHttpUrlSchema.safeParse('javascript:alert(1)').success).toBe(false)
    expect(SafeHttpUrlSchema.safeParse('https://example.com/profile').success).toBe(true)

    expect(
      EntityRefRecordSchema.safeParse({
        pointer: sampleSummary.pointer,
        snapshot: {
          title: 'Node 1',
          rawPassword: 'leaked-password',
        },
        linkedAt: '2026-11-30T15:05:00Z',
      }).success,
    ).toBe(false)
  })

  it('checks dynamic entity provider method capability without pluginId hardcoding', () => {
    expect(supportsEntityProvider([...ENTITY_PROVIDER_METHODS, 'custom.method'])).toBe(
      true,
    )
    expect(supportsEntityProvider(['entity.types', 'entity.picker.list'])).toBe(false)
  })
})
