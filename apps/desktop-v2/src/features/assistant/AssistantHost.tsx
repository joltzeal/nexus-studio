import { lazy, Suspense, useEffect, useState } from 'react'
import { Badge, Button, Tooltip, cn } from '@proxyshard/shardx-ui-kit'
import { AssistantIcon, SpinnerIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { useAssistant } from '../../raccoon/assistant/store'

const AssistantPanel = lazy(() =>
  import('./AssistantPanel').then((m) => ({ default: m.AssistantPanel })),
)

function useBulkBarVisible(): boolean {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (typeof document === 'undefined') return
    const check = () => setVisible(document.querySelector('[data-bulk-bar]') !== null)
    check()
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  return visible
}

export function AssistantHost() {
  const t = useT()
  const isAssistantPage = useNav((s) => s.section === 'assistant')
  const open = useAssistant((s) => s.open)
  const toggleOpen = useAssistant((s) => s.toggleOpen)
  const initialized = useAssistant((s) => s.initialized)
  const bootstrap = useAssistant((s) => s.bootstrap)
  const showFloatingButton = useAssistant((s) => s.settings.showFloatingButton)
  const isRunning = useAssistant((s) => s.activeRunId !== null)
  const pendingApprovalCount = useAssistant((s) =>
    s.sessions.reduce((sum, item) => sum + item.pendingApprovalCount, 0),
  )
  const bulkBarVisible = useBulkBarVisible()

  useEffect(() => {
    if (!initialized) {
      void bootstrap()
    }
  }, [initialized, bootstrap])

  if (isAssistantPage) return null
  if (!open && !showFloatingButton) return null

  return (
    <div
      data-assistant-host=""
      className={cn(
        'assistant-host pointer-events-none fixed right-[16px] z-(--layer-overlay) flex flex-col items-end gap-2',
        bulkBarVisible ? 'bottom-[72px]' : 'bottom-[16px]',
      )}
    >
      {open && (
        <div className="pointer-events-auto">
          <Suspense fallback={null}>
            <AssistantPanel />
          </Suspense>
        </div>
      )}

      {showFloatingButton && (
        <div className="pointer-events-auto">
          <Tooltip
            content={open ? t('assistant.collapseFab') : t('assistant.expandFab')}
            side="left"
          >
            <Button
              size="small"
              mode={open ? 'lighter' : 'stroke'}
              variant={open ? 'primary' : 'neutral'}
              data-assistant-fab=""
              aria-expanded={open}
              aria-label={t('assistant.title')}
              className="rounded-full bg-bg-white-0 shadow-md"
              leftIcon={
                isRunning ? (
                  <SpinnerIcon className="size-3.5 animate-spin text-primary-text" />
                ) : (
                  <AssistantIcon className="size-3.5 text-primary-text" />
                )
              }
              onClick={toggleOpen}
            >
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span>{t('assistant.fabLabel')}</span>
                {pendingApprovalCount > 0 && (
                  <Badge size="small" color="warning" variant="soft">
                    {String(pendingApprovalCount)}
                  </Badge>
                )}
              </span>
            </Button>
          </Tooltip>
        </div>
      )}
    </div>
  )
}
