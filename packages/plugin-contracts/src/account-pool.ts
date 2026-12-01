import { z } from 'zod'
import {
  ENTITY_PROVIDER_METHODS,
  EntityRefRecordSchema,
  EntitySummarySchema,
  EntityTypeIdSchema,
  IsoTimestampSchema,
  SafeHttpUrlSchema,
  SemanticToneSchema,
  type EntityRefRecord,
  type SemanticTone,
} from './entity-ref.js'

const lineText = z
  .string()
  .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'Contains invalid control characters')
const multilineText = z
  .string()
  .refine(
    (value) => /^[\P{Cc}\t\r\n]*$/u.test(value) && !/\p{Cs}/u.test(value),
    'Contains invalid control characters',
  )

export const ACCOUNT_POOL_CAPABILITY = 'account.pool'
export const ACCOUNT_ENTITY_TYPE = 'account.item'
export const PLATFORM_ICON_KEYS = [
  'globe',
  'user',
  'mail',
  'key',
  'store',
  'shield',
  'layers',
  'tag',
] as const
export const PlatformIconKeySchema = z.enum(PLATFORM_ICON_KEYS)
export type PlatformIconKey = z.infer<typeof PlatformIconKeySchema>

export const ACCOUNT_FIELD_TYPES = [
  'text',
  'secret',
  'totp',
  'textarea',
  'number',
  'boolean',
  'select',
  'multi_select',
  'url',
  'datetime',
  'entity_ref',
] as const
export const AccountFieldTypeSchema = z.enum(ACCOUNT_FIELD_TYPES)
export type AccountFieldType = z.infer<typeof AccountFieldTypeSchema>

export const FIELD_SEMANTIC_HINTS = [
  'none',
  'login_identifier',
  'login_secret',
  'totp_seed',
  'email',
  'phone',
  'proxy_ref',
  'homepage_url',
  'note',
] as const
export const FieldSemanticHintSchema = z.enum(FIELD_SEMANTIC_HINTS)
export type FieldSemanticHint = z.infer<typeof FieldSemanticHintSchema>

export const SharePolicySchema = z.enum(['allow', 'warn', 'exclusive'])
export type SharePolicy = z.infer<typeof SharePolicySchema>

export const EntityRefTargetFilterSchema = z.strictObject({
  capabilities: z.array(z.string().min(1).max(96)).max(16).default([]),
  entityTypes: z.array(EntityTypeIdSchema).max(32).default([]),
})
export type EntityRefTargetFilter = z.infer<typeof EntityRefTargetFilterSchema>

export const EntityRefFieldConfigSchema = z.strictObject({
  cardinality: z.enum(['one', 'many']).default('one'),
  filter: EntityRefTargetFilterSchema.default({ capabilities: [], entityTypes: [] }),
  sharePolicy: SharePolicySchema.default('allow'),
})
export type EntityRefFieldConfig = z.infer<typeof EntityRefFieldConfigSchema>

export const SelectOptionDefinitionSchema = z.strictObject({
  value: lineText.trim().min(1).max(64),
  label: lineText.trim().min(1).max(80),
  tone: SemanticToneSchema.default('neutral'),
})
export type SelectOptionDefinition = z.infer<typeof SelectOptionDefinitionSchema>

export function isSecretFieldType(type: AccountFieldType): boolean {
  return type === 'secret' || type === 'totp'
}

export function isUniqueEligibleFieldType(type: AccountFieldType): boolean {
  return (
    type === 'text' ||
    type === 'number' ||
    type === 'select' ||
    type === 'url' ||
    type === 'datetime'
  )
}

export const FieldDefinitionSchema = z
  .strictObject({
    id: z.uuid(),
    key: z
      .string()
      .trim()
      .min(1, '字段内部代号不能为空')
      .max(64, '字段内部代号最多 64 个字符')
      .regex(
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/,
        '字段内部代号仅允许英文字母、数字、下划线或连字符（如 username、2fa）',
      ),
    label: lineText
      .trim()
      .min(1, '请填写字段显示名称')
      .max(80, '字段显示名称最多 80 个字符'),
    type: AccountFieldTypeSchema,
    required: z.boolean().default(false),
    placeholder: lineText.max(160, '占位提示最多 160 个字符').default(''),
    copyable: z.boolean().default(true),
    semanticHint: FieldSemanticHintSchema.default('none'),
    pattern: lineText.max(256, '正则表达式最多 256 个字符').nullable().default(null),
    unit: lineText.trim().max(24, '数值单位最多 24 个字符').nullable().default(null),
    options: z
      .array(SelectOptionDefinitionSchema)
      .max(100, '单字段最多 100 个选项')
      .default([]),
    entityRefConfig: EntityRefFieldConfigSchema.nullable().default(null),
  })
  .superRefine((field, ctx) => {
    if (field.pattern !== null && field.pattern.length > 0) {
      try {
        new RegExp(field.pattern, 'u')
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['pattern'],
          message: `字段「${field.label}」的正则表达式语法无效，请检查括号或转义符`,
        })
      }
    }
    if (field.type === 'select' || field.type === 'multi_select') {
      if (field.options.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['options'],
          message: `字段「${field.label}」为选项类型，请至少添加 1 个可选项`,
        })
      }
      const seen = new Set<string>()
      for (const option of field.options) {
        if (seen.has(option.value)) {
          ctx.addIssue({
            code: 'custom',
            path: ['options'],
            message: `字段「${field.label}」中存在重复选项「${option.label || option.value}」`,
          })
          break
        }
        seen.add(option.value)
      }
    }
    if (field.type === 'entity_ref' && field.entityRefConfig === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['entityRefConfig'],
        message: `字段「${field.label}」缺少跨插件关联规则配置`,
      })
    }
  })
