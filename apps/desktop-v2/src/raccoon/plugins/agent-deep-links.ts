import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { navigateDetail, parseAgentDeepLink } from './detail-navigation'
import { t } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'

export function startAgentDeepLinks() {
  if (!isTauri()) return () => {}
  let active = true
  let stop: (() => void) | undefined
  const open = (urls: unknown) => {
    if (!active || !Array.isArray(urls)) return
    for (const raw of urls) {
      if (typeof raw !== 'string') continue
      const request = parseAgentDeepLink(raw)
      if (request) navigateDetail(request)
    }
  }
  void listen<string[]>('deep-link://new-url', (event) => open(event.payload))
    .then(async (unlisten) => {
      if (!active) {
        unlisten()
        return
      }
      stop = unlisten
      try {
        open(await invoke<unknown>('plugin:deep-link|get_current'))
      } catch {
        if (active) toast.err(t('raccoon.shell.agentDeepLinkReadFailed'))
      }
    })
    .catch(() => {
      if (active) toast.err(t('raccoon.shell.agentDeepLinkListenFailed'))
    })
  return () => {
    if (!active) return
    active = false
    stop?.()
    stop = undefined
  }
}
