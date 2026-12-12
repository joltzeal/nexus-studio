import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  AlertModal,
  Button,
  DataList,
  EmptyState,
  Input,
  Modal,
  SegmentControl,
  Select,
  Textarea,
  Tooltip,
  type DataListColumn,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import { PageBody, PageHeader } from '../../../widgets/PageHeader'
import { PluginFilterRow, PluginSearch } from '../PluginFilterRow'
import { ListColumn, useListEndRoom } from '../../../shared/ui/ListColumn'
import { LoadingRows } from '../../../shared/ui/ListStates'
import {
  AddIcon,
  AssignAccountIcon,
  CopyIcon,
  DeleteIcon,
  ExtendTimeIcon,
  EyeIcon,
  MessageIcon,
  RefreshIcon,
  ReplaceLinkIcon,
} from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { PluginRowAction } from '../PluginRowAction'
import { clip } from '../../../shared/lib/clipboard'
import { toast } from '../../../shared/model/toast'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { sim8Api } from '../../../raccoon/plugins/sim8/api'
import {
  createNativeSim8AccountBridge,
  type Sim8AccountTarget,
} from '../../../raccoon/plugins/sim8/accounts'
import { SIM8_PLUGIN_ID } from '../../../raccoon/plugins/sim8/methods'
import {
  sim8OptionalGroup,
  supportsSim8Page,
} from '../../../raccoon/plugins/sim8/page-contract'
import {
  APP_TYPES,
  EXPIRY_OPTIONS,
  allocationLabel,
  appTypeLabel,
  filterStatusLabel,
  formatMoney,
  recordExpired,
  shortTime,
  type AllocationState,
  type AppItem,
  type CategoryItem,
  type ExpiryReminder,
  type FilterAppItem,
  type FilterDetail,
  type OrderItem,
  type PrefixReport,
  type RecordList,
  type Sim8Config,
  type SmsRead,
  type SmsRecord,
} from '../../../raccoon/plugins/sim8/types'
import {
  LoadMoreSentinel,
  PluginBulkAction,
  PluginBulkBar,
  PluginUnavailableView,
  focusPluginRow,
} from '../PluginLayout'
import { Sim8OrderPeek, Sim8RecordPeek } from './Sim8Peek'

type Tab = 'records' | 'buy' | 'orders' | 'filter' | 'expiry' | 'settings'
const TAB_ITEMS: { value: Tab; label: string }[] = [
  { value: 'records', label: '号码池' },
  { value: 'buy', label: '买号' },
  { value: 'orders', label: '订单' },
  { value: 'filter', label: '筛选检测' },
  { value: 'expiry', label: '到期提醒' },
  { value: 'settings', label: '设置' },
]
const ORDER_PAGE_LIMIT = 200
const SIM8_FIELD_RING = 'ring-1 ring-inset ring-stroke-soft-200'
const SIM8_SELECT_RING =
  '[&_[role=combobox]]:ring-1 [&_[role=combobox]]:ring-inset [&_[role=combobox]]:ring-stroke-soft-200'
const ACCOUNT_CAPABILITY = 'account.pool'
const ACCOUNT_METHODS = ['vinted.accounts.list', 'vinted.accounts.save']

function accountCapability(
  plugin:
    | {
        capabilities: string[]
        granted: string[]
        methods: string[]
        enabled: boolean
        state: string
      }
    | undefined,
) {
  return (
    !!plugin &&
    plugin.enabled &&
    plugin.state === 'running' &&
    plugin.capabilities.includes(ACCOUNT_CAPABILITY) &&
    plugin.granted.includes(ACCOUNT_CAPABILITY) &&
    ACCOUNT_METHODS.every((method) => plugin.methods.includes(method))
  )
}

const accountBridge = createNativeSim8AccountBridge()

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : '请求失败，请稍后重试'
}