export type FieldDefinition = z.infer<typeof FieldDefinitionSchema>
export type FieldDefinitionInput = z.input<typeof FieldDefinitionSchema>

export const PlatformStatusOptionSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/),
  label: lineText.trim().min(1).max(64),
  tone: SemanticToneSchema,
})
export type PlatformStatusOption = z.infer<typeof PlatformStatusOptionSchema>

export const PlatformDisplayRuleSchema = z.strictObject({
  titleFieldId: z.uuid(),
  subtitleFieldId: z.uuid().nullable().default(null),
  uniqueFieldIds: z.array(z.uuid()).max(8).default([]),
  summaryFieldIds: z.array(z.uuid()).max(6).default([]),
})
export type PlatformDisplayRule = z.infer<typeof PlatformDisplayRuleSchema>

function validatePlatformInvariants(
  platform: {
    fields: FieldDefinition[]
    displayRule: PlatformDisplayRule
    statusOptions: PlatformStatusOption[]
    defaultStatusCode: string
  },
  ctx: z.RefinementCtx,
): void {
  const byId = new Map<string, FieldDefinition>()
  const seenKeys = new Set<string>()
  for (const field of platform.fields) {
    if (byId.has(field.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: `Duplicate field id: ${field.id}`,
      })
      return
    }
    const lowerKey = field.key.toLowerCase()
    if (seenKeys.has(lowerKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: `Duplicate field key: ${field.key}`,
      })
      return
    }
    byId.set(field.id, field)
    seenKeys.add(lowerKey)
  }

  const titleField = byId.get(platform.displayRule.titleFieldId)
  if (!titleField) {
    ctx.addIssue({
      code: 'custom',
      path: ['displayRule', 'titleFieldId'],
      message: 'titleFieldId must reference a defined field',
    })
  } else if (isSecretFieldType(titleField.type)) {
    ctx.addIssue({
      code: 'custom',
      path: ['displayRule', 'titleFieldId'],
      message: 'Secret fields cannot be used as the public primary title',
    })
  }

  if (platform.displayRule.subtitleFieldId !== null) {
    const subtitle = byId.get(platform.displayRule.subtitleFieldId)
    if (!subtitle) {
      ctx.addIssue({
        code: 'custom',
        path: ['displayRule', 'subtitleFieldId'],
        message: 'subtitleFieldId must reference a defined field',
      })
    } else if (isSecretFieldType(subtitle.type)) {
      ctx.addIssue({
        code: 'custom',
        path: ['displayRule', 'subtitleFieldId'],
        message: 'Secret fields cannot be used as the public subtitle',
      })
    }
  }

  if (
    new Set(platform.displayRule.uniqueFieldIds).size !==
    platform.displayRule.uniqueFieldIds.length
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['displayRule', 'uniqueFieldIds'],
      message: 'Duplicate field in uniqueFieldIds',
    })
  }
  for (const fieldId of platform.displayRule.uniqueFieldIds) {
    const field = byId.get(fieldId)
    if (!field || !isUniqueEligibleFieldType(field.type)) {
      ctx.addIssue({
        code: 'custom',
        path: ['displayRule', 'uniqueFieldIds'],
        message: 'Unique key fields must be non-secret scalar fields',
      })
      break
    }
  }

  if (
    new Set(platform.displayRule.summaryFieldIds).size !==
    platform.displayRule.summaryFieldIds.length
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['displayRule', 'summaryFieldIds'],
      message: 'Duplicate field in summaryFieldIds',
    })
  }
  for (const fieldId of platform.displayRule.summaryFieldIds) {
    const field = byId.get(fieldId)
    if (!field || isSecretFieldType(field.type)) {
      ctx.addIssue({
        code: 'custom',
        path: ['displayRule', 'summaryFieldIds'],
        message: 'Public summary fields must exist and cannot be secret/totp',
      })
      break
    }
  }

  const seenStatuses = new Set<string>()
  for (const status of platform.statusOptions) {
    if (seenStatuses.has(status.code)) {
      ctx.addIssue({
        code: 'custom',
        path: ['statusOptions'],
        message: `Duplicate status code: ${status.code}`,
      })
      return
    }
    seenStatuses.add(status.code)
  }
  if (!seenStatuses.has(platform.defaultStatusCode)) {
    ctx.addIssue({
      code: 'custom',
      path: ['defaultStatusCode'],
      message: 'defaultStatusCode must exist in statusOptions',
    })
  }
}

const PlatformSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/)

export const PlatformInputSchema = z
  .strictObject({
    id: z.uuid().optional(),
    slug: PlatformSlugSchema,
    name: lineText.trim().min(1).max(64),
    iconKey: PlatformIconKeySchema.default('globe'),
    accentTone: SemanticToneSchema.default('neutral'),
    fields: z.array(FieldDefinitionSchema).min(1).max(50),
    displayRule: PlatformDisplayRuleSchema,
    statusOptions: z.array(PlatformStatusOptionSchema).min(1).max(20),
    defaultStatusCode: z.string().trim().min(1).max(48),
    expectedRevision: z.string().min(1).max(128).optional(),
    confirmRemovedFieldIds: z.array(z.uuid()).max(50).default([]),
  })
  .superRefine(validatePlatformInvariants)
export type PlatformInput = z.input<typeof PlatformInputSchema>

export const PlatformDefinitionSchema = z
  .strictObject({
    id: z.uuid(),
    slug: PlatformSlugSchema,
    name: lineText.trim().min(1).max(64),
    iconKey: PlatformIconKeySchema,
    accentTone: SemanticToneSchema,
    fields: z.array(FieldDefinitionSchema).min(1).max(50),
    displayRule: PlatformDisplayRuleSchema,
    statusOptions: z.array(PlatformStatusOptionSchema).min(1).max(20),
    defaultStatusCode: z.string().trim().min(1).max(48),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
    revision: z.string().min(1).max(128),
  })
  .superRefine(validatePlatformInvariants)
export type PlatformDefinition = z.infer<typeof PlatformDefinitionSchema>

export const AccountFieldValueSchema = z.union([
  z.string().max(8192),
  z.boolean(),
  z.array(lineText.trim().min(1).max(64)).max(100),
  EntityRefRecordSchema,
  z.array(EntityRefRecordSchema).max(20),
  z.null(),
])
export type AccountFieldValue = z.infer<typeof AccountFieldValueSchema>

export const AccountEntityRecordSchema = z.strictObject({
  id: z.uuid(),
  platformId: z.uuid(),
  statusCode: z.string().trim().min(1).max(48),
  values: z.record(z.uuid(), AccountFieldValueSchema),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  revision: z.string().min(1).max(128),
})
export type AccountEntityRecord = z.infer<typeof AccountEntityRecordSchema>

export const ProfileBindingRecordSchema = z.strictObject({
  windowId: z.uuid(),
  accountId: z.uuid(),
  boundAt: IsoTimestampSchema,
  bindingRevision: z.uuid(),
})
export type ProfileBindingRecord = z.infer<typeof ProfileBindingRecordSchema>

const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/
const BASE32_TOTP_PATTERN = /^[A-Z2-7]+=*$/
const EMAIL_BASIC_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function extractRawTotpCandidate(
  raw: string,
): { candidate: string } | { uriError: string } {
  const trimmed = raw.trim()
  if (/^otpauth:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const secretParam = parsed.searchParams.get('secret')?.trim()
      if (!secretParam) {
        return { uriError: 'otpauth:// 链接中缺少 secret 参数' }
      }
      return { candidate: secretParam }
    } catch {
      return { uriError: 'otpauth:// 二步验证链接格式无法解析' }
    }
  }
  return { candidate: trimmed }
}

export function normalizeTotpSecret(raw: string): string | null {
  const extracted = extractRawTotpCandidate(raw)
  if ('uriError' in extracted) return null
  const cleaned = extracted.candidate.replace(/[\s-]+/g, '').toUpperCase()
  if (cleaned.length < 8 || cleaned.length > 256) return null
  if (!BASE32_TOTP_PATTERN.test(cleaned)) return null
  return cleaned
}

