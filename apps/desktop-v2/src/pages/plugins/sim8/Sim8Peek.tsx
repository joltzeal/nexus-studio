import {
  Badge,
  Button,
  IconButton,
  Textarea,
  Tooltip,
  useLatched,
  usePresence,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  AssignAccountIcon,
  CopyIcon,
  DeleteIcon,
  ExtendTimeIcon,
  MessageIcon,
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
import {
  allocationLabel,
  appTypeLabel,
  recordExpired,
  shortTime,
  type OrderApisResult,
  type OrderItem,
  type SmsRead,
  type SmsRecord,
} from '../../../raccoon/plugins/sim8/types'
import { PluginPropertyRow, usePeekDismiss } from '../PluginLayout'

export function Sim8RecordPeek({
  record,
  projectName,
  latestSms,
  busy,
  onClose,
  onRead,
  onLink,
  onRenew,
  onChangeLink,
  onDelete,
}: {
  record: SmsRecord | null
  projectName: string
  latestSms: SmsRead | null
  busy: boolean
  onClose: () => void
  onRead: (record: SmsRecord) => void
  onLink?: (record: SmsRecord) => void
  onRenew?: (record: SmsRecord) => void
  onChangeLink?: (record: SmsRecord) => void
  onDelete: (record: SmsRecord) => void
}) {
  const t = useT()
  usePeekDismiss(record !== null, onClose)

  const presence = usePresence(record?.tel ?? null, { maxExitMs: 250 })
  const shown = useLatched(record)
  const shownProject = useLatched(record ? projectName : null) ?? '—'
  const sms = latestSms ?? shown?.lastRead ?? null
  if (!presence.mounted || !shown) return null

  const expired = recordExpired(shown)

  const menuItems: MenuItem[] = [
    {
      label: '复制号码',
      icon: <CopyIcon className="size-3.5" />,
      onSelect: () =>
        void clip.write(shown.tel).then(() => toast.ok('号码已复制')),
    },
    ...(shown.api
      ? [
          {
            label: '复制接码链接',
            icon: <CopyIcon className="size-3.5" />,
            onSelect: () =>
              void clip.write(shown.api).then(() => toast.ok('接码链接已复制')),
          },
        ]
      : []),
    ...(onLink
      ? [
          {
            label: '写入 Vinted 账号',
            icon: <AssignAccountIcon className="size-3.5" />,
            disabled: busy || !shown.api,
            onSelect: () => onLink(shown),
          },
        ]
      : []),
    ...(onRenew
      ? [
          {
            label: '续费号码',
            icon: <ExtendTimeIcon className="size-3.5" />,
            disabled: busy || shown.apiId === null,
            onSelect: () => onRenew(shown),
          },
        ]
      : []),
    ...(onChangeLink
      ? [
          {
            label: '更换接码链接',
            icon: <ReplaceLinkIcon className="size-3.5" />,
            disabled: busy || shown.apiId === null,
            onSelect: () => onChangeLink(shown),
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: '删除本机记录',
      icon: <DeleteIcon className="size-3.5" />,
      danger: true,
      disabled: busy,
      onSelect: () => onDelete(shown),
    },
  ]

  return (
    <PeekPanel kind="plugin" label={`${shown.tel} 详情`} presence={presence}>
      <PeekHeader
        subject={shown.tel}
        title={
          <h2 className="mono m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.tel}
          </h2>
        }
        status={
          <Badge size="small" color={expired ? 'error' : 'success'}>
            {expired ? '已到期' : '有效'}
          </Badge>
        }
        primary={
          <Button
            size="3xsmall"
            mode="lighter"
            variant="primary"
            leftIcon={<MessageIcon className="size-3.5" />}
            disabled={busy || !shown.api}
            onClick={() => onRead(shown)}
          >
            读取短信
          </Button>
        }
        menuItems={menuItems}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="sms" title="最近短信与验证码">
          {sms ? (
            <div className="flex flex-col gap-2 rounded-control bg-bg-weak-50 p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="mono text-panel-title text-text-strong-950">
                  {sms.code ?? '尚未提取到验证码'}
                </strong>
                {sms.code && (
                  <Button
                    size="3xsmall"
                    mode="stroke"
                    variant="neutral"
                    leftIcon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip.write(sms.code ?? '').then(
                        () => toast.ok('验证码已复制'),
                        () => toast.err('剪贴板写入失败'),
                      )
                    }
                  >
                    复制验证码
                  </Button>
                )}
              </div>
              <Textarea
                label="短信原文"
                rows={5}
                readOnly
                value={sms.body}
              />
              <p className="m-0 text-micro text-text-soft-400">
                {sms.truncated ? '原文已截断 / ' : ''}
                {sms.contentType} / {shortTime(sms.fetchedAt)}
              </p>
            </div>
          ) : (
            <p className="m-0 text-secondary text-text-soft-400">
              尚未读取短信，点击右上角「读取短信」获取最新验证码。
            </p>
          )}
        </PeekSection>

        <PeekSection id="details" title="号码资料">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="tel"
                label="号码"
                value={shown.tel}
                mono
                selectable
                action={
                  <IconButton
                    size="3xsmall"
                    label="复制号码"
                    icon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip.write(shown.tel).then(() => toast.ok('号码已复制'))
                    }
                  />
                }
              />
              <PluginPropertyRow
                id="project"
                label="项目"
                value={shownProject}
                wrap
              />
              <PluginPropertyRow
                id="type"
                label="卡类型"
                value={appTypeLabel(shown.type)}
              />
              <PluginPropertyRow
                id="order"
                label="订单号"
                value={shown.ordernum || '—'}
                empty={!shown.ordernum}
                mono={Boolean(shown.ordernum)}
                selectable={Boolean(shown.ordernum)}
              />
              <PluginPropertyRow
                id="expires"
                label="到期时间"
                value={shortTime(shown.endTime)}
              />
              <PluginPropertyRow
                id="counts"
                label="收信统计"
                value={`短信 ${shown.smsCount ?? 0} / 语音 ${shown.voiceCount ?? 0}`}
              />
              <PluginPropertyRow
                id="api"
                label="接码 API"
                value={shown.api || '未包含'}
                empty={!shown.api}
                mono={Boolean(shown.api)}
                wrap
                selectable={Boolean(shown.api)}
                action={
                  shown.api ? (
                    <IconButton
                      size="3xsmall"
                      label="复制接码链接"
                      icon={<CopyIcon className="size-3.5" />}
                      onClick={() =>
                        void clip.write(shown.api).then(
                          () => toast.ok('接码链接已复制'),
                          () => toast.err('剪贴板写入失败'),
                        )
                      }
                    />
                  ) : null
                }
              />
              <PluginPropertyRow
                id="remark"
                label="备注"
                value={shown.remark || '无'}
                empty={!shown.remark}
                wrap
              />
              <PluginPropertyRow
                id="added"
                label="添加时间"
                value={shortTime(shown.addedAt)}
              />
            </div>
          </PropertySheet>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}

export function Sim8OrderPeek({
  order,
  detail,
  single,
  renewals,
  busy,
  onClose,
  onSync,
  onQueryOne,
  onRead,
  onLink,
  onRenew,
}: {
  order: OrderItem | null
  detail: OrderApisResult | null
  single: SmsRecord | null
  renewals: boolean
  busy: boolean
  onClose: () => void
  onSync: (ordernum: string) => void
  onQueryOne: (ordernum: string) => void
  onRead: (record: SmsRecord) => void
  onLink?: (record: SmsRecord) => void
  onRenew: (records: SmsRecord[]) => void
}) {
  const t = useT()
  usePeekDismiss(order !== null, onClose)

  const presence = usePresence(order?.ordernum ?? null, { maxExitMs: 250 })
  const shown = useLatched(order)
  if (!presence.mounted || !shown) return null

  const matchingDetail =
    detail?.ordernum === shown.ordernum ? detail : null
  const matchingSingle =
    single && single.ordernum === shown.ordernum ? single : null

  return (
    <PeekPanel kind="plugin" label={`订单 ${shown.ordernum}`} presence={presence}>
      <PeekHeader
        subject={shown.ordernum}
        title={
          <h2 className="mono m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.ordernum}
          </h2>
        }
        status={
          <Badge size="small" color="information">
            {allocationLabel(shown.allocationStatus)}
          </Badge>
        }
        primary={
          <Button
            size="3xsmall"
            mode="lighter"
            variant="primary"
            leftIcon={<RefreshIcon className="size-3.5" />}
            disabled={busy || !shown.ordernum}
            onClick={() => onSync(shown.ordernum)}
          >
            同步号码
          </Button>
        }
        menuItems={[
          {
            label: '复制订单号',
            icon: <CopyIcon className="size-3.5" />,
            onSelect: () =>
              void clip.write(shown.ordernum).then(() => toast.ok('订单号已复制')),
          },
          {
            label: '读取单条详情',
            disabled: busy || !shown.ordernum,
            onSelect: () => onQueryOne(shown.ordernum),
          },
        ]}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="order" title="订单状态">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="ordernum"
                label="订单号"
                value={shown.ordernum}
                mono
                selectable
              />
              <PluginPropertyRow
                id="status"
                label="分配状态"
                value={allocationLabel(shown.allocationStatus)}
              />
              <PluginPropertyRow
                id="nums"
                label="申请 / 已分配"
                value={`${shown.requestedNum ?? '—'} / ${shown.allocatedNum ?? '—'}`}
              />
              <PluginPropertyRow
                id="expires"
                label="队列到期"
                value={shortTime(shown.expireAt)}
              />
              {shown.failureReason && (
                <PluginPropertyRow
                  id="reason"
                  label="失败原因"
                  value={shown.failureReason}
                  wrap
                  selectable
                />
              )}
            </div>
          </PropertySheet>
        </PeekSection>

        {matchingSingle && (
          <PeekSection id="single" title="单条号码查询">
            <div className="flex items-center justify-between gap-2 rounded-control bg-bg-weak-50 p-3">
              <div className="min-w-0">
                <strong className="mono block truncate text-ui text-text-strong-950">
                  {matchingSingle.tel}
                </strong>
                <span className="text-micro text-text-soft-400">
                  {shortTime(matchingSingle.endTime)} 到期
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  onClick={() =>
                    void clip.write(matchingSingle.tel).then(() =>
                      toast.ok('号码已复制'),
                    )
                  }
                >
                  复制
                </Button>
                <Button
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  onClick={() => onRead(matchingSingle)}
                >
                  取码
                </Button>
              </div>
            </div>
          </PeekSection>
        )}

        <PeekSection
          id="records"
          title={
            matchingDetail
              ? `已同步号码 (${matchingDetail.total})`
              : '订单号码'
          }
          action={
            matchingDetail && renewals && matchingDetail.records.length > 0 ? (
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                disabled={busy}
                onClick={() => onRenew(matchingDetail.records)}
              >
                全部续费
              </Button>
            ) : undefined
          }
        >
          {!matchingDetail ? (
            <p className="m-0 text-secondary text-text-soft-400">
              点击右上角「同步号码」拉取此订单已分配的号码并存入本机号码池。
            </p>
          ) : matchingDetail.records.length === 0 ? (
            <p className="m-0 text-secondary text-text-soft-400">
              尚未分配号码 / {allocationLabel(matchingDetail.allocation.allocationStatus)}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-stroke-soft-200 p-0">
              {matchingDetail.records.map((item) => (
                <li
                  key={item.tel}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 flex-col">
                    <strong className="mono text-ui text-text-strong-950">
                      {item.tel}
                    </strong>
                    <span className="text-micro text-text-soft-400">
                      {shortTime(item.endTime)} 到期
                    </span>
                    {item.api && (
                      <Tooltip content={item.api} whenTruncated>
                        <code className="block max-w-[260px] truncate text-micro text-text-sub-600">
                          {item.api}
                        </code>
                      </Tooltip>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      onClick={() => onRead(item)}
                    >
                      取码
                    </Button>
                    {onLink && (
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        disabled={!item.api}
                        onClick={() => onLink(item)}
                      >
                        写入账号
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
