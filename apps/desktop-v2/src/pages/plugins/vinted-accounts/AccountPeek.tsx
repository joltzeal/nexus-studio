import { useEffect, useState } from 'react'
import {
  Badge,
  Button,
  IconButton,
  Textarea,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  CopyIcon,
  DeleteIcon,
  EditIcon,
  EyeIcon,
  EyeOffIcon,
  NavBrowsersIcon,
  ReadMailIcon,
  RefreshIcon,
  ReplaceLinkIcon,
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
import { useProfileUi } from '../../../entities/profile'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import { AgentHistoryAction } from '../../../raccoon/plugins/AgentHistoryAction'
import {
  ACCOUNT_STATUS_LABELS,
  LOGIN_LABELS,
  type Account,
  type Binding,
} from '../../../raccoon/plugins/vinted-accounts/model'
import {
  balanceSummary,
  bankSummary,
  sessionSummary,
} from '../../../raccoon/plugins/vinted-accounts/financial'
import type { LinkedProfile } from '../../../raccoon/plugins/vinted-accounts/table'
import { PluginPropertyRow, usePeekDismiss } from '../PluginLayout'
import type { AccountOtpCache, AccountOtpResult } from './AccountOtpCell'

const STATUS_COLORS = {
  unknown: 'gray',
  active: 'success',
  pending: 'warning',
  limited: 'information',
  blocked: 'error',
} as const

function formatAddress(address: NonNullable<Account['address']>) {
  const city =
    address.countryCode === 'US'
      ? `${address.city}${address.state ? `, ${address.state}` : ''} ${address.postalCode}`
      : `${address.postalCode} ${address.city}`
  return [
    `${address.firstName} ${address.lastName}`.trim(),
    address.username,
    `${address.houseNumber} ${address.street}`.trim(),
    city,
    [address.county, address.countryCode === 'US' ? null : address.state]
      .filter(Boolean)
      .join(', '),
    address.countryCode,
  ]
    .filter(Boolean)
    .join('\n')
}

export function AccountPeek({
  account,
  bindings,
  linkedProfiles,
  codes,
  busy,
  canMailbox,
  canReadMailbox,
  canSelectPhone,
  canSelectAddress,
  canUnlinkAddress,
  onClose,
  onCopy,
  onEdit,
  onRemove,
  onManageProfiles,
  onReadMailbox,
  onManageMailbox,
  onSelectPhone,
  onUnlinkPhone,
  onSelectAddress,
  onUnlinkAddress,
  onReadOtp,
}: {
  account: Account | null
  bindings: readonly Binding[]
  linkedProfiles: readonly LinkedProfile[]
  codes: AccountOtpCache
  busy: boolean
  canMailbox: boolean
  canReadMailbox: boolean
  canSelectPhone: boolean
  canSelectAddress: boolean
  canUnlinkAddress: boolean
  onClose: () => void
  onCopy: (value: string, label: string, secret?: boolean) => void
  onEdit: (account: Account) => void
  onRemove: (account: Account) => void
  onManageProfiles: (account: Account) => void
  onReadMailbox: (account: Account) => void
  onManageMailbox: (account: Account) => void
  onSelectPhone: (account: Account) => void
  onUnlinkPhone: (account: Account) => void
  onSelectAddress: (account: Account) => void
  onUnlinkAddress: (account: Account) => void
  onReadOtp: (account: Account, channel: 'email' | 'sms') => void
}) {
  const t = useT()
  const [revealed, setRevealed] = useState(false)
  usePeekDismiss(account !== null, onClose)

  useEffect(() => {
    setRevealed(false)
  }, [account?.id])

  const presence = usePresence(account?.id ?? null, { maxExitMs: 250 })
  const shown = useLatched(account)
  const latchedProfiles = useLatched(account ? linkedProfiles : null) ?? []
  const latchedBindings = useLatched(account ? bindings : null) ?? []
  if (!presence.mounted || !shown) return null

  const emailOtpEntry = codes[`${shown.id}:email`]
  const emailOtp: AccountOtpResult | null =
    emailOtpEntry?.revision === shown.updatedAt ? emailOtpEntry.result : null
  const smsOtpEntry = codes[`${shown.id}:sms`]
  const smsOtp: AccountOtpResult | null =
    smsOtpEntry?.revision === shown.updatedAt ? smsOtpEntry.result : null

  const hasEmailOtpSource = Boolean(
    shown.emailOtpUrl.trim() || (shown.mailbox && canReadMailbox),
  )
  const hasSmsOtpSource = Boolean(shown.smsOtpUrl.trim())
  const amounts = balanceSummary(shown.observation)
  const bank = bankSummary(shown.observation)
  const sessions = sessionSummary(shown.id, shown.observation, latchedBindings)
  const addressBlock = shown.address ? formatAddress(shown.address) : null

  const menuItems: MenuItem[] = [
    {
      label: '复制登录账号',
      icon: <CopyIcon className="size-3.5" />,
      onSelect: () => onCopy(shown.account, '账号'),
    },
    {
      label: '复制密码',
      icon: <CopyIcon className="size-3.5" />,
      disabled: !shown.password,
      onSelect: () => onCopy(shown.password, '密码', true),
    },
    ...(shown.mailbox
      ? [
          {
            label: '查看关联邮箱邮件',
            icon: <ReadMailIcon className="size-3.5" />,
            disabled: busy || !canReadMailbox,
            onSelect: () => onReadMailbox(shown),
          },
        ]
      : []),
    {
      label: shown.mailbox ? '管理邮箱关联' : '关联邮箱',
      icon: <ReplaceLinkIcon className="size-3.5" />,
      disabled: busy || !canMailbox,
      onSelect: () => onManageMailbox(shown),
    },
    {
      label: '从 SIM8 选择号码',
      icon: <ReplaceLinkIcon className="size-3.5" />,
      disabled: busy || !canSelectPhone,
      onSelect: () => onSelectPhone(shown),
    },
    {
      label: shown.address ? '更换关联地址' : '关联地址',
      icon: <ReplaceLinkIcon className="size-3.5" />,
      disabled: busy || !canSelectAddress,
      onSelect: () => onSelectAddress(shown),
    },
    { type: 'separator' },
    {
      label: '删除账号',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: busy,
      onSelect: () => onRemove(shown),
    },
  ]

  return (
    <PeekPanel kind="profile" label={`${shown.account} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.account}
          </h2>
        }
        status={
          <Badge color={STATUS_COLORS[shown.status]} size="small">
            {ACCOUNT_STATUS_LABELS[shown.status]}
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
            leftIcon={<NavBrowsersIcon className="size-3.5" />}
            disabled={busy}
            onClick={() => onManageProfiles(shown)}
          >
            关联配置
          </Button>
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="credentials" title="账号凭据与验证">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="login-method"
                label="登录方式"
                value={LOGIN_LABELS[shown.loginMethod]}
              />
              <PluginPropertyRow
                id="account"
                label="账号"
                value={shown.account}
                selectable
                action={
                  <IconButton
                    size="3xsmall"
                    label="复制登录账号"
                    icon={<CopyIcon className="size-3.5" />}
                    onClick={() => onCopy(shown.account, '账号')}
                  />
                }
              />
              <PluginPropertyRow
                id="password"
                label="密码"
                value={
                  shown.password
                    ? revealed
                      ? shown.password
                      : '••••••••'
                    : '未设置'
                }
                empty={!shown.password}
                mono={Boolean(shown.password)}
                selectable={revealed && Boolean(shown.password)}
                action={
                  shown.password ? (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        size="3xsmall"
                        label={revealed ? '隐藏密码' : '显示密码'}
                        icon={
                          revealed ? (
                            <EyeOffIcon className="size-3.5" />
                          ) : (
                            <EyeIcon className="size-3.5" />
                          )
                        }
                        onClick={() => setRevealed((prev) => !prev)}
                      />
                      <IconButton
                        size="3xsmall"
                        label="复制密码"
                        icon={<CopyIcon className="size-3.5" />}
                        onClick={() => onCopy(shown.password, '密码', true)}
                      />
                    </div>
                  ) : null
                }
              />
              <PluginPropertyRow
                id="mailbox"
                label="关联邮箱"
                value={shown.mailbox?.email ?? '未关联'}
                empty={!shown.mailbox}
                wrap
                selectable={Boolean(shown.mailbox)}
                action={
                  shown.mailbox && canReadMailbox ? (
                    <IconButton
                      size="3xsmall"
                      label="查看关联邮箱邮件"
                      icon={<ReadMailIcon className="size-3.5" />}
                      disabled={busy}
                      onClick={() => onReadMailbox(shown)}
                    />
                  ) : null
                }
              />
              <PluginPropertyRow
                id="phone"
                label="手机号"
                value={shown.phone || '未关联'}
                empty={!shown.phone}
                mono={Boolean(shown.phone)}
                selectable={Boolean(shown.phone)}
                action={
                  shown.phone ? (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        size="3xsmall"
                        label="复制手机号"
                        icon={<CopyIcon className="size-3.5" />}
                        onClick={() => onCopy(shown.phone, '手机号')}
                      />
                      <IconButton
                        size="3xsmall"
                        label="解除手机号"
                        icon={<DeleteIcon className="size-3.5" />}
                        disabled={busy}
                        onClick={() => onUnlinkPhone(shown)}
                      />
                    </div>
                  ) : null
                }
              />
              <PluginPropertyRow
                id="homepage"
                label="主页链接"
                value={shown.homepageUrl || '未填写'}
                empty={!shown.homepageUrl}
                wrap
                selectable={Boolean(shown.homepageUrl)}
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
                label="创建时间"
                value={new Date(shown.createdAt).toLocaleString()}
              />
            </div>
          </PropertySheet>

          {(hasEmailOtpSource || hasSmsOtpSource) && (
            <div className="flex flex-wrap gap-1.5">
              {hasEmailOtpSource && (
                <Button
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  leftIcon={<RefreshIcon className="size-3.5" />}
                  disabled={busy}
                  onClick={() => onReadOtp(shown, 'email')}
                >
                  读取 Email 验证码
                </Button>
              )}
              {hasSmsOtpSource && (
                <Button
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  leftIcon={<RefreshIcon className="size-3.5" />}
                  disabled={busy}
                  onClick={() => onReadOtp(shown, 'sms')}
                >
                  读取 SMS 验证码
                </Button>
              )}
            </div>
          )}

          {emailOtp && (
            <OtpResultBlock label="Email 验证码" otp={emailOtp} />
          )}
          {smsOtp && (
            <OtpResultBlock label="SMS 验证码" otp={smsOtp} />
          )}
        </PeekSection>

        <PeekSection
          id="profiles"
          title={`关联配置 (${latchedProfiles.length})`}
          action={
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              disabled={busy}
              onClick={() => onManageProfiles(shown)}
            >
              管理
            </Button>
          }
        >
          {latchedProfiles.length === 0 ? (
            <p className="m-0 text-secondary text-text-soft-400">尚未关联 Profile</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {latchedProfiles.map((profile) => (
                <div
                  key={profile.id}
                  className="flex items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-2.5 py-1.5"
                >
                  <span className="min-w-0 truncate text-secondary text-text-strong-950">
                    {profile.name || profile.id}
                  </span>
                  {profile.connectionId && (
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      onClick={() => {
                        void selectNativeWorkspace(profile.connectionId!, {
                          section: 'profiles',
                        })
                          .then(async (moved) => {
                            if (moved) await useProfileUi.getState().showInList(profile.id)
                          })
                          .catch((cause) =>
                            toast.fail({ title: '定位 Profile 失败', detail: cause }),
                          )
                      }}
                    >
                      定位
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </PeekSection>

        <PeekSection
          id="address"
          title="关联地址"
          action={
            <div className="flex items-center gap-1">
              {canSelectAddress && (
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  disabled={busy}
                  onClick={() => onSelectAddress(shown)}
                >
                  {shown.address ? '更换' : '选择'}
                </Button>
              )}
              {shown.address && canUnlinkAddress && (
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="error"
                  disabled={busy}
                  onClick={() => onUnlinkAddress(shown)}
                >
                  解除
                </Button>
              )}
            </div>
          }
        >
          {shown.address && addressBlock ? (
            <div className="flex flex-col gap-2">
              <div className="rounded-control bg-bg-weak-50 p-3">
                <p
                  data-selectable
                  className="m-0 whitespace-pre-line break-words text-secondary text-text-strong-950"
                >
                  {addressBlock}
                </p>
                <p className="m-0 mt-2 text-micro text-text-soft-400">
                  关联于 {new Date(shown.address.linkedAt).toLocaleString()}
                  {shown.address.approximate ? ' / 近似地址' : ''}
                </p>
              </div>
              <Button
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                className="self-start"
                leftIcon={<CopyIcon className="size-3.5" />}
                onClick={() =>
                  void clip.write(addressBlock).then(
                    () => toast.ok('完整地址已复制'),
                    (cause) => toast.fail({ title: '地址复制失败', detail: cause }),
                  )
                }
              >
                复制完整地址
              </Button>
            </div>
          ) : (
            <p className="m-0 text-secondary text-text-soft-400">未关联地址</p>
          )}
        </PeekSection>

        <PeekSection
          id="observation"
          title="账号观察与财务"
          action={<AgentHistoryAction kind="account" id={shown.id} />}
        >
          <p className="m-0 text-micro text-text-soft-400">
            以下为已保存观察记录，非实时查询；断线或读取失败不等于退出登录。
          </p>
          {!shown.observation ? (
            <p className="m-0 text-secondary text-text-soft-400">暂无观察记录</p>
          ) : (
            <>
              <PropertySheet>
                <div className="flex flex-col gap-[2px]">
                  <PluginPropertyRow
                    id="summary"
                    label="资料摘要"
                    value={shown.observation.summary || '暂无摘要'}
                    empty={!shown.observation.summary}
                    wrap
                  />
                  <PluginPropertyRow
                    id="tags"
                    label="标签 / 评分"
                    value={
                      [
                        shown.observation.tags?.join(' / ') || '无标签',
                        shown.observation.rating !== undefined
                          ? `评分 ${shown.observation.rating}/5`
                          : null,
                      ]
                        .filter(Boolean)
                        .join('，')
                    }
                    wrap
                  />
                  {amounts.map((amount) => (
                    <PluginPropertyRow
                      key={amount.key}
                      id={`amount-${amount.key}`}
                      label={amount.label}
                      value={`${amount.value}${amount.failed ? '（最近读取失败）' : ''}`}
                      wrap
                    />
                  ))}
                  <PluginPropertyRow
                    id="bank-summary"
                    label="收款概览"
                    value={
                      bank.detail ? `${bank.label} / ${bank.detail}` : bank.label
                    }
                    wrap
                  />
                </div>
              </PropertySheet>

              {shown.observation.bankAccounts?.records.map((item) => (
                <div
                  key={item.id}
                  className="rounded-control bg-bg-weak-50 p-3 text-secondary text-text-sub-600"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono text-text-strong-950">
                      {item.account_number}
                    </span>
                    {item.is_default && (
                      <Badge size="small" color="information">
                        默认账户
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 text-micro text-text-soft-400">
                    {item.hide_name ? '平台隐藏姓名' : item.name || '—'} /{' '}
                    {item.routing_number} / {item.spending_type}
                  </div>
                </div>
              ))}

              {sessions.length > 0 && (
                <div className="flex flex-col gap-1">
                  <div className="text-micro text-text-soft-400">
                    Profile 登录观察
                  </div>
                  {sessions.map((session) => (
                    <div
                      key={session.profileId}
                      className="break-all text-secondary text-text-sub-600"
                    >
                      {session.profileId} / {session.label}
                      {session.observedAt
                        ? `（${new Date(session.observedAt).toLocaleString()}）`
                        : ''}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}

function OtpResultBlock({
  label,
  otp,
}: {
  label: string
  otp: AccountOtpResult
}) {
  return (
    <div className="flex flex-col gap-2 rounded-control bg-bg-weak-50 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-micro text-text-soft-400">
          {label} / {new Date(otp.fetchedAt).toLocaleTimeString()}
        </span>
        {otp.code && (
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            leftIcon={<CopyIcon className="size-3.5" />}
            onClick={() =>
              void clip.write(otp.code!).then(() => toast.ok('验证码已复制'))
            }
          >
            复制 {otp.code}
          </Button>
        )}
      </div>
      <strong className="mono text-panel-title text-text-strong-950">
        {otp.code ?? '尚未提取到验证码'}
      </strong>
      <Textarea
        label={`${label}原文`}
        rows={4}
        readOnly
        value={otp.body}
        hint={otp.truncated ? '内容已截断' : undefined}
      />
    </div>
  )
}