export function explainTotpSecretError(fieldLabel: string, raw: string): string {
  const extracted = extractRawTotpCandidate(raw)
  if ('uriError' in extracted) {
    return `「${fieldLabel}」${extracted.uriError}`
  }
  const cleaned = extracted.candidate.replace(/[\s-]+/g, '').toUpperCase()
  if (/[0189]/.test(cleaned)) {
    return `「${fieldLabel}」包含无效数字（Base32 仅支持字母 A–Z 与数字 2–7，不支持 0、1、8、9）`
  }
  if (!/^[A-Z2-7=]*$/.test(cleaned)) {
    return `「${fieldLabel}」包含非法字符，请输入有效的 Base32 密钥或粘贴完整 otpauth:// 链接`
  }
  if (cleaned.replace(/=+$/g, '').length < 8) {
    return `「${fieldLabel}」密钥长度过短（至少需 8 位有效 Base32 字符）`
  }
  if (cleaned.length > 256) {
    return `「${fieldLabel}」密钥长度超出上限（最多 256 位）`
  }
  return `「${fieldLabel}」Base32 密钥格式不正确（填充符 = 仅能位于末尾）`
}

export function matchesEntityFilter(
  ref: EntityRefRecord,
  filter: EntityRefTargetFilter,
): boolean {
  const capOk =
    filter.capabilities.length === 0 ||
    filter.capabilities.includes(ref.pointer.capability)
  const typeOk =
    filter.entityTypes.length === 0 || filter.entityTypes.includes(ref.pointer.entityType)
  return capOk && typeOk
}

export type FieldValidationIssue = {
  fieldId: string
  fieldKey: string
  fieldLabel: string
  message: string
}

/**
 * Deterministic, zero-hardcode value validator and normalizer shared by the
 * plugin process and desktop UI forms.
 */
