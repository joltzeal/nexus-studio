import { useEffect, useState } from 'react'
import { Alert, Button, DialogModal, Input } from '@proxyshard/shardx-ui-kit'
import { toast } from '../../../shared/model/toast'
import {
  listAccounts,
  setAccountAddress,
  type AgentAccountSummary,
} from '../sales-agent/accounts-api'
import { addressApi } from '../../../raccoon/plugins/address-generator/client'
import {
  addressText,
  type Profile,
  type SavedProfile,
} from '../../../raccoon/plugins/address-generator/model'
import { useWorkspace } from '../../../raccoon/store'
import { usePluginTask } from '../usePluginTask'

export function LinkAccountDialog({
  profile,
  onSaved,
  onClose,
}: {
  profile: Profile
  onSaved: (profile: SavedProfile, durable: boolean) => void
  onClose: () => void
}) {
  const connectionId = useWorkspace().connectionId
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<AgentAccountSummary[]>([])
  const [pending, setPending] = useState<AgentAccountSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const task = usePluginTask()

  useEffect(() => {
    let alive = true
    if (!connectionId) {
      setItems([])
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    void listAccounts(connectionId, { query: query.trim() || null })
      .then(
        (result) => {
          if (alive) setItems(result)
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

  async function confirm() {
    if (!pending || !task.acquire()) return
    const token = task.begin()
    setBusy(true)
    setError(null)
    try {
      const saved = await addressApi.save(profile)
      if (!task.current(token)) return
      onSaved(saved.item, saved.storageDurable)
      await setAccountAddress(pending.id, {
        id: saved.item.id,
        fullName: `${profile.firstName} ${profile.lastName}`.trim(),
        address: addressText(profile),
        city: profile.city,
        state: profile.state,
        postalCode: profile.postalCode,
        country: profile.county,
      })
      if (!task.current(token)) return
      toast.ok('已保存并关联账号地址')
      onClose()
    } catch (cause) {
      if (task.current(token)) {
        setError(cause instanceof Error ? cause.message : '关联失败，请核对后重试')
      }
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  return (
    <DialogModal
      open
      title={pending ? '确认账号地址' : '关联账号'}
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <div className="flex flex-col gap-3">
        {error ? <Alert status="error" variant="lighter">{error}</Alert> : null}
        {!connectionId ? (
          <div className="text-help text-text-sub-600">请先选择 Workspace。</div>
        ) : pending ? (
          <div className="flex flex-col gap-2">
            <div className="text-ui text-text-strong-950">
              账号：{pending.account}
            </div>
            <div className="text-help text-text-sub-600">
              地址：{addressText(profile)}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={busy}
                onClick={() => setPending(null)}
              >
                返回
              </Button>
              <Button
                size="xsmall"
                isLoading={busy}
                disabled={busy}
                onClick={() => void confirm()}
              >
                确认关联
              </Button>
            </div>
          </div>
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
              ) : items.length === 0 ? (
                <div className="py-4 text-center text-help text-text-sub-600">
                  暂无账号
                </div>
              ) : (
                items.map((item) => (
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
                      onClick={() => setPending(item)}
                    >
                      选择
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
