import { z } from 'zod'
import {
  ENTITY_PROVIDER_METHODS,
  EntityRefRecordSchema,
  IsoTimestampSchema,
  SemanticToneSchema,
} from './entity-ref.js'

const lineText = z
  .string()
  .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'Contains invalid control characters')

export const VIRTUAL_CARD_CAPABILITY = 'virtual.card'
export const VIRTUAL_CARD_ENTITY_TYPE = 'virtual.card'

export function normalizeCardNumber(raw: string): string | null {
  const digits = raw.replace(/[\s-]+/g, '')
  if (!/^\d{12,19}$/.test(digits)) return null
  return digits
}

export function extractCardBin(cardNumber: string): string {
  return cardNumber.slice(0, 6)
}

export function normalizeCardExpiry(raw: string): string | null {
  const trimmed = raw.trim()
  // Accept MM/YY, M/YY, MM/YYYY, YYYY-MM, MM-YY
  const slashMatch = /^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/.exec(trimmed)
  if (slashMatch) {
    const month = Number.parseInt(slashMatch[1]!, 10)
    if (month < 1 || month > 12) return null
    const yearToken = slashMatch[2]!
    const yy = yearToken.length === 4 ? yearToken.slice(2) : yearToken
    return `${String(month).padStart(2, '0')}/${yy}`
  }
  const isoMatch = /^(\d{4})\s*-\s*(\d{1,2})$/.exec(trimmed)
  if (isoMatch) {
    const month = Number.parseInt(isoMatch[2]!, 10)
    if (month < 1 || month > 12) return null
    return `${String(month).padStart(2, '0')}/${isoMatch[1]!.slice(2)}`
  }
  return null
}

export function isVirtualCardExpired(expiry: string, now: Date = new Date()): boolean {
  const match = /^(\d{2})\/(\d{2})$/.exec(expiry)
  if (!match) return false
  const month = Number.parseInt(match[1]!, 10)
  const year = 2000 + Number.parseInt(match[2]!, 10)
  const curYear = now.getUTCFullYear()
  const curMonth = now.getUTCMonth() + 1
  return year < curYear || (year === curYear && month < curMonth)
}

export function normalizeCountryText(raw: string): string {
  const trimmed = raw.trim()
  return /^[a-zA-Z]{2,3}$/.test(trimmed) ? trimmed.toUpperCase() : trimmed
}

// --- Business Status Emoji Tags (Internal Field) ---

export const VirtualCardBusinessTagSchema = z.strictObject({
  id: z.string().min(1).max(64),
  emoji: lineText.trim().min(1).max(16),
  label: lineText.trim().min(1).max(40),
  tone: SemanticToneSchema.default('neutral'),
})
export type VirtualCardBusinessTag = z.infer<typeof VirtualCardBusinessTagSchema>

export const DEFAULT_VIRTUAL_CARD_BUSINESS_TAGS: readonly VirtualCardBusinessTag[] = [
  { id: 'ok', emoji: '👍', label: '可用', tone: 'success' },
  { id: 'fav', emoji: '💗', label: '常用', tone: 'info' },
  { id: 'hot', emoji: '🔥', label: '主力', tone: 'warning' },
  { id: 'pending', emoji: '⏳', label: '待测', tone: 'neutral' },
  { id: 'bound', emoji: '💰', label: '已绑', tone: 'info' },
  { id: 'risk', emoji: '⚠️', label: '风控', tone: 'warning' },
  { id: 'declined', emoji: '❌', label: '拒付', tone: 'danger' },
  { id: 'cooldown', emoji: '🧊', label: '冷却', tone: 'neutral' },
]

export function parseCustomBusinessTagInput(
  raw: string,
): { emoji: string; label: string } | null {
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  const leadingEmoji =
    /^((?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\uFE0F|\u200D(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}))*)\s*(.*)$/u.exec(
      cleaned,
    )
  if (leadingEmoji) {
    const emoji = leadingEmoji[1]!.slice(0, 16)
    const rest = leadingEmoji[2]!.trim()
    return {
      emoji,
      label: (rest || emoji).slice(0, 40),
    }
  }
  return {
    emoji: '🏷️',
    label: cleaned.slice(0, 40),
  }
}

