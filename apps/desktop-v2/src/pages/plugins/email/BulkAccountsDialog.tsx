import { useMemo, useState } from 'react'
import { Alert, Button, DialogModal, Input, Select } from '@proxyshard/shardx-ui-kit'
import {
  ACCOUNT_PLATFORMS,
  defaultSiteForPlatform,
  importAccounts,
  sitesForPlatform,
  type AccountStatus,
  type LoginMethod,
} from '../sales-agent/accounts-api'
import type { MailboxIdentity } from '../../../raccoon/plugins/email/model'
import { useWorkspace } from '../../../raccoon/store'
import { usePluginTask } from '../usePluginTask'

export function BulkAccountsDialog({
  mailboxes,
  onClose,
  onSuccess,
}: {
  mailboxes: MailboxIdentity[]
  onClose: () => void
  onSuccess: (message: string) => void
}) {
  const connectionId = useWorkspace().connectionId
  const task = usePluginTask()
  const [platformId, setPlatformId] = useState('vinted')
  const [siteCode, setSiteCode] = useState('US')
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('email')
  const [status, setStatus] = useState<AccountStatus>('unknown')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const siteOptions = useMemo(() => sitesForPlatform(platformId), [platformId])

  function handlePlatformChange(next: string) {
    setPlatformId(next)
    const options = sitesForPlatform(next)
    if (!options.some((s) => s.code === siteCode)) {
      setSiteCode(options[0]?.code ?? defaultSiteForPlatform(next))
    }
  }

  async function submit() {
    if (!connectionId || !task.acquire()) return
    const token = task.begin()
    setBusy(true)
    setError(null)
    try {
      const result = await importAccounts(
        connectionId,
        mailboxes.map((m) => ({
          platformId,
          siteCode,
          loginMethod,
          account: m.email,
          status,
          note: note.trim() || undefined,
        })),
      )
      if (!task.current(token)) return
      onSuccess(`已创建 ${result.inserted} 条账号，更新 ${result.updated} 条`)
      onClose()
    } catch (cause) {
      if (task.current(token)) {
        setError(cause instanceof Error ? cause.message : '批量创建失败')
      }
    } finally {
      task.release()
      if (task.current(token)) setBusy(false)
    }
  }

  return (
    <DialogModal
      open
      title="批量创建账号"
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <div className="flex flex-col gap-3">
        {error ? <Alert status="error" variant="lighter">{error}</Alert> : null}
        {!connectionId ? (
          <div className="text-help text-text-sub-600">请先选择 Workspace。</div>
        ) : (
          <>
            <div className="text-help text-text-sub-600">
              已选 {mailboxes.length} 个邮箱
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select
                size="xsmall"
                aria-label="平台"
                className="w-full"
                value={platformId}
                options={ACCOUNT_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))}
                onChange={handlePlatformChange}
              />
              <Select
                size="xsmall"
                aria-label="站点"
                className="w-full"
                value={siteCode}
                options={siteOptions.map((s) => ({ value: s.code, label: s.label }))}
                onChange={setSiteCode}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select
                size="xsmall"
                aria-label="登录方式"
                className="w-full"
                value={loginMethod}
                options={[
                  { value: 'email', label: '邮箱' },
                  { value: 'google', label: 'Google' },
                  { value: 'apple', label: 'Apple' },
                  { value: 'facebook', label: 'Facebook' },
                ]}
                onChange={(v) => setLoginMethod(v as LoginMethod)}
              />
              <Select
                size="xsmall"
                aria-label="状态"
                className="w-full"
                value={status}
                options={[
                  { value: 'unknown', label: '待核对' },
                  { value: 'active', label: '正常' },
                  { value: 'pending', label: '审核中' },
                  { value: 'limited', label: '受限' },
                  { value: 'blocked', label: '已封禁' },
                ]}
                onChange={(v) => setStatus(v as AccountStatus)}
              />
            </div>
            <Input
              inputSize="xsmall"
              aria-label="备注"
              placeholder="备注（选填）"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                size="xsmall"
                isLoading={busy}
                disabled={busy || mailboxes.length === 0}
                onClick={() => void submit()}
              >
                创建账号
              </Button>
            </div>
          </>
        )}
      </div>
    </DialogModal>
  )
}
