import { useEffect, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  Button,
  IconButton,
  Input,
  Select,
  Textarea,
  Tooltip,
} from '@proxyshard/shardx-ui-kit'
import type {
  AccountEntityRecord,
  PlatformDefinition,
} from '@nexus/plugin-contracts/account-pool'
import type { PluginUiAction, PluginUiView } from '@nexus/plugin-sdk/ui'
import {
  PeekBody,
  PeekSection,
  PropertyRow,
  PropertySheet,
  PropertyValue,
} from '../../shared/ui/peek'
import { CopyIcon, ExternalLinkIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { clip } from '../../shared/lib/clipboard'
import { toast } from '../../shared/model/toast'
import { confirmModal } from '../../shared/lib/confirm'
import { useUnsaved } from '../../shared/model/unsaved'
import {
  DEFAULT_GENERIC_ACCOUNT_POOL_ID,
  createAccountPoolClient,
} from '../../raccoon/plugins/account-pool/api'
import {
  TOTP_EXPIRING_THRESHOLD_SECONDS,
  computeTotpCodeSync,
  formatOtpDisplay,
} from '../../raccoon/plugins/account-pool/totp'
import { pluginUiRuntime } from '../../raccoon/plugins/ui-runtime'
import type { PluginUiTarget } from '../../raccoon/plugins/ui-session'

const SNAPSHOT_TOTP_LABEL_RE = /^(.+?)\s+\((\d+)s\)$/
const SIX_DIGIT_OTP_RE = /^\d{6}$/

type LiveTotpProperty = {
  label: string
  code: string | null
  formatted: string
  remainingSeconds: number | null
}

function useAccountPoolLiveTotp({
  target,
  view,
  busy,
  dirty,
  dispatch,
}: {
  target: PluginUiTarget
  view: PluginUiView
  busy: boolean
  dirty: boolean
  dispatch: (
    actionId: string,
    values: Record<string, string>,
  ) => Promise<PluginUiView | null>
}) {
  const detailsSection =
    target.pluginId === DEFAULT_GENERIC_ACCOUNT_POOL_ID
      ? view.sections.find((section) => section.id === 'account_properties')
      : undefined
  const [bound, setBound] = useState<{
    platform: PlatformDefinition
    account: AccountEntityRecord
  } | null>(null)
  const [openedAtMs, setOpenedAtMs] = useState(() => Date.now())
  const [nowMs, setNowMs] = useState(() => Date.now())
  const fallbackRefreshFiredRef = useRef(false)

  useEffect(() => {
    const now = Date.now()
    setOpenedAtMs(now)
    setNowMs(now)
    fallbackRefreshFiredRef.current = false
    if (!detailsSection) {
      setBound(null)
      return
    }
    let cancelled = false
    const client = createAccountPoolClient(target.pluginId, target.identity)
    void client
      .listBindings()
      .then((res) => {
        if (cancelled) return null
        const match = res.items.find((item) => item.binding.windowId === target.profileId)
        return match ? client.getAccount(match.binding.accountId) : null
      })
      .then((detail) => {
        if (cancelled || !detail) return
        setBound({ platform: detail.platform, account: detail.account })
      })
      .catch(() => {
        if (!cancelled) setBound(null)
      })
    return () => {
      cancelled = true
    }
  }, [Boolean(detailsSection), target.pluginId, target.identity, target.profileId, view.revision])

  const hasSnapshotTotp = Boolean(
    detailsSection?.properties.some(
      (prop) =>
        SNAPSHOT_TOTP_LABEL_RE.test(prop.label) && SIX_DIGIT_OTP_RE.test(prop.value),
    ),
  )
  const hasBoundTotp = Boolean(
    bound?.platform.fields.some(
      (field) =>
        field.type === 'totp' &&
        typeof bound.account.values[field.id] === 'string' &&
        (bound.account.values[field.id] as string).length > 0,
    ),
  )
  const shouldTick = Boolean(detailsSection && (hasSnapshotTotp || hasBoundTotp))

  useEffect(() => {
    if (!shouldTick) return
    setNowMs(Date.now())
    const timer = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [shouldTick])

  useEffect(() => {
    if (
      !detailsSection ||
      bound !== null ||
      !hasSnapshotTotp ||
      busy ||
      dirty ||
      view.pendingChanges ||
      fallbackRefreshFiredRef.current
    ) {
      return
    }
    const expired = detailsSection.properties.some((prop) => {
      const match = SNAPSHOT_TOTP_LABEL_RE.exec(prop.label)
      if (!match || !SIX_DIGIT_OTP_RE.test(prop.value)) return false
      const initialRemaining = Number(match[2])
      const elapsedSeconds = Math.floor((nowMs - openedAtMs) / 1000)
      return initialRemaining - elapsedSeconds <= 0
    })
    if (!expired) return
    const hasRefresh = detailsSection.actions.some(
      (action) => action.id === 'refresh_view' && !action.disabled,
    )
    if (!hasRefresh) return
    fallbackRefreshFiredRef.current = true
    void dispatch('refresh_view', {}).catch(() => {
      fallbackRefreshFiredRef.current = false
    })
  }, [
    detailsSection,
    bound,
    hasSnapshotTotp,
    busy,
    dirty,
    view.pendingChanges,
    nowMs,
    openedAtMs,
    dispatch,
  ])

  return (
    sectionId: string,
    propIndex: number,
    property: { label: string; value: string; copyable: boolean },
  ): LiveTotpProperty | null => {
    if (
      target.pluginId !== DEFAULT_GENERIC_ACCOUNT_POOL_ID ||
      sectionId !== 'account_properties' ||
      propIndex < 2
    ) {
      return null
    }
    const field = bound?.platform.fields[propIndex - 2]
    if (field?.type === 'totp') {
      const rawSeed = bound?.account.values[field.id]
      const seed = typeof rawSeed === 'string' ? rawSeed : ''
      if (!seed) {
        return {
          label: field.label,
          code: null,
          formatted: property.value,
          remainingSeconds: null,
        }
      }
      const otp = computeTotpCodeSync(seed, nowMs)
      if (!otp) {
        return {
          label: field.label,
          code: null,
          formatted: property.value,
          remainingSeconds: null,
        }
      }
      return {
        label: field.label,
        code: otp.code,
        formatted: otp.formatted,
        remainingSeconds: otp.remainingSeconds,
      }
    }

    const match = SNAPSHOT_TOTP_LABEL_RE.exec(property.label)
    if (match && SIX_DIGIT_OTP_RE.test(property.value)) {
      const initialRemaining = Number(match[2])
      const elapsedSeconds = Math.max(0, Math.floor((nowMs - openedAtMs) / 1000))
      const remainingSeconds = Math.max(1, initialRemaining - elapsedSeconds)
      return {
        label: match[1]!,
        code: property.value,
        formatted: formatOtpDisplay(property.value),
        remainingSeconds,
      }
    }
    return null
  }
}

export function PluginViewRenderer({
  view,
  target,
  busy,
  dispatch,
  notice,
}: {
  view: PluginUiView
  target: PluginUiTarget
  busy: boolean
  notice?: ReactNode
  dispatch: (
    actionId: string,
    values: Record<string, string>,
  ) => Promise<PluginUiView | null>
}) {
  const t = useT()
  const initial = Object.fromEntries(
    view.sections.flatMap((section) =>
      section.fields.map((field) => [field.id, field.value]),
    ),
  )
  const [values, setValues] = useState(initial)
  const [localError, setLocalError] = useState<string | null>(null)
  const submitting = useRef(false)
  const allActions = [
    ...view.actions,
    ...view.sections.flatMap((section) => section.actions),
  ]
  const saveAction = allActions.find(
    (action) => (action.submit || view.pendingChanges) && action.tone === 'primary',
  )
  const dirty = Object.entries(values).some(([id, value]) => initial[id] !== value)
  const resolveTotpProperty = useAccountPoolLiveTotp({
    target,
    view,
    busy,
    dirty,
    dispatch,
  })
  const refreshState = useRef({ busy, dirty, view, target, dispatch })
  refreshState.current = { busy, dirty, view, target, dispatch }
  const refreshActionId = view.refresh?.actionId
  const refreshIntervalMs = view.refresh?.intervalMs
  useEffect(() => {
    if (!refreshActionId || !refreshIntervalMs) return
    const timer = setInterval(() => {
      const current = refreshState.current
      const action = [
        ...current.view.actions,
        ...current.view.sections.flatMap((section) => section.actions),
      ].find((action) => action.id === refreshActionId)
      if (
        current.busy ||
        current.dirty ||
        current.view.pendingChanges ||
        submitting.current ||
        !action ||
        action.disabled
      )
        return
      submitting.current = true
      pluginUiRuntime.cancel(current.target, action.cancelTasks)
      void current
        .dispatch(refreshActionId, {})
        .catch(() => setLocalError(t('raccoon.pluginPanel.refreshFailed')))
        .finally(() => {
          submitting.current = false
        })
    }, refreshIntervalMs)
    return () => clearInterval(timer)
  }, [refreshActionId, refreshIntervalMs, t])
  async function run(action: PluginUiAction): Promise<boolean> {
    if (busy || submitting.current || action.disabled) return false
    if (
      !action.submit &&
      dirty &&
      saveAction &&
      !(await confirmModal({
        title: t('raccoon.pluginPanel.discardTitle'),
        message: t('raccoon.pluginPanel.discardMessage'),
        confirmLabel: t('raccoon.pluginPanel.discardConfirm'),
      }))
    )
      return false
    const missing =
      action.submit &&
      view.sections
        .flatMap((section) => section.fields)
        .find((field) => field.required && !values[field.id]?.trim())
    if (missing) {
      setLocalError(t('raccoon.pluginPanel.fieldRequired', { field: missing.label }))
      return false
    }
    submitting.current = true
    try {
      const confirmation = view.confirmation
      if (
        confirmation?.confirmActionId === action.id &&
        !(await confirmModal({
          title: confirmation.title,
          message: confirmation.message,
          confirmLabel: confirmation.confirmLabel,
          danger: action.tone === 'danger',
        }))
      )
        return false
      setLocalError(null)
      pluginUiRuntime.cancel(target, action.cancelTasks)
      const next = await dispatch(action.id, action.submit ? values : {})
      return next?.saved ?? false
    } finally {
      submitting.current = false
    }
  }
  useUnsaved(
    (dirty || view.pendingChanges) && saveAction
      ? {
          id: `plugin-form:${view.revision}`,
          label: view.title,
          save: () => run(saveAction),
          discard: () => setValues(initial),
        }
      : null,
  )
  const buttons = (actions: PluginUiAction[], header = false) =>
    actions.map((action) => (
      <Tooltip
        key={action.id}
        content={action.disabledReason}
        disabled={!action.disabled || !action.disabledReason}
      >
        <Button
          size={header ? '3xsmall' : 'xsmall'}
          className={header ? '-my-1 last:-mr-1.5' : undefined}
          mode={header ? 'ghost' : action.tone === 'primary' ? 'filled' : 'stroke'}
          variant={
            action.tone === 'danger'
              ? 'error'
              : action.tone === 'primary'
                ? 'primary'
                : 'neutral'
          }
          disabled={busy || action.disabled}
          data-plugin-action={action.id}
          onClick={() => {
            if (action.announce && !busy && !action.disabled) pluginUiRuntime.arm()
            void run(action)
          }}
        >
          {action.label}
        </Button>
      </Tooltip>
    ))
  const effect = (operation: Promise<unknown>) => {
    void operation.catch(() =>
      toast.fail({ title: t('raccoon.pluginPanel.operationFailed') }),
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy={busy}>
      <PeekBody>
        {notice}
        {view.tasks.length > 0 && (
          <div className="flex flex-col gap-1 px-inset pt-inset text-secondary text-text-sub-600">
            {view.tasks.map((task) => (
              <p key={task.id} role="status" className="m-0">
                {task.label}
              </p>
            ))}
          </div>
        )}
        {localError && (
          <p
            role="alert"
            className="m-0 px-inset pt-inset text-secondary text-error-text"
          >
            {localError}
          </p>
        )}
        <PropertySheet>
          {view.sections.map((section) => (
            <PeekSection
              key={section.id}
              id={`plugin-${section.id}`}
              title={section.title}
              action={
                section.actions.some((action) => action.placement === 'header') ? (
                  <div className="flex shrink-0 items-center gap-1">
                    {buttons(
                      section.actions.filter((action) => action.placement === 'header'),
                      true,
                    )}
                  </div>
                ) : undefined
              }
            >
              {section.text && (
                <p className="m-0 whitespace-pre-wrap break-words px-1 text-secondary text-text-sub-600">
                  {section.text}
                </p>
              )}
              {section.properties.length > 0 && (
                <div className="flex flex-col gap-[2px]">
                  {section.properties.map((property, index) => {
                    const liveTotp = resolveTotpProperty(section.id, index, property)
                    const rowLabel = liveTotp ? liveTotp.label : property.label
                    const copyValue = liveTotp?.code ?? property.value
                    const canCopy = liveTotp ? liveTotp.code !== null : property.copyable
                    const expiring =
                      liveTotp?.remainingSeconds !== null &&
                      liveTotp?.remainingSeconds !== undefined &&
                      liveTotp.remainingSeconds <= TOTP_EXPIRING_THRESHOLD_SECONDS

                    return (
                      <PropertyRow
                        key={index}
                        id={`${section.id}-${index}`}
                        label={rowLabel}
                      >
                        {(labelId) => (
                          <PropertyValue wrap>
                            {liveTotp && liveTotp.remainingSeconds !== null ? (
                              <span
                                data-selectable
                                data-totp-peek-row
                                aria-labelledby={labelId}
                                className="inline-flex min-w-0 flex-1 items-center gap-1.5 tabular-nums"
                              >
                                <span
                                  data-totp-peek-code
                                  className="mono font-medium text-text-strong-950"
                                >
                                  {liveTotp.formatted}
                                </span>
                                <span
                                  data-totp-countdown
                                  data-expiring={expiring ? '' : undefined}
                                  className={
                                    expiring
                                      ? 'rounded-chip-sm bg-error-tint px-1 py-0.5 text-micro font-semibold text-error-text'
                                      : 'text-micro text-text-soft-400'
                                  }
                                >
                                  {`${liveTotp.remainingSeconds}s`}
                                </span>
                              </span>
                            ) : (
                              <span
                                data-selectable
                                aria-labelledby={labelId}
                                className="min-w-0 flex-1 whitespace-pre-wrap break-words"
                              >
                                {liveTotp ? liveTotp.formatted : property.value}
                              </span>
                            )}
                            <span className="flex shrink-0 items-center gap-0.5">
                              {canCopy && (
                                <IconButton
                                  size="3xsmall"
                                  label={t('raccoon.pluginPanel.copyProperty', {
                                    label: rowLabel,
                                  })}
                                  icon={<CopyIcon className="size-3.5" />}
                                  onClick={() => effect(clip.write(copyValue))}
                                />
                              )}
                              {property.href && (
                                <IconButton
                                  size="3xsmall"
                                  label={t('raccoon.pluginPanel.openProperty', {
                                    label: rowLabel,
                                  })}
                                  icon={<ExternalLinkIcon className="size-3.5" />}
                                  onClick={() =>
                                    effect(
                                      invoke('external_url_open', { url: property.href }),
                                    )
                                  }
                                />
                              )}
                            </span>
                          </PropertyValue>
                        )}
                      </PropertyRow>
                    )
                  })}
                </div>
              )}
              {section.fields.length > 0 && (
                <div className="flex flex-col gap-stack-md">
                  {section.fields.map((field) =>
                    field.type === 'select' ? (
                      <Select
                        key={field.id}
                        size="xsmall"
                        label={field.label}
                        options={field.options}
                        value={values[field.id] ?? ''}
                        disabled={busy}
                        onChange={(value) =>
                          setValues((current) => ({ ...current, [field.id]: value }))
                        }
                      />
                    ) : field.type === 'textarea' ? (
                      <Textarea
                        key={field.id}
                        label={field.label}
                        maxLength={field.maxLength}
                        value={values[field.id] ?? ''}
                        disabled={busy}
                        onChange={(event) =>
                          setValues((current) => ({
                            ...current,
                            [field.id]: event.target.value,
                          }))
                        }
                      />
                    ) : (
                      <Input
                        key={field.id}
                        inputSize="xsmall"
                        label={field.label}
                        type={field.type}
                        secret={field.type === 'password'}
                        maxLength={field.maxLength}
                        required={field.required}
                        value={values[field.id] ?? ''}
                        disabled={busy}
                        onChange={(event) =>
                          setValues((current) => ({
                            ...current,
                            [field.id]: event.target.value,
                          }))
                        }
                      />
                    ),
                  )}
                </div>
              )}
              {section.actions.some((action) => action.placement === 'body') && (
                <div className="flex flex-wrap gap-2">
                  {buttons(
                    section.actions.filter((action) => action.placement === 'body'),
                  )}
                </div>
              )}
            </PeekSection>
          ))}
        </PropertySheet>
      </PeekBody>
      {view.actions.length > 0 && (
        <div
          data-plugin-footer
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-stroke-soft-200 p-inset"
        >
          {buttons(view.actions)}
        </div>
      )}
    </div>
  )
}