// --- Card Input & Record Schemas ---

const CardNumberTransformSchema = lineText
  .trim()
  .min(12)
  .max(32)
  .transform((val, ctx) => {
    const normalized = normalizeCardNumber(val)
    if (!normalized) {
      ctx.addIssue({
        code: 'custom',
        message: '卡号必须为 12 至 19 位数字',
      })
      return z.NEVER
    }
    return normalized
  })

const ExpiryTransformSchema = lineText
  .trim()
  .min(3)
  .max(16)
  .transform((val, ctx) => {
    const normalized = normalizeCardExpiry(val)
    if (!normalized) {
      ctx.addIssue({
        code: 'custom',
        message: '有效期格式无效（示例：01/31）',
      })
      return z.NEVER
    }
    return normalized
  })

const OptionalCvvSchema = lineText
  .trim()
  .max(8)
  .default('')
  .refine((val) => val === '' || /^\d{3,4}$/.test(val), {
    message: '安全码 CVV 留空或填写 3 至 4 位数字',
  })

export const VirtualCardInputSchema = z.strictObject({
  id: z.uuid().optional(),
  fullName: lineText.trim().max(160).default(''),
  firstName: lineText.trim().max(100).default(''),
  lastName: lineText.trim().max(100).default(''),
  phone: lineText.trim().max(64).default(''),
  email: lineText.trim().max(254).default(''),
  country: lineText
    .trim()
    .max(64)
    .default('')
    .transform((v) => normalizeCountryText(v)),
  state: lineText.trim().max(120).default(''),
  city: lineText.trim().max(120).default(''),
  address1: lineText.trim().max(240).default(''),
  postalCode: lineText.trim().max(32).default(''),
  cardholder: lineText.trim().max(160).default(''),
  cardNumber: CardNumberTransformSchema,
  expiry: ExpiryTransformSchema,
  cvv: OptionalCvvSchema,
  note: lineText.trim().max(500).default(''),
  businessTagIds: z.array(z.string().min(1).max(64)).max(20).optional(),
  accountRefs: z.array(EntityRefRecordSchema).max(20).optional(),
  expectedRevision: z.string().min(1).max(128).optional(),
})
export type VirtualCardInput = z.input<typeof VirtualCardInputSchema>
export type NormalizedVirtualCardInput = z.infer<typeof VirtualCardInputSchema>

export const VirtualCardRecordSchema = z.strictObject({
  id: z.uuid(),
  cardBin: z.string().regex(/^\d{6}$/),
  cardNumber: z.string().regex(/^\d{12,19}$/),
  expiry: z.string().regex(/^\d{2}\/\d{2}$/),
  cvv: z.string().max(4),
  cardholder: lineText.max(160),
  fullName: lineText.max(160),
  firstName: lineText.max(100),
  lastName: lineText.max(100),
  phone: lineText.max(64),
  email: lineText.max(254),
  country: lineText.max(64),
  state: lineText.max(120),
  city: lineText.max(120),
  address1: lineText.max(240),
  postalCode: lineText.max(32),
  note: lineText.max(500),
  businessTagIds: z.array(z.string().min(1).max(64)).max(20).default([]),
  accountRefs: z.array(EntityRefRecordSchema).max(20).default([]),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  revision: z.string().min(1).max(128),
})
export type VirtualCardRecord = z.infer<typeof VirtualCardRecordSchema>

export const VirtualCardProfileBindingSchema = z.strictObject({
  id: z.uuid(),
  cardId: z.uuid(),
  profileId: z.uuid(),
  boundAt: IsoTimestampSchema,
})
export type VirtualCardProfileBinding = z.infer<typeof VirtualCardProfileBindingSchema>

export type VirtualCardFieldKey =
  | 'fullName'
  | 'firstName'
  | 'lastName'
  | 'phone'
  | 'email'
  | 'country'
  | 'state'
  | 'city'
  | 'address1'
  | 'postalCode'
  | 'cardholder'
  | 'cardNumber'
  | 'expiry'
  | 'cvv'
  | 'note'

