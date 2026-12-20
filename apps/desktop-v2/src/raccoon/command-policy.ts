import type { Command, Subject } from '../shared/commands/types'
import { isNativeRaccoon } from './runtime'
import { workspace, openNativeEditor } from './store'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeProfileCdp, nativeProfileFocus } from './profile-cookies-api'
import { clip } from '../shared/lib/clipboard'
import { useAutomation } from '../entities/automation/lib/useAutomation'
import { captureAutomationScope } from '../entities/automation/lib/scope'
import { useLabUnlock } from './app-meta'
import {
  connectionSupportsChromiumBookmarks,
  connectionSupportsChromiumExtensions,
} from './shardbrowser-library-api'

const SUPPORTED = new Set([
  'profile.start',
  'profile.startHeadless',
  'profile.stop',
  'profile.launchSynced',
  'profile.cancelStart',
  'profile.openPeek',
  'profile.showInList',
  'profile.edit',
  'profile.rename',
  'profile.moveToFolder',
  'profile.removeFromFolder',
  'profile.copyId',
  'profile.trash',
  'profile.select',
  'profile.selectAll',
  'profile.closePeek',
  'profile.clearSelection',
  'profile.moveThrough',
  'profile.firstLast',
  'profile.selectRange',
  'profile.addToSelection',
  'profile.new',
  'profile.batchNew',
  'profile.attachExisting',
  'profile.syncAllVendor',
  'profile.arrangeGrid',
  'profile.arrangeDiagonal',
  'profile.clearCookies',
  'profile.clearCache',
  'profile.clearLocalData',
  'profile.resetClosingState',
  'profile.editView',
  'app.newFolder',
  'folder.open',
  'folder.edit',
  'folder.delete',
  'app.filter',
  'proxy.openPeek',
  'proxy.test',
  'proxy.verifyPayment',
  'proxy.copyAddress',
  'proxy.assign',
  'proxy.export',
  'proxy.delete',
  'proxy.select',
  'proxy.selectAll',
  'proxy.closePeek',
  'proxy.clearSelection',
  'proxy.moveThrough',
  'proxy.firstLast',
  'proxy.new',
  'proxy.import',
  'profile.proxy',
  'profile.tags',
  'profile.clone',
  'profile.saveAsTemplate',
  'profile.copyToWorkspace',
  'profile.verifyPayment',
  'profile.pin',
  'profile.unpin',
  'profile.setPassword',
  'profile.changePassword',
  'profile.removePassword',
  'trash.restore',
  'trash.deleteForGood',
  'trash.empty',
  'profile.copyCdp',
  'profile.showWindow',
  'profile.exportCookies',
  'profile.importCookies',
  'profile.export',
  'profile.import',
  'profile.regenerate',
  'profile.fold.continue',
  'profile.unfold.continue',
  'profile.fold.needs',
  'profile.unfold.needs',
  'bookmark.new',
  'bookmark.import',
  'nav.extensions',
  'nav.bookmarks',
  'nav.automation',
  'automation.save',
  'app.tidyCanvas',
  'app.palette',
  'assistant.toggle',
  'assistant.newSession',
  'app.shortcuts',
  'app.stopAll',
  'app.theme',
  'app.themeLight',
  'app.themeDark',
  'app.themeSystem',
  'app.themePreset',
  'app.themePresetDefault',
  'app.themePresetGraphite',
  'app.themePresetOcean',
  'app.themePresetForest',
  'app.themePresetSand',
  'app.toggleSidebar',
  'nav.profiles',
  'nav.proxies',
  'nav.fingerprints',
  'nav.trash',
  'nav.settings',
  'settings.general',
  'settings.appearance',
  'settings.assistant',
  'settings.profiles',
  'settings.tags',
  'settings.views',
  'settings.api',
  'settings.storage',
  'settings.other',
  'settings.about',
  'settings.laboratory',
])

/** Palette rows that have no Raccoon integration and stay out of the search. */
const HIDDEN = new Set([
  'app.whatsNew',
  'app.tour',
  'nav.team',
  'team.create',
  'team.join',
  'team.addMember',
  'sync.now',
])

