import { invoke } from '@tauri-apps/api/core'
import type { PluginUiNotice, PluginUiView } from '@nexus/plugin-sdk/ui'
import { useToastStore, toast } from '../../shared/model/toast'
import { clip } from '../../shared/lib/clipboard'
import { t } from '../../shared/i18n'
import { usePluginCatalog } from './catalog'
import type { PluginUiTarget } from './ui-session'
import { PluginUiTaskController } from './ui-task-runtime'
import { VerificationSound } from './verification-sound'
import { pluginProfileStatus } from './ui-profile-store'

const sound = new VerificationSound()
let tasks: PluginUiTaskController | null = null

function showNotice(
  target: PluginUiTarget,
  notice: PluginUiNotice,
  current: () => boolean,
) {
  let id = 0
  const copy = () => {
    void clip
      .write(notice.copyText!)
      .then(() => {
        useToastStore.getState().update(id, {
          action: { label: t('raccoon.pluginRuntime.copied'), run: copy },
        })
      })
      .catch(() => toast.fail({ title: t('raccoon.pluginRuntime.copyFailed') }))
    return false
  }
  id = useToastStore.getState().push(
    {
      kind: notice.tone === 'error' ? 'err' : notice.tone === 'warning' ? 'warn' : 'ok',
      title: notice.title,
      detail: notice.message,
      persistent: true,
      dedupeKey: JSON.stringify([target.pluginId, target.identity, notice.id]),
      action: notice.copyText
        ? { label: t('raccoon.pluginRuntime.copy'), run: copy }
        : undefined,
    },
    null,
  )
  if (notice.tone === 'success' && notice.speech) {
    const failed = () => {
      if (current()) toast.warn({ title: t('raccoon.pluginRuntime.speechFailed') })
    }
    void sound
      .play(notice.speech.channel, notice.speech.code)
      .then((played) => {
        if (!played) failed()
      })
      .catch(failed)
  }
}

export const pluginUiRuntime = {
  // Call directly in the click event, before any confirmation or RPC await.
  arm: () => {
    void sound.arm()
  },
  observe: (target: PluginUiTarget, view: PluginUiView) => tasks?.observe(target, view),
  cancel: (target: PluginUiTarget, ids: readonly string[]) => tasks?.cancel(target, ids),
}

export function startPluginUiRuntime() {
  const controller = new PluginUiTaskController({
    rpc: (input) => invoke('plugin_ui_task_command', { input }),
    notice: (target, notice) => showNotice(target, notice, () => tasks === controller),
    error: (message) => {
      toast.fail({ title: message })
    },
  })
  tasks = controller
  const catalog = () => {
    const state = usePluginCatalog.getState()
    controller.setCatalog(state.plugins)
    pluginProfileStatus.setCatalog(state.plugins, !state.error)
  }
  catalog()
  const unsubscribe = usePluginCatalog.subscribe(catalog)
  return () => {
    unsubscribe()
    controller.dispose()
    if (tasks === controller) tasks = null
    pluginProfileStatus.dispose()
    sound.close()
  }
}
