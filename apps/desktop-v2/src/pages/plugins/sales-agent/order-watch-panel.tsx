import { useEffect, useState } from 'react'
import {
  Badge,
  Button,
  EmptyState,
  Input,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import { toast as appToast } from '../../../shared/model/toast'
import {
  Alert,
  AlertDescription,
  FIELD_CONTROL_CLASS,
  Field,
  FieldLabel,
  OUTLINE_BUTTON_CLASS,
} from './controls'
import {
  getOrderWatch,
  platformLabel,
  saveOrderWatch,
  setOrderWatchEnabled,
  testOrderWatchBark,
  type OrderWatchSnapshot,
} from './accounts-api'
import { agentError } from './api'
import { accountStatusColor, accountStatusLabel, formatRelativeTime } from './storefront-api'

export function OrderWatchPanel({
  connectionId,
  revision,
}: {
  connectionId: string | null
  revision: number
}) {
  const [data, setData] = useState<OrderWatchSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [intervalMinutes, setIntervalMinutes] = useState('30')
  const [barkEnabled, setBarkEnabled] = useState(false)
  const [barkBaseUrl, setBarkBaseUrl] = useState('https://api.day.app')
  const [barkDeviceKey, setBarkDeviceKey] = useState('')

  useEffect(() => {
    if (!connectionId) {
      setData(null)
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    void getOrderWatch(connectionId)
      .then((snap) => {
        if (!active) return
        setData(snap)
        setIntervalMinutes(String(snap.settings.intervalMinutes))
        setBarkEnabled(snap.settings.bark.enabled)
        setBarkBaseUrl(snap.settings.bark.baseUrl)
        setBarkDeviceKey(snap.settings.bark.deviceKey)
      })
      .catch((cause) => {
        if (active) setError(agentError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [connectionId, revision])

  async function handleSave() {
    if (!connectionId || saving) return
    setSaving(true)
    setError(null)
    try {
      const parsed = Math.min(1440, Math.max(5, Number(intervalMinutes) || 30))
      const updated = await saveOrderWatch(connectionId, {
        intervalMinutes: parsed,
        bark: {
          enabled: barkEnabled,
          baseUrl: barkBaseUrl.trim() || 'https://api.day.app',
          deviceKey: barkDeviceKey.trim(),
        },
      })
      setData(updated)
      setIntervalMinutes(String(updated.settings.intervalMinutes))
      appToast.ok('已保存监控设置')
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setSaving(false)
    }
  }

  async function handleTestBark() {
    if (!connectionId || testing) return
    setTesting(true)
    setError(null)
    try {
      await testOrderWatchBark(connectionId)
      appToast.ok('测试通知已发送')
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setTesting(false)
    }
  }

  async function toggleAccount(accountId: string, enabled: boolean) {
    if (!connectionId) return
    try {
      await setOrderWatchEnabled(connectionId, accountId, enabled)
      setData((prev) =>
        prev
          ? {
              ...prev,
              accounts: prev.accounts.map((item) =>
                item.accountId === accountId ? { ...item, enabled } : item,
              ),
            }
          : prev,
      )
    } catch (cause) {
      appToast.fail({ title: '更新失败', detail: agentError(cause) })
    }
  }

  if (!connectionId) {
    return (
      <div className="list-tile flex flex-1 items-center justify-center">
        <EmptyState title="请先选择 Workspace" />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="tile flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui font-medium text-text-strong-950">
            订单监控与 Bark 推送
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              className={OUTLINE_BUTTON_CLASS}
              isLoading={testing}
              disabled={testing || saving}
              onClick={() => void handleTestBark()}
            >
              发送测试
            </Button>
            <Button
              size="xsmall"
              isLoading={saving}
              disabled={saving}
              onClick={() => void handleSave()}
            >
              保存设置
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="ow-interval">巡检间隔（分钟）</FieldLabel>
            <Input
              id="ow-interval"
              type="number"
              min={5}
              max={1440}
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="ow-bark-url">Bark 服务地址</FieldLabel>
            <Input
              id="ow-bark-url"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={barkBaseUrl}
              placeholder="https://api.day.app"
              onChange={(e) => setBarkBaseUrl(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="ow-bark-key">Bark 设备 Key</FieldLabel>
            <Input
              id="ow-bark-key"
              type="password"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={barkDeviceKey}
              placeholder="选填"
              onChange={(e) => setBarkDeviceKey(e.target.value)}
            />
          </Field>
        </div>

        <div className="flex items-center gap-2">
          <Switch
            checked={barkEnabled}
            onChange={setBarkEnabled}
            aria-label="启用 Bark 推送"
          />
          <span className="text-ui text-text-strong-950">启用 Bark 推送</span>
        </div>
      </div>

      <div className="tile flex flex-col gap-2 p-4">
        <span className="text-ui font-medium text-text-strong-950">
          监控账号列表
        </span>
        {loading && !data ? (
          <div className="py-6 text-center text-help text-text-sub-600">加载中…</div>
        ) : !data || data.accounts.length === 0 ? (
          <div className="py-6 text-center text-help text-text-sub-600">暂无账号</div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {data.accounts.map((item) => (
              <div
                key={item.accountId}
                className="flex items-center justify-between gap-3 rounded-control border border-stroke-soft-200 px-3 py-2"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {item.account}
                    </span>
                    <Badge size="small" color="gray" variant="soft">
                      {platformLabel(item.platformId)}
                    </Badge>
                    <Badge size="small" color="gray" variant="soft">
                      {item.siteCode}
                    </Badge>
                    <Badge size="small" color={accountStatusColor(item.status)}>
                      {accountStatusLabel(item.status)}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-3 text-micro text-text-soft-400 tabular-nums">
                    <span>
                      待处理订单：{item.pendingOrders !== null ? item.pendingOrders : '—'}
                    </span>
                    <span>
                      最近检查：{item.lastCheckedAt ? formatRelativeTime(item.lastCheckedAt) : '未检查'}
                    </span>
                    {item.lastError ? (
                      <span className="text-error-base">{item.lastError}</span>
                    ) : null}
                  </div>
                </div>
                <Switch
                  checked={item.enabled}
                  onChange={(checked) => void toggleAccount(item.accountId, checked)}
                  aria-label={`监控 ${item.account}`}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
