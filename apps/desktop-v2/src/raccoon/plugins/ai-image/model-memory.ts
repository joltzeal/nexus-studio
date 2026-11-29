import type { ModelSelection, ModelSelections } from './types'

const STORAGE_KEY = 'raccoon.ai-image.recent-models.v1'

function selection(value: unknown): ModelSelection | null {
  if (!value || typeof value !== 'object') return null
  const pair = value as Partial<ModelSelection>
  return typeof pair.providerId === 'string' &&
    pair.providerId.trim() !== '' &&
    typeof pair.model === 'string' &&
    pair.model.trim() !== ''
    ? { providerId: pair.providerId, model: pair.model }
    : null
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function read(): ModelSelections {
  const empty: ModelSelections = { image: null, vision: null }
  try {
    const saved: unknown = JSON.parse(storage()?.getItem(STORAGE_KEY) ?? 'null')
    if (!saved || typeof saved !== 'object') return empty
    const row = saved as Partial<Record<keyof ModelSelections, unknown>>
    return { image: selection(row.image), vision: selection(row.vision) }
  } catch {
    return empty
  }
}

/**
 * A UI-only fallback for plugin builds that do not return accepted model pairs.
 * The plugin's own `selections` remain authoritative whenever they are present.
 */
export function loadRememberedModels(): ModelSelections {
  return read()
}

export function rememberModel(role: keyof ModelSelections, value: ModelSelection): void {
  const next = { ...read(), [role]: value }
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // The current dialog still works when preferences cannot be stored.
  }
}
