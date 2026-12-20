import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  DataList,
  EmptyState,
  SegmentControl,
  useLatched,
  usePresence,
  type DataListColumn,
} from '@proxyshard/shardx-ui-kit'
import {
  AddIcon,
  CopyIcon,
  EditIcon,
  MessageIcon,
  NavShopIcon,
  PlayIcon,
  DeleteIcon,
} from '../../../shared/icons'
import { clip } from '../../../shared/lib/clipboard'
import { useT } from '../../../shared/i18n'
import { toast as appToast } from '../../../shared/model/toast'
import { ListColumn } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import {
  PeekBody,
  PeekHeader,
  PeekPanel,
  PeekSection,
  PropertySheet,
} from '../../../shared/ui/peek'
import { PluginPropertyRow, usePeekDismiss } from '../PluginControls'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import { PluginRowAction } from '../PluginRowAction'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  FIELD_CONTROL_CLASS,
  OUTLINE_BUTTON_CLASS,
} from './controls'
import {
  bindAccountsBatch,
  deleteAccount,
  deleteAccountsBatch,
  fetchAccountOtpUrl,
  getAccount,
  loginMethodLabel,
  siteLabel,
  type AgentAccountDetail,
  type AgentAccountSummary,
  type SiteSpec,
} from './accounts-api'
import {
  buildAccountsExportCsv,
  downloadTextFile,
} from './account-import'
import { fetchLinkedMailboxOtp } from './account-otp'
import {
  AccountAddressPickerDialog,
  AccountMailboxPickerDialog,
} from './account-relations-dialog'
import { agentError, type AgentTarget } from './api'
import {
  accountStatusColor,
  accountStatusLabel,
  formatRelativeTime,
  formatStoreMoney,
  platformDisplayName,
  type StoreShopItem,
} from './storefront-api'

function aggregateAvailableByCurrency(shops: readonly StoreShopItem[]): string {
  const totals = new Map<string, number>()
  for (const shop of shops) {
    if (!shop.walletAvailable) continue
    const val = Number(shop.walletAvailable.amount)
    if (!Number.isFinite(val)) continue
    const code = shop.walletAvailable.currency.toUpperCase()
    totals.set(code, (totals.get(code) ?? 0) + val)
  }
  if (totals.size === 0) return '—'
  return [...totals.entries()]
    .map(([currency, amount]) =>
      formatStoreMoney({ amount: amount.toFixed(2), currency }),
    )
    .join(' / ')
}

