import { useEffect, useState } from 'react'
import { Alert, Button, DialogModal, Input } from '@proxyshard/shardx-ui-kit'
import { toast } from '../../../shared/model/toast'
import {
  listAccounts,
  setAccountMailbox,
  type AgentAccountSummary,
} from '../sales-agent/accounts-api'
import { useWorkspace } from '../../../raccoon/store'
import { usePluginTask } from '../usePluginTask'

export function MailboxRelationDialog({
  mailbox,
  onSaved,
  onClose,
}: {
  mailbox: { id: string; email: string; enabled: boolean }
  onSaved: () => void
  onClose: () => void
}) {
  const connectionId = useWorkspace().connectionId
  const [query, setQuery] = useState('')
  const [accounts, setAccounts] = useState<AgentAccountSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const task = usePluginTask()

  useEffect(() => {
    let alive = true
    if (!connectionId) {
      setAccounts([])
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    void listAccounts(connectionId, { query: query.trim() || null })
      .then(
        (items) => {
          if (alive) setAccounts(items)
        },
        (cause) => {
          if (alive) setError(cause instanceof Error ? cause.message : '账号列表读取失败')
        },
      )
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [connectionId, query])

  async function linkAccount(target: AgentAccountSummary) {
    if (!task.acquire()) return
    const token = task.begin()
    setBusyId(target.id)
    setError(null)
    try {
      await setAccountMailbox(target.id, {
        id: mailbox.id,
        email: mailbox.email,
      })
      if (!task.current(token)) return
      toast.ok('已关联邮箱')
      onSaved()
      onClose()
    } catch (cause) {
      if (task.current(token)) {
        setError(cause instanceof Error ? cause.message : '关联失败')
      }
    } finally {
      task.release()
      if (task.current(token)) setBusyId(null)
    }
  }

  return (
    <DialogModal
      open
      title="关联账号"
      onOpenChange={(open) => {
        if (!open && !busyId) onClose()
      }}
    >
      <div className="flex flex-col gap-3">
        {error ? <Alert status="error" variant="lighter">{error}</Alert> : null}
        <div className="text-help text-text-sub-600">{mailbox.email}</div>
        {!connectionId ? (
          <div className="text-help text-text-sub-600">请先选择 Workspace。</div>
        ) : (
          <>
            <Input
              inputSize="xsmall"
              aria-label="搜索账号"
              placeholder="搜索账号"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto">
              {loading ? (
                <div className="py-4 text-center text-help text-text-sub-600">
                  加载中…
                </div>
              ) : accounts.length === 0 ? (
                <div className="py-4 text-center text-help text-text-sub-600">
                  暂无账号
                </div>
              ) : (
                accounts.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 px-3 py-2"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-ui font-medium text-text-strong-950">
                        {item.account}
                      </span>
                      <span className="truncate text-micro text-text-soft-400">
                        {item.platformId} / {item.siteCode}
                      </span>
                    </div>
                    <Button
                      size="xsmall"
                      mode="stroke"
                      variant="neutral"
                      isLoading={busyId === item.id}
                      disabled={Boolean(busyId)}
                      onClick={() => void linkAccount(item)}
                    >
                      关联
                    </Button>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </DialogModal>
  )
}
