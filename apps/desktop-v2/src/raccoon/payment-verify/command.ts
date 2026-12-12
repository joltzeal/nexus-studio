import { VirtualCardPluginIcon } from '../../shared/icons'
import { defineCommands, type Command } from '../../shared/commands'
import { t } from '../../shared/i18n'
import { isNativeRaccoon } from '../runtime'
import { workspace } from '../store'
import { openPaymentVerifyProfile, openPaymentVerifyProxies } from './store'

const PROXIES_LIST = { area: 'proxies', page: 'proxies' } as const
const PROFILES_LIST = { area: 'profiles', page: 'profiles' } as const

export const PROXY_VERIFY_PAYMENT_COMMAND: Command = {
  ...PROXIES_LIST,
  id: 'proxy.verifyPayment',
  scope: 'selection',
  group: 'run',
  icon: VirtualCardPluginIcon,
  focusAfter: true,
  label: () => t('raccoon.paymentVerify.commandLabel'),
  keywords: () => ['Stripe', 'PayPal', '支付', 'Payment', '403', 'Checkout', '表单'],
  surfaces: ['rowMenu', 'bulkBar', 'palette'],
  when: (s) => isNativeRaccoon() && s.ids.length > 0 && s.ids.length <= 50,
  run: (s) => openPaymentVerifyProxies(s.ids),
}

export const PROFILE_VERIFY_PAYMENT_COMMAND: Command = {
  ...PROFILES_LIST,
  id: 'profile.verifyPayment',
  scope: 'active',
  group: 'open',
  icon: VirtualCardPluginIcon,
  focusAfter: true,
  label: () => t('raccoon.paymentVerify.commandLabel'),
  keywords: () => ['Stripe', 'PayPal', '支付', 'Payment', '403', 'Checkout', '表单'],
  surfaces: ['rowMenu', 'paletteActions', 'peekMenu'],
  when: (s) =>
    isNativeRaccoon() &&
    s.ids.length === 1 &&
    Boolean(workspace.state.connectionId) &&
    workspace.state.profiles.some(
      (profile) => profile.id === s.ids[0] && !profile.protected,
    ),
  run: (s) => openPaymentVerifyProfile(s.ids[0]),
}

defineCommands([PROXY_VERIFY_PAYMENT_COMMAND, PROFILE_VERIFY_PAYMENT_COMMAND])