export function StorefrontShopsView({
  connectionId,
  shops,
  accounts = [],
  targets = [],
  siteCatalog,
  loading,
  error,
  busyShopKey,
  focusAccountId,
  onClearFocusAccount,
  onRetryLoad,
  onWarmupShop,
  onPublishForShop,
  onOpenListings,
  onOpenInbox,
  onNewTask,
  onCreateAccount,
  onImportAccounts,
  onEditAccount,
  onAccountDeleted,
}: {
  connectionId?: string | null
  shops: readonly StoreShopItem[]
  accounts?: readonly AgentAccountSummary[]
  targets?: readonly AgentTarget[]
  siteCatalog?: readonly SiteSpec[]
  loading: boolean
  error: string | null
  busyShopKey: string | null
  focusAccountId?: string | null
  onClearFocusAccount?: () => void
  onRetryLoad: () => void
  onWarmupShop: (shop: StoreShopItem) => void
  onPublishForShop: (shop: StoreShopItem) => void
  onOpenListings: (shop: StoreShopItem) => void
  onOpenInbox: (shop: StoreShopItem) => void
  onNewTask: () => void
  onCreateAccount?: () => void
  onImportAccounts?: () => void
  onEditAccount?: (accountId: string) => void
  onAccountDeleted?: () => void
}) {
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'abnormal'>('all')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)

  useEffect(() => {
    if (!focusAccountId) return
    const match = shops.find((item) => item.accountId === focusAccountId)
    if (match) {
      setSelectedKey(match.key)
      onClearFocusAccount?.()
    }
  }, [focusAccountId, shops, onClearFocusAccount])

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return shops.filter((shop) => {
      if (statusFilter === 'active' && shop.accountStatus !== 'active') return false
      if (
        statusFilter === 'abnormal' &&
        !['blocked', 'logged_out', 'limited'].includes(shop.accountStatus)
      )
        return false
      if (!q) return true
      return `${shop.displayName} ${shop.accountLabel} ${shop.windowName} ${shop.siteCode} ${shop.phone ?? ''} ${shop.note ?? ''} ${platformDisplayName(shop.platformId)}`
        .toLowerCase()
        .includes(q)
    })
  }, [shops, keyword, statusFilter])

  const selectedShop = useMemo(
    () => shops.find((item) => item.key === selectedKey) ?? null,
    [shops, selectedKey],
  )

  const stats = useMemo(() => {
    let activeCount = 0
    let abnormalCount = 0
    let totalListings = 0
    let totalConversations = 0
    let unreadTotal = 0
    for (const shop of shops) {
      if (shop.accountStatus === 'active') activeCount += 1
      if (['blocked', 'logged_out', 'limited'].includes(shop.accountStatus)) {
        abnormalCount += 1
      }
      totalListings += shop.activeListings
      totalConversations += shop.totalConversations
      unreadTotal += shop.unreadMessages
    }
    return {
      totalShops: shops.length,
      activeCount,
      abnormalCount,
      totalListings,
      totalConversations,
      unreadTotal,
      balanceLabel: aggregateAvailableByCurrency(shops),
    }
  }, [shops])

  const columns = useMemo<DataListColumn<StoreShopItem>[]>(
    () => [
      {
        id: 'shop',
        header: '店铺',
        width: 'minmax(180px, 1.35fr)',
        cell: (shop) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium text-text-strong-950">
                {shop.displayName}
              </span>
              <Badge size="small" color="gray" variant="soft">
                {platformDisplayName(shop.platformId)}
              </Badge>
              {shop.siteCode ? (
                <Badge size="small" color="gray" variant="soft">
                  {shop.siteCode}
                </Badge>
              ) : null}
              {shop.bound === false ? (
                <Badge size="small" color="warning" variant="soft">
                  未绑定
                </Badge>
              ) : null}
            </div>
            {(shop.accountLabel || shop.windowName) &&
            (shop.accountLabel || shop.windowName) !== shop.displayName ? (
              <span className="truncate text-micro text-text-soft-400">
                {shop.accountLabel || shop.windowName}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'status',
        header: '状态',
        width: '76px',
        cell: (shop) => (
          <Badge size="small" color={accountStatusColor(shop.accountStatus)}>
            {accountStatusLabel(shop.accountStatus)}
          </Badge>
        ),
      },
      {
        id: 'listings',
        header: '在售商品',
        width: '84px',
        className: 'text-right',
        cell: (shop) => (
          <span className="text-secondary text-text-strong-950 tabular-nums">
            {shop.synced
              ? shop.totalListings > shop.activeListings
                ? `${shop.activeListings} / ${shop.totalListings}`
                : shop.activeListings
              : '—'}
          </span>
        ),
      },
      {
        id: 'messages',
        header: '全部会话',
        width: '96px',
        className: 'text-right',
        cell: (shop) => (
          <div className="flex items-center justify-end gap-1.5 tabular-nums">
            <span className="text-secondary text-text-sub-600">
              {shop.synced ? shop.totalConversations : '—'}
            </span>
            {shop.unreadMessages > 0 ? (
              <Badge size="small" color="information" variant="soft">
                未读 {shop.unreadMessages}
              </Badge>
            ) : null}
          </div>
        ),
      },
      {
        id: 'balance',
        header: '可用余额',
        width: 'minmax(112px, 0.85fr)',
        className: 'text-right',
        cell: (shop) => (
          <div className="flex min-w-0 flex-col items-end gap-0.5 tabular-nums">
            <span className="truncate text-secondary text-text-strong-950">
              {shop.walletStatus === 'observed'
                ? formatStoreMoney(shop.walletAvailable)
                : shop.walletStatus === 'not_activated'
                  ? '未开通'
                  : '—'}
            </span>
            {shop.walletStatus === 'observed' && shop.walletPending ? (
              <span className="truncate text-micro text-text-soft-400">
                待结算 {formatStoreMoney(shop.walletPending)}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'banks',
        header: '收款卡',
        width: '72px',
        className: 'text-right',
        cell: (shop) => (
          <span className="text-secondary text-text-sub-600 tabular-nums">
            {shop.bankCount !== null ? `${shop.bankCount} 张` : '—'}
          </span>
        ),
      },
      {
        id: 'reputation',
        header: '粉丝 / 评价',
        width: 'minmax(112px, 0.85fr)',
        className: 'text-right',
        cell: (shop) => (
          <div className="flex min-w-0 flex-col items-end gap-0.5 tabular-nums">
            <span className="truncate text-secondary text-text-sub-600">
              {shop.followerCount !== null || shop.feedbackCount !== null
                ? `${shop.followerCount ?? 0} 粉 / ${shop.feedbackCount ?? 0} 评`
                : '—'}
            </span>
            {shop.rating !== null && shop.rating > 0 ? (
              <span className="truncate text-micro text-text-soft-400">
                评分 {shop.rating}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: 'tags',
        header: '标签',
        width: 'minmax(136px, 1fr)',
        cell: (shop) =>
          shop.tags.length > 0 ? (
            <div className="flex min-w-0 items-center gap-1 overflow-hidden">
              {shop.tags.slice(0, 2).map((tag) => (
                <Badge key={tag} size="small" color="gray" variant="soft">
                  {tag}
                </Badge>
              ))}
            </div>
          ) : (
            <span className="text-micro text-text-soft-400">—</span>
          ),
      },
      {
        id: 'synced',
        header: '同步时间',
        width: '84px',
        className: 'text-right',
        cell: (shop) => (
          <span className="text-micro text-text-soft-400 tabular-nums">
            {formatRelativeTime(shop.syncedAt)}
          </span>
        ),
      },
    ],
    [],
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="grid shrink-0 grid-cols-4 gap-2">
        <div className="tile flex flex-col gap-1 p-3">
          <span className="text-micro text-text-sub-600">店铺总数</span>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-stat-sm text-text-strong-950 tabular-nums">
              {stats.totalShops}
            </span>
            {stats.abnormalCount > 0 ? (
              <Badge size="small" color="error" variant="soft">
                异常 {stats.abnormalCount}
              </Badge>
            ) : stats.activeCount > 0 ? (
              <Badge size="small" color="success" variant="soft">
                正常 {stats.activeCount}
              </Badge>
            ) : null}
          </div>
        </div>
        <div className="tile flex flex-col gap-1 p-3">
          <span className="text-micro text-text-sub-600">在售商品</span>
          <span className="text-stat-sm text-text-strong-950 tabular-nums">
            {stats.totalListings}
          </span>
        </div>
        <div className="tile flex flex-col gap-1 p-3">
          <span className="text-micro text-text-sub-600">全部会话</span>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-stat-sm text-text-strong-950 tabular-nums">
              {stats.totalConversations}
            </span>
            {stats.unreadTotal > 0 ? (
              <Badge size="small" color="information" variant="soft">
                未读 {stats.unreadTotal}
              </Badge>
            ) : null}
          </div>
        </div>
        <div className="tile flex flex-col gap-1 p-3">
          <span className="text-micro text-text-sub-600">可用余额</span>
          <span className="truncate text-stat-sm text-text-strong-950 tabular-nums">
            {stats.balanceLabel}
          </span>
        </div>
      </div>

      <PluginFilterRow label="店铺筛选">
        <PluginSearch
          className={FIELD_CONTROL_CLASS}
          aria-label="搜索店铺"
          placeholder="搜索店铺名称或账号"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onClear={() => setKeyword('')}
        />
        <SegmentControl
          value={statusFilter}
          onChange={(next) => {
            if (next === 'all' || next === 'active' || next === 'abnormal') {
              setStatusFilter(next)
            }
          }}
          size="xsmall"
          fit
          items={[
            { value: 'all', label: '全部' },
            { value: 'active', label: '正常' },
            { value: 'abnormal', label: '异常' },
          ]}
        />
        {accounts.length > 0 ? (
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            onClick={() => {
              const allowed = new Set(filtered.map((item) => item.accountId))
              const subset = accounts.filter((item) => allowed.has(item.id))
              downloadTextFile(
                'ecom-accounts.csv',
                buildAccountsExportCsv(subset.length > 0 ? subset : accounts),
              )
              appToast.ok('已导出账号列表')
            }}
          >
            导出 CSV
          </Button>
        ) : null}
        {onImportAccounts ? (
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            onClick={onImportAccounts}
          >
            导入账号
          </Button>
        ) : null}
        {onCreateAccount ? (
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            leftIcon={<AddIcon className="size-3.5" />}
            onClick={onCreateAccount}
          >
            新建账号
          </Button>
        ) : null}
      </PluginFilterRow>

      {checkedKeys.size > 0 && connectionId ? (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2">
          <span className="text-ui text-text-strong-950 tabular-nums">
            已选 {checkedKeys.size} 项
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              className={OUTLINE_BUTTON_CLASS}
              disabled={bulkBusy}
              onClick={() => {
                void (async () => {
                  const chosen = shops.filter(
                    (s) => checkedKeys.has(s.key) && s.bound === false,
                  )
                  const freeWindows = targets.filter((t) => !t.account)
                  if (chosen.length === 0) {
                    appToast.info('所选账号均已绑定环境')
                    return
                  }
                  if (freeWindows.length === 0) {
                    appToast.fail({
                      title: '没有空闲的浏览器环境',
                      detail: '请先在 Profile 列表新增或解绑环境',
                    })
                    return
                  }
                  const pairs = chosen
                    .slice(0, freeWindows.length)
                    .map((shop, idx) => ({
                      accountId: shop.accountId,
                      windowId: freeWindows[idx].id,
                    }))
                  setBulkBusy(true)
                  try {
                    const res = await bindAccountsBatch(connectionId, pairs)
                    appToast.ok(`已自动绑定 ${res.bound} 个账号`)
                    setCheckedKeys(new Set())
                    onAccountDeleted?.()
                  } catch (cause) {
                    appToast.fail({ title: '批量绑定失败', detail: agentError(cause) })
                  } finally {
                    setBulkBusy(false)
                  }
                })()
              }}
            >
              自动绑定环境
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="error"
              disabled={bulkBusy}
              onClick={() => setConfirmBulkDelete(true)}
            >
              批量删除
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              className={OUTLINE_BUTTON_CLASS}
              disabled={bulkBusy}
              onClick={() => setCheckedKeys(new Set())}
            >
              取消选择
            </Button>
          </div>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 gap-panel">
        <ListColumn>
          {loading && shops.length === 0 ? (
            <div className="list-tile flex flex-1 flex-col overflow-hidden">
              <LoadingRows rows={6} />
            </div>
          ) : error && shops.length === 0 ? (
            <div className="list-tile flex flex-1 items-center justify-center">
              <EmptyState
                title="店铺列表加载失败"
                action={{ label: '重试', onClick: onRetryLoad }}
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="list-tile flex flex-1 items-center justify-center">
              <EmptyState
                title={shops.length === 0 ? '暂无账号或店铺' : '没有匹配的店铺'}
                action={
                  shops.length === 0
                    ? onCreateAccount
                      ? { label: '新建账号', onClick: onCreateAccount }
                      : { label: '新建任务', onClick: onNewTask }
                    : undefined
                }
              />
            </div>
          ) : (
            <DataList<StoreShopItem>
              aria-label="店铺列表"
              items={filtered}
              columns={columns}
              rowHeight={56}
              actionsWidth="72px"
              getId={(shop) => shop.key}
              getName={(shop) => shop.displayName}
              labels={{
                selectAll: '全选',
                select: (name) => `选择 ${name}`,
                more: '更多操作',
                actions: '店铺操作',
                selectedCount: (n) => `已选 ${n} 项`,
                selectionCleared: '已取消选择',
              }}
              status="ready"
              selected={checkedKeys}
              onSelectedChange={setCheckedKeys}
              currentId={selectedKey ?? undefined}
              openOnClick
              onOpen={(shop) => setSelectedKey(shop.key)}
              rowActions={(shop) => (
                <div className="flex items-center gap-1">
                  <PluginRowAction
                    label="查看橱窗"
                    icon={<NavShopIcon className="size-3.5" />}
                    onClick={() => onOpenListings(shop)}
                  />
                  <PluginRowAction
                    label="查看会话"
                    icon={<MessageIcon className="size-3.5" />}
                    onClick={() => onOpenInbox(shop)}
                  />
                </div>
              )}
            />
          )}
        </ListColumn>

        <ShopPeekPanel
          connectionId={connectionId ?? null}
          shop={selectedShop}
          siteCatalog={siteCatalog}
          busy={Boolean(selectedShop && busyShopKey === selectedShop.key)}
          onClose={() => setSelectedKey(null)}
          onWarmupShop={onWarmupShop}
          onPublishForShop={onPublishForShop}
          onOpenListings={onOpenListings}
          onOpenInbox={onOpenInbox}
          onEditAccount={onEditAccount}
          onAccountDeleted={() => {
            setSelectedKey(null)
            onAccountDeleted?.()
          }}
          onAccountUpdated={onAccountDeleted}
        />
      </div>

      <AlertDialog open={confirmBulkDelete} onOpenChange={setConfirmBulkDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>批量删除账号</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除已选的 {checkedKeys.size} 个账号？相关绑定将一并解除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkBusy}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={bulkBusy}
              onClick={() => {
                void (async () => {
                  if (!connectionId) return
                  const ids = shops
                    .filter((s) => checkedKeys.has(s.key))
                    .map((s) => s.accountId)
                  setBulkBusy(true)
                  try {
                    const count = await deleteAccountsBatch(connectionId, ids)
                    appToast.ok(`已删除 ${count} 个账号`)
                    setCheckedKeys(new Set())
                    setSelectedKey(null)
                    setConfirmBulkDelete(false)
                    onAccountDeleted?.()
                  } catch (cause) {
                    appToast.fail({ title: '批量删除失败', detail: agentError(cause) })
                  } finally {
                    setBulkBusy(false)
                  }
                })()
              }}
            >
              {bulkBusy ? '删除中…' : '确认删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function ShopPeekPanel({
  connectionId,
  shop,
  siteCatalog,
  busy,
  onClose,
  onWarmupShop,
  onPublishForShop,
  onOpenListings,
  onOpenInbox,
  onEditAccount,
  onAccountDeleted,
  onAccountUpdated,
}: {
  connectionId: string | null
  shop: StoreShopItem | null
  siteCatalog?: readonly SiteSpec[]
  busy: boolean
  onClose: () => void
  onWarmupShop: (shop: StoreShopItem) => void
  onPublishForShop: (shop: StoreShopItem) => void
  onOpenListings: (shop: StoreShopItem) => void
  onOpenInbox: (shop: StoreShopItem) => void
  onEditAccount?: (accountId: string) => void
  onAccountDeleted?: () => void
  onAccountUpdated?: () => void
}) {
  const t = useT()
  const open = shop !== null
  const shown = useLatched(shop)
  const presence = usePresence(open)
  const [detail, setDetail] = useState<AgentAccountDetail | null>(null)
  const [revealPassword, setRevealPassword] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [mailboxPickerOpen, setMailboxPickerOpen] = useState(false)
  const [addressPickerOpen, setAddressPickerOpen] = useState(false)
  const [otpBusy, setOtpBusy] = useState<'email' | 'sms' | null>(null)
  const [otpResult, setOtpResult] = useState<{
    channel: '邮箱' | '短信'
    code: string | null
    body: string
  } | null>(null)
  usePeekDismiss(open, onClose)

  useEffect(() => {
    setRevealPassword(false)
    setConfirmDelete(false)
    setOtpResult(null)
    setMailboxPickerOpen(false)
    setAddressPickerOpen(false)
    if (!open || !shop?.accountId || !connectionId) {
      setDetail(null)
      return
    }
    let active = true
    void getAccount(shop.accountId)
      .then((res) => {
        if (active) setDetail(res)
      })
      .catch(() => {
        if (active) setDetail(null)
      })
    return () => {
      active = false
    }
  }, [open, shop?.accountId, connectionId])

  if (!presence.mounted || !shown) return null

  async function handleConfirmDelete() {
    if (!connectionId || !shown || deleting) return
    setDeleting(true)
    try {
      await deleteAccount(connectionId, shown.accountId)
      appToast.ok('已删除账号')
      setConfirmDelete(false)
      onAccountDeleted?.()
    } catch (cause) {
      appToast.fail({ title: '删除失败', detail: agentError(cause) })
    } finally {
      setDeleting(false)
    }
  }

  return (
    <PeekPanel kind="plugin" label={shown.displayName} presence={presence}>
      <PeekHeader
        subject={shown.key}
        title={
          <h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">
            {shown.displayName}
          </h2>
        }
        status={
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge size="small" color="gray" variant="soft">
              {platformDisplayName(shown.platformId)}
            </Badge>
            {shown.siteCode ? (
              <Badge size="small" color="gray" variant="soft">
                {shown.siteCode}
              </Badge>
            ) : null}
            <Badge size="small" color={accountStatusColor(shown.accountStatus)}>
              {accountStatusLabel(shown.accountStatus)}
            </Badge>
          </div>
        }
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        closeShortcut="Esc"
        onClose={onClose}
      />
      <PeekBody>
        <div className="grid grid-cols-2 gap-2 px-inset pt-3 pb-1">
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            leftIcon={<NavShopIcon className="size-3.5" />}
            onClick={() => onOpenListings(shown)}
          >
            橱窗商品
          </Button>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            leftIcon={<MessageIcon className="size-3.5" />}
            onClick={() => onOpenInbox(shown)}
          >
            全部会话
          </Button>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            leftIcon={<AddIcon className="size-3.5" />}
            disabled={!shown.canRun}
            onClick={() => onPublishForShop(shown)}
          >
            发布商品
          </Button>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className={OUTLINE_BUTTON_CLASS}
            leftIcon={<PlayIcon className="size-3.5" />}
            isLoading={busy}
            disabled={!shown.canRun || busy}
            onClick={() => onWarmupShop(shown)}
          >
            日常养号
          </Button>
        </div>

        <PeekSection id="shop-overview" title="店铺概览">
          <PropertySheet>
            <div className="flex flex-col gap-[2px]">
              <PluginPropertyRow
                id="shop-platform"
                label="平台"
                value={platformDisplayName(shown.platformId)}
              />
              <PluginPropertyRow
                id="shop-site"
                label="站点"
                value={siteLabel(shown.platformId, shown.siteCode, siteCatalog)}
              />
              <PluginPropertyRow
                id="shop-account"
                label="账号"
                value={shown.accountLabel || shown.displayName}
              />
              <PluginPropertyRow
                id="shop-binding"
                label="浏览器环境"
                value={shown.bound === false ? '未绑定' : shown.windowName || '已绑定'}
              />
              <PluginPropertyRow
                id="shop-listings"
                label="在售商品"
                value={shown.synced ? `${shown.activeListings} 件` : '未同步'}
              />
              <PluginPropertyRow
                id="shop-conversations"
                label="全部会话"
                value={
                  shown.synced
                    ? shown.unreadMessages > 0
                      ? `${shown.totalConversations} 条（未读 ${shown.unreadMessages}）`
                      : `${shown.totalConversations} 条`
                    : '未同步'
                }
              />
              <PluginPropertyRow
                id="shop-available"
                label="可用余额"
                value={
                  shown.walletStatus === 'observed'
                    ? formatStoreMoney(shown.walletAvailable)
                    : shown.walletStatus === 'not_activated'
                      ? '未开通'
                      : '—'
                }
              />
              <PluginPropertyRow
                id="shop-pending"
                label="待结算"
                value={
                  shown.walletStatus === 'observed'
                    ? formatStoreMoney(shown.walletPending)
                    : '—'
                }
              />
              <PluginPropertyRow
                id="shop-banks"
                label="收款账户"
                value={shown.bankCount !== null ? `${shown.bankCount} 个` : '—'}
              />
              {shown.followerCount !== null || shown.feedbackCount !== null ? (
                <PluginPropertyRow
                  id="shop-reputation"
                  label="粉丝 / 评价"
                  value={`${shown.followerCount ?? 0} 粉丝 / ${shown.feedbackCount ?? 0} 评价${shown.rating !== null ? ` / ${shown.rating} 分` : ''}`}
                />
              ) : null}
              <PluginPropertyRow
                id="shop-synced-at"
                label="同步时间"
                value={
                  shown.syncedAt ? new Date(shown.syncedAt).toLocaleString() : '未同步'
                }
              />
            </div>
          </PropertySheet>
        </PeekSection>

        {detail ? (
          <PeekSection id="shop-account-info" title="账号资料">
            <PropertySheet>
              <div className="flex flex-col gap-[2px]">
                <PluginPropertyRow
                  id="acct-login-method-row"
                  label="登录方式"
                  value={loginMethodLabel(detail.loginMethod)}
                />
                {detail.password ? (
                  <PluginPropertyRow
                    id="acct-password-row"
                    label="密码"
                    value={revealPassword ? detail.password : '••••••••'}
                  />
                ) : null}
                {detail.phone ? (
                  <PluginPropertyRow
                    id="acct-phone-row"
                    label="手机号"
                    value={detail.phone}
                  />
                ) : null}
                {detail.note ? (
                  <PluginPropertyRow
                    id="acct-note-row"
                    label="备注"
                    value={detail.note}
                  />
                ) : null}
                <PluginPropertyRow
                  id="acct-mailbox-row"
                  label="关联邮箱"
                  value={
                    typeof detail.mailbox?.email === 'string'
                      ? detail.mailbox.email
                      : '未关联'
                  }
                />
                <PluginPropertyRow
                  id="acct-address-row"
                  label="关联地址"
                  value={
                    typeof detail.address?.address === 'string'
                      ? detail.address.address
                      : '未关联'
                  }
                />
              </div>
            </PropertySheet>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {detail.password ? (
                <>
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    className={OUTLINE_BUTTON_CLASS}
                    onClick={() => setRevealPassword((v) => !v)}
                  >
                    {revealPassword ? '隐藏密码' : '显示密码'}
                  </Button>
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    className={OUTLINE_BUTTON_CLASS}
                    leftIcon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip.write(detail.password).then(
                        () => appToast.ok('已复制密码'),
                        () => appToast.err('复制失败'),
                      )
                    }
                  >
                    复制密码
                  </Button>
                </>
              ) : null}
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                className={OUTLINE_BUTTON_CLASS}
                onClick={() => setMailboxPickerOpen(true)}
              >
                {detail.mailbox ? '更换邮箱' : '关联邮箱'}
              </Button>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                className={OUTLINE_BUTTON_CLASS}
                onClick={() => setAddressPickerOpen(true)}
              >
                {detail.address ? '更换地址' : '关联地址'}
              </Button>
              {detail.emailOtpUrl ||
              (typeof detail.mailbox?.mailboxId === 'string' &&
                typeof detail.mailbox?.email === 'string') ? (
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  className={OUTLINE_BUTTON_CLASS}
                  isLoading={otpBusy === 'email'}
                  disabled={otpBusy !== null}
                  onClick={() => {
                    void (async () => {
                      setOtpBusy('email')
                      try {
                        if (
                          typeof detail.mailbox?.mailboxId === 'string' &&
                          typeof detail.mailbox?.email === 'string'
                        ) {
                          const res = await fetchLinkedMailboxOtp({
                            mailboxId: detail.mailbox.mailboxId,
                            email: detail.mailbox.email,
                          })
                          setOtpResult({
                            channel: '邮箱',
                            code: res.code,
                            body: res.subject || res.body,
                          })
                        } else if (detail.emailOtpUrl) {
                          const res = await fetchAccountOtpUrl(detail.emailOtpUrl)
                          setOtpResult({
                            channel: '邮箱',
                            code: res.code,
                            body: res.body,
                          })
                        }
                      } catch (cause) {
                        appToast.fail({
                          title: '获取邮箱验证码失败',
                          detail: agentError(cause),
                        })
                      } finally {
                        setOtpBusy(null)
                      }
                    })()
                  }}
                >
                  邮箱接码
                </Button>
              ) : null}
              {detail.smsOtpUrl ? (
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  className={OUTLINE_BUTTON_CLASS}
                  isLoading={otpBusy === 'sms'}
                  disabled={otpBusy !== null}
                  onClick={() => {
                    void (async () => {
                      setOtpBusy('sms')
                      try {
                        const res = await fetchAccountOtpUrl(detail.smsOtpUrl)
                        setOtpResult({
                          channel: '短信',
                          code: res.code,
                          body: res.body,
                        })
                      } catch (cause) {
                        appToast.fail({
                          title: '获取短信验证码失败',
                          detail: agentError(cause),
                        })
                      } finally {
                        setOtpBusy(null)
                      }
                    })()
                  }}
                >
                  短信接码
                </Button>
              ) : null}
            </div>
            {otpResult ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2">
                <div className="flex min-w-0 flex-col">
                  <span className="text-micro text-text-soft-400">
                    {otpResult.channel}验证码
                  </span>
                  <span className="truncate text-ui font-medium text-text-strong-950 tabular-nums">
                    {otpResult.code || otpResult.body || '暂未获取到验证码'}
                  </span>
                </div>
                {otpResult.code ? (
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    className={OUTLINE_BUTTON_CLASS}
                    leftIcon={<CopyIcon className="size-3.5" />}
                    onClick={() =>
                      void clip.write(otpResult.code!).then(
                        () => appToast.ok('已复制验证码'),
                        () => appToast.err('复制失败'),
                      )
                    }
                  >
                    复制
                  </Button>
                ) : null}
              </div>
            ) : null}
          </PeekSection>
        ) : null}

        {detail && detail.bankAccounts.length > 0 ? (
          <PeekSection id="shop-bank-accounts" title="收款卡明细">
            <div className="flex flex-col gap-1.5">
              {detail.bankAccounts.map((bank) => (
                <div
                  key={bank.id}
                  className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-2.5 py-2"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {bank.name || bank.spendingType || '收款账户'}
                    </span>
                    <span className="truncate text-micro text-text-soft-400 tabular-nums">
                      {bank.accountNumber}
                    </span>
                  </div>
                  {bank.isDefault ? (
                    <Badge size="small" color="success" variant="soft">
                      默认
                    </Badge>
                  ) : null}
                </div>
              ))}
            </div>
          </PeekSection>
        ) : null}

        {shown.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 px-inset pb-3">
            {shown.tags.map((tag) => (
              <Badge key={tag} size="small" color="gray" variant="soft">
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 px-inset pb-4">
          {onEditAccount ? (
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              className={OUTLINE_BUTTON_CLASS}
              leftIcon={<EditIcon className="size-3.5" />}
              onClick={() => onEditAccount(shown.accountId)}
            >
              编辑账号
            </Button>
          ) : null}
          {shown.homepageUrl ? (
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              className={OUTLINE_BUTTON_CLASS}
              leftIcon={<CopyIcon className="size-3.5" />}
              onClick={() =>
                void clip.write(shown.homepageUrl).then(
                  () => appToast.ok('已复制主页链接'),
                  () => appToast.err('复制失败'),
                )
              }
            >
              复制主页
            </Button>
          ) : null}
          {connectionId && onAccountDeleted ? (
            <Button
              size="xsmall"
              mode="stroke"
              variant="error"
              leftIcon={<DeleteIcon className="size-3.5" />}
              onClick={() => setConfirmDelete(true)}
            >
              删除
            </Button>
          ) : null}
        </div>
      </PeekBody>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除账号</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除账号 {shown.accountLabel || shown.displayName}？相关绑定将一并解除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? '删除中…' : '确认删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {detail ? (
        <>
          <AccountMailboxPickerDialog
            open={mailboxPickerOpen}
            accountId={detail.id}
            currentMailboxId={
              typeof detail.mailbox?.mailboxId === 'string'
                ? detail.mailbox.mailboxId
                : null
            }
            onClose={() => setMailboxPickerOpen(false)}
            onSaved={(updated) => {
              setDetail(updated)
              appToast.ok('已更新关联邮箱')
              onAccountUpdated?.()
            }}
          />
          <AccountAddressPickerDialog
            open={addressPickerOpen}
            accountId={detail.id}
            currentAddressId={
              typeof detail.address?.id === 'string' ? detail.address.id : null
            }
            onClose={() => setAddressPickerOpen(false)}
            onSaved={(updated) => {
              setDetail(updated)
              appToast.ok('已更新关联地址')
              onAccountUpdated?.()
            }}
          />
        </>
      ) : null}
    </PeekPanel>
  )
}