const KEY_ALIASES: Record<string, VirtualCardFieldKey> = {
  姓名: 'fullName',
  全名: 'fullName',
  fullname: 'fullName',
  name: 'fullName',
  firstname: 'firstName',
  first: 'firstName',
  givenname: 'firstName',
  fname: 'firstName',
  名字: 'firstName',
  名子: 'firstName',
  首名: 'firstName',
  名: 'firstName',
  lastname: 'lastName',
  last: 'lastName',
  surname: 'lastName',
  familyname: 'lastName',
  lname: 'lastName',
  姓氏: 'lastName',
  姓: 'lastName',
  手机: 'phone',
  手机号: 'phone',
  电话: 'phone',
  联系电话: 'phone',
  phone: 'phone',
  phonenumber: 'phone',
  tel: 'phone',
  mobile: 'phone',
  邮箱: 'email',
  电子邮箱: 'email',
  邮件: 'email',
  email: 'email',
  mail: 'email',
  国家: 'country',
  国家地区: 'country',
  国家代码: 'country',
  country: 'country',
  countrycode: 'country',
  iso: 'country',
  isocode: 'country',
  州省: 'state',
  省州: 'state',
  州: 'state',
  省: 'state',
  省份: 'state',
  地区: 'state',
  state: 'state',
  province: 'state',
  region: 'state',
  county: 'state',
  城市: 'city',
  市: 'city',
  city: 'city',
  town: 'city',
  地址1: 'address1',
  地址: 'address1',
  详细地址: 'address1',
  街道: 'address1',
  街道地址: 'address1',
  address1: 'address1',
  address: 'address1',
  addressline1: 'address1',
  street: 'address1',
  邮编: 'postalCode',
  邮政编码: 'postalCode',
  zip: 'postalCode',
  zipcode: 'postalCode',
  postalcode: 'postalCode',
  postcode: 'postalCode',
  持卡人: 'cardholder',
  持卡人姓名: 'cardholder',
  卡主: 'cardholder',
  cardholder: 'cardholder',
  cardholdername: 'cardholder',
  holder: 'cardholder',
  nameoncard: 'cardholder',
  卡号: 'cardNumber',
  银行卡号: 'cardNumber',
  虚拟卡号: 'cardNumber',
  cardnumber: 'cardNumber',
  cardno: 'cardNumber',
  card: 'cardNumber',
  pan: 'cardNumber',
  有效期: 'expiry',
  到期: 'expiry',
  到期日: 'expiry',
  到期年月: 'expiry',
  到期时间: 'expiry',
  有效期限: 'expiry',
  截止日期: 'expiry',
  expiry: 'expiry',
  exp: 'expiry',
  expdate: 'expiry',
  expiration: 'expiry',
  expirydate: 'expiry',
  validthru: 'expiry',
  validuntil: 'expiry',
  安全码: 'cvv',
  安全代码: 'cvv',
  cvv: 'cvv',
  cvc: 'cvv',
  cvv2: 'cvv',
  csc: 'cvv',
  cid: 'cvv',
  cvn: 'cvv',
  备注: 'note',
  说明: 'note',
  note: 'note',
  remark: 'note',
  memo: 'note',
}

type CardMetaFieldKey = 'brand' | 'cardType' | 'level' | 'issuer'

const ADDRESS2_ALIASES = new Set([
  '地址2',
  '补充地址',
  'address2',
  'addressline2',
  'apt',
  'suite',
])

const CARD_META_ALIASES: Record<string, CardMetaFieldKey> = {
  品牌: 'brand',
  卡品牌: 'brand',
  卡组织: 'brand',
  发卡组织: 'brand',
  brand: 'brand',
  cardbrand: 'brand',
  network: 'brand',
  scheme: 'brand',
  类型: 'cardType',
  卡类型: 'cardType',
  卡片类型: 'cardType',
  type: 'cardType',
  cardtype: 'cardType',
  等级: 'level',
  卡等级: 'level',
  级别: 'level',
  level: 'level',
  tier: 'level',
  cardlevel: 'level',
  发卡行: 'issuer',
  发卡银行: 'issuer',
  发卡机构: 'issuer',
  银行: 'issuer',
  issuer: 'issuer',
  bank: 'issuer',
  issuingbank: 'issuer',
  bankname: 'issuer',
}

