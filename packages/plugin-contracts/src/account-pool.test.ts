import { describe, expect, it } from 'vitest'
import {
  PlatformDefinitionSchema,
  explainTotpSecretError,
  normalizeTotpSecret,
  resolveAccountPrimaryTitle,
  validatePlatformAccountValues,
} from './account-pool.js'

const FIELD_ACCOUNT = '11111111-1111-4111-8111-111111111111'
const FIELD_SECRET = '22222222-2222-4222-8222-222222222222'
const FIELD_PROXY = '33333333-3333-4333-8333-333333333333'
const FIELD_TOTP = '44444444-4444-4444-8444-444444444444'
const PLATFORM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function makePlatform() {
  return PlatformDefinitionSchema.parse({
    id: PLATFORM_ID,
    slug: 'platform-a',
    name: 'Platform A',
    iconKey: 'globe',
    accentTone: 'info',
    fields: [
      {
        id: FIELD_ACCOUNT,
        key: 'login_id',
        label: '账号',
        type: 'text',
        required: true,
        semanticHint: 'login_identifier',
      },
      {
        id: FIELD_SECRET,
        key: 'password',
        label: '密码',
        type: 'secret',
        required: true,
        semanticHint: 'login_secret',
      },
      {
        id: FIELD_TOTP,
        key: 'totp_key',
        label: '2FA 密钥',
        type: 'totp',
        required: false,
        semanticHint: 'totp_seed',
      },
      {
        id: FIELD_PROXY,
        key: 'proxy',
        label: '关联代理',
        type: 'entity_ref',
        required: false,
        entityRefConfig: {
          cardinality: 'one',
          filter: { capabilities: [], entityTypes: ['proxy.endpoint'] },
          sharePolicy: 'warn',
        },
      },
    ],
    displayRule: {
      titleFieldId: FIELD_ACCOUNT,
      subtitleFieldId: FIELD_PROXY,
      uniqueFieldIds: [FIELD_ACCOUNT],
      summaryFieldIds: [FIELD_ACCOUNT, FIELD_PROXY],
    },
    statusOptions: [
      { code: 'active', label: '正常', tone: 'success' },
      { code: 'blocked', label: '封禁', tone: 'danger' },
    ],
    defaultStatusCode: 'active',
    createdAt: '2026-11-30T15:00:00Z',
    updatedAt: '2026-11-30T15:00:00Z',
    revision: 'rev-1',
  })
}

describe('account-pool dynamic schema & validator', () => {
  it('blocks secret or totp fields from being exposed as title or public summary', () => {
    const base = makePlatform()
    expect(
      PlatformDefinitionSchema.safeParse({
        ...base,
        displayRule: {
          ...base.displayRule,
          titleFieldId: FIELD_SECRET,
        },
      }).success,
    ).toBe(false)

    expect(
      PlatformDefinitionSchema.safeParse({
        ...base,
        displayRule: {
          ...base.displayRule,
          summaryFieldIds: [FIELD_ACCOUNT, FIELD_TOTP],
        },
      }).success,
    ).toBe(false)
  })

  it('validates dynamic account values including entity_ref target constraints', () => {
    const platform = makePlatform()
    const validProxyRef = {
      pointer: {
        pluginId: 'studio.proxy-pool',
        capability: 'proxy.provider',
        entityType: 'proxy.endpoint',
        entityId: '42',
      },
      snapshot: {
        title: 'DE-ISP-01',
        subtitle: 'http / 203.0.113.9:8080',
        groupLabel: null,
        groupTone: null,
        status: null,
      },
      linkedAt: '2026-11-30T15:10:00Z',
    }

    const okResult = validatePlatformAccountValues(platform, {
      [FIELD_ACCOUNT]: '  alice_store  ',
      [FIELD_SECRET]: ' s3cr3t! ',
      [FIELD_TOTP]: 'JBSW Y3DP EHPK 3PXP',
      [FIELD_PROXY]: validProxyRef,
    })
    expect(okResult.ok).toBe(true)
    if (!okResult.ok) return
    expect(okResult.values[FIELD_ACCOUNT]).toBe('alice_store')
    // Preserves whitespace in passwords intentionally
    expect(okResult.values[FIELD_SECRET]).toBe(' s3cr3t! ')
    expect(okResult.values[FIELD_TOTP]).toBe('JBSWY3DPEHPK3PXP')

    expect(
      resolveAccountPrimaryTitle(platform, {
        id: '99999999-9999-4999-8999-999999999999',
        values: okResult.values,
      }),
    ).toBe('alice_store')

    // Rejects wrong entityType when platform field specifies entityTypes filter
    const wrongEntity = validatePlatformAccountValues(platform, {
      [FIELD_ACCOUNT]: 'alice_store',
      [FIELD_SECRET]: 'secret',
      [FIELD_PROXY]: {
        ...validProxyRef,
        pointer: {
          ...validProxyRef.pointer,
          entityType: 'email.mailbox',
        },
      },
    })
    expect(wrongEntity.ok).toBe(false)
  })

  it('extracts Base32 from otpauth:// URIs, accepts 2fa keys, and emits precise field errors', () => {
    expect(
      normalizeTotpSecret(
        'otpauth://totp/Amazon:alice@example.com?secret=jbsw%20y3dp-ehpk-3pxp&issuer=Amazon',
      ),
    ).toBe('JBSWY3DPEHPK3PXP')

    expect(explainTotpSecretError('2FA 密钥', 'JBSWY3DP0189')).toContain(
      '不支持 0、1、8、9',
    )

    const base = makePlatform()
    const withDigitKey = PlatformDefinitionSchema.safeParse({
      ...base,
      fields: base.fields.map((f) => (f.id === FIELD_TOTP ? { ...f, key: '2fa' } : f)),
    })
    expect(withDigitKey.success).toBe(true)

    const badTotp = validatePlatformAccountValues(base, {
      [FIELD_ACCOUNT]: '',
      [FIELD_SECRET]: 'secret',
      [FIELD_TOTP]: 'otpauth://totp/Example:alice',
    })
    expect(badTotp.ok).toBe(false)
    if (badTotp.ok) return
    expect(badTotp.issues).toEqual([
      expect.objectContaining({
        fieldId: FIELD_ACCOUNT,
        message: '请填写「账号」',
      }),
      expect.objectContaining({
        fieldId: FIELD_TOTP,
        message: '「2FA 密钥」otpauth:// 链接中缺少 secret 参数',
      }),
    ])
  })
})
