import { z } from 'zod'

const safeLineText = z
  .string()
  .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'Contains invalid control characters')

export const PluginIdSchema = z
  .string()
  .min(3)
  .max(253)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/)
  .refine((value) => value.split('.').every((segment) => segment.length <= 48))

export const EntityTypeIdSchema = z
  .string()
  .min(3)
  .max(96)
  .regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/)

export const EntityIdSchema = safeLineText.trim().min(1).max(128)

export const SemanticToneSchema = z.enum([
  'neutral',
  'info',
  'success',
  'warning',
  'danger',
])
export type SemanticTone = z.infer<typeof SemanticToneSchema>

export const SafeHttpUrlSchema = z
  .url()
  .max(2048)
  .refine((raw) => {
    try {
      const parsed = new URL(raw)
      return (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.username === '' &&
        parsed.password === ''
      )
    } catch {
      return false
    }
  }, 'Only HTTP(S) URLs without embedded credentials are permitted')

export const IsoTimestampSchema = z.iso.datetime({ offset: true }).max(48)

export const EntityPointerSchema = z.strictObject({
  pluginId: PluginIdSchema,
  capability: z.string().min(1).max(96),
  entityType: EntityTypeIdSchema,
  entityId: EntityIdSchema,
})
export type EntityPointer = z.infer<typeof EntityPointerSchema>

export function entityPointerKey(pointer: EntityPointer): string {
  return `${pointer.pluginId}:${pointer.entityType}:${pointer.entityId}`
}

