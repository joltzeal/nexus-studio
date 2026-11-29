import {
  Badge,
  Button,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { CopyIcon, DeleteIcon, SyncIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { PeekBody, PeekHeader, PeekPanel, PeekSection } from '../../../shared/ui/peek'
import type { SavedProfile } from '../../../raccoon/plugins/address-generator/model'
import { usePeekDismiss } from '../PluginLayout'
import { AddressDetails } from './AddressDetails'

export function AddressPeek({
  profile,
  busy,
  canLink,
  onClose,
  onCopy,
  onLink,
  onRemove,
}: {
  profile: SavedProfile | null
  busy: boolean
  canLink: boolean
  onClose: () => void
  onCopy: (profile: SavedProfile) => void
  onLink: (profile: SavedProfile) => void
  onRemove: (profile: SavedProfile) => void
}) {
  const t = useT()
  usePeekDismiss(profile !== null, onClose)

  const presence = usePresence(profile?.id ?? null, { maxExitMs: 250 })
  const shown = useLatched(profile)
  if (!presence.mounted || !shown) return null

  const titleText = `${shown.houseNumber} ${shown.street}`.trim()
  const menuItems: MenuItem[] = [
    {
      label: '复制完整地址',
      icon: <CopyIcon className="size-3.5" />,
      disabled: busy,
      onSelect: () => onCopy(shown),
    },
    ...(canLink
      ? [
          {
            label: '关联 Vinted 账号',
            icon: <SyncIcon className="size-3.5" />,
            disabled: busy,
            onSelect: () => onLink(shown),
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: '移除地址',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: busy,
      onSelect: () => onRemove(shown),
    },
  ]

  return (
    <PeekPanel kind="plugin" label={`${titleText} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {titleText}
          </h2>
        }
        status={
          <Badge size="small" color={shown.approximate ? 'warning' : 'success'}>
            {shown.approximate ? '近似位置' : '建筑物'}
          </Badge>
        }
        primary={
          canLink ? (
            <Button
              size="3xsmall"
              mode="lighter"
              variant="primary"
              leftIcon={<SyncIcon className="size-3.5" />}
              disabled={busy}
              onClick={() => onLink(shown)}
            >
              关联账号
            </Button>
          ) : undefined
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="details" title="地址资料">
          <AddressDetails profile={shown}>
            <p className="m-0 text-micro text-text-soft-400">
              保存于 {new Date(shown.savedAt).toLocaleString()}
            </p>
          </AddressDetails>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