/** The Settings tabs whose content Raccoon actually provides. */
const SETTINGS_TABS = new Set([
  'settings.general',
  'settings.appearance',
  'settings.assistant',
  'settings.profiles',
  'settings.tags',
  'settings.views',
  'settings.api',
  'settings.storage',
  'settings.other',
  'settings.about',
  'settings.laboratory',
])

const PASSWORD_COMMANDS = new Set([
  'profile.setPassword',
  'profile.changePassword',
  'profile.removePassword',
])

const CDP_COMMANDS = new Set(['profile.copyCdp', 'profile.showWindow'])

const COOKIE_COMMANDS = new Set(['profile.exportCookies', 'profile.importCookies'])

const BITBROWSER_ONLY_COMMANDS = new Set([
  'profile.arrangeGrid',
  'profile.arrangeDiagonal',
  'profile.clearCookies',
  'profile.clearCache',
  'profile.resetClosingState',
])

const SHARDBROWSER_ONLY_COMMANDS = new Set([
  'profile.export',
  'profile.import',
  'profile.regenerate',
  'profile.saveAsTemplate',
  'profile.clearLocalData',
])

export function nativeCommandVisible(command: Command): boolean {
  if (!isNativeRaccoon()) return true
  if (HIDDEN.has(command.id)) return false
  if (command.id.startsWith('settings.')) {
    if (!SETTINGS_TABS.has(command.id)) return false
    if (command.id === 'settings.laboratory') return useLabUnlock.getState().unlocked
  }
  const connection = workspace.state.connections.find(
    (row) => row.id === workspace.state.connectionId,
  )
  const provider = connection?.providerId
  if (PASSWORD_COMMANDS.has(command.id)) return provider === 'shardbrowser'
  if (command.id === 'profile.saveAsTemplate') return provider === 'shardbrowser'
  if (command.id === 'profile.clearLocalData') return provider === 'shardbrowser'
  if (command.id === 'profile.startHeadless')
    return (
      provider === 'bitbrowser' ||
      provider === 'shardbrowser' ||
      provider === 'cloakbrowser' ||
      provider === 'aliasmode'
    )
  if (command.id === 'profile.syncAllVendor') return !!connection?.capabilities.attach
  if (BITBROWSER_ONLY_COMMANDS.has(command.id)) return provider === 'bitbrowser'
  if (COOKIE_COMMANDS.has(command.id))
    return provider === 'shardbrowser' || provider === 'bitbrowser'
  if (command.id === 'nav.fingerprints') return provider === 'shardbrowser'
  if (command.id === 'nav.bookmarks' || command.area === 'bookmarks')
    return connectionSupportsChromiumBookmarks(connection)
  if (command.id === 'nav.extensions')
    return connectionSupportsChromiumExtensions(connection)
  if (command.id === 'profile.import')
    return provider === 'shardbrowser' && workspace.createBlockReason() === null
  return true
}

