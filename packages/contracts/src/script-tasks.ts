import { z } from 'zod'

/**
 * Public contracts for Raccoon Workbench Script Tasks (CDP / WebDriver).
 *
 * Script Tasks are first-class workbench assets managed in Plugin Center's
 * dedicated "Scripts" tab rather than `PluginCapability` daemon plugins:
 * - They do not register long-lived daemon processes in `PluginHost` or clutter
 *   sidebar plugin navigation.
 * - Rust owns pack storage, Workspace `connectionId` validation, per-Profile
 *   exclusive execution leases, controlled CDP endpoint acquisition, guarded
 *   cross-plugin RPC routing, secret redaction, cancellation, and cleanup.
 */

export const SCRIPT_PACK_MANIFEST_FILE = 'raccoon.script.json'

const SafeIdentifierSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/,
    'Identifier must use lowercase letters, digits, ., _, or -',
  )

const NonEmptyTextSchema = z.string().trim().min(1).max(200)

const SafeRelativeEntrySchema = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.startsWith('\\') &&
      !/^[A-Za-z]:/.test(value) &&
      !value.includes('\\') &&
      !value.split('/').some((part) => !part || part === '.' || part === '..') &&
      /\.(?:mjs|js)$/.test(value),
    'Entry must be a safe relative .mjs or .js path inside the script pack',
  )

export const ScriptDriverSchema = z.enum(['cdp', 'webdriver'])
export type ScriptDriver = z.infer<typeof ScriptDriverSchema>

export const ScriptCategorySchema = z.enum([
  'check',
  'warmup',
  'form',
  'workflow',
  'custom',
])
export type ScriptCategory = z.infer<typeof ScriptCategorySchema>

export const ScriptFieldTypeSchema = z.enum([
  'text',
  'password',
  'number',
  'boolean',
  'select',
])
export type ScriptFieldType = z.infer<typeof ScriptFieldTypeSchema>

export const ScriptSelectOptionSchema = z.strictObject({
  value: z.string().min(1).max(200),
  label: NonEmptyTextSchema,
})
export type ScriptSelectOption = z.infer<typeof ScriptSelectOptionSchema>

export const ScriptPluginHintSchema = z.strictObject({
  pluginId: SafeIdentifierSchema,
  method: z.string().trim().min(1).max(120),
  path: z.string().trim().min(1).max(200),
  capability: z.string().trim().min(1).max(80).optional(),
})
export type ScriptPluginHint = z.infer<typeof ScriptPluginHintSchema>

export const ScriptFieldValueSchema = z.union([
  z.string().max(8000),
  z.number().finite(),
  z.boolean(),
])
export type ScriptFieldValue = z.infer<typeof ScriptFieldValueSchema>

export const ScriptFieldDefinitionSchema = z
  .strictObject({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Field name must be a valid identifier'),
    label: NonEmptyTextSchema,
    type: ScriptFieldTypeSchema.default('text'),
    required: z.boolean().default(false),
    secret: z.boolean().default(false),
    placeholder: z.string().max(240).optional(),
    description: z.string().max(500).optional(),
    defaultValue: ScriptFieldValueSchema.optional(),
    options: z.array(ScriptSelectOptionSchema).min(1).max(50).optional(),
    minLength: z.number().int().min(0).max(8000).optional(),
    maxLength: z.number().int().min(1).max(8000).optional(),
    pattern: z.string().min(1).max(500).optional(),
    pluginHint: ScriptPluginHintSchema.optional(),
  })
  .transform((field) => ({
    ...field,
    secret: field.secret || field.type === 'password',
  }))
export type ScriptFieldDefinition = z.infer<typeof ScriptFieldDefinitionSchema>

export const ScriptTaskDescriptorSchema = z
  .strictObject({
    id: SafeIdentifierSchema,
    name: NonEmptyTextSchema,
    description: z.string().trim().max(1000).default(''),
    category: ScriptCategorySchema.default('custom'),
    driver: ScriptDriverSchema.default('cdp'),
    entry: SafeRelativeEntrySchema,
    dryRunDefault: z.boolean().default(true),
    fields: z.array(ScriptFieldDefinitionSchema).max(50).default([]),
  })
  .superRefine((task, ctx) => {
    const names = new Set<string>()
    for (const field of task.fields) {
      if (names.has(field.name)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate field name "${field.name}" in task "${task.id}"`,
        })
      }
      names.add(field.name)
      if (field.type === 'select' && (!field.options || field.options.length === 0)) {
        ctx.addIssue({
          code: 'custom',
          message: `Select field "${field.name}" in task "${task.id}" requires options`,
        })
      }
    }
  })
export type ScriptTaskDescriptor = z.infer<typeof ScriptTaskDescriptorSchema>

export const ScriptPackManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    id: SafeIdentifierSchema,
    name: NonEmptyTextSchema,
    version: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/, 'Invalid semver version'),
    description: z.string().trim().max(1000).default(''),
    tasks: z.array(ScriptTaskDescriptorSchema).min(1).max(50),
  })
  .superRefine((manifest, ctx) => {
    const seen = new Set<string>()
    for (const task of manifest.tasks) {
      if (seen.has(task.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate task id "${task.id}" in script pack "${manifest.id}"`,
        })
      }
      seen.add(task.id)
    }
  })
