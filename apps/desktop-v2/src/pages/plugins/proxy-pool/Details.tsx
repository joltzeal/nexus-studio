import { useEffect, useState } from 'react'
import { Badge, Button, useLatched, usePresence, type MenuItem } from '@proxyshard/shardx-ui-kit'
import { previousProxyIpObservations } from '@nexus/plugin-contracts/proxy-pool'
import { EditIcon, RefreshIcon } from '../../../shared/icons'
import { useT } from '../../../shared/i18n'
import { PeekBody, PeekHeader, PeekPanel, PeekSection, PropertySheet } from '../../../shared/ui/peek'
import { ProxyConnectionDetails, ProxyDetailRow } from '../../../widgets/ProxyPeek/Details'
import { ProxyInspectionResult, ProxyIpHistory, ProxyProfiles } from '../../../widgets/ProxyPeek/Inspection'
import { useProfileUi } from '../../../entities/profile'
import { toast } from '../../../shared/model/toast'
import { selectNativeWorkspace } from '../../../raccoon/workspace-nav'
import { proxyPoolApi, type PluginProxyUsage } from '../../../raccoon/plugins/proxy-pool/api'
import {
  dateTime,
  errorMessage,
  exitScore,
  reputationSourceLabel,
  scoreTone,
  type ProxyRow,
} from '../../../raccoon/plugins/proxy-pool/model'
import { PoolTestPill } from './List'

type ProfileLink = { id: string; name: string; connectionId?: string; followsDefault: boolean }

