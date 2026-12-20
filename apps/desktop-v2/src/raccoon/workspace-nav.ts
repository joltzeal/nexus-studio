import { captureAutomationScope } from '../entities/automation/lib/scope'
import { useNav } from '../shared/model/navigation'
import { confirmLeave } from '../shared/model/unsaved'
import { cancelDetailNavigation } from './plugins/detail-navigation'
import { usePluginCatalog } from './plugins/catalog'
import { useAttachProfiles } from './attach/store'
import { useProfileCopy } from './profile-copy/store'
import { useProfileClearData } from './profile-clear-data/store'
import {
  connectionSupportsChromiumBookmarks,
  connectionSupportsChromiumExtensions,
} from './shardbrowser-library-api'
import { workspace } from './store'

export async function selectNativeWorkspace(
  id: string,
  options?: { section?: 'profiles' },
): Promise<boolean> {
  const scope = captureAutomationScope()
  if (!(await confirmLeave())) return false
  if (!scope.current()) return false
  cancelDetailNavigation()
  useAttachProfiles.getState().close()
  useProfileCopy.getState().close()
  useProfileClearData.getState().close()
  await workspace.select(id)
  if (workspace.state.connectionId !== id) return false
  const targetConnection = workspace.state.connections.find((row) => row.id === id)
  const providerId = targetConnection?.providerId
  const current = useNav.getState().section
  const next = options?.section
    ? options.section
    : current === 'automation' || current === 'plugins'
      ? current
      : (current === 'fingerprints' && providerId === 'shardbrowser') ||
          (current === 'bookmarks' &&
            connectionSupportsChromiumBookmarks(targetConnection)) ||
          (current === 'extensions' &&
            connectionSupportsChromiumExtensions(targetConnection))
        ? current
        : 'profiles'
  if (next !== 'plugins') usePluginCatalog.setState({ activeId: null })
  if (next === current) useNav.setState({ section: next })
  else await useNav.getState().setSection(next)
  return true
}
