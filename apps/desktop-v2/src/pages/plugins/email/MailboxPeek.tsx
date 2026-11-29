import {
  Badge,
  Button,
  IconButton,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  CheckCircleIcon,
  CopyIcon,
  DeleteIcon,
  EditIcon,
  KeyIcon,
  ReadMailIcon,
  ReceiveMailIcon,
  RefreshIcon,
  SyncIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { mailboxUnread } from '../../../raccoon/plugins/email/graph-read-state'
import {
  STATUS_LABELS,
  formatMailTime,
  type MailboxView,
} from '../../../raccoon/plugins/email/model'
import { PluginPropertyRow, usePeekDismiss } from '../PluginLayout'

export function MailboxPeek({
  mailbox,
  busy,
  canAssociate,
  onClose,
  onRead,
  onReceive,
  onRefreshToken,
  onMarkAllRead,
  onAuthorize,
  onLinkAccount,
  onEdit,
  onDelete,
}: {
  mailbox: MailboxView | null
  busy: boolean
  canAssociate: boolean
  onClose: () => void
  onRead: (mailbox: MailboxView) => void
  onReceive: (mailbox: MailboxView) => void
  onRefreshToken: (mailbox: MailboxView) => void
  onMarkAllRead: (mailbox: MailboxView) => void
  onAuthorize: (mailbox: MailboxView) => void
  onLinkAccount: (mailbox: MailboxView) => void
  onEdit: (mailbox: MailboxView) => void
  onDelete: (mailbox: MailboxView) => void
}) {
  const t = useT()
  usePeekDismiss(mailbox !== null, onClose)

  const presence = usePresence(mailbox?.id ?? null, { maxExitMs: 250 })
  const shown = useLatched(mailbox)
  if (!presence.mounted || !shown) return null

  const statusColor =
    shown.status === 'active'
      ? 'success'
      : shown.status === 'paused'
        ? 'gray'
        : shown.status === 'error' || shown.status === 'reauth-required'
          ? 'error'
          : 'warning'

  const menuItems: MenuItem[] = [
    {
      label: '收取新邮件',
      icon: <ReceiveMailIcon className="size-3.5" />,
      disabled: !shown.enabled || busy,
      onSelect: () => onReceive(shown),
    },
    {
      label: '刷新 Token',
      icon: <RefreshIcon className="size-3.5" />,
      disabled: !shown.enabled || busy,
      onSelect: () => onRefreshToken(shown),
    },
    {
      label: '全部标记为已读',
      icon: <CheckCircleIcon className="size-3.5" />,
      disabled: !shown.enabled || busy,
      onSelect: () => onMarkAllRead(shown),
    },
    ...(canAssociate
      ? [
          {
            label: '关联 Vinted 账号',
            icon: <SyncIcon className="size-3.5" />,
            disabled: busy,
            onSelect: () => onLinkAccount(shown),
          },
        ]
      : []),
    ...(shown.transport === 'graph'
      ? [
          {
            label: '授权邮箱',
            icon: <KeyIcon className="size-3.5" />,
            onSelect: () => onAuthorize(shown),
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: '删除邮箱',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: busy,
      onSelect: () => onDelete(shown),
    },
  ]

  const inboxUnread = mailboxUnread(shown, 'inbox')
  const junkUnread = mailboxUnread(shown, 'junkemail')
  const lastErr = shown.lastError ?? shown.reception.lastError

  return (
    <PeekPanel kind="plugin" label={`${shown.email} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.email}
          </h2>
        }
        status={
          <Badge size="small" color={statusColor}>
            {STATUS_LABELS[shown.status]}
          </Badge>
        }
        extra={
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            data-peek-edit
            leftIcon={<EditIcon className="size-3.5" />}
            disabled={busy}
            onClick={() => onEdit(shown)}
          >
            {t('peek.edit')}
          </Button>
        }
        primary={
          <Button
            size="3xsmall"
            mode="lighter"
            variant="primary"
            leftIcon={<ReadMailIcon className="size-3.5" />}
            disabled={!shown.enabled}
            onClick={() => onRead(shown)}
          >
            读取邮件
          </Button>
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="config" title="邮箱资料">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="email"
                label="邮箱地址"
                value={shown.email}
                selectable
                action={
                  <IconButton
                    size="3xsmall"
                    label="复制邮箱地址"
                    icon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip.write(shown.email).then(() => toast.ok('邮箱已复制'))
                    }
                  />
                }
              />
              <PluginPropertyRow
                id="transport"
                label="收信方式"
                value={
                  shown.transport === 'graph' ? 'Microsoft Graph' : 'OAuth IMAP'
                }
              />
              <PluginPropertyRow
                id="group"
                label="分组"
                value={shown.group || '未分组'}
                empty={!shown.group}
                wrap
              />
              <PluginPropertyRow
                id="enabled"
                label="启用状态"
                value={shown.enabled ? '已启用' : '已暂停'}
              />
              <PluginPropertyRow
                id="client-id"
                label="Client ID"
                value={shown.clientId || '未填写'}
                empty={!shown.clientId}
                mono={Boolean(shown.clientId)}
                selectable={Boolean(shown.clientId)}
              />
              <PluginPropertyRow
                id="credentials"
                label="凭据保存"
                value={[
                  shown.hasRefreshToken ? 'Refresh Token 已保存' : '无 Refresh Token',
                  shown.hasPassword ? '邮箱密码已保存' : '无密码',
                ].join(' / ')}
                wrap
              />
              <PluginPropertyRow
                id="note"
                label="备注"
                value={shown.note || '无'}
                empty={!shown.note}
                wrap
                selectable={Boolean(shown.note)}
              />
              <PluginPropertyRow
                id="created"
                label="添加时间"
                value={formatMailTime(shown.createdAt)}
              />
            </div>
          </PropertySheet>
        </PeekSection>

        <PeekSection id="reception" title="收信与刷新状态">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="inbox"
                label="收件箱"
                value={
                  shown.reception.inbox
                    ? `共 ${shown.reception.inbox.total} 封 / 未读 ${inboxUnread ?? '—'}`
                    : '尚未检查'
                }
                empty={!shown.reception.inbox}
              />
              <PluginPropertyRow
                id="junk"
                label="垃圾箱"
                value={
                  shown.reception.junkemail
                    ? `共 ${shown.reception.junkemail.total} 封 / 未读 ${junkUnread ?? '—'}`
                    : '尚未检查'
                }
                empty={!shown.reception.junkemail}
              />
              <PluginPropertyRow
                id="checked"
                label="最近收信检查"
                value={formatMailTime(shown.reception.lastCheckedAt)}
                empty={!shown.reception.lastCheckedAt}
              />
              <PluginPropertyRow
                id="next-check"
                label="下次收信检查"
                value={formatMailTime(shown.reception.nextCheckAt)}
                empty={!shown.reception.nextCheckAt}
              />
              <PluginPropertyRow
                id="refreshed"
                label="最近刷新 Token"
                value={formatMailTime(shown.lastRefreshedAt)}
                empty={!shown.lastRefreshedAt}
              />
              <PluginPropertyRow
                id="next-refresh"
                label="下次刷新 Token"
                value={formatMailTime(shown.nextRefreshAt)}
                empty={!shown.nextRefreshAt}
              />
            </div>
          </PropertySheet>
          {lastErr && (
            <p
              data-selectable
              className="m-0 rounded-control bg-bg-weak-50 p-2.5 text-secondary text-error-text"
            >
              {lastErr}
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              leftIcon={<ReceiveMailIcon className="size-3.5" />}
              disabled={!shown.enabled || busy}
              onClick={() => onReceive(shown)}
            >
              立即收信
            </Button>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              leftIcon={<RefreshIcon className="size-3.5" />}
              disabled={!shown.enabled || busy}
              onClick={() => onRefreshToken(shown)}
            >
              刷新 Token
            </Button>
            {shown.transport === 'graph' && (
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                leftIcon={<KeyIcon className="size-3.5" />}
                onClick={() => onAuthorize(shown)}
              >
                授权邮箱
              </Button>
            )}
            {canAssociate && (
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                leftIcon={<SyncIcon className="size-3.5" />}
                disabled={busy}
                onClick={() => onLinkAccount(shown)}
              >
                关联账号
              </Button>
            )}
          </div>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