export function validatePlatformAccountValues(
  platform: PlatformDefinition,
  rawValues: Record<string, unknown>,
):
  | { ok: true; values: Record<string, AccountFieldValue> }
  | { ok: false; issues: FieldValidationIssue[] } {
  const issues: FieldValidationIssue[] = []
  const normalized: Record<string, AccountFieldValue> = {}

  for (const field of platform.fields) {
    const raw = rawValues[field.id]
    const fail = (message: string) => {
      issues.push({
        fieldId: field.id,
        fieldKey: field.key,
        fieldLabel: field.label,
        message,
      })
    }

    switch (field.type) {
      case 'text': {
        const str = raw == null ? '' : typeof raw === 'string' ? raw.trim() : null
        if (str === null || !lineText.safeParse(str).success) {
          fail(`「${field.label}」包含不支持的控制字符`)
          break
        }
        if (str.length > 2048) {
          fail(`「${field.label}」长度超出上限（最多 2048 个字符）`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请填写「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        if (field.semanticHint === 'email' && !EMAIL_BASIC_PATTERN.test(str)) {
          fail(`「${field.label}」邮箱格式不正确（示例：name@example.com）`)
          break
        }
        if (field.pattern && !new RegExp(field.pattern, 'u').test(str)) {
          fail(`「${field.label}」输入内容不符合格式规则（正则：${field.pattern}）`)
          break
        }
        normalized[field.id] = str
        break
      }
      case 'secret': {
        // Preserve leading/trailing spaces in passwords if user entered them; only null/empty means unset.
        const str = raw == null ? '' : typeof raw === 'string' ? raw : null
        if (str === null || !lineText.safeParse(str).success) {
          fail(`「${field.label}」包含不支持的控制字符`)
          break
        }
        if (str.length > 4096) {
          fail(`「${field.label}」长度超出上限（最多 4096 个字符）`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请填写「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        normalized[field.id] = str
        break
      }
      case 'totp': {
        const str = raw == null ? '' : typeof raw === 'string' ? raw.trim() : null
        if (str === null) {
          fail(`「${field.label}」必须为文本密钥`)
          break
        }
        if (str === '') {
          if (field.required) {
            fail(`请填写「${field.label}」（支持 Base32 密钥或 otpauth:// 链接）`)
          } else {
            normalized[field.id] = null
          }
          break
        }
        const cleaned = normalizeTotpSecret(str)
        if (!cleaned) {
          fail(explainTotpSecretError(field.label, str))
          break
        }
        normalized[field.id] = cleaned
        break
      }
      case 'textarea': {
        const str = raw == null ? '' : typeof raw === 'string' ? raw.trim() : null
        if (str === null || !multilineText.safeParse(str).success) {
          fail(`「${field.label}」包含不支持的控制字符`)
          break
        }
        if (str.length > 8192) {
          fail(`「${field.label}」长度超出上限（最多 8192 个字符）`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请填写「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        normalized[field.id] = str
        break
      }
      case 'number': {
        const str =
          raw == null
            ? ''
            : typeof raw === 'number' && Number.isFinite(raw)
              ? String(raw)
              : typeof raw === 'string'
                ? raw.trim()
                : null
        if (str === null) {
          fail(`「${field.label}」必须填写有效数字`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请填写「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        if (!DECIMAL_PATTERN.test(str) || str.length > 24) {
          fail(
            `「${field.label}」需为合法十进制数字（整数或最多 6 位小数，如 100 或 19.99）`,
          )
          break
        }
        normalized[field.id] = str
        break
      }
      case 'boolean': {
        if (raw == null || raw === '') {
          if (field.required) fail(`请确认「${field.label}」开关状态`)
          else normalized[field.id] = false
          break
        }
        if (typeof raw !== 'boolean') {
          fail(`「${field.label}」必须为开关布尔值`)
          break
        }
        normalized[field.id] = raw
        break
      }
      case 'select': {
        const str = raw == null ? '' : typeof raw === 'string' ? raw.trim() : null
        if (str === null) {
          fail(`「${field.label}」选项格式无效`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请选择「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        if (!field.options.some((opt) => opt.value === str)) {
          fail(
            `「${field.label}」当前值「${str}」不在可选列表中（可选：${field.options.map((o) => o.label).join('、')}）`,
          )
          break
        }
        normalized[field.id] = str
        break
      }
      case 'multi_select': {
        const arr = raw == null ? [] : Array.isArray(raw) ? raw : null
        if (arr === null || arr.some((item) => typeof item !== 'string')) {
          fail(`「${field.label}」多选列表格式无效`)
          break
        }
        const unique = [...new Set(arr.map((item) => item.trim()).filter(Boolean))]
        if (unique.length === 0) {
          if (field.required) fail(`请为「${field.label}」至少勾选 1 个选项`)
          else normalized[field.id] = []
          break
        }
        const allowed = new Set(field.options.map((opt) => opt.value))
        const invalidOpt = unique.find((item) => !allowed.has(item))
        if (invalidOpt !== undefined) {
          fail(`「${field.label}」包含未定义的选项「${invalidOpt}」`)
          break
        }
        normalized[field.id] = unique
        break
      }
      case 'url': {
        const str = raw == null ? '' : typeof raw === 'string' ? raw.trim() : null
        if (str === null) {
          fail(`「${field.label}」网址格式无效`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请填写「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        const candidate = /^https?:\/\//i.test(str) ? str : `https://${str}`
        let parsedUrl: URL
        try {
          parsedUrl = new URL(candidate)
        } catch {
          fail(`「${field.label}」网址格式不正确（示例：https://example.com）`)
          break
        }
        if (!parsedUrl.hostname.includes('.')) {
          fail(`「${field.label}」网址格式不正确（示例：https://example.com）`)
          break
        }
        if (parsedUrl.username || parsedUrl.password) {
          fail(`「${field.label}」链接中禁止内嵌账号密码（user:pass@host）`)
          break
        }
        if (!SafeHttpUrlSchema.safeParse(candidate).success) {
          fail(`「${field.label}」仅支持安全的 http:// 或 https:// 网址`)
          break
        }
        normalized[field.id] = candidate
        break
      }
      case 'datetime': {
        const str = raw == null ? '' : typeof raw === 'string' ? raw.trim() : null
        if (str === null) {
          fail(`「${field.label}」日期时间格式无效`)
          break
        }
        if (str === '') {
          if (field.required) fail(`请填写「${field.label}」`)
          else normalized[field.id] = null
          break
        }
        const parsedMs = Date.parse(str)
        if (Number.isNaN(parsedMs)) {
          fail(`「${field.label}」无法识别为有效日期时间（示例：2026-12-01 12:00）`)
          break
        }
        normalized[field.id] = new Date(parsedMs).toISOString()
        break
      }
      case 'entity_ref': {
        const cfg = field.entityRefConfig ?? {
          cardinality: 'one' as const,
          filter: { capabilities: [], entityTypes: [] },
          sharePolicy: 'allow' as const,
        }
        if (cfg.cardinality === 'one') {
          if (raw == null) {
            if (field.required) fail(`请为「${field.label}」选择一个关联项`)
            else normalized[field.id] = null
            break
          }
          const parsed = EntityRefRecordSchema.safeParse(raw)
          if (!parsed.success) {
            fail(`「${field.label}」所选关联项数据不完整，请重新选择`)
            break
          }
          if (!matchesEntityFilter(parsed.data, cfg.filter)) {
            fail(`「${field.label}」所选实体类型不在当前字段允许的关联范围内`)
            break
          }
          normalized[field.id] = parsed.data
        } else {
          const arr = raw == null ? [] : Array.isArray(raw) ? raw : null
          if (arr === null || arr.length > 20) {
            fail(`「${field.label}」最多允许关联 20 个实体`)
            break
          }
          if (arr.length === 0) {
            if (field.required) fail(`请为「${field.label}」至少选择 1 个关联项`)
            else normalized[field.id] = []
            break
          }
          const records: EntityRefRecord[] = []
          const seenPointers = new Set<string>()
          let bad = false
          for (const item of arr) {
            const parsed = EntityRefRecordSchema.safeParse(item)
            if (!parsed.success || !matchesEntityFilter(parsed.data, cfg.filter)) {
              fail(`「${field.label}」中包含不满足关联类型约束的项，请移除后重试`)
              bad = true
              break
            }
            const key = `${parsed.data.pointer.pluginId}:${parsed.data.pointer.entityType}:${parsed.data.pointer.entityId}`
            if (!seenPointers.has(key)) {
              seenPointers.add(key)
              records.push(parsed.data)
            }
          }
          if (!bad) normalized[field.id] = records
        }
        break
      }
    }
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, values: normalized }
}

export function formatAccountFieldDisplay(
  field: FieldDefinition,
  value: AccountFieldValue | undefined,
): string | null {
  if (value === null || value === undefined) return null
  switch (field.type) {
    case 'secret':
    case 'totp':
      return typeof value === 'string' && value.length > 0 ? '••••••••' : null
    case 'boolean':
      return value === true ? '是' : '否'
    case 'select': {
      if (typeof value !== 'string' || !value) return null
      return field.options.find((opt) => opt.value === value)?.label ?? value
    }
    case 'multi_select': {
      if (!Array.isArray(value) || value.length === 0) return null
      const labels = value.map((item) => {
        if (typeof item !== 'string') return ''
        return field.options.find((opt) => opt.value === item)?.label ?? item
      })
      return labels.filter(Boolean).join(', ')
    }
    case 'number':
      if (typeof value !== 'string' || !value) return null
      return field.unit ? `${value} ${field.unit}` : value
    case 'entity_ref': {
      if (Array.isArray(value)) {
        const refs = value.filter(
          (entry): entry is EntityRefRecord =>
            typeof entry === 'object' && entry !== null && 'snapshot' in entry,
        )
        return refs.length > 0 ? refs.map((ref) => ref.snapshot.title).join(', ') : null
      }
      if (typeof value === 'object' && 'snapshot' in value) {
        return value.snapshot.title
      }
      return null
    }
    default:
      return typeof value === 'string' && value.trim().length > 0 ? value : null
  }
}

export function resolveAccountPrimaryTitle(
  platform: PlatformDefinition,
  record: Pick<AccountEntityRecord, 'id' | 'values'>,
): string {
  const titleField = platform.fields.find(
    (field) => field.id === platform.displayRule.titleFieldId,
  )
  if (titleField && !isSecretFieldType(titleField.type)) {
    const formatted = formatAccountFieldDisplay(titleField, record.values[titleField.id])
    if (formatted && formatted.trim().length > 0) return formatted.trim()
  }
  return `#${record.id.slice(0, 8)}`
}

export function resolveAccountSubtitle(
  platform: PlatformDefinition,
  record: Pick<AccountEntityRecord, 'values'>,
): string | null {
  if (!platform.displayRule.subtitleFieldId) return null
  const subtitleField = platform.fields.find(
    (field) => field.id === platform.displayRule.subtitleFieldId,
  )
  if (!subtitleField || isSecretFieldType(subtitleField.type)) return null
  return formatAccountFieldDisplay(subtitleField, record.values[subtitleField.id])
}

export function resolveAccountStatusBadge(
  platform: PlatformDefinition,
  statusCode: string,
): { code: string; label: string; tone: SemanticTone } {
  const matched = platform.statusOptions.find((option) => option.code === statusCode)
  if (matched) return matched
  return { code: statusCode, label: statusCode, tone: 'neutral' }
}

// --- RPC Schemas ---

export const PlatformListResultSchema = z.strictObject({
  platforms: z.array(PlatformDefinitionSchema).max(100),
  accountCounts: z.record(z.uuid(), z.number().int().nonnegative()),
  storageDurable: z.boolean(),
})
export type PlatformListResult = z.infer<typeof PlatformListResultSchema>

export const PlatformSaveResultSchema = z.strictObject({
  platform: PlatformDefinitionSchema,
  storageDurable: z.boolean(),
})
export type PlatformSaveResult = z.infer<typeof PlatformSaveResultSchema>

export const PlatformRemoveInputSchema = z.strictObject({
  platformId: z.uuid(),
  confirmDeleteAccounts: z.boolean().default(false),
})
export type PlatformRemoveInput = z.input<typeof PlatformRemoveInputSchema>

export const PlatformRemoveResultSchema = z.strictObject({
  removedPlatformId: z.uuid(),
  removedAccountCount: z.number().int().nonnegative(),
  storageDurable: z.boolean(),
})
export type PlatformRemoveResult = z.infer<typeof PlatformRemoveResultSchema>

export const AccountListInputSchema = z.strictObject({
  platformId: z.uuid().nullable().default(null),
  statusCode: z.string().trim().min(1).max(48).nullable().default(null),
  keyword: lineText.max(200).default(''),
  profileBindingState: z.enum(['all', 'bound', 'unbound']).default('all'),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(50).default(20),
  revision: z.string().min(1).max(128).optional(),
})
export type AccountListInput = z.input<typeof AccountListInputSchema>

export const AccountListResultSchema = z.strictObject({
  platforms: z.array(PlatformDefinitionSchema).max(100),
  items: z.array(AccountEntityRecordSchema).max(50),
  bindings: z.array(ProfileBindingRecordSchema).max(2000),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(50),
  revision: z.string().min(1).max(128),
  storageDurable: z.boolean(),
})
export type AccountListResult = z.infer<typeof AccountListResultSchema>

export const AccountSaveInputSchema = z.strictObject({
  id: z.uuid().optional(),
  platformId: z.uuid(),
  statusCode: z.string().trim().min(1).max(48).optional(),
  values: z.record(z.uuid(), z.unknown()),
  expectedRevision: z.string().min(1).max(128).optional(),
  confirmSharedEntities: z.boolean().default(false),
})
export type AccountSaveInput = z.input<typeof AccountSaveInputSchema>

export const SharedEntityConflictSchema = z.strictObject({
  fieldId: z.uuid(),
  fieldLabel: lineText.trim().min(1).max(80),
  entityTitle: lineText.trim().min(1).max(200),
  conflictingAccountIds: z.array(z.uuid()).min(1).max(50),
  conflictingAccountTitles: z.array(lineText.trim().min(1).max(200)).min(1).max(50),
})
export type SharedEntityConflict = z.infer<typeof SharedEntityConflictSchema>

export const AccountSaveResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('saved'),
    account: AccountEntityRecordSchema,
    storageDurable: z.boolean(),
  }),
  z.strictObject({
    outcome: z.literal('shared_entity_conflict'),
    conflicts: z.array(SharedEntityConflictSchema).min(1).max(20),
  }),
])
export type AccountSaveResult = z.infer<typeof AccountSaveResultSchema>

export const AccountBatchUpdateInputSchema = z.strictObject({
  accountIds: z.array(z.uuid()).min(1).max(500),
  statusCode: z.string().trim().min(1).max(48).optional(),
  entityFieldPatch: z
    .strictObject({
      platformId: z.uuid(),
      fieldId: z.uuid(),
      value: z.union([
        EntityRefRecordSchema,
        z.array(EntityRefRecordSchema).max(20),
        z.null(),
      ]),
      confirmSharedEntities: z.boolean().default(false),
    })
    .optional(),
})
export type AccountBatchUpdateInput = z.input<typeof AccountBatchUpdateInputSchema>

export const AccountBatchUpdateResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('updated'),
    updatedCount: z.number().int().nonnegative(),
    storageDurable: z.boolean(),
  }),
  z.strictObject({
    outcome: z.literal('shared_entity_conflict'),
    conflicts: z.array(SharedEntityConflictSchema).min(1).max(20),
  }),
])
export type AccountBatchUpdateResult = z.infer<typeof AccountBatchUpdateResultSchema>

export const AccountRemoveInputSchema = z.strictObject({
  accountIds: z.array(z.uuid()).min(1).max(500),
})

export const AccountRemoveResultSchema = z.strictObject({
  removedCount: z.number().int().nonnegative(),
  storageDurable: z.boolean(),
})
export type AccountRemoveResult = z.infer<typeof AccountRemoveResultSchema>

export const AccountTotpInputSchema = z.strictObject({
  accountId: z.uuid(),
  fieldId: z.uuid(),
})

export const AccountTotpResultSchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
  periodSeconds: z.number().int().positive(),
  remainingSeconds: z.number().int().min(1).max(60),
})
export type AccountTotpResult = z.infer<typeof AccountTotpResultSchema>

export const AccountTotpBatchInputSchema = z.strictObject({
  accountIds: z.array(z.uuid()).max(200).optional(),
})
export type AccountTotpBatchInput = z.input<typeof AccountTotpBatchInputSchema>

export const AccountTotpBatchEntrySchema = z.strictObject({
  accountId: z.uuid(),
  fieldId: z.uuid(),
  ok: z.boolean(),
  code: z
    .string()
    .regex(/^\d{6}$/)
    .nullable(),
  periodSeconds: z.number().int().positive(),
  remainingSeconds: z.number().int().min(1).max(60),
  error: lineText.max(200).nullable(),
})
export type AccountTotpBatchEntry = z.infer<typeof AccountTotpBatchEntrySchema>

export const AccountTotpBatchResultSchema = z.strictObject({
  items: z.array(AccountTotpBatchEntrySchema).max(1000),
})
export type AccountTotpBatchResult = z.infer<typeof AccountTotpBatchResultSchema>

export const AccountTemplateInputSchema = z.strictObject({
  platformId: z.uuid(),
  format: z.enum(['csv', 'xlsx']),
})

export const AccountImportInputSchema = z
  .strictObject({
    platformId: z.uuid(),
    filename: lineText.trim().min(1).max(255),
    text: z.string().max(524_288).optional(),
    base64: z.string().max(700_000).optional(),
  })
  .refine((input) => (input.text !== undefined) !== (input.base64 !== undefined), {
    message: 'Provide either text or base64 content',
  })
export type AccountImportInput = z.input<typeof AccountImportInputSchema>

export const AccountImportReportSchema = z.strictObject({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z
    .array(
      z.strictObject({
        row: z.number().int().positive(),
        message: lineText.min(1).max(300),
      }),
    )
    .max(50),
  storageDurable: z.boolean(),
})
export type AccountImportReport = z.infer<typeof AccountImportReportSchema>

export const AccountExportInputSchema = z.strictObject({
  platformId: z.uuid(),
  accountIds: z.array(z.uuid()).max(2000).optional(),
  includeSecrets: z.boolean().default(false),
  format: z.enum(['csv', 'xlsx']),
})
export type AccountExportInput = z.input<typeof AccountExportInputSchema>

export const AccountFilePayloadSchema = z.strictObject({
  filename: lineText.trim().min(1).max(255),
  mimeType: z.string().min(1).max(128),
  base64: z.string().max(2_000_000),
})
export type AccountFilePayload = z.infer<typeof AccountFilePayloadSchema>

export const AccountProfileBindInputSchema = z.strictObject({
  accountId: z.uuid(),
  windowId: z.uuid(),
  confirmDuplicates: z.boolean().default(false),
})
export type AccountProfileBindInput = z.input<typeof AccountProfileBindInputSchema>

export const AccountProfileBindResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('bound'),
    binding: ProfileBindingRecordSchema,
    storageDurable: z.boolean(),
  }),
  z.strictObject({
    outcome: z.literal('duplicate_account'),
    duplicateWindowIds: z.array(z.uuid()).min(1).max(200),
  }),
])
export type AccountProfileBindResult = z.infer<typeof AccountProfileBindResultSchema>

