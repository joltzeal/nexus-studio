import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, DialogModal, Input, Popover } from '@proxyshard/shardx-ui-kit'
import type {
  BrowserConnection,
  BrowserProxyEntry,
  WindowSettings,
} from '@nexus/contracts/browser'
import {
  ProxyChoiceList,
  usePoolProxyLabel,
} from '../../features/manage-profiles/ui/ProxyChoiceList'
import { useProxyOptions } from '../../features/manage-profiles/ui/ProxySelect'
import { ChevronDownIcon } from '../../shared/icons'
import { useT, type T } from '../../shared/i18n'
import { FieldGroup } from '../../shared/ui/FieldGroup'
import { SelectField } from '../../shared/ui/SelectField'
import { workspace } from '../store'
import { templateProxyChoice } from './proxy'
import { contextProblem, profileBatchApi, type ProfileBatchContext } from './api'
import {
  batchError,
  MAX_BATCH_PROFILES,
  ProfileBatchController,
  prepareProfileBatch,
  type ProfileBatchItem,
  type ProfileBatchStatus,
  type ProfileBatchTarget,
} from './controller'
import {
  buildBatchTemplate,
  initialBatchFields,
  type ProfileBatchFields,
} from './template'

export type ProfileBatchDialogProps = {
  open: boolean
  onOpenChange(open: boolean): void
  targets: readonly ProfileBatchTarget[]
  defaultConnectionId?: string | null
  settings?: Partial<WindowSettings>
  onBind(targetId: string, profileId: string): Promise<void>
  onResults?(items: readonly ProfileBatchItem[]): void | Promise<void>
}

function statusText(status: ProfileBatchStatus, t: T): string {
  switch (status) {
    case 'pending':
      return t('raccoon.batchDialog.statusPending')
    case 'creating':
      return t('raccoon.batchDialog.statusCreating')
    case 'binding':
      return t('raccoon.batchDialog.statusAssigning')
    case 'complete':
      return t('raccoon.batchDialog.statusComplete')
    case 'create_failed':
      return t('raccoon.batchDialog.statusCreateFailed')
    case 'uncertain':
      return t('raccoon.batchDialog.statusUncertain')
    case 'binding_failed':
      return t('raccoon.batchDialog.statusAssignFailed')
  }
}