const COUNTRY_CODE_LABELS = new Set(['国家代码', 'countrycode', 'iso', 'isocode'])

function normalizeFieldLabel(rawLabel: string): string {
  return rawLabel
    .trim()
    .toLowerCase()
    .replace(/[\s_/\-()（）·.]+/g, '')
}

function isCountryCodeLabel(cleaned: string): boolean {
  return COUNTRY_CODE_LABELS.has(cleaned)
}

export function matchVirtualCardFieldKey(rawLabel: string): VirtualCardFieldKey | null {
  return KEY_ALIASES[normalizeFieldLabel(rawLabel)] ?? null
}

interface RawDraftBlock {
  fields: Partial<Record<VirtualCardFieldKey, string>>
  hasExplicitCountryCode: boolean
  billingCountryRaw: string
  address2: string
  meta: Partial<Record<CardMetaFieldKey | 'issuerCountry', string>>
  seenCardMeta: boolean
}

function createEmptyDraftBlock(): RawDraftBlock {
  return {
    fields: {},
    hasExplicitCountryCode: false,
    billingCountryRaw: '',
    address2: '',
    meta: {},
    seenCardMeta: false,
  }
}

function hasDraftContent(draft: RawDraftBlock): boolean {
  return (
    Object.keys(draft.fields).length > 0 ||
    draft.address2 !== '' ||
    Object.keys(draft.meta).length > 0
  )
}

function finalizeDraftBlock(
  draft: RawDraftBlock,
): NormalizedVirtualCardInput | { error: string } {
  const { fields } = draft
  const firstName = (fields.firstName ?? '').trim()
  const lastName = (fields.lastName ?? '').trim()
  let fullName = (fields.fullName ?? '').trim()
  if (!fullName && (firstName || lastName)) {
    fullName = [firstName, lastName].filter(Boolean).join(' ')
  }
  const cardholder = (fields.cardholder ?? '').trim() || fullName

  const rawAddress1 = (fields.address1 ?? '').trim()
  const rawAddress2 = draft.address2.trim()
  let address1 = rawAddress1
  if (rawAddress2) {
    if (!rawAddress1) {
      address1 = rawAddress2
    } else if (!rawAddress1.toLowerCase().includes(rawAddress2.toLowerCase())) {
      address1 = `${rawAddress1}, ${rawAddress2}`
    }
  }
  address1 = address1.slice(0, 240)

  const explicitNote = (fields.note ?? '').trim()
  const metaSummary = [
    draft.meta.brand,
    draft.meta.cardType,
    draft.meta.level,
    draft.meta.issuer,
  ]
    .map((v) => v?.trim() ?? '')
    .filter(Boolean)
    .join(' / ')
  const note =
    explicitNote && metaSummary
      ? `${explicitNote} / ${metaSummary}`.slice(0, 500)
      : (explicitNote || metaSummary).slice(0, 500)

  const parsed = VirtualCardInputSchema.safeParse({
    fullName,
    firstName,
    lastName,
    phone: fields.phone ?? '',
    email: fields.email ?? '',
    country: fields.country ?? '',
    state: fields.state ?? '',
    city: fields.city ?? '',
    address1,
    postalCode: fields.postalCode ?? '',
    cardholder,
    cardNumber: fields.cardNumber ?? '',
    expiry: fields.expiry ?? '',
    cvv: fields.cvv ?? '',
    note,
  })
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join('；')
    return { error: msg || '虚拟卡字段格式无效' }
  }
  return parsed.data
}

/**
 * Parses one or multiple pasted key-value virtual card blocks (supporting both
 * Chinese `：` and ASCII `:`, blank lines, `---` dividers, or consecutive blocks).
 */
