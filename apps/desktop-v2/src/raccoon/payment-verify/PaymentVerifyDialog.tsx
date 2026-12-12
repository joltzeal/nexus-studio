import { Badge, Button, DialogModal, useLatched, type BadgeColor } from '@proxyshard/shardx-ui-kit'
import type {
  BrowserProviderId,
  PaymentEndpointCheck,
  PaymentEndpointStatus,
  PaymentGateway,
  PaymentProfileVerifyResult,
  PaymentProxyVerifyResult,
  PaymentVerdict,
} from '@nexus/contracts/browser'
import { useT } from '../../shared/i18n'
import { RefreshIcon, SpinnerIcon, VirtualCardPluginIcon } from '../../shared/icons'
import { useDialogLife } from '../../shared/lib/useDialogLife'
import { SelectField, type SelectFieldOption } from '../../shared/ui/SelectField'
import { workspace } from '../store'
import {
  usePaymentVerifyStore,
  type PaymentVerifyMode,
  type PaymentVerifyTarget,
} from './store'

const PROVIDER_TITLE: Record<BrowserProviderId, string> = {
  adspower: 'AdsPower',
  bitbrowser: 'BitBrowser',
  cloakbrowser: 'CloakBrowser',
  aliasmode: 'AliasMode',
  shardbrowser: 'ShardBrowser',
  camoufox: 'Camoufox',
}

function verdictBadgeColor(verdict: PaymentVerdict): BadgeColor {
  switch (verdict) {
    case 'pass':
      return 'success'
    case 'unsupported_provider_proxy':
      return 'information'
    case 'blocked':
    case 'auth_failed':
    case 'failed':
      return 'error'
  }
}

function verdictLabelKey(verdict: PaymentVerdict): string {
  switch (verdict) {
    case 'pass':
      return 'raccoon.paymentVerify.verdictPass'
    case 'blocked':
      return 'raccoon.paymentVerify.verdictBlocked'
    case 'auth_failed':
      return 'raccoon.paymentVerify.verdictAuthFailed'
    case 'failed':
      return 'raccoon.paymentVerify.verdictFailed'
    case 'unsupported_provider_proxy':
      return 'raccoon.paymentVerify.verdictProviderProxy'
  }
}

function endpointBadgeColor(status: PaymentEndpointStatus): BadgeColor {
  switch (status) {
    case 'ok':
      return 'success'
    case 'proxy_tunnel_aborted':
    case 'timeout':
      return 'warning'
    case 'proxy_blocked_403':
    case 'proxy_blocked_ruleset':
    case 'proxy_auth_failed':
    case 'unreachable':
    case 'error':
      return 'error'
  }
}

function endpointStatusLabelKey(status: PaymentEndpointStatus): string {
  switch (status) {
    case 'ok':
      return 'raccoon.paymentVerify.epOk'
    case 'proxy_blocked_403':
      return 'raccoon.paymentVerify.ep403'
    case 'proxy_blocked_ruleset':
      return 'raccoon.paymentVerify.epRuleset'
    case 'proxy_auth_failed':
      return 'raccoon.paymentVerify.epAuthFailed'
    case 'proxy_tunnel_aborted':
      return 'raccoon.paymentVerify.epTunnelAborted'
    case 'timeout':
      return 'raccoon.paymentVerify.epTimeout'
    case 'unreachable':
      return 'raccoon.paymentVerify.epUnreachable'
    case 'error':
      return 'raccoon.paymentVerify.epError'
  }
}

