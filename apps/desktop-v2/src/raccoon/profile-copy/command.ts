import { CopyIcon } from '../../shared/icons'
import { defineCommands, type Command } from '../../shared/commands'
import { t } from '../../shared/i18n'
import { isNativeRaccoon } from '../runtime'
import { workspace } from '../store'
import { openNativeProfileCopy } from './store'

const LIST = { area: 'profiles', page: 'profiles' } as const

export const PROFILE_COPY_COMMAND: Command = {
  ...LIST,
  id: 'profile.copyToWorkspace',
  scope: 'active',
  group: 'open',
  icon: CopyIcon,
  focusAfter: true,
  label: () => t('raccoon.copyDialog.title'),
  keywords: () => ['复制', '跨工作区', 'Workspace', '迁移', '指纹转换', 'Cookie'],
  surfaces: ['rowMenu', 'paletteActions', 'peekMenu'],
  when: (s) =>
    isNativeRaccoon() &&
    s.ids.length === 1 &&
    workspace.state.connections.some(
      (conn) =>
        (conn.providerId === 'shardbrowser' || conn.providerId === 'cloakbrowser') &&
        conn.enabled,
    ) &&
    workspace.state.profiles.some(
      (profile) =>
        profile.id === s.ids[0] &&
        !profile.protected &&
        (profile.providerId === 'cloakbrowser' || profile.providerId === 'shardbrowser'),
    ),
  run: (s) => openNativeProfileCopy(s.ids[0]),
}

defineCommands([PROFILE_COPY_COMMAND])