export function parseVirtualCardTextBlocks(rawText: string): {
  cards: NormalizedVirtualCardInput[]
  errors: Array<{ block: number; message: string }>
} {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n')
  const rawBlocks: RawDraftBlock[] = []
  let current = createEmptyDraftBlock()

  const flushCurrent = () => {
    if (hasDraftContent(current)) {
      rawBlocks.push(current)
      current = createEmptyDraftBlock()
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || /^[-=_*]{3,}$/.test(line)) {
      flushCurrent()
      continue
    }
    const sepMatch = /^([^:：]{1,40})\s*[:：]\s*(.*)$/.exec(line)
    if (!sepMatch) continue
    const cleaned = normalizeFieldLabel(sepMatch[1]!)
    const value = sepMatch[2]!.trim()

    if (ADDRESS2_ALIASES.has(cleaned)) {
      if (current.address2 !== '' && current.fields.cardNumber !== undefined) {
        flushCurrent()
      }
      current.address2 = value
      continue
    }

    const metaKey = CARD_META_ALIASES[cleaned]
    if (metaKey) {
      if (
        current.meta[metaKey] !== undefined &&
        current.fields.cardNumber !== undefined
      ) {
        flushCurrent()
      }
      current.meta[metaKey] = value
      current.seenCardMeta = true
      continue
    }

    const fieldKey = KEY_ALIASES[cleaned]
    if (!fieldKey) continue

    if (fieldKey === 'country') {
      if (isCountryCodeLabel(cleaned)) {
        if (current.hasExplicitCountryCode && current.fields.cardNumber !== undefined) {
          flushCurrent()
        }
        if (value) {
          current.fields.country = value
          current.hasExplicitCountryCode = true
        }
      } else if (current.seenCardMeta) {
        if (current.meta.issuerCountry !== undefined) {
          flushCurrent()
          current.fields.country = value
          current.billingCountryRaw = value
        } else {
          current.meta.issuerCountry = value
          if (!current.fields.country && value) {
            current.fields.country = value
          }
        }
      } else {
        if (
          current.fields.country !== undefined &&
          current.fields.cardNumber !== undefined
        ) {
          if (
            current.billingCountryRaw &&
            value.toLowerCase() === current.billingCountryRaw.toLowerCase()
          ) {
            continue
          }
          flushCurrent()
        }
        if (!current.hasExplicitCountryCode || !current.fields.country) {
          current.fields.country = value
        }
        if (!current.billingCountryRaw && value) {
          current.billingCountryRaw = value
        }
      }
      continue
    }

    if (
      current.fields[fieldKey] !== undefined &&
      current.fields.cardNumber !== undefined
    ) {
      flushCurrent()
    }
    current.fields[fieldKey] = value
  }
  flushCurrent()

  const cards: NormalizedVirtualCardInput[] = []
  const errors: Array<{ block: number; message: string }> = []

  rawBlocks.forEach((draft, idx) => {
    const result = finalizeDraftBlock(draft)
    if ('error' in result) {
      errors.push({ block: idx + 1, message: result.error })
    } else {
      cards.push(result)
    }
  })

  return { cards, errors }
}

export function formatVirtualCardTextBlock(
  card: Pick<
    VirtualCardRecord,
    | 'fullName'
    | 'firstName'
    | 'lastName'
    | 'phone'
    | 'email'
    | 'country'
    | 'state'
    | 'city'
    | 'address1'
    | 'postalCode'
    | 'cardholder'
    | 'cardNumber'
    | 'expiry'
    | 'cvv'
    | 'note'
  >,
): string {
  const lines = [
    `姓名：${card.fullName}`,
    `firstname：${card.firstName}`,
    `lastname：${card.lastName}`,
    `手机：${card.phone}`,
    `邮箱：${card.email}`,
    `国家：${card.country}`,
    `州/省：${card.state}`,
    `城市：${card.city}`,
    `地址1：${card.address1}`,
    `邮编：${card.postalCode}`,
    `持卡人：${card.cardholder}`,
    `卡号：${card.cardNumber}`,
    `有效期：${card.expiry}`,
  ]
  if (card.cvv) lines.push(`安全码：${card.cvv}`)
  if (card.note) lines.push(`备注：${card.note}`)
  return lines.join('\n')
}

// --- RPC Schemas ---

export const VirtualCardBinFacetSchema = z.strictObject({
  bin: z.string().regex(/^\d{6}$/),
  count: z.number().int().nonnegative(),
})
export type VirtualCardBinFacet = z.infer<typeof VirtualCardBinFacetSchema>

export const VirtualCardCountryFacetSchema = z.strictObject({
  country: lineText.min(1).max(64),
  count: z.number().int().nonnegative(),
})
export type VirtualCardCountryFacet = z.infer<typeof VirtualCardCountryFacetSchema>