function BatchProxyField({
  value,
  proxies,
  template,
  manual,
  pool,
  onChange,
}: {
  value: string
  proxies: BrowserProxyEntry[]
  template: boolean
  manual: boolean
  pool: boolean
  onChange: (value: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const poolLabel = usePoolProxyLabel(value)
  const label = t('raccoon.batchDialog.proxyForAll')
  const selected = proxies.find((item) => item.id === value)
  const display =
    poolLabel ??
    (value === '__template'
      ? t('raccoon.batchDialog.usePresetProxy')
      : selected
        ? selected.name || `${selected.host}:${selected.port}`
        : value
          ? t('raccoon.profileDetails.proxyUnavailable')
          : t('raccoon.batchDialog.chooseProxy'))
  return (
    <FieldGroup label={label}>
      {(labelId) => (
        <>
          <Button
            ref={anchor}
            size="xsmall"
            mode="stroke"
            variant="neutral"
            className="w-full min-w-0 justify-between"
            aria-labelledby={labelId}
            aria-describedby={`${labelId}-value`}
            aria-expanded={open}
            rightIcon={<ChevronDownIcon className="size-3.5" />}
            onClick={() => setOpen((current) => !current)}
          >
            <span id={`${labelId}-value`} className="truncate">
              {display}
            </span>
          </Button>
          <Popover
            open={open}
            onOpenChange={setOpen}
            anchorRef={anchor}
            align="start"
            aria-label={label}
            className="w-[360px] p-0"
          >
            {open && (
              <BatchProxyChoiceList
                pool={pool}
                label={label}
                value={value}
                template={template}
                proxies={proxies}
                manual={manual}
                onPick={(next) => {
                  onChange(next)
                  setOpen(false)
                  anchor.current?.focus()
                }}
              />
            )}
          </Popover>
        </>
      )}
    </FieldGroup>
  )
}

function BatchProxyChoiceList({
  pool,
  label,
  value,
  template,
  proxies,
  manual,
  onPick,
}: {
  pool: boolean
  label: string
  value: string
  template: boolean
  proxies: BrowserProxyEntry[]
  manual: boolean
  onPick: (next: string) => void
}) {
  const t = useT()
  const baseOptions = useProxyOptions(proxies)
  const options = [
    ...(template
      ? [{ value: '__template', label: t('raccoon.batchDialog.usePresetProxy') }]
      : []),
    ...baseOptions.map((option) => (manual ? option : { ...option, disabled: true })),
  ]
  return (
    <ProxyChoiceList
      allowPool={pool}
      label={label}
      value={value}
      options={options}
      onChange={onPick}
    />
  )
}

/** Mounting a fresh session captures the caller's selected target set. */
export function ProfileBatchDialog(props: ProfileBatchDialogProps) {
  return props.open ? <BatchSession {...props} /> : null
}

function BatchSession(props: ProfileBatchDialogProps) {
  const t = useT()
  const [targets] = useState(() => props.targets.map((target) => ({ ...target })))
  const [connections, setConnections] = useState<BrowserConnection[]>([])
  const [connectionId, setConnectionId] = useState(
    props.defaultConnectionId ?? workspace.state.connectionId ?? '',
  )
  const [context, setContext] = useState<ProfileBatchContext | null>(null)
  const [fields, setFields] = useState<ProfileBatchFields | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [items, setItems] = useState<readonly ProfileBatchItem[] | null>(null)
  const [selected, setSelected] = useState(
    () => new Set(targets.map((target) => target.id)),
  )
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const job = useRef<ProfileBatchController | null>(null)
  const running = useRef(false)
  const reportAttempt = useRef(0)
  const mounted = useRef(true)
  const fieldsConnection = useRef<string | null>(null)
  const callbacks = useRef(props)
  callbacks.current = props

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      job.current?.stopAfterCurrent()
    }
  }, [])

  useEffect(() => {
    let current = true
    setLoading(true)
    setError(null)
    void profileBatchApi.connections().then(
      (rows) => {
        if (!current) return
        setConnections(rows)
        setConnectionId((id) =>
          rows.some((row) => row.id === id)
            ? id
            : (rows.find(
                (row) => row.enabled && row.scopeConfirmed && row.capabilities.create,
              )?.id ??
              rows[0]?.id ??
              ''),
        )
        setLoading(false)
        if (!rows.length) {
          setLoading(false)
          setError(t('raccoon.batchDialog.noWorkspaceError'))
        }
      },
      (cause: unknown) => {
        if (current) {
          setLoading(false)
          setError(batchError(cause))
        }
      },
    )
    return () => {
      current = false
    }
  }, [attempt, t])

  useEffect(() => {
    const connection = connections.find((row) => row.id === connectionId)
    if (!connection || job.current) return
    let current = true
    setLoading(true)
    setError(null)
    setContext(null)
    void profileBatchApi.context(connection).then(
      (value) => {
        if (!current) return
        setContext(value)
        setFields((previous) =>
          fieldsConnection.current === connection.id && previous
            ? previous
            : initialBatchFields(value),
        )
        fieldsConnection.current = connection.id
        setLoading(false)
      },
      (cause: unknown) => {
        if (current) {
          setLoading(false)
          setError(batchError(cause))
        }
      },
    )
    return () => {
      current = false
    }
  }, [connections, connectionId])

  const patch = (changes: Partial<ProfileBatchFields>) =>
    setFields((current) => (current ? { ...current, ...changes } : null))
  const completed = items?.filter((item) => item.status === 'complete').length ?? 0
  const problem =
    targets.length < 1 || targets.length > MAX_BATCH_PROFILES
      ? t('raccoon.batchDialog.batchLimitError', {
          max: MAX_BATCH_PROFILES,
          n: targets.length,
        })
      : context
        ? contextProblem(context)
        : null

  async function report(controller: ProfileBatchController) {
    const currentAttempt = ++reportAttempt.current
    try {
      await callbacks.current.onResults?.(controller.items)
      if (mounted.current && currentAttempt === reportAttempt.current)
        setRefreshError(null)
    } catch (cause) {
      if (mounted.current && currentAttempt === reportAttempt.current)
        setRefreshError(
          t('raccoon.batchDialog.refreshResultsFailed', { detail: batchError(cause) }),
        )
    }
  }

  async function run() {
    if (running.current || (!job.current && (!context || !fields || problem))) return
    running.current = true
    setBusy(true)
    setStopping(false)
    setError(null)
    setRefreshError(null)
    try {
      let controller = job.current
      if (!controller) {
        if (!context || !fields) return
        let template = buildBatchTemplate(context, fields, callbacks.current.settings)
        if (
          context.connection.providerId === 'aliasmode' &&
          fields.kernelVersion === '__latest' &&
          context.aliasKernels[fields.aliasEngine].length === 0
        ) {
          const ensuredVersion = await profileBatchApi.ensureAliasKernel(
            fields.aliasEngine,
          )
          if (!mounted.current) return
          template = { ...template, kernelVersion: ensuredVersion }
        }
        controller = await prepareProfileBatch(
          {
            connection: context.connection,
            targets,
            namePrefix: fields.namePrefix,
            template,
          },
          {
            checkConnection: (connection, operationId) =>
              profileBatchApi.checkConnection(connection, operationId),
            create: (input) => profileBatchApi.create(input),
            operationStatus: (id) => profileBatchApi.operationStatus(id),
            reconcile: (id) => profileBatchApi.reconcile(id),
            onBind: (targetId, profileId) =>
              callbacks.current.onBind(targetId, profileId),
          },
          async () => {
            const fresh = await profileBatchApi.context(context.connection)
            const blocked = contextProblem(fresh)
            if (blocked) throw new Error(blocked)
            return fresh.profiles
          },
          () => mounted.current,
        )
        if (!controller || !mounted.current) return
        job.current = controller
        if (mounted.current) setItems(controller.items)
      }
      await controller.run((next) => {
        if (!mounted.current) return
        setItems(next)
        const done = new Set(
          next.filter((item) => item.status === 'complete').map((item) => item.targetId),
        )
        setSelected((current) => new Set([...current].filter((id) => !done.has(id))))
      }, selected)
      void report(controller)
    } catch (cause) {
      if (mounted.current) setError(batchError(cause))
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function chooseTemplate(id: string) {
    const source = context?.profiles.find((profile) => profile.id === id)
    if (!source) {
      if (context) setFields(initialBatchFields(context))
      return
    }
    patch({
      templateId: id,
      fingerprintId: '',
      groupId: source.groupId ?? '',
      proxyId: templateProxyChoice(source),
      note: source.settings.note,
      geoip: source.settings.geoip,
      timezone: source.settings.timezone,
      locale: source.settings.locale,
      viewport: source.settings.viewport,
      startUrl: source.settings.startUrl,
      kernelVersion: source.kernelVersion ?? fields?.kernelVersion ?? '',
      aliasEngine: source.settings.aliasEngine === 'firefox' ? 'firefox' : 'chromium',
    })
  }

  const connection = context?.connection
  return (
    <DialogModal
      open
      title={t('raccoon.batchDialog.title')}
      size="lg"
      subtitle={
        items
          ? stopping && busy
            ? t('raccoon.batchDialog.progressStopping', {
                done: completed,
                total: items.length,
              })
            : t('raccoon.batchDialog.progressCount', {
                done: completed,
                total: items.length,
              })
          : targets.length === 1
            ? t('raccoon.batchDialog.subtitleOne')
            : t('raccoon.batchDialog.subtitleMany', { n: targets.length })
      }
      showClose={!busy}
      onOpenChange={(open) => {
        if (!running.current) props.onOpenChange(open)
      }}
      footer={
        busy ? (
          <>
            <span className="mr-auto text-help text-text-sub-600" role="status">
              {stopping
                ? t('raccoon.batchDialog.finishingCurrent')
                : t('raccoon.batchDialog.runningBatch')}
            </span>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={stopping}
              onClick={() => {
                job.current?.stopAfterCurrent()
                setStopping(true)
              }}
            >
              {t('raccoon.batchDialog.stopAfterCurrent')}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              onClick={() => props.onOpenChange(false)}
            >
              {t('windowControls.close')}
            </Button>
            {refreshError && job.current ? (
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                onClick={() => {
                  if (job.current) void report(job.current)
                }}
              >
                {t('raccoon.batchDialog.refreshResults')}
              </Button>
            ) : null}
            {!items || completed < items.length ? (
              <Button
                size="xsmall"
                disabled={
                  loading ||
                  !!problem ||
                  (!items && !fields) ||
                  (items !== null && selected.size === 0)
                }
                onClick={() => void run()}
              >
                {items
                  ? t('raccoon.batchDialog.retrySelected')
                  : targets.length === 1
                    ? t('raccoon.batchDialog.createOne')
                    : t('raccoon.batchDialog.createMany', { n: targets.length })}
              </Button>
            ) : null}
          </>
        )
      }
    >
      <div className="flex flex-col gap-4 py-4">
        {error || problem ? (
          <p className="m-0 text-help text-error-text" role="alert">
            {error ?? problem}
          </p>
        ) : null}
        {error && !items ? (
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t('raccoon.batchDialog.reloadContext')}
          </Button>
        ) : null}
        {loading && !items ? (
          <p className="m-0 text-help" role="status">
            {t('raccoon.batchDialog.readingWorkspace')}
          </p>
        ) : null}
        {!items ? (
          <fieldset
            disabled={busy || loading}
            className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
          >
            <p
              className="m-0 max-h-[96px] overflow-auto text-help text-text-sub-600"
              aria-label={t('raccoon.batchDialog.targetsAria')}
            >
              {targets.map((target) => target.name).join(', ')}
            </p>
            <SelectField
              label="Workspace"
              value={connectionId}
              options={connections.map((row) => ({
                value: row.id,
                label: row.name,
                hint: row.providerId,
              }))}
              onChange={(id) => {
                setConnectionId(id)
                setFields(null)
              }}
            />
            {context && fields ? (
              <>
                <SelectField
                  label={t('raccoon.batchDialog.sharedPresetLabel')}
                  value={fields.templateId}
                  options={[
                    { value: '', label: t('raccoon.batchDialog.freshConfig') },
                    ...context.profiles.map((profile) => ({
                      value: profile.id,
                      label: profile.name,
                    })),
                  ]}
                  onChange={chooseTemplate}
                />
                <Input
                  label={t('raccoon.batchDialog.namePrefixLabel')}
                  inputSize="xsmall"
                  maxLength={36}
                  placeholder={t('raccoon.batchDialog.namePrefixPlaceholder')}
                  value={fields.namePrefix}
                  onChange={(event) => patch({ namePrefix: event.target.value })}
                />
                <div className="grid grid-cols-2 gap-3">
                  <SelectField
                    label="Folder"
                    value={fields.groupId}
                    options={[
                      { value: '', label: t('peek.noFolder') },
                      ...context.folders.map((folder) => ({
                        value: folder.id,
                        label: folder.name,
                      })),
                    ]}
                    onChange={(groupId) => patch({ groupId })}
                  />
                  <BatchProxyField
                    key={connectionId}
                    value={fields.proxyId}
                    proxies={context.proxies}
                    template={!!fields.templateId}
                    manual={
                      !!connection?.capabilities.manualProxy &&
                      context.probe.capabilities.manualProxy
                    }
                    pool={
                      !!connection?.capabilities.proxyPlugin &&
                      context.probe.capabilities.proxyPlugin
                    }
                    onChange={(proxyId) => patch({ proxyId })}
                  />
                </div>
                {connection?.providerId === 'shardbrowser' ? (
                  <SelectField
                    label={t('raccoon.batchDialog.browserFingerprint')}
                    value={fields.fingerprintId}
                    options={[
                      ...(fields.templateId
                        ? [
                            {
                              value: '',
                              label: t('raccoon.batchDialog.useSourceFingerprint'),
                            },
                          ]
                        : []),
                      ...context.fingerprints.map((entry) => ({
                        value: entry.id,
                        label: entry.label,
                        hint: entry.gpu,
                      })),
                    ]}
                    onChange={(fingerprintId) => patch({ fingerprintId })}
                  />
                ) : null}
                {connection?.providerId === 'aliasmode' ? (
                  <SelectField
                    label={t('raccoon.batchDialog.aliasEngine')}
                    value={fields.aliasEngine}
                    options={[
                      { value: 'chromium', label: 'Chromium' },
                      { value: 'firefox', label: 'Firefox' },
                    ]}
                    onChange={(aliasEngine) =>
                      patch({ aliasEngine, kernelVersion: '__latest' })
                    }
                  />
                ) : null}
                {connection?.providerId === 'cloakbrowser' ||
                connection?.providerId === 'shardbrowser' ||
                connection?.providerId === 'aliasmode' ||
                connection?.providerId === 'camoufox' ? (
                  <SelectField
                    label={t('raccoon.profileDetails.engineVersion')}
                    value={fields.kernelVersion}
                    options={[
                      ...(connection.providerId !== 'shardbrowser' &&
                      connection.providerId !== 'camoufox'
                        ? [{ value: '__latest', label: t('raccoon.form.latestStable') }]
                        : []),
                      ...(connection.providerId === 'aliasmode'
                        ? context.aliasKernels[fields.aliasEngine]
                        : context.kernels
                      ).map((version) => ({ value: version, label: version })),
                    ]}
                    onChange={(kernelVersion) => patch({ kernelVersion })}
                  />
                ) : connection?.providerId === 'bitbrowser' &&
                  context.probe.capabilities.kernelSelection ? (
                  <Input
                    label={t('raccoon.batchDialog.vendorEngineVersion')}
                    inputSize="xsmall"
                    placeholder={t('raccoon.batchDialog.vendorEnginePlaceholder')}
                    value={fields.kernelVersion}
                    onChange={(event) => patch({ kernelVersion: event.target.value })}
                  />
                ) : null}
                {context.warning ? (
                  <p className="m-0 text-help text-warning-text">{context.warning}</p>
                ) : null}
                <Input
                  label={t('peek.notes')}
                  inputSize="xsmall"
                  maxLength={120}
                  value={fields.note}
                  onChange={(event) => patch({ note: event.target.value })}
                />
                {connection?.capabilities.geoip && context.probe.capabilities.geoip ? (
                  <Checkbox
                    label={t('raccoon.batchDialog.matchGeoFromProxy')}
                    checked={fields.geoip}
                    onCheckedChange={(geoip) => patch({ geoip })}
                  />
                ) : null}
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label={t('inlineEditor.timezoneLabel')}
                    inputSize="xsmall"
                    placeholder={t('raccoon.bitForm.auto')}
                    value={fields.timezone}
                    onChange={(event) => patch({ timezone: event.target.value })}
                  />
                  <Input
                    label={t('inlineEditor.languageLabel')}
                    inputSize="xsmall"
                    placeholder={t('raccoon.bitForm.auto')}
                    value={fields.locale}
                    onChange={(event) => patch({ locale: event.target.value })}
                  />
                </div>
                <SelectField
                  label={t('raccoon.form.windowSize')}
                  value={fields.viewport}
                  options={[
                    { value: 'default', label: t('raccoon.bitForm.default') },
                    { value: '1440x900', label: '1440 × 900' },
                    { value: '1920x1080', label: '1920 × 1080' },
                  ]}
                  onChange={(viewport) => patch({ viewport })}
                />
                <Input
                  label={t('raccoon.form.startUrl')}
                  inputSize="xsmall"
                  inputMode="url"
                  value={fields.startUrl}
                  onChange={(event) => patch({ startUrl: event.target.value })}
                />
                {connection?.providerId === 'cloakbrowser' &&
                fields.templateId &&
                (() => {
                  const source = context.profiles.find(
                    (profile) => profile.id === fields.templateId,
                  )
                  const count = source?.settings.cloakbrowser
                    ? Object.keys(source.settings.cloakbrowser).length
                    : 0
                  return source && count > 0 ? (
                    <p className="m-0 text-help text-text-sub-600">
                      {t('raccoon.batchDialog.cloakInheritedNote', {
                        name: source.name,
                        count,
                      })}
                    </p>
                  ) : null
                })()}
                <p className="m-0 text-help text-text-sub-600">
                  {t('raccoon.batchDialog.batchSummaryNote')}
                </p>
              </>
            ) : null}
          </fieldset>
        ) : (
          <div className="overflow-x-auto">
            <table
              className="w-full text-left text-secondary"
              aria-label={t('raccoon.batchDialog.resultsTableAria')}
            >
              <thead>
                <tr className="border-b border-stroke-soft-200">
                  <th className="p-2">{t('sync.retry')}</th>
                  <th className="p-2">{t('raccoon.batchDialog.colTarget')}</th>
                  <th className="p-2">Profile</th>
                  <th className="p-2">{t('team.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.targetId}
                    className="border-b border-stroke-soft-200 align-top"
                  >
                    <td className="p-2">
                      <Checkbox
                        aria-label={t('raccoon.batchDialog.selectIncompleteAria', {
                          name: item.targetName,
                        })}
                        disabled={busy || item.status === 'complete'}
                        checked={selected.has(item.targetId)}
                        onCheckedChange={(checked) =>
                          setSelected((current) => {
                            const next = new Set(current)
                            if (checked) next.add(item.targetId)
                            else next.delete(item.targetId)
                            return next
                          })
                        }
                      />
                    </td>
                    <td className="max-w-[160px] break-words p-2">{item.targetName}</td>
                    <td className="max-w-[192px] break-words p-2">
                      {item.name}
                      {item.profileId ? (
                        <span className="block text-help text-text-soft-400">
                          {item.profileId}
                        </span>
                      ) : null}
                    </td>
                    <td className="max-w-[224px] break-words p-2">
                      <span>{statusText(item.status, t)}</span>
                      {item.error ? (
                        <p className="m-0 mt-1 text-help text-error-text">{item.error}</p>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {refreshError ? (
          <p className="m-0 text-help text-error-text" role="alert">
            {refreshError}
          </p>
        ) : null}
      </div>
    </DialogModal>
  )
}