export function Sim8Page({ onManage }: { onManage: () => void }) {
  const plugin = usePluginCatalog((state) =>
    state.plugins.find((entry) => entry.id === SIM8_PLUGIN_ID),
  )
  const accountPlugin = usePluginCatalog((state) =>
    state.plugins.find((entry) => entry.id === 'studio.vinted-accounts'),
  )
  const compatible = supportsSim8Page(plugin)
  const hasOrders = sim8OptionalGroup(plugin, 'orders')
  const hasRenewals = sim8OptionalGroup(plugin, 'renewals')
  const hasFilter = sim8OptionalGroup(plugin, 'filtering')
  const hasExpiry = sim8OptionalGroup(plugin, 'expiry')
  const canLink = accountCapability(accountPlugin)
  const [tab, setTab] = useState<Tab>('records')
  const [config, setConfig] = useState<Sim8Config | null>(null)
  const [records, setRecords] = useState<RecordList | null>(null)
  const [projectNames, setProjectNames] = useState<Record<string, string>>({})
  const appCatalogs = useRef(new Map<string, AppItem[]>())
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [openedTel, setOpenedTel] = useState<string | null>(null)
  const [latestSmsByTel, setLatestSmsByTel] = useState<Record<string, SmsRead>>({})
  const [otpModal, setOtpModal] = useState<{ tel: string; result: SmsRead } | null>(null)
  const [link, setLink] = useState<SmsRecord | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SmsRecord[] | 'all' | null>(null)
  const [dismissTarget, setDismissTarget] = useState<ExpiryReminder | null>(null)
  const [paidAction, setPaidAction] = useState<{
    kind: 'renew' | 'change-link'
    records: SmsRecord[]
  } | null>(null)
  const [expiry, setExpiry] = useState<{
    items: ExpiryReminder[]
    pendingTels: string[]
    failed: number
    storageDurable: boolean
  } | null>(null)

  const refresh = useCallback(async () => {
    if (!compatible || !isNativeRaccoon()) return
    setBusy(true)
    try {
      const [nextConfig, nextRecords] = await Promise.all([
        sim8Api.config(),
        sim8Api.records(query),
      ])
      setConfig(nextConfig)
      setRecords(nextRecords)
    } catch (cause) {
      toast.fail({ title: 'SIM8 数据读取失败', detail: cause })
    } finally {
      setBusy(false)
    }
  }, [compatible, query])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!compatible || !config?.hasToken || !records) return
    const pairs = new Map<string, { cateId: number; type: number }>()
    for (const row of records.items) {
      if (row.appId === null) continue
      const cateId = row.cateId ?? 2
      const type = row.type ?? 1
      pairs.set(`${cateId}:${type}`, { cateId, type })
    }
    const missing = [...pairs].filter(([key]) => !appCatalogs.current.has(key))
    if (missing.length === 0) return
    let cancelled = false
    void Promise.all(
      missing.map(async ([key, pair]) => {
        try {
          return { key, items: (await sim8Api.apps(pair)).items, ok: true } as const
        } catch {
          return { key, items: [] as AppItem[], ok: false } as const
        }
      }),
    ).then((entries) => {
      if (cancelled) return
      for (const entry of entries) {
        if (entry.ok) appCatalogs.current.set(entry.key, entry.items)
      }
      const names: Record<string, string> = {}
      for (const [catalogKey, items] of appCatalogs.current) {
        for (const item of items) {
          names[`${catalogKey}:${item.id}`] = item.name
          if (!(String(item.id) in names)) names[String(item.id)] = item.name
        }
      }
      setProjectNames(names)
    })
    return () => {
      cancelled = true
    }
  }, [compatible, config?.hasToken, records])

  async function reloadRecords() {
    try {
      const next = await sim8Api.records(query)
      setRecords(next)
    } catch (cause) {
      toast.warn({ title: '操作已完成，但号码池刷新失败', detail: cause })
    }
  }

  async function readCode(record: SmsRecord, fromRecordsTab = false) {
    setBusy(true)
    try {
      const result = await sim8Api.readSms(record.tel)
      setLatestSmsByTel((prev) => ({ ...prev, [result.tel]: result.result }))
      if (fromRecordsTab) {
        setOpenedTel(result.tel)
      } else {
        setOtpModal({ tel: result.tel, result: result.result })
      }
      if (result.result.code) {
        void clip.write(result.result.code).then(
          () => toast.ok(`验证码 ${result.result.code} 已复制`),
          () => {},
        )
      }
      await reloadRecords()
    } catch (cause) {
      toast.fail({ title: '读取短信验证码失败', detail: cause })
    } finally {
      setBusy(false)
    }
  }

  async function saveContact(account: Sim8AccountTarget, record: SmsRecord) {
    setBusy(true)
    try {
      await accountBridge.attachTo(account.id, record)
      toast.ok(`已写入 ${account.account}`)
      setLink(null)
    } catch (cause) {
      toast.fail({ title: '写入账号失败', detail: cause })
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (deleteTarget === null) return
    setBusy(true)
    try {
      if (deleteTarget === 'all') {
        await sim8Api.clearRecords()
        setOpenedTel(null)
        toast.ok('本机号码记录已清空')
      } else {
        for (const row of deleteTarget) {
          await sim8Api.removeRecord(row.tel)
        }
        if (openedTel && deleteTarget.some((row) => row.tel === openedTel)) {
          setOpenedTel(null)
        }
        toast.ok(
          deleteTarget.length === 1
            ? '本机号码记录已删除'
            : `已删除 ${deleteTarget.length} 条本机号码记录`,
        )
      }
      setDeleteTarget(null)
      await reloadRecords()
    } catch (cause) {
      toast.fail({ title: '删除号码记录失败', detail: cause })
    } finally {
      setBusy(false)
    }
  }

  const tabs = TAB_ITEMS.filter(({ value }) => value !== 'orders' || hasOrders)
    .filter(({ value }) => value !== 'filter' || hasFilter)
    .filter(({ value }) => value !== 'expiry' || hasExpiry)
  const visible = useMemo(() => records?.items ?? [], [records])

  useEffect(() => {
    if (!tabs.some((item) => item.value === tab)) setTab('records')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasExpiry, hasFilter, hasOrders, tab])

  if (!compatible || !isNativeRaccoon()) {
    const heading = !isNativeRaccoon()
      ? '请在桌面应用中使用 SIM8'
      : plugin?.state === 'unlicensed'
        ? 'SIM8 插件需要激活'
        : plugin?.state === 'running'
          ? 'SIM8 插件接口需要更新'
          : 'SIM8 插件尚未就绪'
    return (
      <PluginUnavailableView
        title="SIM8 接码"
        heading={heading}
        hint="请在插件中心检查安装、授权和运行状态。"
        onManage={onManage}
      />
    )
  }

  const isListTab = tab === 'records' || tab === 'orders'

  return (
    <>
      <PageHeader
        title="SIM8 接码"
        count={records?.total}
        actions={
          <>
            {config?.hasToken && (
              <span className="text-secondary tabular-nums text-text-sub-600">
                余额 {formatMoney(config.profile?.money ?? 0)}
              </span>
            )}
            <Button
              size="xsmall"
              mode="ghost"
              variant="neutral"
              disabled={busy}
              leftIcon={<RefreshIcon className="size-3.5" />}
              onClick={() => void refresh()}
            >
              刷新
            </Button>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setTab('settings')}
            >
              设置
            </Button>
          </>
        }
      />
      <PageBody scroll={!isListTab} className="relative">
        <div className={isListTab ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col gap-3'}>
          <div className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-3">
            <SegmentControl
              fit
              size="xsmall"
              semantics="tabs"
              aria-label="SIM8 功能"
              value={tab}
              onChange={(value) => setTab(value as Tab)}
              items={tabs}
            />
            {records?.storageDurable === false && (
              <span className="text-secondary text-text-soft-400">插件数据未持久化</span>
            )}
          </div>
          {!config?.hasToken && tab !== 'settings' && (
            <Alert status="information" variant="lighter" className="mb-2 shrink-0">
              填写接口地址和 API Token 后即可使用 SIM8。Token 由插件保存在自己的私有目录。
            </Alert>
          )}
          {tab === 'records' && (
            <RecordsTab
              records={visible}
              total={records?.total ?? 0}
              loaded={records !== null}
              projectNames={projectNames}
              query={query}
              setQuery={setQuery}
              busy={busy}
              openedTel={openedTel}
              setOpenedTel={setOpenedTel}
              latestSmsByTel={latestSmsByTel}
              onRead={(row) => void readCode(row, true)}
              onLink={canLink ? setLink : undefined}
              onDelete={setDeleteTarget}
              onRenewMany={
                hasRenewals
                  ? (rows) => setPaidAction({ kind: 'renew', records: rows })
                  : undefined
              }
              onChangeLink={
                hasRenewals
                  ? (row) => setPaidAction({ kind: 'change-link', records: [row] })
                  : undefined
              }
            />
          )}
          {tab === 'buy' && (
            <BuyTab
              disabled={!config?.hasToken || !isNativeRaccoon()}
              onPurchased={reloadRecords}
              onRead={(row) => void readCode(row, false)}
              onLink={canLink ? setLink : undefined}
            />
          )}
          {tab === 'orders' && hasOrders && (
            <OrdersTab
              renewals={hasRenewals}
              disabled={!config?.hasToken || !isNativeRaccoon()}
              onSynced={reloadRecords}
              onRead={(row) => void readCode(row, false)}
              onLink={canLink ? setLink : undefined}
              onRenew={(rows) => setPaidAction({ kind: 'renew', records: rows })}
            />
          )}
          {tab === 'filter' && hasFilter && (
            <FilterTab disabled={!config?.hasToken || !isNativeRaccoon()} />
          )}
          {tab === 'expiry' && hasExpiry && (
            <ExpiryTab
              value={expiry}
              setValue={setExpiry}
              dismiss={setDismissTarget}
              disabled={!isNativeRaccoon()}
            />
          )}
          {tab === 'settings' && (
            <SettingsTab
              config={config}
              onSaved={setConfig}
              disabled={!isNativeRaccoon()}
            />
          )}
          {!canLink && !isListTab && (
            <p className="m-0 text-secondary text-text-soft-400">
              Vinted 账号池插件未运行或缺少必要接口；其余 SIM8 功能可单独使用
            </p>
          )}
        </div>
      </PageBody>

      <Modal
        open={otpModal !== null}
        title={otpModal?.tel ?? '短信内容'}
        size="md"
        onOpenChange={(open) => {
          if (!open) setOtpModal(null)
        }}
        footer={
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            onClick={() => setOtpModal(null)}
          >
            关闭
          </Button>
        }
      >
        {otpModal && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-panel-title text-text-strong-950">
                {otpModal.result.code ?? '尚未提取到验证码'}
              </strong>
              {otpModal.result.code && (
                <Button
                  size="xsmall"
                  mode="ghost"
                  variant="neutral"
                  leftIcon={<CopyIcon className="size-3.5" />}
                  onClick={() =>
                    void clip.write(otpModal.result.code ?? '').then(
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
              className="border border-stroke-soft-200"
              label="短信原文"
              rows={8}
              readOnly
              value={otpModal.result.body}
            />
            <p className="m-0 text-secondary text-text-soft-400">
              {otpModal.result.truncated ? '原文已截断 / ' : ''}
              {otpModal.result.contentType} / {shortTime(otpModal.result.fetchedAt)}
            </p>
          </div>
        )}
      </Modal>

      <Modal
        open={link !== null}
        title="写入 Vinted 账号"
        description="将号码和接码链接写入账号池，账号其他资料保持不变。"
        onOpenChange={(open) => {
          if (!open) setLink(null)
        }}
        footer={
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            onClick={() => setLink(null)}
          >
            关闭
          </Button>
        }
      >
        {link && <AccountLinkDialog record={link} busy={busy} save={saveContact} />}
      </Modal>

      <AlertModal
        open={deleteTarget !== null}
        status="error"
        title={
          deleteTarget === 'all'
            ? '清空本机号码记录'
            : deleteTarget?.length === 1
              ? `删除 ${deleteTarget[0]?.tel ?? '号码'} 的本机记录`
              : `删除 ${deleteTarget?.length ?? 0} 条本机号码记录`
        }
        description="此操作只移除插件在本机保存的记录，不会退号或修改上游订单。"
        confirmLabel="删除记录"
        isLoading={busy}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleteTarget(null)
        }}
        onConfirm={() => void confirmDelete()}
      />

      <AlertModal
        open={paidAction !== null}
        status="warning"
        title={
          paidAction?.kind === 'renew'
            ? `确认续费 ${paidAction.records.length} 个号码`
            : `更换 ${paidAction?.records[0]?.tel ?? ''} 的接码链接`
        }
        description={
          paidAction?.kind === 'renew'
            ? '续费会产生 SIM8 账户消费。请核对号码后继续。'
            : '更换后旧接码链接会立即失效，已经关联的账号需要同步更新。'
        }
        confirmLabel={paidAction?.kind === 'renew' ? '确认续费' : '更换链接'}
        isLoading={busy}
        onOpenChange={(open) => {
          if (!open && !busy) setPaidAction(null)
        }}
        onConfirm={() => {
          if (!paidAction) return
          setBusy(true)
          const current = paidAction
          const run =
            current.kind === 'renew'
              ? sim8Api
                  .renewByTels(current.records.map((row) => row.tel))
                  .then((report) => {
                    toast.ok(`续费完成 ${report.success} 个号码`)
                  })
              : current.records[0]?.apiId === null ||
                  current.records[0]?.apiId === undefined
                ? Promise.reject(new Error('号码记录缺少接码 ID'))
                : sim8Api.changeToken(current.records[0].apiId).then(() => {
                    toast.ok('接码链接已更换，旧链接立即失效')
                  })
          void run
            .then(
              () => {
                setPaidAction(null)
                return reloadRecords()
              },
              (cause) =>
                toast.fail({
                  title: current.kind === 'renew' ? '续费号码失败' : '更换接码链接失败',
                  detail: cause,
                }),
            )
            .finally(() => setBusy(false))
        }}
      />

      <Modal
        open={dismissTarget !== null}
        title="今天不再提醒"
        description="只关闭这条号码与有效期对应的当日提醒。"
        onOpenChange={(open) => {
          if (!open) setDismissTarget(null)
        }}
        footer={
          <>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => setDismissTarget(null)}
            >
              取消
            </Button>
            <Button
              size="xsmall"
              disabled={busy}
              onClick={() => {
                if (!dismissTarget) return
                setBusy(true)
                void sim8Api
                  .expiryDismiss(dismissTarget.tel, dismissTarget.expiresAt)
                  .then(setExpiry)
                  .then(
                    () => setDismissTarget(null),
                    (cause) => toast.fail({ title: '关闭提醒失败', detail: cause }),
                  )
                  .finally(() => setBusy(false))
              }}
            >
              关闭提醒
            </Button>
          </>
        }
      >
        {dismissTarget && (
          <p className="mono m-0 text-body text-text-strong-950">
            {dismissTarget.tel} / {shortTime(dismissTarget.expiresAt)}
          </p>
        )}
      </Modal>
    </>
  )
}