export const VirtualCardBusinessTagFacetSchema = z.strictObject({
  tagId: z.string().min(1).max(64),
  count: z.number().int().nonnegative(),
})
export type VirtualCardBusinessTagFacet = z.infer<
  typeof VirtualCardBusinessTagFacetSchema
>

export const VirtualCardListInputSchema = z.strictObject({
  keyword: lineText.max(200).default(''),
  bin: lineText.trim().max(19).default(''),
  country: lineText.trim().max(64).default(''),
  expiryState: z.enum(['all', 'valid', 'expired']).default('all'),
  businessTagId: z.string().max(64).default(''),
  bindingState: z.enum(['all', 'bound', 'unbound']).default('all'),
  accountState: z.enum(['all', 'linked', 'unlinked']).default('all'),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(200).default(100),
  revision: z.string().min(1).max(128).optional(),
})
export type VirtualCardListInput = z.input<typeof VirtualCardListInputSchema>

export const VirtualCardListResultSchema = z.strictObject({
  items: z.array(VirtualCardRecordSchema).max(200),
  businessTags: z.array(VirtualCardBusinessTagSchema).max(200).default([]),
  profileBindings: z.array(VirtualCardProfileBindingSchema).max(5000).default([]),
  facets: z.strictObject({
    bins: z.array(VirtualCardBinFacetSchema).max(500),
    countries: z.array(VirtualCardCountryFacetSchema).max(300),
    businessTags: z.array(VirtualCardBusinessTagFacetSchema).max(200).default([]),
  }),
  total: z.number().int().nonnegative(),
  unfilteredTotal: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(200),
  revision: z.string().min(1).max(128),
  storageDurable: z.boolean(),
})
export type VirtualCardListResult = z.infer<typeof VirtualCardListResultSchema>

export const VirtualCardSaveResultSchema = z.strictObject({
  card: VirtualCardRecordSchema,
  storageDurable: z.boolean(),
})
export type VirtualCardSaveResult = z.infer<typeof VirtualCardSaveResultSchema>

export const VirtualCardToggleTagsInputSchema = z.strictObject({
  cardIds: z.array(z.uuid()).min(1).max(1000),
  tagId: z.string().min(1).max(64),
})
export type VirtualCardToggleTagsInput = z.input<typeof VirtualCardToggleTagsInputSchema>

export const VirtualCardToggleTagsResultSchema = z.strictObject({
  updatedCards: z.array(VirtualCardRecordSchema).max(1000),
  businessTags: z.array(VirtualCardBusinessTagSchema).max(200),
  storageDurable: z.boolean(),
})
export type VirtualCardToggleTagsResult = z.infer<
  typeof VirtualCardToggleTagsResultSchema
>

export const VirtualCardCreateTagInputSchema = z.strictObject({
  input: lineText.trim().min(1).max(48),
  tone: SemanticToneSchema.default('neutral'),
  cardIds: z.array(z.uuid()).max(1000).default([]),
})
export type VirtualCardCreateTagInput = z.input<typeof VirtualCardCreateTagInputSchema>

export const VirtualCardCreateTagResultSchema = z.strictObject({
  tag: VirtualCardBusinessTagSchema,
  businessTags: z.array(VirtualCardBusinessTagSchema).max(200),
  updatedCards: z.array(VirtualCardRecordSchema).max(1000),
  storageDurable: z.boolean(),
})
export type VirtualCardCreateTagResult = z.infer<typeof VirtualCardCreateTagResultSchema>

export const VirtualCardSetAccountsInputSchema = z.strictObject({
  cardId: z.uuid(),
  accountRefs: z.array(EntityRefRecordSchema).max(20),
})
export type VirtualCardSetAccountsInput = z.input<
  typeof VirtualCardSetAccountsInputSchema
>

export const VirtualCardSetAccountsResultSchema = z.strictObject({
  card: VirtualCardRecordSchema,
  storageDurable: z.boolean(),
})
export type VirtualCardSetAccountsResult = z.infer<
  typeof VirtualCardSetAccountsResultSchema
>