export function entityItemKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`
}

export const EntityStatusBadgeSchema = z.strictObject({
  code: safeLineText.trim().min(1).max(64),
  label: safeLineText.trim().min(1).max(64),
  tone: SemanticToneSchema,
})
export type EntityStatusBadge = z.infer<typeof EntityStatusBadgeSchema>

/**
 * Secret-free snapshot stored alongside an EntityPointer so referencing plugins
 * can still display human-readable context when the source plugin is offline,
 * without ever wiping business associations automatically.
 */
export const EntityDisplaySnapshotSchema = z.strictObject({
  title: safeLineText.trim().min(1).max(200),
  subtitle: safeLineText.trim().max(200).nullable().default(null),
  groupLabel: safeLineText.trim().max(120).nullable().default(null),
  groupTone: SemanticToneSchema.nullable().default(null),
  status: EntityStatusBadgeSchema.nullable().default(null),
})
export type EntityDisplaySnapshot = z.infer<typeof EntityDisplaySnapshotSchema>

export const EntityRefRecordSchema = z.strictObject({
  pointer: EntityPointerSchema,
  snapshot: EntityDisplaySnapshotSchema,
  linkedAt: IsoTimestampSchema,
})
export type EntityRefRecord = z.infer<typeof EntityRefRecordSchema>

export const EntityBadgeItemSchema = z.strictObject({
  label: safeLineText.trim().min(1).max(48),
  tone: SemanticToneSchema.default('neutral'),
  mono: z.boolean().default(false),
})
export type EntityBadgeItem = z.infer<typeof EntityBadgeItemSchema>

export const EntityAttributeItemSchema = z.strictObject({
  key: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_.:-]+$/),
  label: safeLineText.trim().min(1).max(80),
  value: safeLineText.max(512),
  mono: z.boolean().default(false),
  copyable: z.boolean().default(false),
  href: SafeHttpUrlSchema.optional(),
})
export type EntityAttributeItem = z.infer<typeof EntityAttributeItemSchema>

export const EntityShallowRelationSchema = z.strictObject({
  label: safeLineText.trim().min(1).max(64),
  title: safeLineText.trim().min(1).max(160),
  tone: SemanticToneSchema.default('neutral'),
})
export type EntityShallowRelation = z.infer<typeof EntityShallowRelationSchema>

export const EntityGroupSummarySchema = z.strictObject({
  id: safeLineText.trim().min(1).max(128),
  label: safeLineText.trim().min(1).max(120),
  tone: SemanticToneSchema.default('neutral'),
})
export type EntityGroupSummary = z.infer<typeof EntityGroupSummarySchema>

/**
 * Canonical public entity representation shared across all EntityProvider plugins
 * (generic account pool, proxy pool, email, phone, address, products, etc.).
 * Secret credentials must never be included in this projection.
 */
export const EntitySummarySchema = z.strictObject({
  pointer: EntityPointerSchema,
  title: safeLineText.trim().min(1).max(200),
  subtitle: safeLineText.trim().max(200).nullable().default(null),
  group: EntityGroupSummarySchema.nullable().default(null),
  status: EntityStatusBadgeSchema.nullable().default(null),
  badges: z.array(EntityBadgeItemSchema).max(4).default([]),
  attributes: z.array(EntityAttributeItemSchema).max(8).default([]),
  shallowRelations: z.array(EntityShallowRelationSchema).max(4).default([]),
  updatedAt: IsoTimestampSchema,
  revision: z.string().min(1).max(128),
})
export type EntitySummary = z.infer<typeof EntitySummarySchema>

export function toEntityDisplaySnapshot(summary: EntitySummary): EntityDisplaySnapshot {
  return {
    title: summary.title,
    subtitle: summary.subtitle,
    groupLabel: summary.group?.label ?? null,
    groupTone: summary.group?.tone ?? null,
    status: summary.status,
  }
}

export function createEntityRefRecord(
  summary: EntitySummary,
  linkedAt: string,
): EntityRefRecord {
  return EntityRefRecordSchema.parse({
    pointer: summary.pointer,
    snapshot: toEntityDisplaySnapshot(summary),
    linkedAt,
  })
}

export const EntityFilterFacetOptionSchema = z.strictObject({
  value: safeLineText.trim().min(1).max(64),
  label: safeLineText.trim().min(1).max(80),
})

export const EntityFilterFacetSchema = z.strictObject({
  key: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/),
  label: safeLineText.trim().min(1).max(80),
  options: z.array(EntityFilterFacetOptionSchema).min(1).max(100),
})
export type EntityFilterFacet = z.infer<typeof EntityFilterFacetSchema>

export const EntityTypeDescriptorSchema = z.strictObject({
  capability: z.string().min(1).max(96),
  entityType: EntityTypeIdSchema,
  label: safeLineText.trim().min(1).max(80),
  pluralLabel: safeLineText.trim().min(1).max(80),
  supportsGroups: z.boolean().default(false),
  facets: z.array(EntityFilterFacetSchema).max(8).default([]),
})
export type EntityTypeDescriptor = z.infer<typeof EntityTypeDescriptorSchema>

export const EntityTypesInputSchema = z.strictObject({})
export const EntityTypesResultSchema = z.strictObject({
  types: z.array(EntityTypeDescriptorSchema).max(32),
})
export type EntityTypesResult = z.infer<typeof EntityTypesResultSchema>

export const EntityPickerGroupSchema = z.strictObject({
  id: safeLineText.trim().min(1).max(128),
  label: safeLineText.trim().min(1).max(120),
  tone: SemanticToneSchema.nullable().default(null),
  count: z.number().int().nonnegative(),
})
export type EntityPickerGroup = z.infer<typeof EntityPickerGroupSchema>

export const EntityPickerListInputSchema = z.strictObject({
  entityType: EntityTypeIdSchema,
  groupId: safeLineText.trim().min(1).max(128).nullable().default(null),
  keyword: safeLineText.max(128).default(''),
  filters: z
    .record(z.string().min(1).max(64), safeLineText.max(128))
    .refine((record) => Object.keys(record).length <= 8, 'Too many filter keys')
    .default({}),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(200).default(50),
})
export type EntityPickerListInput = z.input<typeof EntityPickerListInputSchema>

export const EntityPickerListResultSchema = z.strictObject({
  groups: z.array(EntityPickerGroupSchema).max(256),
  items: z.array(EntitySummarySchema).max(200),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(200),
})
export type EntityPickerListResult = z.infer<typeof EntityPickerListResultSchema>

export const EntityResolveTargetSchema = z.strictObject({
  entityType: EntityTypeIdSchema,
  entityId: EntityIdSchema,
})
export type EntityResolveTarget = z.infer<typeof EntityResolveTargetSchema>

export const EntityResolveInputSchema = z.strictObject({
  items: z.array(EntityResolveTargetSchema).min(1).max(100),
})
export type EntityResolveInput = z.input<typeof EntityResolveInputSchema>

export const EntityResolutionItemSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('found'),
    summary: EntitySummarySchema,
  }),
  z.strictObject({
    state: z.literal('missing'),
  }),
])
export type EntityResolutionItem = z.infer<typeof EntityResolutionItemSchema>

export const EntityResolveResultSchema = z.strictObject({
  results: z.record(z.string().min(1).max(256), EntityResolutionItemSchema),
})
export type EntityResolveResult = z.infer<typeof EntityResolveResultSchema>

export const ENTITY_TYPES_METHOD = 'entity.types'
export const ENTITY_PICKER_LIST_METHOD = 'entity.picker.list'
export const ENTITY_RESOLVE_METHOD = 'entity.resolve'

export const ENTITY_PROVIDER_METHODS = [
  ENTITY_TYPES_METHOD,
  ENTITY_PICKER_LIST_METHOD,
  ENTITY_RESOLVE_METHOD,
] as const

export function supportsEntityProvider(methods: readonly string[]): boolean {
  return ENTITY_PROVIDER_METHODS.every((method) => methods.includes(method))
}
