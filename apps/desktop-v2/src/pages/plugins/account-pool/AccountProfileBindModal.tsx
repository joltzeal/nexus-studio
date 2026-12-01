import { useState } from 'react'
import { Alert, Button, DialogModal, Select } from '@proxyshard/shardx-ui-kit'
import type { ProfileBindingRecord } from '@nexus/plugin-contracts/account-pool'
import { useProfileUi } from '../../../entities/profile'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import { useWorkspace } from '../../../raccoon/store'
import type { AccountPoolClient } from '../../../raccoon/plugins/account-pool/api'
import type { LinkedProfileSummary } from './AccountPoolPeek'

export function AccountProfileBindModal({
  open,
  accountId,
  accountTitle,
  connectionId,
  bindings,
  linkedProfiles,
  client,
  onSaved,
  onClose,
}: {
  open: boolean
  accountId: string
  accountTitle: string
  connectionId: string | null
  bindings: readonly ProfileBindingRecord[]
  linkedProfiles: readonly LinkedProfileSummary[]
  client: AccountPoolClient
  onSaved: () => void
  onClose: () => void
}) {
  const workspaceState = useWorkspace()
  const currentProfiles = workspaceState.profiles.filter(
    (p) => p.connectionId === connectionId,
  )
  const [selectedProfileId, setSelectedProfileId] = useState('')
  const [duplicateWindowIds, setDuplicateWindowIds] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const boundInCurrentWorkspace = new Set(
    bindings
      .filter((b) => b.accountId === accountId)
      .map((b) => b.windowId),
  )

  const availableOptions = currentProfiles
    .filter((p) => !boundInCurrentWorkspace.has(p.id))
    .map((p) => ({
      value: p.id,
      label: p.name,
    }))

  const doBind = async (confirmDup: boolean) => {
    if (!selectedProfileId || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await client.bindProfile(accountId, selectedProfileId, confirmDup)
      if (res.outcome === 'duplicate_account') {
        setDuplicateWindowIds(res.duplicateWindowIds)
        return
      }
      setDuplicateWindowIds(null)
      setSelectedProfileId('')
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '绑定窗口配置失败')
    } finally {
      setBusy(false)
    }
  }

  const doUnbind = async (windowId: string) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await client.unbindProfile(windowId)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '解除窗口配置绑定失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      size="md"
      title={`管理窗口配置关联 / ${accountTitle}`}
      confirmLabel={
        duplicateWindowIds
          ? '确认多窗口共用'
          : selectedProfileId
            ? '关联所选窗口配置'
            : '完成'
      }
      cancelLabel="关闭"
      isLoading={busy}
      bodyClassName="flex flex-col gap-4 py-inset"
      onCancel={() => {
        if (!busy) onClose()
      }}
      onClose={() => {
        if (!busy) onClose()
      }}
      onConfirm={() => {
        if (selectedProfileId) {
          void doBind(Boolean(duplicateWindowIds))
        } else {
          onClose()
        }
      }}
    >
      {error && (
        <Alert status="error" variant="lighter" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {duplicateWindowIds && (
        <Alert status="warning" variant="lighter" title="该账号已关联其他窗口配置">
          {`此账号当前已绑定 ${duplicateWindowIds.length} 个其他窗口配置。再次点击底部确认按钮将继续建立共用绑定。`}
        </Alert>
      )}

      {connectionId ? (
        <Select
          size="xsmall"
          label="选择当前 Workspace 下的窗口配置 (Profile)"
          placeholder={
            availableOptions.length > 0
              ? '选择窗口配置...'
              : '当前 Workspace 暂无未绑定的窗口配置'
          }
          disabled={availableOptions.length === 0 || busy}
          value={selectedProfileId}
          options={availableOptions}
          onChange={(val) => {
            setSelectedProfileId(val)
            setDuplicateWindowIds(null)
          }}
        />
      ) : (
        <Alert status="information" variant="lighter" title="未选择浏览器连接">
          请先在左侧底部选择一个已启用的浏览器 Workspace 以添加新的窗口配置关联。
        </Alert>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-field-label text-text-strong-950">
          {`已关联的窗口配置 (${linkedProfiles.length})`}
        </span>
        {linkedProfiles.length === 0 ? (
          <div className="rounded-control bg-bg-weak-50 px-3 py-2.5 text-secondary text-text-soft-400">
            暂无关联记录
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {linkedProfiles.map((item) => {
              const sameWorkspace = item.connectionId === connectionId
              return (
                <div
                  key={item.profileId}
                  className="flex items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-3 py-2"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-secondary font-medium text-text-strong-950">
                      {item.profileName}
                    </span>
                    <span className="truncate text-micro text-text-sub-600">
                      {item.workspaceName ??
                        (sameWorkspace ? '当前 Workspace' : '其他 Workspace')}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {item.connectionId && (
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        disabled={busy}
                        onClick={() => {
                          onClose()
                          void selectNativeWorkspace(item.connectionId!, {
                            section: 'profiles',
                          }).then((moved) => {
                            if (moved) {
                              useProfileUi.getState().openPeek(item.profileId)
                            }
                          })
                        }}
                      >
                        跳转查看
                      </Button>
                    )}
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="error"
                      disabled={busy}
                      onClick={() => void doUnbind(item.profileId)}
                    >
                      解除绑定
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </DialogModal>
  )
}
