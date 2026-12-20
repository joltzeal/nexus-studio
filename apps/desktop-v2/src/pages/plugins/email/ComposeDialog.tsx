import { useState } from 'react'
import { Alert, Button, Input, Modal, Select, Textarea } from '@proxyshard/shardx-ui-kit'
import { emailApi } from '../../../raccoon/plugins/email/api'
import {
  TRANSPORT_SHORT_LABELS,
  type MailboxView,
} from '../../../raccoon/plugins/email/model'
import { toast } from '../../../shared/model/toast'
import { EMAIL_INPUT_ON_SURFACE, EMAIL_SELECT_ON_SURFACE } from './field-styles'

export function ComposeDialog({
  mailboxes,
  defaultAccountId,
  initialTo = '',
  onClose,
  onSent,
}: {
  mailboxes: readonly MailboxView[]
  defaultAccountId?: string | undefined
  initialTo?: string | undefined
  onClose: () => void
  onSent: (accountId: string) => void
}) {
  const sendable = mailboxes.filter((m) => m.enabled && m.capabilities.canSend)
  const [accountId, setAccountId] = useState(
    defaultAccountId && sendable.some((m) => m.id === defaultAccountId)
      ? defaultAccountId
      : (sendable[0]?.id ?? ''),
  )
  const [to, setTo] = useState(initialTo)
  const [cc, setCc] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSend() {
    const sender = sendable.find((m) => m.id === accountId)
    if (!sender) {
      setError('请选择一个支持发信的启用邮箱')
      return
    }
    const toList = to
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!toList.length) {
      setError('请填写至少一个收件人邮箱')
      return
    }
    const ccList = cc
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)

    setBusy(true)
    setError(null)
    try {
      await emailApi.sendMessage({
        accountId: sender.id,
        expectedEmail: sender.email,
        to: toList.map((address) => ({ name: '', address })),
        cc: ccList.map((address) => ({ name: '', address })),
        subject: subject.trim() || '（无主题）',
        text: body,
      })
      toast.ok(`已通过 ${sender.email} 发送邮件`)
      onSent(sender.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '邮件发送失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title="撰写新邮件"
      size="lg"
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <div className="flex flex-col gap-3 py-1">
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
        {!sendable.length ? (
          <Alert status="warning" variant="lighter">
            当前没有可发信的启用邮箱。请先接入 Gmail OAuth、Microsoft Graph 或配置了 SMTP 的邮箱。
          </Alert>
        ) : (
          <>
            <Select
              className={EMAIL_SELECT_ON_SURFACE}
              label="发件人"
              size="xsmall"
              value={accountId}
              disabled={busy}
              onChange={setAccountId}
              options={sendable.map((m) => ({
                value: m.id,
                label: `${m.email} (${TRANSPORT_SHORT_LABELS[m.transport]})`,
              }))}
            />
            <Input
              className={EMAIL_INPUT_ON_SURFACE}
              inputSize="xsmall"
              label="收件人"
              value={to}
              disabled={busy}
              onChange={(event) => setTo(event.target.value)}
              placeholder="recipient@example.com（多个用逗号分隔）"
            />
            <Input
              className={EMAIL_INPUT_ON_SURFACE}
              inputSize="xsmall"
              label="抄送（可选）"
              value={cc}
              disabled={busy}
              onChange={(event) => setCc(event.target.value)}
              placeholder="cc@example.com"
            />
            <Input
              className={EMAIL_INPUT_ON_SURFACE}
              inputSize="xsmall"
              label="主题"
              value={subject}
              disabled={busy}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="输入邮件主题"
            />
            <Textarea
              className={EMAIL_INPUT_ON_SURFACE}
              label="正文"
              rows={9}
              value={body}
              disabled={busy}
              onChange={(event) => setBody(event.target.value)}
              placeholder="输入邮件正文…"
            />
          </>
        )}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button size="small" mode="stroke" variant="neutral" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            size="small"
            variant="primary"
            mode="filled"
            disabled={busy || !sendable.length || !to.trim()}
            onClick={() => void handleSend()}
          >
            {busy ? '发送中…' : '发送邮件'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
