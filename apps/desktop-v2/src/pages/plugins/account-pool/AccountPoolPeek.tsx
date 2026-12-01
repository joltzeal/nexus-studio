import { useEffect, useState } from 'react'
import {
  Badge,
  Button,
  IconButton,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  formatAccountFieldDisplay,
  resolveAccountPrimaryTitle,
  resolveAccountStatusBadge,
  type AccountEntityRecord,
  type PlatformDefinition,
} from '@nexus/plugin-contracts/account-pool'
import type { EntityRefRecord } from '@nexus/plugin-contracts/entity-ref'
import { useProfileUi } from '../../../entities/profile'
import {
  CopyIcon,
  DeleteIcon,
  EditIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  KeyIcon,
  NavBrowsersIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { clip, copySecret } from '../../../shared/lib/clipboard'
import { useNow } from '../../../shared/lib/useNow'
import { toast } from '../../../shared/model/toast'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { openExternalUrl } from '../../../raccoon/external-url'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import { PluginPropertyRow, usePeekDismiss } from '../PluginControls'
import {
  EntityCell,
  badgeColorForTone,
  type LiveEntityResolution,
} from '../entity-ref'
import { computeTotpCodeSync } from './totpPreview'

export interface LinkedProfileSummary {
  profileId: string
  profileName: string
  connectionId: string | null
  workspaceName: string | null
}

function formatReadableDatetime(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? raw : new Date(ms).toLocaleString()
}

export function AccountPoolPeek({
  account,
  platform,
  linkedProfiles,
  resolutions,
  busy,
  onClose,
  onEdit,
  onDelete,
  onManageProfiles,
}: {
  account: AccountEntityRecord | null
  platform: PlatformDefinition | null
  linkedProfiles: readonly LinkedProfileSummary[]
  resolutions: Readonly<Record<string, LiveEntityResolution>>
  busy: boolean
  onClose: () => void
  onEdit: (account: AccountEntityRecord) => void
  onDelete: (account: AccountEntityRecord) => void
  onManageProfiles: (account: AccountEntityRecord) => void
}) {
  const t = useT()
  const nowMs = useNow(1000)
  const open = Boolean(account && platform)
  const presence = usePresence(account && platform ? account.id : null, {
    maxExitMs: 250,
  })
  const latched = useLatched(
    account && platform ? { account, platform, linkedProfiles } : null,
  )
  usePeekDismiss(open, onClose)

  const [revealedSecrets, setRevealedSecrets] = useState<Set<string>>(new Set())

  useEffect(() => {
    setRevealedSecrets(new Set())
  }, [account?.id])

  useEffect(() => {
    if (revealedSecrets.size === 0) return
    const clear = () => setRevealedSecrets(new Set())
    window.addEventListener('blur', clear)
    return () => window.removeEventListener('blur', clear)
  }, [revealedSecrets])

  if (!presence.mounted || !latched) return null

  const { account: curAccount, platform: curPlatform, linkedProfiles: curProfiles } =
    latched
  const title = resolveAccountPrimaryTitle(curPlatform, curAccount)
  const statusBadge = resolveAccountStatusBadge(curPlatform, curAccount.statusCode)

  const copyPlain = (val: string, label: string) => {
    void clip.write(val).then(
      () => toast.ok(`${label}已复制`),
      (cause) => toast.fail({ title: `${label}复制失败`, detail: cause }),
    )
  }

  const firstTotp = curPlatform.fields.find(
    (f) =>
      f.type === 'totp' &&
      typeof curAccount.values[f.id] === 'string' &&
      (curAccount.values[f.id] as string).length > 0,
  )
  const firstSecret = curPlatform.fields.find(
    (f) =>
      f.type === 'secret' &&
      typeof curAccount.values[f.id] === 'string' &&
      (curAccount.values[f.id] as string).length > 0,
  )

  const menuItems: MenuItem[] = [
    {
      label: '复制主账号标识',
      icon: <CopyIcon className="size-3.5" />,
      onSelect: () => copyPlain(title, '主账号标识'),
    },
    ...(firstTotp
      ? [
          {
            label: `复制 ${firstTotp.label} 动态码`,
            icon: <CopyIcon className="size-3.5" />,
            onSelect: () => {
              const otp = computeTotpCodeSync(
                curAccount.values[firstTotp.id] as string,
                Date.now(),
              )
              if (otp) copyPlain(otp.code, `${firstTotp.label}动态码`)
            },
          },
        ]
      : []),
    ...(firstSecret
      ? [
          {
            label: `复制 ${firstSecret.label}`,
            icon: <KeyIcon className="size-3.5" />,
            onSelect: () => {
              void copySecret(curAccount.values[firstSecret.id] as string).then(
                () => toast.ok(`${firstSecret.label}已复制`),
                (cause) => toast.fail({ title: '复制失败', detail: cause }),
              )
            },
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: '删除账号',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: busy,
      onSelect: () => onDelete(curAccount),
    },
  ]

  return (
    <PeekPanel kind="profile" label={`${title} 详情`} presence={presence}>
      <PeekHeader
        subject={curAccount.id}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {title}
          </h2>
        }
        status={
          <span className="flex flex-wrap items-center gap-1">
            <Badge size="small" color={badgeColorForTone(curPlatform.accentTone)}>
              {curPlatform.name}
            </Badge>
            <Badge size="small" color={badgeColorForTone(statusBadge.tone)}>
              {statusBadge.label}
            </Badge>
          </span>
        }
        extra={
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            data-peek-edit
            leftIcon={<EditIcon className="size-3.5" />}
            disabled={busy}
            onClick={() => onEdit(curAccount)}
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
            onClick={() => onManageProfiles(curAccount)}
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
        <PeekSection id="fields" title={`${curPlatform.name} 字段资料`}>
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              {curPlatform.fields.map((field) => {
                const val = curAccount.values[field.id]

                if (field.type === 'entity_ref') {
                  return (
                    <PluginPropertyRow
                      key={field.id}
                      id={`peek-field-${field.id}`}
                      label={field.label}
                      wrap
                      value={
                        <EntityCell
                          wrap
                          value={
                            val as
                              | EntityRefRecord
                              | readonly EntityRefRecord[]
                              | null
                              | undefined
                          }
                          resolutions={resolutions}
                        />
                      }
                    />
                  )
                }

                if (field.type === 'totp') {
                  const seed = typeof val === 'string' ? val : ''
                  const otp = seed ? computeTotpCodeSync(seed, nowMs) : null
                  return (
                    <PluginPropertyRow
                      key={field.id}
                      id={`peek-field-${field.id}`}
                      label={field.label}
                      mono
                      empty={!seed}
                      value={
                        !seed ? (
                          '未设置'
                        ) : otp ? (
                          <span className="inline-flex items-center gap-1.5 tabular-nums">
                            <span className="font-medium text-text-strong-950">
                              {otp.formatted}
                            </span>
                            <span
                              data-totp-countdown
                              data-expiring={otp.remainingSeconds <= 5 ? '' : undefined}
                              className={
                                otp.remainingSeconds <= 5
                                  ? 'rounded-chip-sm bg-error-tint px-1 py-0.5 text-micro font-semibold text-error-text'
                                  : 'text-micro text-text-soft-400'
                              }
                            >
                              {`${otp.remainingSeconds}s`}
                            </span>
                          </span>
                        ) : (
                          <Badge size="small" color="error">
                            密钥格式有误
                          </Badge>
                        )
                      }
                      action={
                        otp ? (
                          <IconButton
                            size="3xsmall"
                            label={`复制 ${field.label} 动态验证码`}
                            icon={<CopyIcon className="size-3.5" />}
                            onClick={() => copyPlain(otp.code, `${field.label}动态码`)}
                          />
                        ) : undefined
                      }
                    />
                  )
                }

                if (field.type === 'secret') {
                  const secretStr = typeof val === 'string' ? val : ''
                  const revealed = revealedSecrets.has(field.id)
                  return (
                    <PluginPropertyRow
                      key={field.id}
                      id={`peek-field-${field.id}`}
                      label={field.label}
                      mono
                      empty={!secretStr}
                      selectable={revealed && Boolean(secretStr)}
                      value={!secretStr ? '未设置' : revealed ? secretStr : '••••••••'}
                      action={
                        secretStr ? (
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
                              onClick={() =>
                                setRevealedSecrets((prev) => {
                                  const next = new Set(prev)
                                  if (next.has(field.id)) next.delete(field.id)
                                  else next.add(field.id)
                                  return next
                                })
                              }
                            />
                            {field.copyable && (
                              <IconButton
                                size="3xsmall"
                                label={`复制 ${field.label}`}
                                icon={<CopyIcon className="size-3.5" />}
                                onClick={() => {
                                  void copySecret(secretStr).then(
                                    () => toast.ok(`${field.label}已复制`),
                                    (cause) =>
                                      toast.fail({
                                        title: `${field.label}复制失败`,
                                        detail: cause,
                                      }),
                                  )
                                }}
                              />
                            )}
                          </div>
                        ) : undefined
                      }
                    />
                  )
                }

                if (field.type === 'boolean') {
                  const boolVal = Boolean(val)
                  return (
                    <PluginPropertyRow
                      key={field.id}
                      id={`peek-field-${field.id}`}
                      label={field.label}
                      value={
                        <Badge size="small" color={boolVal ? 'success' : 'gray'}>
                          {boolVal ? '是' : '否'}
                        </Badge>
                      }
                    />
                  )
                }

                if (field.type === 'select') {
                  const opt =
                    typeof val === 'string'
                      ? field.options.find((o) => o.value === val)
                      : undefined
                  return (
                    <PluginPropertyRow
                      key={field.id}
                      id={`peek-field-${field.id}`}
                      label={field.label}
                      empty={!val}
                      value={
                        opt ? (
                          <Badge size="small" color={badgeColorForTone(opt.tone)}>
                            {opt.label}
                          </Badge>
                        ) : typeof val === 'string' && val ? (
                          val
                        ) : (
                          '未设置'
                        )
                      }
                    />
                  )
                }

                if (field.type === 'multi_select') {
                  const selected = Array.isArray(val) ? (val as string[]) : []
                  return (
                    <PluginPropertyRow
                      key={field.id}
                      id={`peek-field-${field.id}`}
                      label={field.label}
                      empty={selected.length === 0}
                      wrap
                      value={
                        selected.length === 0 ? (
                          '未设置'
                        ) : (
                          <span className="flex flex-wrap items-center gap-1">
                            {selected.map((v) => {
                              const opt = field.options.find((o) => o.value === v)
                              return (
                                <Badge
                                  key={v}
                                  size="small"
                                  color={badgeColorForTone(opt?.tone ?? 'neutral')}
                                >
                                  {opt?.label ?? v}
                                </Badge>
                              )
                            })}
                          </span>
                        )
                      }
                    />
                  )
                }

                const formatted =
                  field.type === 'datetime'
                    ? formatReadableDatetime(val)
                    : formatAccountFieldDisplay(field, val)

                return (
                  <PluginPropertyRow
                    key={field.id}
                    id={`peek-field-${field.id}`}
                    label={field.label}
                    empty={!formatted}
                    wrap={field.type === 'textarea'}
                    mono={field.type === 'number' || field.type === 'url'}
                    selectable={Boolean(formatted)}
                    value={formatted ?? '未设置'}
                    action={
                      formatted ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                          {field.copyable && (
                            <IconButton
                              size="3xsmall"
                              label={`复制 ${field.label}`}
                              icon={<CopyIcon className="size-3.5" />}
                              onClick={() => copyPlain(formatted, field.label)}
                            />
                          )}
                          {field.type === 'url' && typeof val === 'string' && (
                            <IconButton
                              size="3xsmall"
                              label={`打开 ${field.label}`}
                              icon={<ExternalLinkIcon className="size-3.5" />}
                              onClick={() => {
                                void openExternalUrl(val).catch((cause) =>
                                  toast.fail({ title: '打开链接失败', detail: cause }),
                                )
                              }}
                            />
                          )}
                        </div>
                      ) : undefined
                    }
                  />
                )
              })}
            </div>
          </PropertySheet>
        </PeekSection>

        <PeekSection
          id="profiles"
          title={`关联配置 (${curProfiles.length})`}
          action={
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              disabled={busy}
              onClick={() => onManageProfiles(curAccount)}
            >
              管理
            </Button>
          }
        >
          {curProfiles.length === 0 ? (
            <p className="m-0 text-secondary text-text-soft-400">尚未关联窗口配置</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {curProfiles.map((item) => (
                <div
                  key={item.profileId}
                  className="flex items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-secondary text-text-strong-950">
                      {item.profileName}
                    </span>
                    {item.workspaceName && (
                      <span className="truncate text-micro text-text-sub-600">
                        {item.workspaceName}
                      </span>
                    )}
                  </div>
                  {item.connectionId && (
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      onClick={() => {
                        void selectNativeWorkspace(item.connectionId!, {
                          section: 'profiles',
                        }).then(async (moved) => {
                          if (moved) {
                            await useProfileUi.getState().showInList(item.profileId)
                          }
                        })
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

        <PeekSection id="metadata" title="记录信息">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="peek-meta-id"
                label="账号 UUID"
                mono
                selectable
                value={curAccount.id}
                action={
                  <IconButton
                    size="3xsmall"
                    label="复制账号 UUID"
                    icon={<CopyIcon className="size-3.5" />}
                    onClick={() => copyPlain(curAccount.id, '账号 UUID')}
                  />
                }
              />
              <PluginPropertyRow
                id="peek-meta-updated"
                label="最近更新"
                value={new Date(curAccount.updatedAt).toLocaleString()}
              />
            </div>
          </PropertySheet>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