export const VirtualCardBindProfileInputSchema = z.strictObject({
  cardId: z.uuid(),
  profileId: z.uuid(),
  allowDuplicateProfiles: z.boolean().default(false),
})
export type VirtualCardBindProfileInput = z.input<
  typeof VirtualCardBindProfileInputSchema
>

export const VirtualCardBindProfileResultSchema = z.strictObject({
  outcome: z.enum(['bound', 'duplicate_warning']),
  duplicateCardIds: z.array(z.uuid()).max(200),
  bindings: z.array(VirtualCardProfileBindingSchema).max(5000),
  storageDurable: z.boolean(),
})
export type VirtualCardBindProfileResult = z.infer<
  typeof VirtualCardBindProfileResultSchema
>

export const VirtualCardUnbindProfileInputSchema = z.strictObject({
  cardId: z.uuid(),
  profileId: z.uuid(),
})
export type VirtualCardUnbindProfileInput = z.input<
  typeof VirtualCardUnbindProfileInputSchema
>

export const VirtualCardUnbindProfileResultSchema = z.strictObject({
  removed: z.boolean(),
  bindings: z.array(VirtualCardProfileBindingSchema).max(5000),
  storageDurable: z.boolean(),
})
export type VirtualCardUnbindProfileResult = z.infer<
  typeof VirtualCardUnbindProfileResultSchema
>

export const VirtualCardImportTextInputSchema = z.strictObject({
  text: z.string().min(1).max(524_288),
  onDuplicate: z.enum(['update', 'skip']).default('update'),
})
export type VirtualCardImportTextInput = z.input<typeof VirtualCardImportTextInputSchema>

export const VirtualCardImportFileInputSchema = z
  .strictObject({
    filename: lineText.trim().min(1).max(255),
    text: z.string().max(524_288).optional(),
    base64: z.string().max(700_000).optional(),
    onDuplicate: z.enum(['update', 'skip']).default('update'),
  })
  .refine((input) => (input.text !== undefined) !== (input.base64 !== undefined), {
    message: 'Provide either text or base64 content',
  })
export type VirtualCardImportFileInput = z.input<typeof VirtualCardImportFileInputSchema>

export const VirtualCardImportReportSchema = z.strictObject({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z
    .array(
      z.strictObject({
        index: z.number().int().positive(),
        message: lineText.min(1).max(300),
      }),
    )
    .max(50),
  storageDurable: z.boolean(),
})
export type VirtualCardImportReport = z.infer<typeof VirtualCardImportReportSchema>

export const VirtualCardTemplateInputSchema = z.strictObject({
  format: z.enum(['csv', 'xlsx']),
})

export const VirtualCardExportInputSchema = z.strictObject({
  cardIds: z.array(z.uuid()).max(5000).optional(),
  format: z.enum(['csv', 'xlsx', 'txt']),
})
export type VirtualCardExportInput = z.input<typeof VirtualCardExportInputSchema>

export const VirtualCardFilePayloadSchema = z.strictObject({
  filename: lineText.trim().min(1).max(255),
  mimeType: z.string().min(1).max(128),
  base64: z.string().max(4_000_000),
})
export type VirtualCardFilePayload = z.infer<typeof VirtualCardFilePayloadSchema>

export const VirtualCardRemoveInputSchema = z.strictObject({
  cardIds: z.array(z.uuid()).min(1).max(1000),
})

export const VirtualCardRemoveResultSchema = z.strictObject({
  removedCount: z.number().int().nonnegative(),
  storageDurable: z.boolean(),
})
export type VirtualCardRemoveResult = z.infer<typeof VirtualCardRemoveResultSchema>

export const VIRTUAL_CARD_PUBLIC_METHODS = [
  ...ENTITY_PROVIDER_METHODS,
  'virtualCards.list',
  'virtualCards.save',
  'virtualCards.tags.toggle',
  'virtualCards.tags.create',
  'virtualCards.accounts.set',
  'virtualCards.profile.bind',
  'virtualCards.profile.unbind',
  'virtualCards.importText',
  'virtualCards.importFile',
  'virtualCards.template',
  'virtualCards.export',
  'virtualCards.remove',
] as const

export const VIRTUAL_CARD_HOST_METHODS = [
  'window.detach',
  'transfer.export',
  'transfer.import',
] as const
