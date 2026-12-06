import { redactFieldValue } from './contract.mjs'

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Reads a dotted/indexed path such as `items.0.email` from a plugin response.
 * Rejects prototype-chain keys and returns `undefined` when any segment is absent.
 */
export function extractPath(source, dottedPath) {
  if (typeof dottedPath !== 'string' || !dottedPath.trim()) {
    throw new Error('Binding path must be a non-empty string')
  }
  const segments = dottedPath.split('.')
  let current = source
  for (const segment of segments) {
    if (!segment || FORBIDDEN_SEGMENTS.has(segment)) {
      throw new Error(`Invalid binding path segment: ${segment || '(empty)'}`)
    }
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return undefined
      current = current[Number(segment)]
      continue
    }
    if (typeof current === 'object' && Object.hasOwn(current, segment)) {
      current = current[segment]
      continue
    }
    return undefined
  }
  return current
}

/**
 * Resolves field values by merging:
 *   field.defaultValue < plugin binding < explicit input.fields
 *
 * Explicit `input.fields` always win so local hardcoded tests can override
 * individual fields while still pulling other values from Raccoon plugins.
 */
export async function resolveTaskFields(taskDef, input, kit) {
  const resolved = {}
  const sources = {}

  for (const field of taskDef.fields) {
    if (field.defaultValue !== undefined) {
      resolved[field.name] = field.defaultValue
      sources[field.name] = 'default'
    }
  }

  for (const [fieldName, binding] of Object.entries(input.bindings)) {
    if (Object.hasOwn(input.fields, fieldName) && input.fields[fieldName] !== undefined) {
      continue
    }
    if (!kit || typeof kit.callPlugin !== 'function') {
      throw new Error(
        `Cannot resolve plugin binding for "${fieldName}": Raccoon kit.callPlugin is unavailable`,
      )
    }
    const response = await kit.callPlugin(
      binding.pluginId,
      binding.method,
      binding.payload,
      {
        ...(binding.capability !== undefined ? { capability: binding.capability } : {}),
        ...(binding.deadlineMs !== undefined ? { deadlineMs: binding.deadlineMs } : {}),
        ...(binding.expectedIdentity !== undefined
          ? { expectedIdentity: binding.expectedIdentity }
          : {}),
      },
    )
    const value = extractPath(response, binding.path)
    if (value === undefined) {
      if (!binding.optional) {
        throw new Error(
          `Plugin binding "${binding.pluginId}/${binding.method}" did not return a value at path "${binding.path}" for field "${fieldName}"`,
        )
      }
      continue
    }
    resolved[fieldName] = value
    sources[fieldName] = `plugin:${binding.pluginId}:${binding.method}`
  }

  for (const [fieldName, value] of Object.entries(input.fields)) {
    if (value !== undefined) {
      resolved[fieldName] = value
      sources[fieldName] = 'input'
    }
  }

  return { values: resolved, sources }
}

/**
 * Runs deterministic local field validation before touching the browser so
 * invalid Agent/CLI payloads fail fast with structured field diagnostics.
 */
export function validateResolvedFields(taskDef, values) {
  const errors = []

  for (const field of taskDef.fields) {
    const value = values[field.name]
    const missing =
      value === undefined ||
      value === null ||
      (field.type !== 'checkbox' && String(value).trim() === '')

    if (field.required) {
      if (field.type === 'checkbox') {
        if (value !== true) {
          errors.push({
            field: field.name,
            code: 'required',
            message: `Checkbox "${field.name}" must be checked`,
          })
          continue
        }
      } else if (missing) {
        errors.push({
          field: field.name,
          code: 'required',
          message: `Field "${field.name}" is required`,
        })
        continue
      }
    }

    if (missing) continue

    if (field.type === 'checkbox') {
      if (typeof value !== 'boolean') {
        errors.push({
          field: field.name,
          code: 'invalid_type',
          message: `Checkbox "${field.name}" must be a boolean`,
        })
      }
      continue
    }

    const text = String(value)
    if (field.minLength !== undefined && text.length < field.minLength) {
      errors.push({
        field: field.name,
        code: 'min_length',
        message: `Field "${field.name}" must be at least ${field.minLength} characters`,
      })
    }
    if (field.maxLength !== undefined && text.length > field.maxLength) {
      errors.push({
        field: field.name,
        code: 'max_length',
        message: `Field "${field.name}" must be at most ${field.maxLength} characters`,
      })
    }
    if (field.pattern && !field.pattern.test(text)) {
      errors.push({
        field: field.name,
        code: 'pattern_mismatch',
        message:
          field.patternMessage ??
          `Field "${field.name}" does not match expected format (value=${String(redactFieldValue(field, text))})`,
      })
    }
  }

  return errors
}
