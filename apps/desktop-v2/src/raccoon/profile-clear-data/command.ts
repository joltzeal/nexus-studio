import { DeleteIcon } from '../../shared/icons'
import { defineCommands, type Command } from '../../shared/commands'
import { t } from '../../shared/i18n'
import { isNativeRaccoon } from '../runtime'
import { workspace } from '../store'
import { openNativeProfileClearData } from './store'

const LIST = { area: 'profiles', page: 'profiles' } as const

export const PROFILE_CLEAR_LOCAL_DATA_COMMAND: Command = {
  ...LIST,
  id: 'profile.clearLocalData',
  scope: 'active',
  group: 'copy',
  icon: DeleteIcon,
  focusAfter: true,
  label: () => t('raccoon.clearLocalData.command'),
  keywords: () => [
    '清理',
    '清空',
    'Cookie',
    '缓存',
    '本地数据',
    '站点存储',
    '历史记录',
    'clear',
    'cache',
    'cookies',
  ],
  surfaces: ['rowMenu', 'paletteActions', 'peekMenu'],
  when: (s) =>
    isNativeRaccoon() &&
    s.ids.length === 1 &&
    workspace.state.profiles.some(
      (profile) => profile.id === s.ids[0] && profile.providerId === 'shardbrowser',
    ),
  run: (s) => openNativeProfileClearData(s.ids[0]),
}

defineCommands([PROFILE_CLEAR_LOCAL_DATA_COMMAND])
