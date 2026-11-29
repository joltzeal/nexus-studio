import { nativeApi } from './api'
import { workspace } from './store'

export type NativeSyncMember = {
  profile: string
  excluded: boolean
  driving: boolean
}
export type NativeSyncStatus = {
  group: string
  members: NativeSyncMember[]
  paused: boolean
}
export type NativeSyncLayout = 'row' | 'grid' | 'cascade'

let panelConnectionId: string | null = null

export function setSyncPanelConnectionId(connectionId: string | null) {
  panelConnectionId = connectionId && connectionId.trim() ? connectionId.trim() : null
}

function activeSyncConnectionId(): string | null {
  return panelConnectionId ?? workspace.state.connectionId
}

function status(value: unknown): NativeSyncStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('同步状态返回格式无效')
  }
  const row = value as Record<string, unknown>
  if (
    typeof row.group !== 'string' ||
    typeof row.paused !== 'boolean' ||
    !Array.isArray(row.members) ||
    row.members.some(
      (member) =>
        !member ||
        typeof member !== 'object' ||
        Array.isArray(member) ||
        typeof (member as Record<string, unknown>).profile !== 'string' ||
        typeof (member as Record<string, unknown>).excluded !== 'boolean' ||
        typeof (member as Record<string, unknown>).driving !== 'boolean',
    )
  ) {
    throw new Error('同步状态返回格式无效')
  }
  return row as NativeSyncStatus
}

export async function nativeSyncLaunch(
  profileIds: string[],
  group?: string,
  confirmDirect = false,
) {
  const value = await nativeApi.call('browser_sync_start', {
    connectionId: activeSyncConnectionId(),
    profileIds,
    group: group ?? null,
    confirmDirect,
  })
  if (typeof value !== 'string' || !value) throw new Error('同步启动返回格式无效')
  void workspace.refresh().catch(() => {})
  return value
}

export async function nativeSyncStatus(group: string) {
  return status(
    await nativeApi.call('browser_sync_status', {
      connectionId: activeSyncConnectionId(),
      group,
    }),
  )
}

export async function nativeSyncSetPaused(group: string, paused: boolean) {
  await nativeApi.call('browser_sync_set_paused', {
    connectionId: activeSyncConnectionId(),
    group,
    paused,
  })
}

export async function nativeSyncArrange(group: string, layout: NativeSyncLayout) {
  await nativeApi.call('browser_sync_arrange', {
    connectionId: activeSyncConnectionId(),
    group,
    layout,
  })
}

export async function nativeSyncStop(group: string) {
  await nativeApi.call('browser_sync_stop', {
    connectionId: activeSyncConnectionId(),
    group,
  })
}

export async function nativeSyncSetExcluded(
  group: string,
  profile: string,
  excluded: boolean,
) {
  await nativeApi.call('browser_sync_set_excluded', {
    connectionId: activeSyncConnectionId(),
    group,
    profile,
    excluded,
  })
}

export async function nativeSyncClosePanel() {
  await nativeApi.call('browser_sync_close_panel')
}