export type ScriptPackManifest = z.infer<typeof ScriptPackManifestSchema>

export const ScriptPackSourceSchema = z.enum(['imported', 'workspace'])
export type ScriptPackSource = z.infer<typeof ScriptPackSourceSchema>

export const ScriptPackViewSchema = z.strictObject({
  id: SafeIdentifierSchema,
  name: NonEmptyTextSchema,
  version: z.string().min(1).max(64),
  description: z.string().max(1000),
  source: ScriptPackSourceSchema,
  rootDir: z.string().min(1).max(4096),
  installedAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
  tasks: z.array(ScriptTaskDescriptorSchema).min(1).max(50),
})
export type ScriptPackView = z.infer<typeof ScriptPackViewSchema>
export const ScriptPackCatalogSchema = z.array(ScriptPackViewSchema)

export const ScriptPluginBindingSchema = z.strictObject({
  pluginId: SafeIdentifierSchema,
  method: z.string().trim().min(1).max(120),
  payload: z.record(z.string(), z.unknown()).default({}),
  path: z.string().trim().min(1).max(200),
  capability: z.string().trim().min(1).max(80).optional(),
  optional: z.boolean().default(false),
})
export type ScriptPluginBinding = z.infer<typeof ScriptPluginBindingSchema>

export const ScriptRunStatusSchema = z.enum([
  'running',
  'dry_run_ok',
  'completed',
  'validation_error',
  'blocked',
  'profile_error',
  'unsupported_driver',
  'cancelled',
  'timeout',
  'failed',
])
export type ScriptRunStatus = z.infer<typeof ScriptRunStatusSchema>

export const ScriptRunRequestSchema = z.strictObject({
  operationId: z.uuid(),
  packId: SafeIdentifierSchema,
  taskId: SafeIdentifierSchema,
  connectionId: z.string().trim().min(1).max(256),
  profileId: z.string().trim().min(1).max(128),
  dryRun: z.boolean().default(true),
  fields: z.record(z.string(), ScriptFieldValueSchema).default({}),
  bindings: z.record(z.string(), ScriptPluginBindingSchema).default({}),
  stopProfileOnBlocked: z.boolean().default(false),
  stopProfileOnFailure: z.boolean().default(false),
  stopProfileOnComplete: z.boolean().default(false),
  timeoutMs: z.number().int().min(1_000).max(300_000).default(60_000),
  headless: z.boolean().optional(),
  confirmDirect: z.boolean().optional(),
  password: z.string().max(512).optional(),
})
export type ScriptRunRequest = z.infer<typeof ScriptRunRequestSchema>

export const ScriptRunErrorSchema = z.strictObject({
  code: z.string().min(1).max(120),
  message: z.string().min(1).max(2000),
})
export type ScriptRunError = z.infer<typeof ScriptRunErrorSchema>

export const ScriptRunRecordSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  operationId: z.string().min(1).max(128),
  packId: SafeIdentifierSchema,
  packName: z.string().min(1).max(200),
  taskId: SafeIdentifierSchema,
  taskName: z.string().min(1).max(200),
  driver: ScriptDriverSchema,
  connectionId: z.string().min(1).max(256),
  profileId: z.string().min(1).max(128),
  profileName: z.string().max(240),
  dryRun: z.boolean(),
  status: ScriptRunStatusSchema,
  startedAt: z.string().min(1).max(64),
  finishedAt: z.string().max(64).nullable(),
  durationMs: z.number().int().min(0),
  reusedCdp: z.boolean(),
  profileStopped: z.boolean(),
  currentUrl: z.string().max(4096).nullable(),
  logs: z.array(z.string().max(2000)).max(500),
  output: z.record(z.string(), z.unknown()).nullable(),
  error: ScriptRunErrorSchema.nullable(),
})
export type ScriptRunRecord = z.infer<typeof ScriptRunRecordSchema>
export const ScriptRunListSchema = z.array(ScriptRunRecordSchema)
