import { Tooltip } from '@proxyshard/shardx-ui-kit'
import { addressOf, type ProxyRow } from '../../../raccoon/plugins/proxy-pool/model'
import {
  resolveProviderDisplayName,
  useEnsureProxyPoolCache,
  useProxyPoolCache,
} from '../../../raccoon/plugins/proxy-pool/pool-cache'
import { poolDefaultChoice, poolProxyEndpoint } from '../../../raccoon/profile-proxy'
import { useT, type T } from '../../../shared/i18n'
import { ProxyFlag } from '../../../shared/ui/ProxyFlag'

export type ResolvedPoolProxyInfo = {
  isDefault: boolean
  endpointId: number | null
  session: string | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  row: ProxyRow | null
  hasCustomName: boolean
  customName: string
  countryCode: string
  sourcePath: string
  expired: boolean
}

export function useResolvedPoolProxy(
  choice: string | null | undefined,
): ResolvedPoolProxyInfo | null {
  const t = useT()
  const isDefault = choice === poolDefaultChoice
  const endpointId = poolProxyEndpoint(choice)
  const active = isDefault || endpointId !== null
  const session = useEnsureProxyPoolCache(active)
  const status = useProxyPoolCache((state) => state.status)
  const defaultEndpointId = useProxyPoolCache((state) => state.defaultEndpointId)
  const endpointsById = useProxyPoolCache((state) => state.endpointsById)
  const groupsById = useProxyPoolCache((state) => state.groupsById)
  const providersById = useProxyPoolCache((state) => state.providersById)
  const subscriptionsById = useProxyPoolCache((state) => state.subscriptionsById)

  if (!active) return null

  const targetId = isDefault
    ? defaultEndpointId
    : endpointId !== null
      ? String(endpointId)
      : null
  const row = targetId ? (endpointsById.get(targetId) ?? null) : null
  const sub = row?.origin
    ? subscriptionsById.get(row.origin.subscriptionId)
    : undefined

  const parts = [t('raccoon.proxyPool.name')]
  if (isDefault) {
    parts.push(t('raccoon.proxyPool.defaultAssignShort'))
  }
  if (row?.origin) {
    parts.push(resolveProviderDisplayName(sub?.providerId ?? 'decodo', providersById))
    if (sub?.name) parts.push(sub.name)
  } else if (row?.groupId) {
    parts.push(groupsById.get(row.groupId) ?? t('raccoon.proxyPool.manualSource'))
  } else if (row) {
    parts.push(t('raccoon.proxyPool.manualSource'))
  }

  const address = row ? addressOf(row) : ''
  const customName = row?.name.trim() ?? ''
  const hasCustomName = Boolean(row && customName && customName !== address)

  return {
    isDefault,
    endpointId,
    session,
    status,
    row,
    hasCustomName,
    customName,
    countryCode: row?.geo?.countryCode ?? '',
    sourcePath: parts.join(' / '),
    expired: sub?.expired === true,
  }
}

export function PoolProxyTooltipContent({
  info,
  t,
}: {
  info: ResolvedPoolProxyInfo
  t: T
}) {
  const { row, hasCustomName, customName, sourcePath, expired } = info
  if (!row) {
    return (
      <span>
        {!info.session
          ? info.isDefault
            ? t('raccoon.proxyPool.defaultAssignPluginUnavailable')
            : t('raccoon.proxyPool.endpointPluginUnavailable', {
                id: info.endpointId ?? 0,
              })
          : info.isDefault
            ? t('raccoon.proxyPool.defaultAssign')
            : t('raccoon.proxyPool.endpointUnavailableFull', {
                id: info.endpointId ?? 0,
              })}
      </span>
    )
  }

  const schemes = row.schemes.map((item) => item.toUpperCase()).join(' / ')
  const geoParts = [
    row.geo?.countryCode,
    row.geo?.city?.replace(/\s*\(.*\)$/, '').trim(),
    row.geo?.isp ?? row.reputation?.provider,
  ].filter((part): part is string => Boolean(part && part.trim()))

  const statusText = expired
    ? t('raccoon.proxyPool.expired')
    : !row.enabled
      ? t('raccoon.proxyPool.disabled')
      : row.checkStatus === 'failed'
        ? t('raccoon.proxyPool.checkFailed')
        : row.checkStatus === 'ok' && row.latencyMs !== null
          ? t('raccoon.proxyPool.latencyOk', { ms: row.latencyMs })
          : null

  return (
    <div className="flex max-w-[280px] flex-col gap-0.5">
      <span className="truncate font-medium">{sourcePath}</span>
      {hasCustomName && <span className="truncate">{customName}</span>}
      <span className="truncate">
        <span className="mono">
          {row.host}:{row.port}
        </span>
        {schemes ? ` / ${schemes}` : ''}
      </span>
      {(row.exitIp || geoParts.length > 0) && (
        <span className="truncate opacity-85">
          {[
            row.exitIp ? t('raccoon.proxyPool.exitIpLine', { ip: row.exitIp }) : null,
            ...geoParts,
          ]
            .filter(Boolean)
            .join(' / ')}
        </span>
      )}
      {statusText && <span className="truncate opacity-85">{statusText}</span>}
    </div>
  )
}

export function PoolProxyCell({ choice }: { choice: string }) {
  const t = useT()
  const info = useResolvedPoolProxy(choice)
  if (!info) return null

  if (info.session && info.status === 'ready' && !info.row && !info.isDefault) {
    return (
      <span className="text-secondary text-text-strong-950">
        {t('profileRow.proxyMissing')}
      </span>
    )
  }

  const fallbackLabel = info.isDefault
    ? t('raccoon.proxyPool.defaultAssignShort')
    : `#${info.endpointId ?? ''}`

  return (
    <Tooltip
      warm={false}
      delay={250}
      content={<PoolProxyTooltipContent info={info} t={t} />}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <ProxyFlag cc={info.countryCode} />
        {info.row ? (
          info.hasCustomName ? (
            <span
              data-proxy-name
              className="truncate text-secondary text-text-sub-600"
            >
              {info.customName}
            </span>
          ) : (
            <span
              data-proxy-address
              className="flex min-w-0 text-mono text-text-sub-600"
            >
              <span className="truncate">{info.row.host}</span>
              <span data-port className="shrink-0">
                :{info.row.port}
              </span>
            </span>
          )
        ) : (
          <span className="truncate text-secondary text-text-sub-600">
            {fallbackLabel}
          </span>
        )}
      </span>
    </Tooltip>
  )
}