export const AccountBindingsListResultSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      binding: ProfileBindingRecordSchema,
      summary: EntitySummarySchema,
    }),
  ),
  storageDurable: z.boolean(),
})
export type AccountBindingsListResult = z.infer<typeof AccountBindingsListResultSchema>

export const AccountProfileUnbindInputSchema = z.strictObject({
  windowId: z.uuid(),
})

export const AccountProfileUnbindResultSchema = z.strictObject({
  windowId: z.uuid(),
  unbound: z.boolean(),
  storageDurable: z.boolean(),
})
export type AccountProfileUnbindResult = z.infer<typeof AccountProfileUnbindResultSchema>

export const AccountRuntimeResolveInputSchema = z
  .strictObject({
    accountId: z.uuid().optional(),
    windowId: z.uuid().optional(),
    fieldIds: z.array(z.uuid()).max(50).optional(),
  })
  .refine((input) => (input.accountId !== undefined) !== (input.windowId !== undefined), {
    message: 'Specify exactly one of accountId or windowId',
  })

export const ACCOUNT_POOL_PUBLIC_METHODS = [
  ...ENTITY_PROVIDER_METHODS,
  'accountPool.platforms.list',
  'accountPool.platforms.save',
  'accountPool.platforms.remove',
  'accountPool.accounts.list',
  'accountPool.accounts.get',
  'accountPool.accounts.save',
  'accountPool.accounts.batchUpdate',
  'accountPool.accounts.remove',
  'accountPool.accounts.totp',
  'accountPool.accounts.totpBatch',
  'accountPool.accounts.template',
  'accountPool.accounts.import',
  'accountPool.accounts.export',
  'accountPool.bindings.list',
  'accountPool.bindings.bind',
  'accountPool.bindings.unbind',
  'accountPool.runtime.resolveAccount',
] as const
