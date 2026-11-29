import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { SyncPanel } from '../widgets/SyncPanel/SyncPanel'
import { setSyncPanelConnectionId } from './sync-api'

type SyncPanelTargetPayload = {
  group?: unknown
  connectionId?: unknown
}

function readHashSyncTarget(): { group: string | null; connectionId: string | null } {
  const params = new URLSearchParams(window.location.hash.replace(/^#\/?\??/, ''))
  return {
    group: params.get('syncPanel'),
    connectionId: params.get('connectionId'),
  }
}

export function NativeSyncPanelHost({
  initialGroup,
  initialConnectionId,
}: {
  initialGroup: string
  initialConnectionId: string | null
}) {
  setSyncPanelConnectionId(initialConnectionId)
  const [activeGroup, setActiveGroup] = useState(initialGroup)

  useEffect(() => {
    setSyncPanelConnectionId(initialConnectionId)
  }, [initialConnectionId])

  useEffect(() => {
    let alive = true
    let unlisten: (() => void) | undefined

    const onHashChange = () => {
      const next = readHashSyncTarget()
      if (next.connectionId !== null) setSyncPanelConnectionId(next.connectionId)
      if (next.group) setActiveGroup(next.group)
    }
    window.addEventListener('hashchange', onHashChange)

    void listen<SyncPanelTargetPayload>('sync-panel-target', (event) => {
      if (!alive || !event.payload || typeof event.payload !== 'object') return
      if (
        event.payload.connectionId === null ||
        typeof event.payload.connectionId === 'string'
      ) {
        setSyncPanelConnectionId(event.payload.connectionId)
      }
      if (typeof event.payload.group === 'string' && event.payload.group.trim()) {
        setActiveGroup(event.payload.group.trim())
      }
    })
      .then((stop) => {
        if (alive) unlisten = stop
        else stop()
      })
      .catch(() => {})

    return () => {
      alive = false
      window.removeEventListener('hashchange', onHashChange)
      unlisten?.()
    }
  }, [])

  return <SyncPanel key={activeGroup} group={activeGroup} />
}
