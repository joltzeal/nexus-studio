import { useEffect } from 'react'
import type { EntityPointer } from '@nexus/plugin-contracts/entity-ref'
import { useNav } from '../../../shared/model/navigation'
import { usePluginCatalog } from '../catalog'

export interface EntityFocusIntent {
  intentId: number
  pointer: EntityPointer
}

type Listener = (intent: EntityFocusIntent) => void
const listeners = new Set<Listener>()
let pendingIntent: EntityFocusIntent | null = null
let seq = 0

export function navigateToEntitySource(pointer: EntityPointer): boolean {
  const plugin = usePluginCatalog
    .getState()
    .plugins.find(
      (item) => item.id === pointer.pluginId && item.enabled && item.state !== 'available',
    )
  if (!plugin) return false
  const intent: EntityFocusIntent = {
    intentId: ++seq,
    pointer: { ...pointer },
  }
  pendingIntent = intent
  usePluginCatalog.setState({ activeId: pointer.pluginId })
  void useNav.getState().setSection('plugins')
  for (const listener of [...listeners]) listener(intent)
  return true
}

export function consumeEntityFocusIntent(pluginId: string): EntityPointer | null {
  if (!pendingIntent || pendingIntent.pointer.pluginId !== pluginId) return null
  const target = pendingIntent.pointer
  pendingIntent = null
  return target
}

export function useEntityFocusNavigation(
  pluginId: string,
  onFocus: (pointer: EntityPointer) => void,
): void {
  useEffect(() => {
    const initial = consumeEntityFocusIntent(pluginId)
    if (initial) onFocus(initial)
    const listener: Listener = (intent) => {
      if (intent.pointer.pluginId !== pluginId) return
      const consumed = consumeEntityFocusIntent(pluginId)
      if (consumed) onFocus(consumed)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [pluginId, onFocus])
}