export function ProxyDetails({ row, canReadHistory, groupName, checking, locked, canEdit, profiles, onSelectProfile, menuItems, onClose, onEdit, onCheck }: {
  row: ProxyRow | null
  canReadHistory: boolean
  groupName: (row: ProxyRow) => string
  checking: boolean
  locked: boolean
  canEdit: (row: ProxyRow) => boolean
  profiles: readonly ProfileLink[] | null
  onSelectProfile?: (id: string) => void
  menuItems: (row: ProxyRow) => MenuItem[]
  onClose: () => void
  onEdit: (row: ProxyRow) => void
  onCheck: (row: ProxyRow) => void
}) {
  const t = useT()
  const id = row?.id
  const [read, setRead] = useState<
    | { id: string; row: ProxyRow; error?: never }
    | { id: string; row?: never; error: string }
    | null
  >(null)
  const [usage, setUsage] = useState<{
    id: string
    items: readonly PluginProxyUsage[]
  } | null>(null)
  useEffect(() => {
    if (!id || !canReadHistory) return
    let active = true
    void proxyPoolApi.get(Number(id)).then(
      (result) => { if (active) setRead({ id, row: result }) },
      (cause: unknown) => {
        if (active) setRead({ id, error: errorMessage(cause) })
      },
    )
    return () => { active = false }
  }, [id, canReadHistory, row])
  useEffect(() => {
    const endpoint = Number(id)
    if (!id || !Number.isSafeInteger(endpoint) || endpoint < 1) return
    if (typeof proxyPoolApi.usage !== 'function') return
    let active = true
    void proxyPoolApi.usage([endpoint]).then(
      (items) => {
        if (active) setUsage({ id, items })
      },
      () => {
        if (active) setUsage({ id, items: [] })
      },
    )
    return () => {
      active = false
    }
  }, [id, row])
  const matching = read && read.id === id ? read : null
  const fetched = matching && 'row' in matching ? matching.row : null
  // The list row carries the newest check result; the detail read adds only
  // the history the list does not include. Never show an older fetched row.
  const current = row
    ? {
        ...row,
        ...(fetched?.id === row.id && fetched.ipHistory !== undefined
          ? { ipHistory: fetched.ipHistory }
          : {}),
      }
    : fetched
  const presence = usePresence(id ?? null, { maxExitMs: 250 })
  const shown = useLatched(current)
  const matchingUsage = usage && usage.id === id ? usage.items : null
  const resolvedProfiles: readonly ProfileLink[] | null =
    matchingUsage && matchingUsage.length > 0
      ? matchingUsage
      : profiles && profiles.length > 0
        ? profiles
        : matchingUsage ?? profiles
  const shownProfiles = useLatched(row ? { profiles: resolvedProfiles } : null)
  if (!presence.mounted || !shown) return null

  const boundProfiles = shownProfiles?.profiles ?? []
  const openBoundProfile = (profileId: string) => {
    const item = boundProfiles.find((candidate) => candidate.id === profileId)
    if (item?.connectionId) {
      void selectNativeWorkspace(item.connectionId, { section: 'profiles' })
        .then(async (moved) => {
          if (moved) await useProfileUi.getState().showInList(item.id)
        })
        .catch((cause) => toast.fail({ title: 'Profile 加载失败', detail: cause }))
      return
    }
    onSelectProfile?.(profileId)
  }

  const history = shown.ipHistory ?? previousProxyIpObservations(shown)
  const lastSuccessful = shown.checkStatus === 'ok'
  const geo = lastSuccessful ? shown.geo : null
  const place = [geo?.region, geo?.city, geo?.postalCode].filter(Boolean).join(', ') || geo?.country

  return (
    <PeekPanel kind="proxy" label={t('proxyPeek.label', { name: shown.name })} presence={presence}>
      <PeekHeader
        subject={shown.id}
        title={<h2 className="m-0 min-w-0 truncate text-panel-title text-text-strong-950">{shown.name}</h2>}
        status={<PoolTestPill row={shown} busy={checking} />}
        extra={
          <Button size="3xsmall" mode="stroke" variant="neutral" data-peek-edit leftIcon={<EditIcon className="size-3.5" />} disabled={locked || !canEdit(shown)} onClick={() => onEdit(shown)}>
            {shown.origin ? '管理订阅' : t('peek.edit')}
          </Button>
        }
        primary={
          <Button size="3xsmall" mode="lighter" variant="primary" leftIcon={<RefreshIcon className="size-3.5" />} isLoading={checking} disabled={locked || !shown.enabled} onClick={() => onCheck(shown)}>
            检测出口
          </Button>
        }
        menuItems={menuItems(shown)}
        menuLabel={t('pageHeader.more')}
        closeLabel={t('peek.close')}
        onClose={onClose}
      />
      <PeekBody>
        <PeekSection id="details" title={t('proxyPeek.details')}>
          <ProxyConnectionDetails
            key={shown.id}
            protocol={shown.schemes.map((scheme) => scheme.toUpperCase()).join(' / ')}
            host={shown.host}
            port={shown.port}
            username={shown.username}
            hasPassword={shown.hasPassword}
            password={shown.password ?? undefined}
            country={shown.geo?.countryCode ?? null}
            extra={
              <>
                <ProxyDetailRow id="group" label="分组" value={groupName(shown)} wrap selectable />
                <ProxyDetailRow id="enabled" label="状态" value={shown.enabled ? '启用' : '停用'} />
                <ProxyDetailRow id="udp" label="SOCKS UDP" value={shown.udp ? '启用' : '关闭'} />
              </>
            }
          />
        </PeekSection>
        <PeekSection id="test" title="出口检测">
          {shown.checkedAt ? (
            <ProxyInspectionResult
              ip={lastSuccessful ? shown.exitIp : null}
              place={place}
              countryCode={geo?.countryCode}
              timezone={geo?.timezone ?? undefined}
              isp={geo?.isp}
              checkedAt={shown.checkedAt}
              status={
                <>
                  {shown.checkedScheme && <Badge color="gray" size="small">{shown.checkedScheme.toUpperCase()}</Badge>}
                  <Badge color={lastSuccessful ? 'success' : 'error'} size="small">
                    {lastSuccessful && shown.latencyMs !== null ? `请求成功 / ${shown.latencyMs} ms` : lastSuccessful ? '请求成功' : '请求失败'}
                  </Badge>
                  {lastSuccessful && shown.exitIpChanged && <Badge color="information" size="small">出口 IP 已变化</Badge>}
                </>
              }
              error={shown.checkError && <p className="m-0 text-secondary text-error-text" data-selectable>{shown.checkError}</p>}
            />
          ) : <p className="m-0 text-secondary text-text-soft-400">{t('proxyPeek.notTested')}</p>}
          <ProxyIpHistory items={history} />
          {matching?.error && <p className="m-0 text-secondary text-error-text">IP 历史读取失败 / {matching.error}</p>}
        </PeekSection>
        <PeekSection id="reputation" title="出口与风险">
          <Reputation row={shown} />
        </PeekSection>
        {boundProfiles.length > 0 && (
          <PeekSection id="profiles" title="关联 Profile">
            <ProxyProfiles profiles={boundProfiles} onSelect={openBoundProfile} />
          </PeekSection>
        )}
      </PeekBody>
    </PeekPanel>
  )
}

