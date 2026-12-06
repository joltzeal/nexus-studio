/**
 * Strict runtime contract and redaction helpers for Raccoon CDP form tasks.
 *
 * The same TaskDefinition / TaskRunInput / TaskResult shapes power both:
 * 1. Local CLI + VS Code breakpoint runs (hardcoded JSON fixtures)
 * 2. Future Agent / MCP tool invocations (dynamic parameters + plugin bindings)
 */

export const TASK_STATUS = Object.freeze({
  DRY_RUN_OK: 'dry_run_ok',
  COMPLETED: 'completed',
  VALIDATION_ERROR: 'validation_error',
  BLOCKED: 'blocked',
  PROFILE_ERROR: 'profile_error',
  TIMEOUT: 'timeout',
  FAILED: 'failed',
})

const FIELD_TYPES = new Set(['text', 'password', 'checkbox', 'select'])

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string`)
  }
  return value.trim()
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeUrlPatterns(patterns, label) {
  if (patterns === undefined) return []
  if (!Array.isArray(patterns)) {
    throw new Error(`${label} must be an array of RegExp or non-empty strings`)
  }
  return patterns.map((entry, index) => {
    if (entry instanceof RegExp) return entry
    if (typeof entry === 'string' && entry.trim()) {
      return new RegExp(entry)
    }
    throw new Error(`${label}[${index}] must be a RegExp or non-empty string`)
  })
}

function normalizeStringArray(values, label) {
  if (values === undefined) return []
  if (!Array.isArray(values)) {
    throw new Error(`${label} must be an array of strings`)
  }
  return values.map((entry, index) => assertNonEmptyString(entry, `${label}[${index}]`))
}

export function validateFieldDefinition(raw, index) {
  const prefix = `task.fields[${index}]`
  if (!isPlainObject(raw)) {
    throw new Error(`${prefix} must be an object`)
  }
  const name = assertNonEmptyString(raw.name, `${prefix}.name`)
  const selector = assertNonEmptyString(raw.selector, `${prefix}.selector`)
  const type = raw.type ?? 'text'
  if (!FIELD_TYPES.has(type)) {
    throw new Error(
      `${prefix}.type must be one of: ${Array.from(FIELD_TYPES).join(', ')}`,
    )
  }
  const pattern =
    raw.pattern === undefined
      ? undefined
      : raw.pattern instanceof RegExp
        ? raw.pattern
        : typeof raw.pattern === 'string' && raw.pattern.length > 0
          ? new RegExp(raw.pattern)
          : (() => {
              throw new Error(`${prefix}.pattern must be a RegExp or string`)
            })()
  if (
    raw.minLength !== undefined &&
    (!Number.isInteger(raw.minLength) || raw.minLength < 0)
  ) {
    throw new Error(`${prefix}.minLength must be a non-negative integer`)
  }
  if (
    raw.maxLength !== undefined &&
    (!Number.isInteger(raw.maxLength) || raw.maxLength < 1)
  ) {
    throw new Error(`${prefix}.maxLength must be a positive integer`)
  }
  return {
    name,
    selector,
    type,
    labelSelector:
      raw.labelSelector !== undefined
        ? assertNonEmptyString(raw.labelSelector, `${prefix}.labelSelector`)
        : undefined,
    required: raw.required === true,
    secret: raw.secret === true || type === 'password',
    minLength: raw.minLength,
    maxLength: raw.maxLength,
    pattern,
    patternMessage:
      typeof raw.patternMessage === 'string' && raw.patternMessage.trim()
        ? raw.patternMessage.trim()
        : undefined,
    defaultValue: raw.defaultValue,
  }
}

export function validateTaskDefinition(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('task definition must be an object')
  }
  const id = assertNonEmptyString(raw.id, 'task.id')
  const formSelector = assertNonEmptyString(raw.formSelector, 'task.formSelector')
  const submitSelector =
    raw.submitSelector !== undefined
      ? assertNonEmptyString(raw.submitSelector, 'task.submitSelector')
      : undefined
  if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
    throw new Error('task.fields must be a non-empty array')
  }
  const fields = raw.fields.map((field, index) => validateFieldDefinition(field, index))
  const seen = new Set()
  for (const field of fields) {
    if (seen.has(field.name)) {
      throw new Error(`Duplicate field name in task definition: ${field.name}`)
    }
    seen.add(field.name)
  }
  let expectedUrlPattern
  if (raw.expectedUrlPattern !== undefined) {
    if (raw.expectedUrlPattern instanceof RegExp) {
      expectedUrlPattern = raw.expectedUrlPattern
    } else if (typeof raw.expectedUrlPattern === 'string' && raw.expectedUrlPattern) {
      expectedUrlPattern = new RegExp(raw.expectedUrlPattern)
    } else {
      throw new Error('task.expectedUrlPattern must be a RegExp or non-empty string')
    }
  }
  return {
    id,
    description: typeof raw.description === 'string' ? raw.description : '',
    defaultTargetUrl:
      raw.defaultTargetUrl !== undefined
        ? assertNonEmptyString(raw.defaultTargetUrl, 'task.defaultTargetUrl')
        : undefined,
    formSelector,
    submitSelector,
    fields,
    expectedUrlPattern,
    blockedUrlPatterns: normalizeUrlPatterns(
      raw.blockedUrlPatterns,
      'task.blockedUrlPatterns',
    ),
    blockedSelectors: normalizeStringArray(raw.blockedSelectors, 'task.blockedSelectors'),
    errorSelectors: normalizeStringArray(raw.errorSelectors, 'task.errorSelectors'),
  }
}

function validateBinding(name, raw) {
  const prefix = `input.bindings.${name}`
  if (!isPlainObject(raw)) {
    throw new Error(`${prefix} must be an object`)
  }
  const pluginId = assertNonEmptyString(raw.pluginId, `${prefix}.pluginId`)
  const method = assertNonEmptyString(raw.method, `${prefix}.method`)
  const path = assertNonEmptyString(raw.path, `${prefix}.path`)
  if (raw.payload !== undefined && !isPlainObject(raw.payload)) {
    throw new Error(`${prefix}.payload must be an object`)
  }
  return {
    pluginId,
    method,
    payload: raw.payload ?? {},
    path,
    capability:
      raw.capability !== undefined
        ? assertNonEmptyString(raw.capability, `${prefix}.capability`)
        : undefined,
    deadlineMs:
      raw.deadlineMs !== undefined
        ? Number.isInteger(raw.deadlineMs) && raw.deadlineMs > 0
          ? raw.deadlineMs
          : (() => {
              throw new Error(`${prefix}.deadlineMs must be a positive integer`)
            })()
        : undefined,
    expectedIdentity:
      raw.expectedIdentity !== undefined
        ? assertNonEmptyString(raw.expectedIdentity, `${prefix}.expectedIdentity`)
        : undefined,
    optional: raw.optional === true,
  }
}

export function validateTaskRunInput(raw, taskDef) {
  if (!isPlainObject(raw)) {
    throw new Error('task input must be an object')
  }
  const connectionId = assertNonEmptyString(raw.connectionId, 'input.connectionId')
  const profileId = assertNonEmptyString(raw.profileId, 'input.profileId')
  const targetUrl = assertNonEmptyString(
    raw.targetUrl ?? taskDef.defaultTargetUrl,
    'input.targetUrl',
  )
  let parsedUrl
  try {
    parsedUrl = new URL(targetUrl)
  } catch {
    throw new Error('input.targetUrl must be a valid HTTP(S) URL')
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('input.targetUrl must use http: or https:')
  }
  if (raw.fields !== undefined && !isPlainObject(raw.fields)) {
    throw new Error('input.fields must be an object')
  }
  if (raw.bindings !== undefined && !isPlainObject(raw.bindings)) {
    throw new Error('input.bindings must be an object')
  }
  const bindings = {}
  for (const [fieldName, binding] of Object.entries(raw.bindings ?? {})) {
    bindings[fieldName] = validateBinding(fieldName, binding)
  }
  const stepTimeoutMs = raw.stepTimeoutMs ?? 15_000
  if (
    !Number.isInteger(stepTimeoutMs) ||
    stepTimeoutMs < 500 ||
    stepTimeoutMs > 120_000
  ) {
    throw new Error('input.stepTimeoutMs must be an integer between 500 and 120000')
  }
  return {
    connectionId,
    profileId,
    targetUrl: parsedUrl.toString(),
    fields: raw.fields ?? {},
    bindings,
    dryRun: raw.dryRun !== false,
    reuseExistingPage: raw.reuseExistingPage !== false,
    stopProfileOnBlocked: raw.stopProfileOnBlocked === true,
    stopProfileOnFailure: raw.stopProfileOnFailure === true,
    stopProfileOnComplete: raw.stopProfileOnComplete === true,
    screenshotPath:
      typeof raw.screenshotPath === 'string' && raw.screenshotPath.trim()
        ? raw.screenshotPath.trim()
        : undefined,
    stepTimeoutMs,
    startOptions: {
      ...(raw.password !== undefined ? { password: raw.password } : {}),
      ...(raw.headless !== undefined ? { headless: Boolean(raw.headless) } : {}),
      ...(raw.confirmDirect !== undefined
        ? { confirmDirect: Boolean(raw.confirmDirect) }
        : {}),
    },
  }
}

export function redactFieldValue(field, value) {
  if (value === undefined || value === null) return null
  if (field.secret) {
    const text = String(value)
    return `[redacted:${text.length}]`
  }
  return value
}
