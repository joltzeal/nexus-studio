import { useState } from 'react'
import { Alert, DialogModal, Select, Textarea } from '@proxyshard/shardx-ui-kit'
import { toast } from '../../../shared/model/toast'
import { proxyPoolApi } from '../../../raccoon/plugins/proxy-pool/api'
import {
  errorMessage,
  type ProxyGroup,
} from '../../../raccoon/plugins/proxy-pool/model'

export function ProxyBatchDialog({
  groups,
  onClose,
  onSaved,
}: {
  groups: ProxyGroup[]
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [urls, setUrls] = useState('')
  const [group, setGroup] = useState('none')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    if (busy) return
    if (!urls.trim()) {
      setError('请粘贴代理 URL')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const imported = await proxyPoolApi.import(
        urls,
        group === 'none' ? null : Number(group),
      )
      setUrls('')
      toast.ok(
        `处理 ${imported.requested} 条，新增 ${imported.created} 条，合并 ${imported.merged} 条，重复 ${imported.duplicates} 条`,
      )
      await onSaved()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open
      title="批量添加代理"
      size="lg"
      dirty={Boolean(urls)}
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
      onCancel={() => {
        if (!busy) onClose()
      }}
      cancelLabel="关闭"
      confirmLabel="导入代理"
      onConfirm={() => void save()}
      isLoading={busy}
    >
      <fieldset disabled={busy} className="flex flex-col gap-4 py-4">
        <Select
          label="分组"
          size="xsmall"
          value={group}
          onChange={setGroup}
          hint="重复配置合并协议，并保留原分组"
          options={[
            { value: 'none', label: '未分组' },
            ...groups.map((item) => ({ value: String(item.id), label: item.name })),
          ]}
        />
        <Textarea
          label="代理 URL"
          technical
          rows={10}
          maxLength={500000}
          value={urls}
          placeholder={
            'socks5://user:pass@proxy.example.com:1080\nhttp://proxy.example.com:8080'
          }
          hint="每行一条完整 URL，单次最多 1000 条"
          onChange={(event) => setUrls(event.target.value)}
        />
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
      </fieldset>
    </DialogModal>
  )
}