function Reputation({ row }: { row: ProxyRow }) {
  const reputation = row.reputation
  const risk = reputation?.status === 'ok' ? reputation.risk : null
  const score = exitScore(reputation)
  const scoreLabel = score === null ? '未评分' : score >= 80 ? '低风险' : score >= 50 ? '中等风险' : '高风险'
  const geo = row.geo
  const place = [geo?.country, geo?.region, geo?.city].filter(Boolean).join(' / ')
  const source = reputation ? reputationSourceLabel(reputation.source) : null
  const details: Array<readonly [string, string, string | null | undefined]> = [
    ['place', '属地', place || geo?.countryCode],
    ['postal', '邮编', geo?.postalCode],
    ['timezone', '时区', geo?.timezone],
    ['isp', '运营商 / ISP', geo?.isp ?? reputation?.provider],
    ['asn', 'ASN', reputation?.asn],
    ['type', '网络类型', reputation?.networkType],
    ...(source === 'ippure'
      ? [
          ['residential', '住宅网络', displayKnown(reputation?.residential)] as const,
          ['broadcast', '广播网络', displayKnown(reputation?.broadcast)] as const,
          ['unsupported', '代理 / VPN / Tor', '该来源不提供'] as const,
        ]
      : [
          ['confidence', '识别置信度', reputation?.confidence == null ? null : `${reputation.confidence}%`] as const,
        ]),
    ['source', '数据来源', source],
    ['checked', '查询时间', reputation?.checkedAt ? `${dateTime(reputation.checkedAt)}${reputation.cached ? ' / 缓存' : ' / 实时'}` : null],
  ]
  return (
    <>
      {row.checkStatus === 'failed' && row.exitIp && (
        <p className="m-0 text-secondary text-text-soft-400">上次成功的出口 / {row.exitIp}</p>
      )}
      {row.checkStatus === 'failed' && reputation && (
        <p className="m-0 text-secondary text-text-soft-400">以下为上次成功检测的信誉数据</p>
      )}
      <div className="rounded-control bg-bg-weak-50 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="text-secondary text-text-sub-600">出口评分</span>
            <div className="mt-0.5 flex items-baseline gap-1 tabular-nums">
              <span className="text-panel-title text-text-strong-950">{score ?? '—'}</span>
              <span className="text-secondary text-text-soft-400">/ 100</span>
            </div>
          </div>
          <Badge color={scoreTone(score)} size="small" dot={score !== null}>{scoreLabel}</Badge>
        </div>
        <div
          role="meter"
          aria-label="出口评分"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={score ?? 0}
          aria-valuetext={score === null ? '未评分' : `${score} / 100，${scoreLabel}`}
          className="mt-2 h-[6px] overflow-hidden rounded-full bg-bg-soft-200"
        >
          <div
            className={score === null ? 'h-full w-0' : score >= 80 ? 'h-full bg-success-base' : score >= 50 ? 'h-full bg-warning-base' : 'h-full bg-error-base'}
            style={{ width: `${score ?? 0}%` }}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-secondary text-text-soft-400">
          <span>{risk === null ? '风险分未知' : `风险分 ${risk} / 100`}</span>
          <span>{source ? `数据源 / ${source}` : '尚未检测出口'}</span>
        </div>
      </div>
      {reputation?.status === 'ok' ? (
        source === 'ippure' ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              <RiskBadge label="住宅网络" value={reputation.residential} tone="success" />
              <RiskBadge label="广播网络" value={reputation.broadcast} tone="warning" />
            </div>
            <p className="m-0 text-secondary text-text-soft-400">
              ippure 不提供代理 / VPN / Tor 识别，相关属性保持未知。
            </p>
          </>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            <RiskBadge label="代理" value={reputation.proxy} tone="information" />
            <RiskBadge label="VPN" value={reputation.vpn} tone="warning" />
            <RiskBadge label="Tor" value={reputation.tor} tone="error" />
            <RiskBadge label="数据中心" value={reputation.hosting} tone="warning" />
            <RiskBadge label="失陷主机" value={reputation.compromised} tone="error" />
            <RiskBadge label="爬虫" value={reputation.scraper} tone="warning" />
          </div>
        )
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <Badge color="gray" size="small">{reputation?.status === 'rate_limited' ? '查询额度不足' : '信誉属性未知'}</Badge>
          {risk !== null && <Badge color="gray" size="small">风险分 {risk} / 100</Badge>}
        </div>
      )}
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          {details.map(([id, label, value]) => (
            <ProxyDetailRow key={id} id={id} label={label} value={value ?? '—'} empty={value == null} wrap selectable />
          ))}
        </div>
      </PropertySheet>
      {(reputation?.error || geo?.error) && (
        <p className="m-0 text-secondary text-text-soft-400">{reputation?.error || geo?.error}</p>
      )}
    </>
  )
}

function displayKnown(value: boolean | null | undefined) {
  if (value === true) return '是'
  if (value === false) return '否'
  return null
}

function RiskBadge({ label, value, tone }: {
  label: string
  value: boolean | null | undefined
  tone: 'success' | 'information' | 'warning' | 'error'
}) {
  const known = value === true || value === false
  return (
    <Badge color={!known ? 'gray' : value ? tone : 'gray'} size="small" dot={value === true}>
      {label} / {!known ? '未知' : value ? '已识别' : '未检出'}
    </Badge>
  )
}