function EndpointRows({ endpoints }: { endpoints: PaymentEndpointCheck[] }) {
  const t = useT()
  if (endpoints.length === 0) return null
  return (
    <div className="space-y-1.5 border-t border-stroke-soft-200 pt-2">
      {endpoints.map((ep) => {
        const statusText = ep.httpStatus
          ? `${t(endpointStatusLabelKey(ep.status))} (${ep.httpStatus})`
          : ep.socksReply !== null
            ? `${t(endpointStatusLabelKey(ep.status))} (0x${ep.socksReply.toString(16)})`
            : t(endpointStatusLabelKey(ep.status))
        return (
          <div
            key={`${ep.host}:${ep.port}`}
            className="flex flex-wrap items-center justify-between gap-2 text-secondary"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Badge shape="pill" color={endpointBadgeColor(ep.status)}>
                {statusText}
              </Badge>
              <span className="text-mono text-text-strong-950" data-selectable>
                {ep.host}
              </span>
              {!ep.required && (
                <span className="text-text-soft-400">
                  {t('raccoon.paymentVerify.optionalTag')}
                </span>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-2 text-text-sub-600">
              <span className="tabular-nums">
                {ep.latencyMs != null ? `${ep.latencyMs} ms` : '—'}
              </span>
              <span className="truncate">
                {ep.detail}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function ProxyResultsList({ results }: { results: PaymentProxyVerifyResult[] }) {
  const t = useT()
  const counts = results.reduce(
    (acc, item) => {
      if (item.verdict === 'pass') acc.pass += 1
      else if (item.verdict === 'blocked') acc.blocked += 1
      else acc.failed += 1
      return acc
    },
    { pass: 0, blocked: 0, failed: 0 },
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-control bg-bg-weak-50 px-3 py-2 text-secondary">
        <span className="text-field-label text-text-strong-950">
          {t('raccoon.paymentVerify.batchSummary', { count: results.length })}
        </span>
        <Badge shape="pill" color="success">
          {t('raccoon.paymentVerify.countPass', { count: counts.pass })}
        </Badge>
        <Badge shape="pill" color="error">
          {t('raccoon.paymentVerify.countBlocked', { count: counts.blocked })}
        </Badge>
        <Badge shape="pill" color="gray">
          {t('raccoon.paymentVerify.countFailed', { count: counts.failed })}
        </Badge>
      </div>

      <div className="space-y-2 overflow-y-auto pr-1" style={{ maxHeight: 360 }}>
        {results.map((item) => (
          <div
            key={item.proxyId}
            className="space-y-2 rounded-tile border border-stroke-soft-200 p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ui text-text-strong-950">
                    {item.proxyName}
                  </span>
                  <span className="text-mono text-text-sub-600" data-selectable>
                    {item.proxyKind.toUpperCase()} {item.proxyAddress}
                  </span>
                </div>
                <p className="mt-1 text-secondary text-text-sub-600">{item.summary}</p>
              </div>
              <Badge shape="pill" color={verdictBadgeColor(item.verdict)}>
                {t(verdictLabelKey(item.verdict))}
              </Badge>
            </div>
            <EndpointRows endpoints={item.endpoints} />
          </div>
        ))}
      </div>
    </div>
  )
}

function ProfileResultCard({
  result,
  loading,
  onRunLive,
}: {
  result: PaymentProfileVerifyResult
  loading: boolean
  onRunLive: () => void
}) {
  const t = useT()
  return (
    <div className="space-y-3 overflow-y-auto pr-1" style={{ maxHeight: 380 }}>
      <div className="space-y-2 rounded-tile border border-stroke-soft-200 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui text-text-strong-950">
                {result.profileName}
              </span>
              <Badge shape="pill" color="gray">
                {PROVIDER_TITLE[result.providerId]}
              </Badge>
            </div>
            <p className="mt-1 text-secondary text-text-sub-600">
              {t('raccoon.paymentVerify.proxyLabel', { label: result.proxyLabel })}
            </p>
            <p className="mt-1 text-secondary text-text-strong-950">{result.summary}</p>
          </div>
          <Badge shape="pill" color={verdictBadgeColor(result.verdict)}>
            {t(verdictLabelKey(result.verdict))}
          </Badge>
        </div>

        {result.verdict === 'unsupported_provider_proxy' && result.supportsLiveCdp && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-bg-weak-50 px-3 py-2 text-secondary">
            <span className="text-text-sub-600">
              {t('raccoon.paymentVerify.providerProxyHint')}
            </span>
            <Button
              size="xsmall"
              variant="neutral"
              mode="stroke"
              disabled={loading}
              onClick={onRunLive}
            >
              {t('raccoon.paymentVerify.switchToLiveButton')}
            </Button>
          </div>
        )}

        {!result.supportsLiveCdp && (
          <p className="rounded-control bg-bg-weak-50 px-3 py-2 text-secondary text-text-sub-600">
            {t('raccoon.paymentVerify.liveUnsupportedHint', {
              provider: PROVIDER_TITLE[result.providerId],
            })}
          </p>
        )}

        <EndpointRows endpoints={result.endpoints} />
      </div>

      {result.live && (
        <div className="space-y-2 rounded-tile border border-stroke-soft-200 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-field-label text-text-strong-950">
              {t('raccoon.paymentVerify.liveSectionTitle')}
            </span>
            <div className="flex items-center gap-2">
              <Badge shape="pill" color={result.live.ready ? 'success' : 'error'}>
                {result.live.ready
                  ? t('raccoon.paymentVerify.liveReady')
                  : t('raccoon.paymentVerify.liveFailed')}
              </Badge>
              <span className="text-secondary tabular-nums text-text-sub-600">
                {result.live.durationMs} ms
              </span>
            </div>
          </div>
          <p className="text-secondary text-text-sub-600">{result.live.summary}</p>
          {result.live.loadError && (
            <p className="text-secondary text-error-text" role="alert">
              {result.live.loadError}
            </p>
          )}
          {result.live.failedRequests.length > 0 && (
            <div className="space-y-1 border-t border-stroke-soft-200 pt-2">
              <span className="text-field-label text-text-sub-600">
                {t('raccoon.paymentVerify.failedRequestsTitle', {
                  count: result.live.failedRequests.length,
                })}
              </span>
              {result.live.failedRequests.map((req, idx) => (
                <div
                  key={`${req.url}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 text-secondary text-text-sub-600"
                >
                  <span className="break-all text-mono" data-selectable>
                    {req.url}
                  </span>
                  <span className="text-error-text">{req.errorText}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function NativePaymentVerifyDialog() {
  const open = usePaymentVerifyStore((s) => s.open)
  const target = usePaymentVerifyStore((s) => s.target)
  const life = useDialogLife(open)
  const shown = useLatched(target)
  if (!life.mounted || !shown) return null
  return <PaymentVerifyDialogBody key={life.session} target={shown} open={open} />
}

function PaymentVerifyDialogBody({
  target,
  open,
}: {
  target: PaymentVerifyTarget
  open: boolean
}) {
  const t = useT()
  const gateway = usePaymentVerifyStore((s) => s.gateway)
  const mode = usePaymentVerifyStore((s) => s.mode)
  const loading = usePaymentVerifyStore((s) => s.loading)
  const error = usePaymentVerifyStore((s) => s.error)
  const proxyResults = usePaymentVerifyStore((s) => s.proxyResults)
  const profileResult = usePaymentVerifyStore((s) => s.profileResult)
  const close = usePaymentVerifyStore((s) => s.close)
  const setGateway = usePaymentVerifyStore((s) => s.setGateway)
  const setMode = usePaymentVerifyStore((s) => s.setMode)
  const runVerify = usePaymentVerifyStore((s) => s.runVerify)

  const profileMeta =
    target.kind === 'profile'
      ? workspace.state.profiles.find((p) => p.id === target.profileId)
      : undefined
  const liveSupported =
    target.kind === 'profile'
      ? (profileResult?.supportsLiveCdp ?? profileMeta?.providerId !== 'camoufox')
      : false

  const gatewayOptions: SelectFieldOption<PaymentGateway>[] = [
    { value: 'stripe', label: t('raccoon.paymentVerify.gatewayStripe') },
    { value: 'paypal', label: t('raccoon.paymentVerify.gatewayPaypal') },
    { value: 'all', label: t('raccoon.paymentVerify.gatewayAll') },
  ]

  const modeOptions: SelectFieldOption<PaymentVerifyMode>[] = [
    { value: 'fast', label: t('raccoon.paymentVerify.modeFast') },
    {
      value: 'live',
      label: t('raccoon.paymentVerify.modeLive'),
      disabled: !liveSupported,
    },
  ]

  const hasResults =
    (target.kind === 'proxies' && proxyResults != null) ||
    (target.kind === 'profile' && profileResult != null)

  const subtitle =
    target.kind === 'proxies'
      ? t('raccoon.paymentVerify.subtitleProxies', { count: target.proxyIds.length })
      : t('raccoon.paymentVerify.subtitleProfile', {
          name: profileResult?.profileName ?? profileMeta?.name ?? target.profileId,
        })

  return (
    <DialogModal
      open={open}
      onClose={close}
      size="lg"
      icon={<VirtualCardPluginIcon className="size-3.5" />}
      title={t('raccoon.paymentVerify.title')}
      subtitle={subtitle}
      confirmLabel={
        hasResults
          ? t('raccoon.paymentVerify.recheckAction')
          : t('raccoon.paymentVerify.runAction')
      }
      onConfirm={() => {
        void runVerify()
      }}
      isLoading={loading}
      isDisabled={loading}
      cancelLabel={t('raccoon.paymentVerify.closeAction')}
      onCancel={close}
      footerNote={error ? <span role="alert">{error}</span> : undefined}
    >
      <div className="space-y-3 py-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1" style={{ minWidth: 190 }}>
            <SelectField
              label={t('raccoon.paymentVerify.gatewayLabel')}
              value={gateway}
              options={gatewayOptions}
              disabled={loading}
              onChange={(nextGateway) => {
                setGateway(nextGateway)
                if (target.kind === 'proxies' || mode === 'fast') {
                  void runVerify({ gateway: nextGateway })
                }
              }}
            />
          </div>

          {target.kind === 'profile' && (
            <div className="flex-1" style={{ minWidth: 220 }}>
              <SelectField
                label={t('raccoon.paymentVerify.modeLabel')}
                value={mode}
                options={modeOptions}
                disabled={loading}
                onChange={(nextMode) => {
                  setMode(nextMode)
                  if (nextMode === 'fast') {
                    void runVerify({ mode: 'fast' })
                  }
                }}
              />
            </div>
          )}
        </div>

        <p className="text-help text-text-sub-600">
          {target.kind === 'profile' && mode === 'live'
            ? t('raccoon.paymentVerify.liveScopeHint')
            : t('raccoon.paymentVerify.fastScopeHint')}
        </p>

        {loading && !hasResults && (
          <div className="flex items-center gap-2 rounded-control bg-bg-weak-50 px-3 py-4 text-secondary text-text-sub-600">
            <SpinnerIcon className="size-3.5 animate-spin" />
            <span>
              {mode === 'live'
                ? t('raccoon.paymentVerify.loadingLive')
                : t('raccoon.paymentVerify.loadingFast')}
            </span>
          </div>
        )}

        {loading && hasResults && (
          <div className="flex items-center gap-2 rounded-control bg-bg-weak-50 px-3 py-2 text-secondary text-text-sub-600">
            <RefreshIcon className="size-3.5 animate-spin" />
            <span>
              {mode === 'live'
                ? t('raccoon.paymentVerify.loadingLive')
                : t('raccoon.paymentVerify.loadingFast')}
            </span>
          </div>
        )}

        {target.kind === 'proxies' && proxyResults && (
          <ProxyResultsList results={proxyResults} />
        )}

        {target.kind === 'profile' && profileResult && (
          <ProfileResultCard
            result={profileResult}
            loading={loading}
            onRunLive={() => {
              setMode('live')
              void runVerify({ mode: 'live' })
            }}
          />
        )}
      </div>
    </DialogModal>
  )
}
