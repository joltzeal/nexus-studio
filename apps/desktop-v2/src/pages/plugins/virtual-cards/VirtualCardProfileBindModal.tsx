import { useState } from 'react'
import { Alert, Button, DialogModal, Select } from '@proxyshard/shardx-ui-kit'
import type { VirtualCardProfileBinding } from '@nexus/plugin-contracts/virtual-cards'
import { useProfileUi } from '../../../entities/profile'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import { useWorkspace } from '../../../raccoon/store'
import type { VirtualCardsClient } from '../../../raccoon/plugins/virtual-cards/api'

export interface LinkedCardProfileItem {
  profileId: string
  profileName: string
  connectionId: string | null
  workspaceName: string | null
  boundAt: string
}

export function VirtualCardProfileBindModal({
  open,
  cardId,
  cardTitle,
  connectionId,
  bindings,
  linkedProfiles,
  client,
  onSaved,
  onClose,
}: {
  open: boolean
  cardId: string
  cardTitle: string
  connectionId: string | null
  bindings: readonly VirtualCardProfileBinding[]
  linkedProfiles: readonly LinkedCardProfileItem[]
  client: VirtualCardsClient
  onSaved: () => void
  onClose: () => void
}) {
  const workspaceState = useWorkspace()
  const currentProfiles = workspaceState.profiles.filter(
    (p) => p.connectionId === connectionId,
  )
  const [selectedProfileId, setSelectedProfileId] = useState('')
  const [duplicateCardIds, setDuplicateCardIds] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const boundProfileIds = new Set(
    bindings.filter((b) => b.cardId === cardId).map((b) => b.profileId),
  )

  const availableOptions = currentProfiles
    .filter((p) => !boundProfileIds.has(p.id))
    .map((p) => ({
      value: p.id,
      label: p.name,
    }))

  const doBind = async (confirmDup: boolean) => {
    if (!selectedProfileId || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await client.bindProfile({
        cardId,
        profileId: selectedProfileId,
        allowDuplicateProfiles: confirmDup,
      })
      if (res.outcome === 'duplicate_warning') {
        setDuplicateCardIds(res.duplicateCardIds)
        return
      }
      setDuplicateCardIds(null)
      setSelectedProfileId('')
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '关联窗口配置失败')
    } finally {
      setBusy(false)
    }
  }

  const doUnbind = async (profileId: string) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await client.unbindProfile({ cardId, profileId })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '解除窗口配置关联失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      size="md"
      title={`管理窗口配置关联 / ${cardTitle}`}
      confirmLabel={
        duplicateCardIds
          ? '确认多窗口/多卡共用'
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
          void doBind(Boolean(duplicateCardIds))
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

      {duplicateCardIds && (
        <Alert status="warning" variant="lighter" title="存在多窗口或多虚拟卡共用关联">
          当前虚拟卡或目标窗口已存在其他绑定记录。再次点击底部确认按钮将继续建立共用关联。
        </Alert>
      )}

      {connectionId ? (
        <Select
          size="xsmall"
          label="选择当前 Workspace 下的窗口配置 (Profile)"
          placeholder={
            availableOptions.length > 0
              ? '选择窗口配置…'
              : '当前 Workspace 暂无未关联的窗口配置'
          }
          disabled={availableOptions.length === 0 || busy}
          value={selectedProfileId}
          options={availableOptions}
          onChange={(val) => {
            setSelectedProfileId(val)
            setDuplicateCardIds(null)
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
            暂无已关联的窗口配置
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {linkedProfiles.map((item) => (
              <div
                key={item.profileId}
                className="flex items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-3 py-2"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-secondary font-medium text-text-strong-950">
                    {item.profileName}
                  </span>
                  <span className="truncate text-micro text-text-sub-600">
                    {item.workspaceName ?? '其他 Workspace'}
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
                    解除关联
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DialogModal>
  )
}
