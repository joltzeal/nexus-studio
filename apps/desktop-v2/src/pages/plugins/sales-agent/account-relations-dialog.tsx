import { useEffect, useMemo, useState } from 'react'
import { Input } from '@proxyshard/shardx-ui-kit'
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FIELD_CONTROL_CLASS,
  OUTLINE_BUTTON_CLASS,
} from './controls'
import {
  setAccountAddress,
  setAccountMailbox,
  type AgentAccountDetail,
} from './accounts-api'
import { agentError } from './api'
import { emailApi, supportsEmailBase } from '../../../raccoon/plugins/email/api'
import type { MailboxView } from '../../../raccoon/plugins/email/model'
import { addressApi } from '../../../raccoon/plugins/address-generator/client'
import {
  addressText,
  type SavedProfile,
} from '../../../raccoon/plugins/address-generator/model'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'

export function AccountMailboxPickerDialog({
  open,
  accountId,
  currentMailboxId,
  onClose,
  onSaved,
}: {
  open: boolean
  accountId: string
  currentMailboxId: string | null
  onClose: () => void
  onSaved: (detail: AgentAccountDetail) => void
}) {
  const emailPlugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.email'),
  )
  const available = supportsEmailBase(emailPlugin)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<MailboxView[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !available) return
    let active = true
    setLoading(true)
    setError(null)
    void emailApi
      .listAllMailboxes()
      .then((res) => {
        if (active) setItems(res.items.filter((m) => m.enabled))
      })
      .catch((cause) => {
        if (active) setError(agentError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, available])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((m) => m.email.toLowerCase().includes(q))
  }, [items, query])

  async function selectMailbox(mailbox: MailboxView | null) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const updated = await setAccountMailbox(
        accountId,
        mailbox
          ? {
              pluginId: 'studio.email',
              mailboxId: mailbox.id,
              email: mailbox.email,
              linkedAt: new Date().toISOString(),
            }
          : null,
      )
      onSaved(updated)
      onClose()
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent className="sales-agent-dialog max-w-[460px]" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>关联邮箱</DialogTitle>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {!available ? (
          <Alert variant="destructive">
            <AlertDescription>邮箱插件未启用或未运行。</AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-2.5">
            <Input
              inputSize="xsmall"
              aria-label="搜索邮箱"
              className={FIELD_CONTROL_CLASS}
              value={query}
              placeholder="搜索邮箱地址"
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto">
              {loading ? (
                <div className="py-4 text-center text-help text-text-sub-600">
                  正在读取…
                </div>
              ) : filtered.length === 0 ? (
                <div className="py-4 text-center text-help text-text-sub-600">
                  暂无可用邮箱
                </div>
              ) : (
                filtered.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 px-3 py-2"
                  >
                    <span className="truncate text-ui text-text-strong-950">
                      {m.email}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className={OUTLINE_BUTTON_CLASS}
                      disabled={busy}
                      onClick={() => void selectMailbox(m)}
                    >
                      {m.id === currentMailboxId ? '当前' : '选择'}
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        <DialogFooter>
          <div className="flex justify-between gap-2">
            {currentMailboxId ? (
              <Button
                size="sm"
                variant="outline"
                className={OUTLINE_BUTTON_CLASS}
                disabled={busy}
                onClick={() => void selectMailbox(null)}
              >
                解除关联
              </Button>
            ) : (
              <span />
            )}
            <Button
              size="sm"
              variant="outline"
              className={OUTLINE_BUTTON_CLASS}
              disabled={busy}
              onClick={onClose}
            >
              关闭
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AccountAddressPickerDialog({
  open,
  accountId,
  currentAddressId,
  onClose,
  onSaved,
}: {
  open: boolean
  accountId: string
  currentAddressId: string | null
  onClose: () => void
  onSaved: (detail: AgentAccountDetail) => void
}) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SavedProfile[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError(null)
    void addressApi
      .listAll(query.trim())
      .then((res) => {
        if (active) setItems(res.items)
      })
      .catch((cause) => {
        if (active) setError(agentError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, query])

  async function selectAddress(profile: SavedProfile | null) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const updated = await setAccountAddress(
        accountId,
        profile
          ? {
              id: profile.id,
              fullName: `${profile.firstName} ${profile.lastName}`.trim(),
              address: addressText(profile),
              city: profile.city,
              state: profile.state,
              postalCode: profile.postalCode,
              countryCode: profile.countryCode,
              linkedAt: new Date().toISOString(),
            }
          : null,
      )
      onSaved(updated)
      onClose()
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent className="sales-agent-dialog max-w-[480px]" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>关联地址</DialogTitle>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-col gap-2.5">
          <Input
            inputSize="xsmall"
            aria-label="搜索地址"
            className={FIELD_CONTROL_CLASS}
            value={query}
            placeholder="搜索姓名或街道"
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto">
            {loading ? (
              <div className="py-4 text-center text-help text-text-sub-600">
                正在读取…
              </div>
            ) : items.length === 0 ? (
              <div className="py-4 text-center text-help text-text-sub-600">
                暂无已保存地址
              </div>
            ) : (
              items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 px-3 py-2"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {item.firstName} {item.lastName}
                    </span>
                    <span className="truncate text-micro text-text-soft-400">
                      {addressText(item)}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className={OUTLINE_BUTTON_CLASS}
                    disabled={busy}
                    onClick={() => void selectAddress(item)}
                  >
                    {item.id === currentAddressId ? '当前' : '选择'}
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
        <DialogFooter>
          <div className="flex justify-between gap-2">
            {currentAddressId ? (
              <Button
                size="sm"
                variant="outline"
                className={OUTLINE_BUTTON_CLASS}
                disabled={busy}
                onClick={() => void selectAddress(null)}
              >
                解除关联
              </Button>
            ) : (
              <span />
            )}
            <Button
              size="sm"
              variant="outline"
              className={OUTLINE_BUTTON_CLASS}
              disabled={busy}
              onClick={onClose}
            >
              关闭
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