function resolveProjectName(
  row: SmsRecord,
  projectNames: Record<string, string>,
): string {
  const name =
    row.appId === null
      ? ''
      : (projectNames[`${row.cateId ?? 2}:${row.type ?? 1}:${row.appId}`] ??
        projectNames[String(row.appId)])
  return name || (row.appId === null ? '未记录项目' : `项目 #${row.appId}`)
}

function RecordsTab({
  records,
  total,
  loaded,
  projectNames,
  query,
  setQuery,
  busy,
  openedTel,
  setOpenedTel,
  latestSmsByTel,
  onRead,
  onLink,
  onDelete,
  onRenewMany,
  onChangeLink,
}: {
  records: SmsRecord[]
  total: number
  loaded: boolean
  projectNames: Record<string, string>
  query: string
  setQuery: (value: string) => void
  busy: boolean
  openedTel: string | null
  setOpenedTel: (value: string | null) => void
  latestSmsByTel: Record<string, SmsRead>
  onRead: (record: SmsRecord) => void
  onLink?: (record: SmsRecord) => void
  onDelete: (records: SmsRecord[] | 'all') => void
  onRenewMany?: (records: SmsRecord[]) => void
  onChangeLink?: (record: SmsRecord) => void
}) {
  const t = useT()
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => {
    const available = new Set(records.map((row) => row.tel))
    setSelected((prev) => {
      const next = new Set([...prev].filter((tel) => available.has(tel)))
      return next.size === prev.size ? prev : next
    })
  }, [records])

  const selectedRows = useMemo(
    () => records.filter((row) => selected.has(row.tel)),
    [records, selected],
  )
  const renewableRows = useMemo(
    () => selectedRows.filter((row) => row.apiId !== null),
    [selectedRows],
  )
  const activeRecord = useMemo(
    () => records.find((row) => row.tel === openedTel) ?? null,
    [openedTel, records],
  )
  const bottomInset = useListEndRoom(selectedRows.length > 0)

  const columns: DataListColumn<SmsRecord>[] = [
    {
      id: 'tel',
      header: '号码',
      width: 'minmax(140px,1fr)',
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <strong className="mono truncate text-ui font-medium text-text-strong-950">
            {row.tel}
          </strong>
          <span className="truncate text-micro text-text-soft-400">
            {row.remark || '—'}
          </span>
        </span>
      ),
    },
    {
      id: 'project',
      header: '项目',
      width: 'minmax(130px,.9fr)',
      cell: (row) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-secondary text-text-strong-950">
            {resolveProjectName(row, projectNames)}
          </span>
          <span className="text-micro text-text-soft-400">
            {appTypeLabel(row.type)}
          </span>
        </span>
      ),
    },
    {
      id: 'order',
      header: '订单',
      width: 'minmax(100px,.8fr)',
      cell: (row) => (
        <code className="block truncate text-mono text-text-sub-600">
          {row.ordernum || '—'}
        </code>
      ),
    },
    {
      id: 'expires',
      header: '到期',
      width: 'minmax(125px,.8fr)',
      cell: (row) => (
        <span
          className={`text-secondary tabular-nums ${
            recordExpired(row) ? 'text-error-text' : 'text-text-sub-600'
          }`}
        >
          {shortTime(row.endTime)}
        </span>
      ),
    },
    {
      id: 'otp',
      header: '最近验证码',
      width: 'minmax(112px,.75fr)',
      cell: (row) => (
        <span className="mono text-secondary tabular-nums text-text-sub-600">
          {row.lastRead?.code ?? '—'}
        </span>
      ),
    },
    {
      id: 'api',
      header: '接码 API',
      width: 'minmax(190px,1.25fr)',
      cell: (row) =>
        row.api ? (
          <span className="flex min-w-0 items-center gap-1">
            <Tooltip content={row.api} whenTruncated>
              <code className="block min-w-0 flex-1 truncate text-mono text-text-sub-600">
                {row.api}
              </code>
            </Tooltip>
            <PluginRowAction
              label="复制接码链接"
              icon={<CopyIcon className="size-3.5" />}
              onClick={() =>
                void clip.write(row.api).then(
                  () => toast.ok('接码链接已复制'),
                  () => toast.err('剪贴板写入失败'),
                )
              }
            />
          </span>
        ) : (
          <span className="text-text-soft-400">—</span>
        ),
    },
  ]

  function rowMenu(row: SmsRecord): MenuItem[] {
    return [
      {
        label: '读取短信验证码',
        icon: <MessageIcon className="size-3.5" />,
        disabled: busy || !row.api,
        onSelect: () => onRead(row),
      },
      {
        label: '复制号码',
        icon: <CopyIcon className="size-3.5" />,
        onSelect: () => void clip.write(row.tel).then(() => toast.ok('号码已复制')),
      },
      ...(onRenewMany
        ? [
            {
              label: '续费号码',
              icon: <ExtendTimeIcon className="size-3.5" />,
              disabled: busy || row.apiId === null,
              onSelect: () => onRenewMany([row]),
            },
          ]
        : []),
      ...(onChangeLink
        ? [
            {
              label: '更换接码链接',
              icon: <ReplaceLinkIcon className="size-3.5" />,
              disabled: busy || row.apiId === null,
              onSelect: () => onChangeLink(row),
            },
          ]
        : []),
      ...(onLink
        ? [
            {
              label: '写入 Vinted 账号',
              icon: <AssignAccountIcon className="size-3.5" />,
              disabled: busy || !row.api,
              onSelect: () => onLink(row),
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '删除号码',
        icon: <DeleteIcon className="size-3.5" />,
        danger: true,
        disabled: busy,
        onSelect: () => onDelete([row]),
      },
    ]
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2.5 shrink-0">
        <PluginFilterRow label="号码池筛选">
          <PluginSearch
            pageShortcut
            label="搜索号码"
            aria-label="搜索号码"
            placeholder="搜索号码、订单号或备注"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            size="xsmall"
            mode="ghost"
            variant="error"
            disabled={busy || total === 0}
            onClick={() => onDelete('all')}
          >
            清空号码池
          </Button>
          <span className="text-secondary tabular-nums text-text-soft-400">
            {records.length} / {total}
          </span>
        </PluginFilterRow>
      </div>
      <div className="relative flex min-h-0 flex-1 gap-panel">
        <ListColumn>
          <PluginBulkBar
            count={selectedRows.length}
            onClear={() => setSelected(new Set())}
            onClosedWithFocus={() => focusPluginRow()}
          >
            {(narrow) => (
              <>
                {onRenewMany && (
                  <PluginBulkAction
                    label="续费选中"
                    icon={<ExtendTimeIcon className="size-3.5" />}
                    narrow={narrow}
                    keepLabel
                    disabled={busy || renewableRows.length === 0}
                    onClick={() => onRenewMany(renewableRows)}
                  />
                )}
                <PluginBulkAction
                  label="复制号码"
                  icon={<CopyIcon className="size-3.5" />}
                  narrow={narrow}
                  onClick={() =>
                    void clip
                      .write(selectedRows.map((row) => row.tel).join('\n'))
                      .then(() => toast.ok('已复制选中号码'))
                  }
                />
                <PluginBulkAction
                  label="复制接码链接"
                  icon={<CopyIcon className="size-3.5" />}
                  narrow={narrow}
                  disabled={!selectedRows.some((row) => Boolean(row.api))}
                  onClick={() =>
                    void clip
                      .write(
                        selectedRows
                          .filter((row) => Boolean(row.api))
                          .map((row) => row.api)
                          .join('\n'),
                      )
                      .then(() => toast.ok('已复制接码链接'))
                  }
                />
                <PluginBulkAction
                  label="删除记录"
                  icon={<DeleteIcon className="size-3.5" />}
                  narrow={narrow}
                  danger
                  keepLabel
                  disabled={busy}
                  onClick={() => onDelete(selectedRows)}
                />
              </>
            )}
          </PluginBulkBar>
          <DataList<SmsRecord>
            aria-label="SIM8 本机号码池"
            items={records}
            columns={columns}
            rowHeight={52}
            getId={(row) => row.tel}
            getName={(row) => row.tel}
            selected={selected}
            currentId={activeRecord?.tel}
            bottomInset={bottomInset}
            openOnClick
            onOpen={(row) => setOpenedTel(row.tel)}
            onSelectedChange={(next) => {
              if (!busy) setSelected(next)
            }}
            onDelete={(ids) => {
              if (busy) return
              const targets = records.filter((row) => ids.includes(row.tel))
              if (targets.length > 0) onDelete(targets)
            }}
            rowActions={(row) => (
              <div className="flex items-center gap-1">
                <PluginRowAction
                  label="读取短信验证码"
                  icon={<MessageIcon className="size-3.5" />}
                  disabled={busy || !row.api}
                  onClick={() => onRead(row)}
                />
                {onLink && (
                  <PluginRowAction
                    label="写入 Vinted 账号"
                    icon={<AssignAccountIcon className="size-3.5" />}
                    disabled={busy || !row.api}
                    onClick={() => onLink(row)}
                  />
                )}
              </div>
            )}
            menuItems={rowMenu}
            labels={{
              selectAll: '选择全部号码',
              select: (tel) => `选择 ${tel}`,
              more: '更多号码操作',
              actions: '操作',
              selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
              selectionCleared: '已取消选择',
            }}
            status={!loaded && busy ? 'loading' : 'ready'}
            loading={<LoadingRows rowHeight={52} inGrid />}
            empty={
              <EmptyState
                title="号码池为空"
                hint="购买号码或从订单同步后，会保存在插件自己的号码池里。"
              />
            }
          />
        </ListColumn>
        <Sim8RecordPeek
          record={activeRecord}
          projectName={
            activeRecord ? resolveProjectName(activeRecord, projectNames) : '—'
          }
          latestSms={
            activeRecord ? (latestSmsByTel[activeRecord.tel] ?? null) : null
          }
          busy={busy}
          onClose={() => {
            const prev = activeRecord?.tel
            setOpenedTel(null)
            focusPluginRow(prev)
          }}
          onRead={onRead}
          onLink={onLink}
          onRenew={onRenewMany ? (row) => onRenewMany([row]) : undefined}
          onChangeLink={onChangeLink}
          onDelete={(row) => onDelete([row])}
        />
      </div>
    </div>
  )
}

function BuyTab({
  disabled,
  onPurchased,
  onRead,
  onLink,
}: {
  disabled: boolean
  onPurchased: () => Promise<void>
  onRead: (record: SmsRecord) => void
  onLink?: (record: SmsRecord) => void
}) {
  const [categories, setCategories] = useState<CategoryItem[]>([])
  const [apps, setApps] = useState<AppItem[]>([])
  const [category, setCategory] = useState('2')
  const [type, setType] = useState('1')
  const [appId, setAppId] = useState('')
  const [expiry, setExpiry] = useState('0')
  const [count, setCount] = useState('1')
  const [prefix, setPrefix] = useState('')
  const [excludePrefix, setExcludePrefix] = useState('')
  const [prefixes, setPrefixes] = useState<PrefixReport | null>(null)
  const [result, setResult] = useState<ReturnType<typeof makePurchase> | null>(null)
  const [queued, setQueued] = useState<AllocationState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [confirming, setConfirming] = useState<'buy' | 'deferred' | null>(null)

  const loadApps = useCallback(async () => {
    try {
      const next = await sim8Api.apps({
        cateId: Number(category),
        type: Number(type),
        ...(search.trim() ? { name: search.trim() } : {}),
      })
      setApps(next.items)
      setAppId((current) =>
        next.items.some((app) => String(app.id) === current)
          ? current
          : String(next.items[0]?.id ?? ''),
      )
    } catch (cause) {
      setError(message(cause))
      setApps([])
      setAppId('')
    }
  }, [category, search, type])
  useEffect(() => {
    if (!disabled && isNativeRaccoon())
      void sim8Api.categories().then(
        (value) => setCategories(value.items),
        (cause) => setError(message(cause)),
      )
  }, [disabled])
  useEffect(() => {
    if (!disabled && isNativeRaccoon()) void loadApps()
  }, [disabled, loadApps])
  const app = apps.find((item) => String(item.id) === appId) ?? null
  const amount = Number(count)
  const valid = Number.isSafeInteger(amount) && amount >= 1 && amount <= 50_000
  const total = (app?.price ?? 0) * (valid ? amount : 0)
  const typeLabel = APP_TYPES.find((item) => item.value === type)?.label ?? '—'
  const expiryLabel =
    EXPIRY_OPTIONS.find((item) => item.value === expiry)?.label ?? '随机'

  function requestBuy(mode: 'buy' | 'deferred') {
    if (!app || !valid) {
      setError('选择有效项目，并将购买数量设为 1 到 50000 之间的整数')
      return
    }
    setError(null)
    setConfirming(mode)
  }

  async function buy(deferred: boolean) {
    if (busy) return
    if (!app || !valid) {
      setError('选择有效项目，并将购买数量设为 1 到 50000 之间的整数')
      setConfirming(null)
      return
    }
    setBusy(true)
    setError(null)
    setQueued(null)
    setResult(null)
    const input = {
      appId: app.id,
      num: amount,
      type: Number(type),
      expiry: Number(expiry),
      ...(prefix.trim() ? { prefix: prefix.trim() } : {}),
      ...(excludePrefix.trim() ? { excludePrefix: excludePrefix.trim() } : {}),
    }
    try {
      if (deferred) {
        setQueued(await sim8Api.deferredBuy(input))
        toast.ok('后分配订单已提交')
      } else {
        const purchased = await sim8Api.buy(input)
        setResult(purchased)
        toast.ok(
          purchased.total === 0
            ? '订单已创建，接口没有返回号码'
            : `已购买 ${purchased.total} 个号码`,
        )
      }
      await onPurchased()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  return (
    <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1.15fr)_minmax(300px,.85fr)]">
      <section className="flex min-w-0 flex-col gap-3">
        <section className="tile flex min-w-0 flex-col gap-4 p-4">
          <div className="flex flex-col gap-0.5">
            <h2 className="m-0 text-panel-title text-text-strong-950">选择项目</h2>
            <p className="m-0 text-help text-text-sub-600">
              先确定分类和卡类型，再筛选具体项目。下单前会再次确认金额。
            </p>
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Select
              className={SIM8_SELECT_RING}
              label="项目分类"
              size="xsmall"
              value={category}
              onChange={setCategory}
              options={categories.map((item) => ({
                value: String(item.id),
                label: item.name,
              }))}
            />
            <Select
              className={SIM8_SELECT_RING}
              label="卡类型"
              size="xsmall"
              value={type}
              onChange={setType}
              options={APP_TYPES.map((item) => ({ value: item.value, label: item.label }))}
            />
            <PluginSearch
              className={SIM8_FIELD_RING}
              wrapperClassName="sm:col-span-2"
              label="搜索项目"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="按项目名搜索"
            />
            <Select
              className={`sm:col-span-2 ${SIM8_SELECT_RING}`}
              label="项目"
              size="xsmall"
              value={appId}
              onChange={setAppId}
              options={apps.map((item) => ({
                value: String(item.id),
                label: `${item.name} / ${formatMoney(item.price)}`,
              }))}
            />
          </div>
          {app ? (
            <div className="grid gap-3 rounded-control bg-bg-weak-50 p-3 sm:grid-cols-3">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-micro text-text-soft-400">当前项目</span>
                <strong className="truncate text-text-strong-950">{app.name}</strong>
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-micro text-text-soft-400">单价</span>
                <strong className="tabular-nums text-text-strong-950">
                  {formatMoney(app.price)}
                </strong>
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-micro text-text-soft-400">剩余号源</span>
                <strong className="tabular-nums text-text-strong-950">
                  {app.stock === null ? '未知' : app.stock}
                </strong>
              </span>
            </div>
          ) : (
            <p className="m-0 text-secondary text-text-sub-600">
              当前筛选下没有可用项目，请调整分类、卡类型或搜索词。
            </p>
          )}
        </section>
        <section className="tile flex min-w-0 flex-col gap-4 p-4">
          <div className="flex flex-col gap-0.5">
            <h2 className="m-0 text-panel-title text-text-strong-950">数量与号源</h2>
            <p className="m-0 text-help text-text-sub-600">
              一次最多购买 50000 个号码；本机只保留最近 2000 条记录。
            </p>
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Select
              className={SIM8_SELECT_RING}
              label="有效期"
              size="xsmall"
              value={expiry}
              onChange={setExpiry}
              options={EXPIRY_OPTIONS.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
            />
            <Input
              className={SIM8_FIELD_RING}
              inputSize="xsmall"
              label="购买数量"
              inputMode="numeric"
              value={count}
              onChange={(event) => setCount(event.target.value)}
              hint={valid ? '一次最多 50000 个' : '请输入 1 到 50000 之间的整数'}
            />
            <Input
              className={SIM8_FIELD_RING}
              inputSize="xsmall"
              label="指定前缀"
              placeholder="1415,1416"
              value={prefix}
              onChange={(event) => setPrefix(event.target.value)}
            />
            <Input
              className={SIM8_FIELD_RING}
              inputSize="xsmall"
              label="排除前缀"
              placeholder="1417"
              value={excludePrefix}
              onChange={(event) => setExcludePrefix(event.target.value)}
            />
          </div>
          {error && (
            <Alert status="error" variant="lighter">
              {error}
            </Alert>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stroke-soft-200 pt-3">
            <span className="flex items-baseline gap-2 text-secondary text-text-sub-600">
              预计支付
              <strong className="text-panel-title tabular-nums text-text-strong-950">
                {formatMoney(total)}
              </strong>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xsmall"
                mode="ghost"
                variant="neutral"
                disabled={disabled || busy || !app}
                onClick={() => {
                  if (!app) return
                  setBusy(true)
                  setError(null)
                  void sim8Api
                    .prefixes({ appId: app.id, type: Number(type), expiry: Number(expiry) })
                    .then(setPrefixes)
                    .catch((cause) => setError(message(cause)))
                    .finally(() => setBusy(false))
                }}
              >
                查看可用前缀
              </Button>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={disabled || busy || !app || !valid}
                onClick={() => requestBuy('deferred')}
              >
                后分配下单
              </Button>
              <Button
                size="xsmall"
                disabled={disabled || busy || !app || !valid}
                leftIcon={<AddIcon className="size-3.5" />}
                onClick={() => requestBuy('buy')}
              >
                购买
              </Button>
            </div>
          </div>
        </section>
      </section>
      <aside className="flex min-h-0 min-w-0 flex-col gap-3">
        <section className="tile p-4">
          <h2 className="m-0 text-panel-title text-text-strong-950">订单摘要</h2>
          <dl className="m-0 mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-secondary">
            <dt className="m-0 text-text-soft-400">项目</dt>
            <dd className="m-0 truncate text-right text-text-strong-950">
              {app?.name ?? '未选择'}
            </dd>
            <dt className="m-0 text-text-soft-400">卡类型</dt>
            <dd className="m-0 text-right text-text-strong-950">{typeLabel}</dd>
            <dt className="m-0 text-text-soft-400">有效期</dt>
            <dd className="m-0 text-right text-text-strong-950">{expiryLabel}</dd>
            <dt className="m-0 text-text-soft-400">数量</dt>
            <dd className="m-0 text-right tabular-nums text-text-strong-950">
              {valid ? amount : '—'} 个
            </dd>
            <dt className="m-0 text-text-soft-400">单价</dt>
            <dd className="m-0 text-right tabular-nums text-text-strong-950">
              {formatMoney(app?.price ?? 0)}
            </dd>
          </dl>
          <div className="mt-3 flex items-center justify-between border-t border-stroke-soft-200 pt-3">
            <span className="text-secondary text-text-sub-600">预计支付</span>
            <strong className="text-panel-title tabular-nums text-text-strong-950">
              {formatMoney(total)}
            </strong>
          </div>
        </section>
        {prefixes && (
          <section className="tile p-4">
            <h2 className="m-0 text-panel-title text-text-strong-950">
              可用前缀 / {prefixes.num} 个号源
            </h2>
            <div className="mt-3 flex max-h-[144px] flex-wrap gap-2 overflow-y-auto">
              {prefixes.items.map((item) => (
                <Button
                  key={item.prefix}
                  size="3xsmall"
                  mode="stroke"
                  variant="neutral"
                  onClick={() => setPrefix(item.prefix)}
                >
                  {item.prefix} / {item.num}
                </Button>
              ))}
            </div>
          </section>
        )}
        {queued && (
          <section className="tile p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-panel-title text-text-strong-950">
                后分配订单已提交
              </h2>
              <code className="text-mono text-text-sub-600">{queued.ordernum}</code>
            </div>
            <p className="mb-0 mt-2 text-secondary text-text-sub-600">
              {allocationLabel(queued.allocationStatus)} / 申请{' '}
              {queued.requestedNum ?? '—'} / 已分配 {queued.allocatedNum ?? '—'}
            </p>
            <p className="mb-0 mt-1 text-secondary text-text-soft-400">
              号码分配后到订单页同步号码。
            </p>
          </section>
        )}
        {result && (
          <section className="tile min-h-0 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-panel-title text-text-strong-950">
                购买结果 / {result.total} 个
              </h2>
              <code className="text-mono text-text-sub-600">{result.ordernum}</code>
            </div>
            {result.records.length === 0 ? (
              <p className="text-secondary text-text-sub-600">
                接口没有返回号码，可在订单页按订单号重新同步。
              </p>
            ) : (
              <RecordResultList
                records={result.records}
                onRead={onRead}
                onLink={onLink}
              />
            )}
            {result.truncated && (
              <p className="text-secondary text-text-soft-400">
                完整号码已保存在号码池，结果仅展示前 200 条。
              </p>
            )}
          </section>
        )}
      </aside>
      <AlertModal
        open={confirming !== null}
        status="warning"
        title={
          confirming === 'deferred'
            ? `确认提交后分配订单 / ${valid ? amount : 0} 个`
            : `确认购买 ${valid ? amount : 0} 个号码`
        }
        description={
          app
            ? `项目：${app.name} / 卡类型：${typeLabel} / 有效期：${expiryLabel} / 单价：${formatMoney(app.price)} / 预计支付：${formatMoney(total)}${
                prefix.trim() ? ` / 指定前缀：${prefix.trim()}` : ''
              }${excludePrefix.trim() ? ` / 排除前缀：${excludePrefix.trim()}` : ''}。${
                confirming === 'deferred'
                  ? '确认后提交后分配订单，号码分配后需到订单页同步。'
                  : '确认后会立即向 SIM8 下单，并产生账户消费。'
              }`
            : ''
        }
        confirmLabel={confirming === 'deferred' ? '确认提交' : '确认购买'}
        isLoading={busy}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirming(null)
        }}
        onConfirm={() => {
          if (confirming !== null) void buy(confirming === 'deferred')
        }}
      />
    </div>
  )
}

function makePurchase() {
  return { ordernum: '', total: 0, records: [] as SmsRecord[], truncated: false }
}

function RecordResultList({
  records,
  onRead,
  onLink,
}: {
  records: SmsRecord[]
  onRead: (record: SmsRecord) => void
  onLink?: (record: SmsRecord) => void
}) {
  return (
    <ul className="m-0 mt-3 flex max-h-[288px] list-none flex-col gap-1 overflow-auto p-0">
      {records.map((record) => (
        <li
          key={record.tel}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-soft-200 py-2"
        >
          <span className="flex min-w-0 flex-col">
            <strong className="mono text-text-strong-950">{record.tel}</strong>
            <span className="text-micro text-text-soft-400">
              {shortTime(record.endTime)} 到期
            </span>
            {record.api && (
              <span className="flex min-w-0 items-center gap-1">
                <Tooltip content={record.api} whenTruncated>
                  <code className="block min-w-0 max-w-[360px] truncate text-micro text-text-sub-600">
                    {record.api}
                  </code>
                </Tooltip>
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  onClick={() =>
                    void clip.write(record.api).then(
                      () => toast.ok('接码链接已复制'),
                      () => toast.err('剪贴板写入失败'),
                    )
                  }
                >
                  复制链接
                </Button>
              </span>
            )}
          </span>
          <span className="flex items-center gap-1">
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              onClick={() => onRead(record)}
            >
              取码
            </Button>
            {onLink && (
              <Button
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                disabled={!record.api}
                onClick={() => onLink(record)}
              >
                写入账号
              </Button>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

function orderRowKey(row: OrderItem) {
  return `${row.ordernum}:${row.allocationStatus}`
}

function OrdersTab({
  disabled,
  renewals,
  onSynced,
  onRead,
  onLink,
  onRenew,
}: {
  disabled: boolean
  renewals: boolean
  onSynced: () => Promise<void>
  onRead: (record: SmsRecord) => void
  onLink?: (record: SmsRecord) => void
  onRenew: (records: SmsRecord[]) => void
}) {
  const t = useT()
  const [rows, setRows] = useState<OrderItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loaded, setLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [openedOrderKey, setOpenedOrderKey] = useState<string | null>(null)
  const [detail, setDetail] = useState<Awaited<
    ReturnType<typeof sim8Api.orderApis>
  > | null>(null)
  const [single, setSingle] = useState<SmsRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(
    async (next: number, append = false) => {
      setBusy(true)
      setLoadError(null)
      try {
        const result = await sim8Api.orders({
          page: next,
          limit: ORDER_PAGE_LIMIT,
          ...(query.trim() ? { ordernum: query.trim() } : {}),
        })
        setRows((prev) => {
          if (!append) return result.items
          const seen = new Set(prev.map(orderRowKey))
          return [...prev, ...result.items.filter((item) => !seen.has(orderRowKey(item)))]
        })
        setTotal(result.total)
        setPage(next)
        setLoaded(true)
        if (!append) setSelected(new Set())
      } catch (cause) {
        setLoadError(message(cause))
        toast.fail({ title: '读取订单列表失败', detail: cause })
      } finally {
        setBusy(false)
      }
    },
    [query],
  )

  useEffect(() => {
    if (!disabled && isNativeRaccoon()) void load(1, false)
  }, [disabled, load])

  async function sync(row: OrderItem) {
    setBusy(true)
    try {
      setOpenedOrderKey(orderRowKey(row))
      setDetail(await sim8Api.orderApis(row.ordernum))
      await onSynced()
      toast.ok('订单同步已由插件确认')
    } catch (cause) {
      toast.fail({ title: '同步订单号码失败', detail: cause })
    } finally {
      setBusy(false)
    }
  }

  async function syncMany(targets: OrderItem[]) {
    if (targets.length === 0) return
    setBusy(true)
    try {
      let lastDetail: Awaited<ReturnType<typeof sim8Api.orderApis>> | null = null
      for (const item of targets) {
        if (!item.ordernum) continue
        lastDetail = await sim8Api.orderApis(item.ordernum)
      }
      if (lastDetail && targets.length === 1) {
        setOpenedOrderKey(orderRowKey(targets[0]!))
        setDetail(lastDetail)
      }
      await onSynced()
      setSelected(new Set())
      toast.ok(`已同步 ${targets.length} 个订单`)
    } catch (cause) {
      toast.fail({ title: '批量同步订单失败', detail: cause })
    } finally {
      setBusy(false)
    }
  }

  function queryOne(row: OrderItem) {
    setBusy(true)
    setOpenedOrderKey(orderRowKey(row))
    void sim8Api
      .orderOne(row.ordernum)
      .then(
        (value) => setSingle(value.record),
        (cause) => toast.fail({ title: '查询订单详情失败', detail: cause }),
      )
      .finally(() => setBusy(false))
  }

  const selectedOrders = useMemo(
    () => rows.filter((row) => selected.has(orderRowKey(row))),
    [rows, selected],
  )
  const activeOrder = useMemo(
    () => rows.find((row) => orderRowKey(row) === openedOrderKey) ?? null,
    [openedOrderKey, rows],
  )
  const bottomInset = useListEndRoom(selectedOrders.length > 0)

  const columns: DataListColumn<OrderItem>[] = [
    {
      id: 'id',
      header: '订单号',
      width: 'minmax(140px,1.2fr)',
      cell: (row) => (
        <code className="text-mono text-text-strong-950">{row.ordernum || '—'}</code>
      ),
    },
    {
      id: 'state',
      header: '分配状态',
      width: '108px',
      cell: (row) => (
        <span className="text-secondary text-text-sub-600">
          {allocationLabel(row.allocationStatus)}
        </span>
      ),
    },
    {
      id: 'amount',
      header: '申请 / 已分配',
      width: '104px',
      cell: (row) => (
        <span className="text-secondary tabular-nums text-text-sub-600">
          {row.requestedNum ?? '—'} / {row.allocatedNum ?? '—'}
        </span>
      ),
    },
    {
      id: 'expires',
      header: '队列到期',
      width: '148px',
      cell: (row) => (
        <span className="text-secondary tabular-nums text-text-sub-600">
          {shortTime(row.expireAt)}
        </span>
      ),
    },
  ]

  function rowMenu(row: OrderItem): MenuItem[] {
    return [
      {
        label: '同步订单号码',
        icon: <RefreshIcon className="size-3.5" />,
        disabled: busy || !row.ordernum,
        onSelect: () => void sync(row),
      },
      {
        label: '查询单条详情',
        icon: <EyeIcon className="size-3.5" />,
        disabled: busy || !row.ordernum,
        onSelect: () => queryOne(row),
      },
      {
        label: '复制订单号',
        icon: <CopyIcon className="size-3.5" />,
        disabled: !row.ordernum,
        onSelect: () =>
          void clip.write(row.ordernum).then(() => toast.ok('订单号已复制')),
      },
    ]
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2.5 shrink-0">
        <PluginFilterRow
          label="订单筛选"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy) void load(1, false)
          }}
        >
          <PluginSearch
            pageShortcut
            label="订单号"
            placeholder="留空查看最近订单"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            type="submit"
            size="xsmall"
            mode="stroke"
            variant="neutral"
            disabled={busy}
          >
            查询
          </Button>
          <span className="text-secondary tabular-nums text-text-soft-400">
            {rows.length} / {total} 个订单
          </span>
        </PluginFilterRow>
      </div>
      <div className="relative flex min-h-0 flex-1 gap-panel">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ListColumn>
            <PluginBulkBar
              count={selectedOrders.length}
              onClear={() => setSelected(new Set())}
              onClosedWithFocus={() => focusPluginRow()}
            >
              {(narrow) => (
                <>
                  <PluginBulkAction
                    label="同步选中"
                    icon={<RefreshIcon className="size-3.5" />}
                    narrow={narrow}
                    keepLabel
                    disabled={busy || selectedOrders.length === 0}
                    onClick={() => void syncMany(selectedOrders)}
                  />
                  <PluginBulkAction
                    label="复制订单号"
                    icon={<CopyIcon className="size-3.5" />}
                    narrow={narrow}
                    onClick={() =>
                      void clip
                        .write(selectedOrders.map((row) => row.ordernum).join('\n'))
                        .then(() => toast.ok('订单号已复制'))
                    }
                  />
                </>
              )}
            </PluginBulkBar>
            <DataList<OrderItem>
              aria-label="SIM8 订单"
              items={rows}
              columns={columns}
              rowHeight={48}
              getId={orderRowKey}
              getName={(row) => row.ordernum}
              selected={selected}
              currentId={activeOrder ? orderRowKey(activeOrder) : undefined}
              bottomInset={bottomInset}
              openOnClick
              onOpen={(row) => setOpenedOrderKey(orderRowKey(row))}
              onSelectedChange={(next) => {
                if (!busy) setSelected(next)
              }}
              rowActions={(row) => (
                <div className="flex gap-1">
                  <PluginRowAction
                    label="同步订单号码"
                    icon={<RefreshIcon className="size-3.5" />}
                    disabled={busy || !row.ordernum}
                    onClick={() => void sync(row)}
                  />
                  <PluginRowAction
                    label="查询订单详情"
                    icon={<EyeIcon className="size-3.5" />}
                    disabled={busy || !row.ordernum}
                    onClick={() => queryOne(row)}
                  />
                </div>
              )}
              menuItems={rowMenu}
              labels={{
                selectAll: '选择全部订单',
                select: (ordernum) => `选择订单 ${ordernum}`,
                more: '更多订单操作',
                actions: '操作',
                selectedCount: (n) => t('bulkActionsBar.selectedCount', { n }),
                selectionCleared: '已取消选择',
              }}
              status={!loaded && busy ? 'loading' : !loaded && loadError ? 'error' : 'ready'}
              loading={<LoadingRows rowHeight={48} inGrid />}
              error={
                <EmptyState
                  title="订单读取失败"
                  hint={loadError ?? undefined}
                  action={{ label: '重试', onClick: () => void load(1, false) }}
                />
              }
              empty={
                <EmptyState
                  title="没有查到订单"
                  hint="按订单号搜索，或留空查看最近订单。"
                />
              }
            />
          </ListColumn>
          <LoadMoreSentinel
            hasMore={rows.length < total}
            loading={busy}
            disabled={busy}
            onLoadMore={() => void load(page + 1, true)}
          />
        </div>
        <Sim8OrderPeek
          order={activeOrder}
          detail={detail}
          single={single}
          renewals={renewals}
          busy={busy}
          onClose={() => {
            const prev = activeOrder ? orderRowKey(activeOrder) : null
            setOpenedOrderKey(null)
            focusPluginRow(prev)
          }}
          onSync={() => {
            if (activeOrder) void sync(activeOrder)
          }}
          onQueryOne={() => {
            if (activeOrder) queryOne(activeOrder)
          }}
          onRead={onRead}
          onLink={onLink}
          onRenew={onRenew}
        />
      </div>
    </div>
  )
}

function FilterTab({ disabled }: { disabled: boolean }) {
  const [apps, setApps] = useState<FilterAppItem[]>([])
  const [appId, setAppId] = useState('')
  const [code, setCode] = useState('US')
  const [numbers, setNumbers] = useState('')
  const [orderId, setOrderId] = useState('')
  const [detail, setDetail] = useState<FilterDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!disabled && isNativeRaccoon())
      void sim8Api.filterApps().then(
        (result) => {
          setApps(result.items)
          setAppId(String(result.items[0]?.id ?? ''))
        },
        (cause) => setError(message(cause)),
      )
  }, [disabled])
  const list = numbers
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean)
  const app = apps.find((item) => String(item.id) === appId)
  async function inspect(id: number) {
    setBusy(true)
    setError(null)
    try {
      setDetail(await sim8Api.filterDetail(id))
      setOrderId(String(id))
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  async function submit() {
    if (!app || !list.length) {
      setError('选择检测项目并填写至少一个号码')
      return
    }
    setBusy(true)
    setError(null)
    setDetail(null)
    try {
      const result = await sim8Api.createFilter({
        appId: app.id,
        code: code.trim().toUpperCase(),
        numbers: list,
      })
      setOrderId(String(result.orderId))
      toast.ok(`筛选订单已提交 / ${result.count} 个号码`)
      await inspect(result.orderId)
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  const id = Number(orderId.trim())
  return (
    <div className="grid min-h-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(280px,.75fr)]">
      <section className="tile flex min-w-0 flex-col gap-3 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            className={SIM8_SELECT_RING}
            label="检测项目"
            size="xsmall"
            value={appId}
            onChange={setAppId}
            options={apps.map((item) => ({
              value: String(item.id),
              label: `${item.name} / ${formatMoney(item.price)}`,
            }))}
          />
          <Input
            className={SIM8_FIELD_RING}
            inputSize="xsmall"
            label="地区代码"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </div>
        {app && (
          <p className="m-0 text-secondary text-text-sub-600">
            数量范围 {app.min ?? '—'} – {app.max ?? '—'} / 每个号码{' '}
            {formatMoney(app.price)}
          </p>
        )}
        <Textarea
          className={SIM8_FIELD_RING}
          label="号码列表"
          rows={8}
          placeholder="每行一个号码，需包含国家区号"
          value={numbers}
          onChange={(event) => setNumbers(event.target.value)}
          hint={`已识别 ${list.length} 个号码`}
        />
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
        <Button
          size="xsmall"
          className="self-start"
          disabled={busy || disabled || !app || !list.length}
          onClick={() => void submit()}
        >
          提交筛选检测
        </Button>
      </section>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="tile p-4">
          <PluginFilterRow label="查找检测订单">
            <Input
              className={SIM8_FIELD_RING}
              inputSize="xsmall"
              wrapperClassName="min-w-[144px] flex-1"
              label="检测订单 ID"
              value={orderId}
              onChange={(event) => setOrderId(event.target.value)}
            />
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={busy || !Number.isSafeInteger(id) || id < 1}
              onClick={() => void inspect(id)}
            >
              查详情
            </Button>
          </PluginFilterRow>
        </div>
        {detail && (
          <section className="tile p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-panel-title text-text-strong-950">
                检测订单 {detail.orderId}
              </h2>
              <span className="text-secondary text-text-sub-600">
                {filterStatusLabel(detail.status)}
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-secondary">
              <dt>项目</dt>
              <dd className="m-0 text-text-strong-950">{detail.name || '—'}</dd>
              <dt>地区</dt>
              <dd className="m-0 text-text-strong-950">
                {detail.country || '—'} {detail.countryCode}
              </dd>
              <dt>提交 / 有效</dt>
              <dd className="m-0 tabular-nums text-text-strong-950">
                {detail.num ?? '—'} / {detail.valid ?? '—'}
              </dd>
              <dt>消费</dt>
              <dd className="m-0 tabular-nums text-text-strong-950">
                {formatMoney(detail.money)}
              </dd>
              <dt>时间</dt>
              <dd className="m-0 text-text-strong-950">
                {shortTime(detail.createTime)} / {shortTime(detail.updateTime)}
              </dd>
            </dl>
            {detail.taskRemark && (
              <p className="text-secondary text-text-sub-600">{detail.taskRemark}</p>
            )}
            {detail.taskFileUrl && (
              <p className="break-all text-secondary text-text-sub-600">
                结果文件 / {detail.taskFileUrl}
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  )
}

function ExpiryTab({
  value,
  setValue,
  dismiss,
  disabled,
}: {
  value: {
    items: ExpiryReminder[]
    pendingTels: string[]
    failed: number
    storageDurable: boolean
  } | null
  setValue: (value: {
    items: ExpiryReminder[]
    pendingTels: string[]
    failed: number
    storageDurable: boolean
  }) => void
  dismiss: (value: ExpiryReminder) => void
  disabled: boolean
}) {
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const refresh = useCallback(async () => {
    if (disabled || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const before = await sim8Api.expiryList()
      if (before.pendingTels.length) await sim8Api.expiryRefresh(before.pendingTels)
      const latest = await sim8Api.expiryList()
      setValue(latest)
      if (latest.failed > 0) {
        toast.warn({
          title: `${latest.failed} 个号码到期信息读取失败`,
          detail: '已保留原到期记录，可稍后重试。',
        })
      }
    } catch (cause) {
      toast.fail({ title: '读取到期提醒失败', detail: cause })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [disabled, setValue])
  useEffect(() => {
    if (!disabled && isNativeRaccoon()) void refresh()
  }, [disabled, refresh])
  return (
    <section className="tile flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 text-panel-title text-text-strong-950">号码到期提醒</h2>
          <p className="mb-0 mt-1 text-secondary text-text-soft-400">
            显示未来七天内号码，提醒关闭按当天本机日期保存
          </p>
        </div>
        <Button
          size="xsmall"
          mode="ghost"
          variant="neutral"
          disabled={busy || disabled}
          leftIcon={<RefreshIcon className="size-3.5" />}
          onClick={() => void refresh()}
        >
          {busy ? '检查中…' : '刷新提醒'}
        </Button>
      </div>
      {value?.storageDurable === false && (
        <Alert status="warning" variant="lighter">
          插件存储目录不可持久化，当天关闭提醒仅在当前运行有效。
        </Alert>
      )}
      {value?.pendingTels.length ? (
        <p className="m-0 text-secondary text-text-soft-400">
          待检查 {value.pendingTels.length} 个号码
        </p>
      ) : null}
      <ul className="m-0 flex max-h-[min(48vh,420px)] list-none flex-col overflow-auto p-0">
        {value?.items.map((item) => (
          <li
            key={`${item.tel}:${item.expiresAt}`}
            className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-soft-200 py-3"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <strong className="mono text-text-strong-950">{item.tel}</strong>
              <span className="text-secondary text-text-sub-600">
                {shortTime(item.expiresAt)} 到期 /{' '}
                {Math.max(
                  1,
                  Math.ceil((Date.parse(item.expiresAt) - Date.now()) / 86_400_000),
                )}{' '}
                天内
              </span>
            </span>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              disabled={busy || disabled}
              onClick={() => dismiss(item)}
            >
              今天不再提醒
            </Button>
          </li>
        ))}
      </ul>
      {value?.items.length === 0 && (
        <EmptyState
          title="暂无待提醒号码"
          hint="已读取所有可检查号码，未发现七天内到期的记录。"
        />
      )}
    </section>
  )
}

function SettingsTab({
  config,
  onSaved,
  disabled,
}: {
  config: Sim8Config | null
  onSaved: (config: Sim8Config) => void
  disabled: boolean
}) {
  const [url, setUrl] = useState(config?.baseUrl ?? 'https://api.cc')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setUrl(config?.baseUrl ?? 'https://api.cc')
  }, [config?.baseUrl])
  async function save(clear = false) {
    setBusy(true)
    setError(null)
    try {
      onSaved(
        await sim8Api.saveConfig({
          baseUrl: url.trim(),
          ...(clear ? { token: null } : token.trim() ? { token: token.trim() } : {}),
        }),
      )
      setToken('')
      toast.saved(clear ? 'SIM8 Token 已清除' : 'SIM8 配置已保存')
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  async function refreshProfile() {
    setBusy(true)
    setError(null)
    try {
      const profile = await sim8Api.profile()
      if (config)
        onSaved({ ...config, profile: profile.profile, profileAt: profile.profileAt })
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="grid min-h-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(280px,.75fr)]">
        <section className="tile flex min-w-0 flex-col gap-3 p-4">
          <h2 className="m-0 text-panel-title text-text-strong-950">SIM8 接口</h2>
          <Input
            className={SIM8_FIELD_RING}
            inputSize="xsmall"
            label="接口地址"
            technical
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://api.cc"
          />
          <Input
            className={SIM8_FIELD_RING}
            inputSize="xsmall"
            label="API Token"
            secret
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={config?.hasToken ? '已保存；留空不修改' : '粘贴后台的 API Token'}
            hint="Token 不会回显；提交前会先验证后保存。"
          />
          {error && (
            <Alert status="error" variant="lighter">
              {error}
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="xsmall"
              disabled={disabled || busy || !url.trim()}
              onClick={() => void save()}
            >
              {busy ? '验证并保存中…' : '验证并保存'}
            </Button>
            {config?.hasToken && (
              <Button
                size="xsmall"
                mode="ghost"
                variant="error"
                disabled={disabled || busy}
                onClick={() => setConfirmClear(true)}
              >
                清除 Token
              </Button>
            )}
            {config?.hasToken && (
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={disabled || busy}
                onClick={() => void refreshProfile()}
              >
                刷新账号余额
              </Button>
            )}
          </div>
        </section>
        <section className="tile p-4">
          <h2 className="m-0 text-panel-title text-text-strong-950">账号状态</h2>
          {config?.profile ? (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-secondary">
              <dt>账号</dt>
              <dd className="m-0 text-text-strong-950">
                {config.profile.nickname || config.profile.username || '—'}
              </dd>
              <dt>余额</dt>
              <dd className="m-0 tabular-nums text-text-strong-950">
                {formatMoney(config.profile.money)}
              </dd>
              <dt>更新于</dt>
              <dd className="m-0 text-text-strong-950">
                {shortTime(config.profileAt ?? '')}
              </dd>
            </dl>
          ) : (
            <p className="text-secondary text-text-sub-600">
              {config?.hasToken ? '尚未读取账号信息' : '尚未配置 Token'}
            </p>
          )}
          <p className="text-secondary text-text-soft-400">
            本机号码记录 {config?.records ?? 0} 个 /{' '}
            {config?.storageDurable ? '插件存储已持久化' : '插件存储不持久化'}
          </p>
        </section>
      </div>
      <AlertModal
        open={confirmClear}
        status="warning"
        title="清除 SIM8 Token"
        description="清除后需要重新验证 Token 才能购买和读取订单。"
        confirmLabel="清除 Token"
        isLoading={busy}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmClear(false)
        }}
        onConfirm={() => {
          setConfirmClear(false)
          void save(true)
        }}
      />
    </>
  )
}

function AccountLinkDialog({
  record,
  busy,
  save,
}: {
  record: SmsRecord
  busy: boolean
  save: (account: Sim8AccountTarget, record: SmsRecord) => Promise<void>
}) {
  const [items, setItems] = useState<Sim8AccountTarget[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void accountBridge.list().then(
      (value) => {
        if (active) setItems(value)
      },
      (cause) => {
        if (active) setError(message(cause))
      },
    )
    return () => {
      active = false
    }
  }, [])
  return (
    <div className="flex flex-col gap-3">
      {error && (
        <Alert status="error" variant="lighter">
          {error}
        </Alert>
      )}
      {items === null ? (
        <p className="text-secondary text-text-sub-600">正在读取账号…</p>
      ) : items.length === 0 ? (
        <EmptyState title="账号池为空" hint="先在 Vinted 账号池创建账号。" />
      ) : (
        <ul className="m-0 flex max-h-[288px] list-none flex-col overflow-auto p-0">
          {items.map((account) => (
            <li
              key={account.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-soft-200 py-2"
            >
              <span className="flex min-w-0 flex-col">
                <strong className="truncate text-text-strong-950">
                  {account.account}
                </strong>
                <span className="text-micro text-text-soft-400">
                  {account.phone ? `原号码 ${account.phone}` : '尚未填写手机号'} /{' '}
                  {account.smsOtpUrl ? '已有接码链接' : '无接码链接'}
                </span>
              </span>
              <Button
                size="3xsmall"
                disabled={busy}
                onClick={() => void save(account, record)}
              >
                写入号码
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 break-all text-secondary text-text-soft-400">
        写入 {record.tel} / 链接 {record.api ? '已包含' : '不可用'}
      </p>
    </div>
  )
}