export function nativeCommandReason(command: Command, subject: Subject): string | null {
  if (!isNativeRaccoon()) return null
  if (!SUPPORTED.has(command.id)) return t('raccoon.commandPolicy.notConnected')
  if (command.id === 'settings.laboratory' && !useLabUnlock.getState().unlocked) {
    return t('raccoon.commandPolicy.labLocked')
  }
  if (command.id === 'profile.attachExisting' || command.id === 'profile.syncAllVendor') {
    return workspace.attachBlockReason()
  }
  if (command.id === 'profile.copyToWorkspace') {
    const source = workspace.state.profiles.find((row) => row.id === subject.ids[0])
    if (!source) return t('raccoon.commandPolicy.profileMissing')
    if (source.protected) return t('raccoon.presets.removePasswordFirst')
    if (source.providerId !== 'cloakbrowser' && source.providerId !== 'shardbrowser')
      return t('raccoon.copyDialog.errSourceProvider')
    if (source.state !== 'stopped') return t('raccoon.copyDialog.errSourceNotStopped')
    if (source.proxyMode === 'provider') return t('raccoon.copyDialog.errProviderProxy')
    if (workspace.state.busy.has(source.id)) return t('raccoon.rowActions.busy')
    if (
      !workspace.state.connections.some(
        (row) =>
          (row.providerId === 'shardbrowser' || row.providerId === 'cloakbrowser') &&
          row.enabled,
      )
    )
      return t('raccoon.copyDialog.errEnableManagedWorkspace')
    return null
  }
  const connection = workspace.state.connections.find(
    (row) => row.id === workspace.state.connectionId,
  )
  const provider = connection?.providerId
  if (command.id === 'nav.fingerprints' && provider !== 'shardbrowser') {
    return t('raccoon.commandPolicy.managedWorkspaceOnly')
  }
  if (
    (command.id === 'nav.bookmarks' || command.area === 'bookmarks') &&
    !connectionSupportsChromiumBookmarks(connection)
  ) {
    return t('raccoon.commandPolicy.chromiumWorkspaceOnly')
  }
  if (
    command.id === 'nav.extensions' &&
    !connectionSupportsChromiumExtensions(connection)
  ) {
    return t('raccoon.commandPolicy.chromiumWorkspaceOnly')
  }
  if (PASSWORD_COMMANDS.has(command.id) && provider !== 'shardbrowser') {
    return t('raccoon.commandPolicy.passwordManagedOnly')
  }
  if (
    CDP_COMMANDS.has(command.id) &&
    provider !== 'shardbrowser' &&
    provider !== 'cloakbrowser' &&
    provider !== 'bitbrowser' &&
    provider !== 'aliasmode'
  ) {
    const label =
      provider === 'adspower'
        ? 'AdsPower'
        : (connection?.name ?? t('raccoon.commandPolicy.providerFallback'))
    return t('raccoon.commandPolicy.providerActionUnsupported', { provider: label })
  }
  if (
    COOKIE_COMMANDS.has(command.id) &&
    provider !== 'shardbrowser' &&
    provider !== 'bitbrowser'
  ) {
    const label =
      provider === 'adspower'
        ? 'AdsPower'
        : (connection?.name ?? t('raccoon.commandPolicy.providerFallback'))
    return t('raccoon.commandPolicy.providerActionUnsupported', { provider: label })
  }
  if (BITBROWSER_ONLY_COMMANDS.has(command.id) && provider !== 'bitbrowser') {
    const label =
      provider === 'adspower'
        ? 'AdsPower'
        : (connection?.name ?? t('raccoon.commandPolicy.providerFallback'))
    return t('raccoon.commandPolicy.providerActionUnsupported', { provider: label })
  }
  if (provider !== 'shardbrowser' && SHARDBROWSER_ONLY_COMMANDS.has(command.id)) {
    const label =
      provider === 'bitbrowser'
        ? t('raccoon.settings.bitBrowserTitle')
        : provider === 'adspower'
          ? 'AdsPower'
          : (connection?.name ?? t('raccoon.commandPolicy.providerFallback'))
    return t('raccoon.commandPolicy.providerActionUnsupported', { provider: label })
  }
  const updateSupported = (
    workspace.state.probe?.capabilities ?? connection?.capabilities
  )?.update
  if (
    ['profile.edit', 'profile.rename', 'profile.proxy'].includes(command.id) &&
    updateSupported === false
  ) {
    return provider === 'adspower'
      ? t('raccoon.commandPolicy.adspowerEditInApp')
      : t('raccoon.commandPolicy.providerEditUnsupported', {
          provider: connection?.name ?? t('raccoon.commandPolicy.providerFallback'),
        })
  }
  if (
    ['nav.automation', 'automation.save', 'app.tidyCanvas'].includes(command.id) &&
    !workspace.state.connectionId
  )
    return t('raccoon.shell.selectWorkspace')
  if (
    command.id === 'profile.new' ||
    command.id === 'profile.batchNew' ||
    command.id === 'profile.import' ||
    command.id === 'profile.clone'
  )
    return workspace.createBlockReason()
  if (command.id === 'profile.launchSynced' && provider !== 'shardbrowser')
    return t('raccoon.commandPolicy.syncManagedOnly')
  if (command.id === 'app.newFolder' && !workspace.state.connectionId)
    return t('raccoon.commandPolicy.enableConnectionFirst')
  if (
    command.id === 'proxy.assign' &&
    (!workspace.state.connectionId || workspace.state.profiles.length === 0)
  )
    return t('raccoon.commandPolicy.selectWorkspaceWithProfiles')
  const profiles = workspace.state.profiles.filter((row) => subject.ids.includes(row.id))
  if (
    provider === 'aliasmode' &&
    (CDP_COMMANDS.has(command.id) || command.id === 'profile.startHeadless') &&
    profiles.some((row) => row.settings.aliasEngine === 'firefox')
  ) {
    return t('raccoon.commandPolicy.aliasFirefoxUnsupported')
  }
  if (profiles.some((row) => workspace.state.busy.has(row.id)))
    return t('raccoon.rowActions.busy')
  if (
    (command.id === 'profile.saveAsTemplate' ||
      command.id === 'profile.clearLocalData') &&
    profiles.some((row) => row.protected)
  )
    return t('raccoon.presets.removePasswordFirst')
  if (
    [
      'profile.trash',
      'profile.importCookies',
      'profile.clearCookies',
      'profile.clearCache',
      'profile.clearLocalData',
      'profile.setPassword',
      'profile.changePassword',
      'profile.removePassword',
    ].includes(command.id) &&
    profiles.some((row) => row.state !== 'stopped')
  )
    return t('raccoon.commandPolicy.stopProfileFirst')
  if (
    command.id === 'profile.resetClosingState' &&
    profiles.some((row) => row.state === 'running')
  )
    return t('raccoon.commandPolicy.stopProfileFirst')
  if (
    [
      'profile.edit',
      'profile.rename',
      'profile.proxy',
      'profile.clone',
      'profile.regenerate',
      'profile.saveAsTemplate',
    ].includes(command.id) &&
    profiles.some((row) =>
      row.providerId === 'shardbrowser'
        ? row.state !== 'stopped' && row.state !== 'running'
        : row.state !== 'stopped',
    )
  )
    return t('raccoon.commandPolicy.stopProfileFirst')
  return null
}

