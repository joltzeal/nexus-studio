import { useState, type Dispatch, type SetStateAction } from 'react'
import type { AgentBatchView } from '@nexus/plugin-sdk/agent'
import { Button, EmptyState, SegmentControl } from '@proxyshard/shardx-ui-kit'
import { AssistantIcon } from '../../../shared/icons'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  OUTLINE_BUTTON_CLASS,
} from './controls'
import type { AgentDraft } from './assignment'
import { BatchComposer } from './batch-composer'

type TaskModalMode = 'run' | 'register'

async function openRegisterAssistant(): Promise<void> {
  const { useAssistant } = await import('../../../raccoon/assistant/store')
  useAssistant
    .getState()
    .openWithPrompt('我需要为电商平台注册新账号并完成环境准备，请协助规划执行步骤。')
}

export function TaskModal({
  open,
  onOpenChange,
  connectionId,
  draft,
  setDraft,
  accountsUnavailable,
  productsUnavailable,
  settingsUnavailable,
  onCreated,
  onRuns,
  onSettings,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  connectionId: string | null
  draft: AgentDraft
  setDraft: Dispatch<SetStateAction<AgentDraft>>
  accountsUnavailable: string | null
  productsUnavailable: string | null
  settingsUnavailable: string | null
  onCreated: (batch: AgentBatchView) => void
  onRuns: () => void
  onSettings: () => void
}) {
  const [mode, setMode] = useState<TaskModalMode>('run')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[86vh] w-[960px] max-w-[92vw] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>新建任务</DialogTitle>
        </DialogHeader>
        <div className="flex shrink-0 items-center justify-between gap-2 pb-2">
          <SegmentControl
            value={mode === 'register' ? 'register' : draft.preset}
            onChange={(next) => {
              if (next === 'register') {
                setMode('register')
                return
              }
              setMode('run')
              if (
                next === 'warmup' ||
                next === 'post_listing' ||
                next === 'message' ||
                next === 'inspect_accounts'
              ) {
                setDraft((previous) => ({ ...previous, preset: next }))
              }
            }}
            size="xsmall"
            fit
            items={[
              { value: 'warmup', label: '日常养号' },
              { value: 'post_listing', label: '发布商品' },
              { value: 'message', label: '回复消息' },
              { value: 'inspect_accounts', label: '账号检查' },
              { value: 'register', label: '注册账号' },
            ]}
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pr-0.5">
          {mode === 'register' ? (
            <div className="list-tile flex flex-1 flex-col items-center justify-center gap-3 py-12">
              <EmptyState title="注册账号即将支持" />
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                className={OUTLINE_BUTTON_CLASS}
                leftIcon={<AssistantIcon className="size-3.5" />}
                onClick={() => {
                  onOpenChange(false)
                  void openRegisterAssistant()
                }}
              >
                交给 AI 协助
              </Button>
            </div>
          ) : connectionId ? (
            <BatchComposer
              draft={draft}
              setDraft={setDraft}
              key={connectionId}
              accountsUnavailable={accountsUnavailable}
              productsUnavailable={productsUnavailable}
              settingsUnavailable={settingsUnavailable}
              onRuns={() => {
                onOpenChange(false)
                onRuns()
              }}
              onSettings={onSettings}
              onCreated={(batch) => {
                onOpenChange(false)
                onCreated(batch)
              }}
            />
          ) : (
            <div className="list-tile flex flex-1 items-center justify-center py-12">
              <EmptyState title="请先选择 Workspace" />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
