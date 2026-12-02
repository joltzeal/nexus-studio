import type { T } from '../../shared/i18n'
import type { RolePreset } from './rbac'
import type { PluginGateReason, SyncRuntimeState } from './types'

export function syncStatusLabel(t: T, state: SyncRuntimeState): string {
  switch (state) {
    case 'disconnected':
      return t('raccoon.teamSync.statusDisconnected')
    case 'idle':
      return t('raccoon.teamSync.statusIdle')
    case 'syncing':
      return t('raccoon.teamSync.statusSyncing')
    case 'offline':
      return t('raccoon.teamSync.statusOffline')
    case 'error':
      return t('raccoon.teamSync.statusError')
    case 'revoked':
      return t('raccoon.teamSync.statusRevoked')
    case 'needs_invite':
      return t('raccoon.teamSync.statusNeedsInvite')
  }
}

export function rolePresetLabel(t: T, preset: RolePreset): string {
  switch (preset) {
    case 'view':
      return t('raccoon.teamSync.presetView')
    case 'run':
      return t('raccoon.teamSync.presetRun')
    case 'edit':
      return t('raccoon.teamSync.presetEdit')
    case 'full':
      return t('raccoon.teamSync.presetFull')
  }
}

export function pluginGateLabel(t: T, reason: PluginGateReason): string {
  switch (reason) {
    case 'ok':
      return t('raccoon.teamSync.gateOk')
    case 'no_permission':
      return t('raccoon.teamSync.gateNoPermission')
    case 'not_installed':
      return t('raccoon.teamSync.gateNotInstalled')
    case 'unlicensed':
      return t('raccoon.teamSync.gateUnlicensed')
    case 'outdated':
      return t('raccoon.teamSync.gateOutdated')
  }
}