export function runNativeCommand(command: Command, subject: Subject): boolean {
  if (!isNativeRaccoon()) return false
  if (command.id === 'app.tidyCanvas') {
    const scope = captureAutomationScope()
    const id = useAutomation.getState().openId
    if (id)
      void useAutomation
        .getState()
        .tidy(id)
        .then(() => {
          if (scope.current())
            toast.undo(t('raccoon.commandPolicy.canvasTidied'), () => {
              if (scope.current() && useAutomation.getState().openId === id)
                void useAutomation.getState().undo()
            })
        })
    return true
  }
  if (command.id === 'profile.copyCdp') {
    void nativeProfileCdp(subject.ids[0])
      .then((info) => clip.write(info.web_socket_debugger_url))
      .then(
        () => toast.ok(t('commands.copiedCdp')),
        (error) =>
          toast.fail({ title: t('raccoon.commandPolicy.readCdpFailed'), detail: error }),
      )
    return true
  }
  if (command.id === 'profile.showWindow') {
    void nativeProfileFocus(subject.ids[0]).catch((error) =>
      toast.fail({ title: t('raccoon.commandPolicy.showBrowserFailed'), detail: error }),
    )
    return true
  }
  if (command.id === 'profile.copyId') {
    void clip.write(subject.ids[0]).then(
      () => toast.ok(t('profileRow.idCopied')),
      (error) => toast.fail({ title: t('profileRow.copyIdFailed'), detail: error }),
    )
    return true
  }
  if (command.id === 'profile.new') {
    openNativeEditor(null)
    return true
  }
  if (command.id === 'profile.batchNew') {
    openNativeEditor(null, { batch: true })
    return true
  }
  if (command.id === 'profile.edit') {
    openNativeEditor(subject.ids[0])
    return true
  }
  if (command.id === 'profile.rename') {
    const target = workspace.state.profiles.find((row) => row.id === subject.ids[0])
    if (target?.protected) {
      openNativeEditor(subject.ids[0])
      return true
    }
    return false
  }
  if (command.id === 'profile.saveAsTemplate') {
    void import('./SaveTemplateDialog').then(({ openNativeSaveTemplateFromProfile }) =>
      openNativeSaveTemplateFromProfile(subject.ids[0]),
    )
    return true
  }
  return false
}
