import { useEffect, useMemo, useState } from 'react'
import {
  Button,
  Checkbox,
  DialogModal,
  Input,
  useLatched,
} from '@proxyshard/shardx-ui-kit'
import type {
  BrowserConnection,
  BrowserConnectionProbe,
  BrowserWindow,
  CopyPlan,
} from '@nexus/contracts/browser'
import {
  nativeApi,
  type CloakKernelStatus,
  type KernelStatus,
  type NativeFolder,
} from '../api'
import { useWorkspace, workspace } from '../store'
import { SelectField } from '../../shared/ui/SelectField'
import { useT, type T } from '../../shared/i18n'
import { useDialogLife } from '../../shared/lib/useDialogLife'
import { toast } from '../../shared/model/toast'
import { useProfileUi } from '../../entities/profile'
import { selectNativeWorkspace } from '../workspace-nav'
import { executeNativeProfileCopy, prepareNativeProfileCopy } from './api'
import { useProfileCopy } from './store'

type CopyDisposition = CopyPlan['fields'][number]['disposition']

const DISPOSITION_CLASS: Record<CopyDisposition, string> = {
  direct: 'text-text-sub-600',
  transformed: 'text-text-sub-600',
  regenerated: 'text-primary-base',
  deferred: 'text-text-soft-400',
  unsupported: 'text-error-text',
}

function dispositionLabel(t: T, disposition: CopyDisposition): string {
  switch (disposition) {
    case 'direct':
      return t('raccoon.copyDialog.dispositionDirect')
    case 'transformed':
      return t('raccoon.copyDialog.dispositionTransformed')
    case 'regenerated':
      return t('raccoon.copyDialog.dispositionRegenerated')
    case 'deferred':
      return t('raccoon.copyDialog.dispositionDeferred')
    case 'unsupported':
      return t('raccoon.copyDialog.dispositionUnsupported')
  }
}

function messageOf(cause: unknown, fallback: string): string {
  if (cause instanceof Error) return cause.message
  return typeof cause === 'string' ? cause : fallback
}

function sourceProblem(t: T, source: BrowserWindow | undefined): string | null {
  if (!source) return t('raccoon.copyDialog.errSourceMissing')
  if (source.protected) return t('raccoon.presets.removePasswordFirst')
  if (source.providerId !== 'cloakbrowser' && source.providerId !== 'shardbrowser')
    return t('raccoon.copyDialog.errSourceProvider')
  if (source.state !== 'stopped') return t('raccoon.copyDialog.errSourceNotStopped')
  if (source.proxyMode === 'provider') return t('raccoon.copyDialog.errProviderProxy')
  if (workspace.state.busy.has(source.id)) return t('raccoon.rowActions.busy')
  return null
}

function targetProblem(
  t: T,
  target: BrowserConnection | undefined,
  probe: BrowserConnectionProbe | null,
  loading: boolean,
  error: string | null,
  kernels: string[],
  cloakActivationMissing: boolean,
): string | null {
  if (!target) return t('raccoon.copyDialog.errEnableManagedWorkspace')
  if (!target.scopeConfirmed) return t('raccoon.copyDialog.errConfirmScope')
  if (loading) return t('raccoon.copyDialog.loadingTargetWorkspace')
  if (error) return error
  if (probe && !probe.connected)
    return probe.message || t('raccoon.copyDialog.errTargetUnavailable')
  if (probe && (!probe.scopeId || probe.scopeId !== target.scopeId))
    return t('raccoon.copyDialog.errScopeChanged')
  if (probe && !probe.capabilities.create)
    return t('raccoon.copyDialog.errTargetNoCreate')
  if (cloakActivationMissing)
    return t('raccoon.copyDialog.errCloakActivationRequired')
  if (kernels.length === 0) return t('raccoon.otherForm.downloadInLabFirst')
  return null
}

export function NativeProfileCopyDialog() {
  const sourceId = useProfileCopy((s) => s.sourceId)
  const life = useDialogLife(sourceId != null)
  const shown = useLatched(sourceId)
  if (!life.mounted || !shown) return null
  return (
    <ProfileCopyDialogBody key={life.session} sourceId={shown} open={sourceId != null} />
  )
}

function ProfileCopyDialogBody({ sourceId, open }: { sourceId: string; open: boolean }) {
  const t = useT()
  const close = useProfileCopy((s) => s.close)
  const state = useWorkspace()
  const source = state.profiles.find((row) => row.id === sourceId)
  const targets = useMemo(
    () =>
      state.connections.filter(
        (row) =>
          (row.providerId === 'shardbrowser' || row.providerId === 'cloakbrowser') &&
          row.enabled,
      ),
    [state.connections],
  )
  const sourceFolder = source
    ? state.folders.find((folder) => folder.id === source.groupId)
    : undefined
  const [targetId, setTargetId] = useState(() => {
    const sourceConnectionId = source?.connectionId ?? state.connectionId
    const other = targets.find((row) => row.id !== sourceConnectionId)
    const same = targets.find((row) => row.id === state.connectionId)
    return other?.id ?? same?.id ?? targets[0]?.id ?? ''
  })
  const [folders, setFolders] = useState<NativeFolder[]>([])
  const [kernels, setKernels] = useState<string[]>([])
  const [kernelVersion, setKernelVersion] = useState('')
  const [probe, setProbe] = useState<BrowserConnectionProbe | null>(null)
  const [cloakActivationMissing, setCloakActivationMissing] = useState(false)
  const [contextLoading, setContextLoading] = useState(false)
  const [contextError, setContextError] = useState<string | null>(null)
  const [folderChoice, setFolderChoice] = useState(sourceFolder ? 'recreate' : 'root')
  const [name, setName] = useState('')
  const [includeCookies, setIncludeCookies] = useState(false)
  const [plan, setPlan] = useState<CopyPlan | null>(null)
  const [created, setCreated] = useState<BrowserWindow | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const target = targets.find((row) => row.id === targetId)
  const targetProvider = target?.providerId

  useEffect(() => {
    if (!targetId || !targetProvider) {
      setFolders([])
      setKernels([])
      setProbe(null)
      setCloakActivationMissing(false)
      setKernelVersion('')
      return
    }
    let active = true
    setContextLoading(true)
    setContextError(null)
    setProbe(null)
    setCloakActivationMissing(false)
    const kernelCall =
      targetProvider === 'cloakbrowser'
        ? nativeApi.call('kernel_status')
        : nativeApi.call('shardbrowser_kernel_status')
    void Promise.all([
      nativeApi.call('browser_folder_list', { connectionId: targetId }),
      kernelCall,
      nativeApi.call('browser_connection_probe', { id: targetId }),
    ])
      .then(([folderRows, statusValue, probeValue]) => {
        if (!active) return
        const rows = folderRows as NativeFolder[]
        const versions =
          targetProvider === 'cloakbrowser'
            ? (statusValue as CloakKernelStatus).installed.map((item) => item.version)
            : (statusValue as KernelStatus).installed.map((item) => item.version)
        if (targetProvider === 'cloakbrowser') {
          setCloakActivationMissing(
            !(statusValue as CloakKernelStatus).activationConfigured,
          )
        }
        setFolders(rows)
        setKernels(versions)
        setProbe(probeValue as BrowserConnectionProbe)
        setKernelVersion((current) =>
          versions.includes(current) ? current : (versions[0] ?? ''),
        )
      })
      .catch((cause) => {
        if (!active) return
        setFolders([])
        setKernels([])
        setProbe(null)
        setCloakActivationMissing(false)
        setKernelVersion('')
        setContextError(messageOf(cause, t('raccoon.copyDialog.errCopyFailed')))
      })
      .finally(() => {
        if (active) setContextLoading(false)
      })
    return () => {
      active = false
    }
  }, [t, targetId, targetProvider])

  const problem =
    sourceProblem(t, source) ??
    targetProblem(
      t,
      target,
      probe,
      contextLoading,
      contextError,
      kernels,
      cloakActivationMissing,
    )
  const locked = busy || plan != null || created != null

  const resetPlan = () => {
    setPlan(null)
    setCreated(null)
    setError(null)
  }

  const prepare = async () => {
    if (problem || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await prepareNativeProfileCopy({
        sourceId,
        targetConnectionId: targetId,
        options: {
          name: name.trim() || null,
          folderId: folderChoice.startsWith('folder:')
            ? folderChoice.slice('folder:'.length)
            : null,
          recreateFolder: folderChoice === 'recreate',
          includeCookies,
          kernelVersion: kernelVersion || null,
        },
      })
      setPlan(next)
    } catch (cause) {
      setError(messageOf(cause, t('raccoon.copyDialog.errCopyFailed')))
    } finally {
      setBusy(false)
    }
  }

  const create = async () => {
    if (!plan || busy) return
    setBusy(true)
    setError(null)
    try {
      const profile = await executeNativeProfileCopy({ planId: plan.planId })
      setCreated(profile)
      toast.saved(
        t('raccoon.copyDialog.createdToast', {
          workspace: plan.target.connectionName,
          name: profile.name,
        }),
      )
      if (workspace.state.connectionId === profile.connectionId) {
        await workspace.refresh().catch(() => {})
      }
    } catch (cause) {
      setError(messageOf(cause, t('raccoon.copyDialog.errCopyFailed')))
    } finally {
      setBusy(false)
    }
  }

  const showCreated = async () => {
    if (!created || busy) return
    setBusy(true)
    setError(null)
    try {
      const switched = await selectNativeWorkspace(created.connectionId, {
        section: 'profiles',
      })
      if (!switched) return
      useProfileUi.getState().openPeek(created.id)
      close()
    } catch (cause) {
      setError(messageOf(cause, t('raccoon.copyDialog.errCopyFailed')))
    } finally {
      setBusy(false)
    }
  }

  const folderOptions = [
    { value: 'root', label: t('raccoon.copyDialog.rootFolderOption') },
    ...(sourceFolder
      ? [
          {
            value: 'recreate',
            label: t('raccoon.copyDialog.recreateFolderOption', {
              name: sourceFolder.name,
            }),
          },
        ]
      : []),
    ...folders.map((folder) => ({
      value: `folder:${folder.id}`,
      label: t('raccoon.copyDialog.existingFolderOption', { name: folder.name }),
    })),
  ]
  const kernelOptions = kernels.map((version) => ({ value: version, label: version }))

  const footer = created ? (
    <>
      <p className="mr-auto m-0 text-help text-text-sub-600" role="status">
        {t('raccoon.copyDialog.createdStatus', { name: created.name })}
      </p>
      <Button size="xsmall" mode="stroke" variant="neutral" onClick={close}>
        {t('raccoon.copyDialog.close')}
      </Button>
      {created.connectionId !== state.connectionId ? (
        <Button size="xsmall" isLoading={busy} onClick={() => void showCreated()}>
          {t('raccoon.copyDialog.switchAndView')}
        </Button>
      ) : null}
    </>
  ) : plan ? (
    <>
      <p className="mr-auto m-0 text-help text-text-sub-600">
        {t('raccoon.copyDialog.planFooterHint')}
      </p>
      <Button
        size="xsmall"
        mode="stroke"
        variant="neutral"
        disabled={busy}
        onClick={() => {
          setPlan(null)
          setError(null)
        }}
      >
        {t('raccoon.copyDialog.backToEdit')}
      </Button>
      <Button size="xsmall" isLoading={busy} onClick={() => void create()}>
        {t('raccoon.copyDialog.createTarget')}
      </Button>
    </>
  ) : (
    <>
      <p className="mr-auto m-0 text-help text-text-sub-600">
        {t('raccoon.copyDialog.formFooterHint')}
      </p>
      <Button size="xsmall" mode="stroke" variant="neutral" onClick={close}>
        {t('raccoon.copyDialog.cancel')}
      </Button>
      <Button
        size="xsmall"
        isLoading={busy}
        disabled={!!problem || !targetId}
        onClick={() => void prepare()}
      >
        {t('raccoon.copyDialog.preparePlan')}
      </Button>
    </>
  )

  return (
    <DialogModal
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
      title={t('raccoon.copyDialog.title')}
      subtitle={t('raccoon.copyDialog.subtitle')}
      size="lg"
      showClose={!busy}
      footer={footer}
    >
      <div className="flex flex-col gap-4 py-4">
        {created ? (
          <CreatedSummary created={created} plan={plan} />
        ) : plan ? (
          <PlanPreview plan={plan} />
        ) : source ? (
          <>
            <SourceSummary source={source} folder={sourceFolder} />
            <SelectField
              label={t('raccoon.copyDialog.targetWorkspace')}
              value={targetId}
              options={targets.map((row) => ({
                value: row.id,
                label: row.name,
                hint: row.scopeConfirmed
                  ? t('raccoon.copyDialog.scopeConfirmed')
                  : t('raccoon.copyDialog.scopePending'),
              }))}
              onChange={(value) => {
                resetPlan()
                setTargetId(value)
                setFolderChoice((prev) =>
                  prev.startsWith('folder:') ? (sourceFolder ? 'recreate' : 'root') : prev,
                )
              }}
              disabled={locked || targets.length === 0}
              isSearchable={targets.length > 6}
            />
            <Input
              label={t('raccoon.copyDialog.targetName')}
              value={name}
              placeholder={t('raccoon.copyDialog.copyNamePlaceholder', {
                name: source.name,
              })}
              hint={t('raccoon.copyDialog.targetNameHint')}
              maxLength={40}
              disabled={locked}
              onChange={(event) => {
                resetPlan()
                setName(event.target.value)
              }}
            />
            <SelectField
              label={t('raccoon.copyDialog.targetFolder')}
              value={folderChoice}
              options={folderOptions}
              onChange={(value) => {
                resetPlan()
                setFolderChoice(value)
              }}
              disabled={locked}
            />
            <SelectField
              label={t('raccoon.copyDialog.targetEngine')}
              value={kernelVersion}
              options={kernelOptions}
              placeholder={
                kernels.length
                  ? t('raccoon.form.selectEngineVersion')
                  : t('raccoon.copyDialog.noInstalledEngine')
              }
              onChange={(value) => {
                resetPlan()
                setKernelVersion(value)
              }}
              disabled={locked || kernels.length === 0}
            />
            <div className="flex flex-col gap-1">
              <Checkbox
                label={t('raccoon.copyDialog.includeCookies')}
                checked={includeCookies}
                disabled={locked}
                onChange={() => {
                  resetPlan()
                  setIncludeCookies((prev) => !prev)
                }}
              />
              <p className="m-0 pl-6 text-help text-text-sub-600">
                {t('raccoon.copyDialog.includeCookiesHelp')}
              </p>
            </div>
          </>
        ) : null}
        {problem ? (
          <p role="alert" className="m-0 text-help text-error-text">
            {problem}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 text-help text-error-text">
            {error}
          </p>
        ) : null}
      </div>
    </DialogModal>
  )
}

function SourceSummary({
  source,
  folder,
}: {
  source: BrowserWindow
  folder: NativeFolder | undefined
}) {
  const t = useT()
  return (
    <dl className="m-0 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-secondary">
      <dt className="text-text-sub-600">{t('raccoon.copyDialog.sourceProfile')}</dt>
      <dd className="m-0 break-all text-text-strong-950">{source.name}</dd>
      <dt className="text-text-sub-600">{t('raccoon.copyDialog.runtimeStatus')}</dt>
      <dd className="m-0 text-text-strong-950">{t('raccoon.copyDialog.stopped')}</dd>
      <dt className="text-text-sub-600">{t('raccoon.copyDialog.sourceFolder')}</dt>
      <dd className="m-0 break-all text-text-strong-950">
        {folder?.name ?? t('raccoon.copyDialog.none')}
      </dd>
      <dt className="text-text-sub-600">{t('raccoon.copyDialog.proxySource')}</dt>
      <dd className="m-0 text-text-strong-950">
        {source.proxyMode === 'direct'
          ? t('raccoon.profileDetails.proxyDirect')
          : source.proxyMode === 'manual'
            ? t('raccoon.profileDetails.proxyManual')
            : source.proxyMode === 'plugin'
              ? t('raccoon.profileDetails.proxyPlugin')
              : t('raccoon.profileDetails.proxyProvider')}
      </dd>
    </dl>
  )
}

function PlanPreview({ plan }: { plan: CopyPlan }) {
  const t = useT()
  const folder =
    plan.folder.mode === 'root'
      ? t('raccoon.copyDialog.rootFolderOption')
      : plan.folder.mode === 'existing'
        ? t('raccoon.copyDialog.existingFolderOption', {
            name: plan.folder.targetName ?? '',
          })
        : t('raccoon.copyDialog.recreateFolderOption', {
            name: plan.folder.sourceName ?? '',
          })
  return (
    <div className="flex flex-col gap-5">
      <dl className="m-0 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-secondary">
        <dt className="text-text-sub-600">{t('raccoon.copyDialog.planSourceLabel')}</dt>
        <dd className="m-0 break-all text-text-strong-950">
          {plan.source.connectionName} / {plan.source.name}
        </dd>
        <dt className="text-text-sub-600">{t('raccoon.copyDialog.planTargetLabel')}</dt>
        <dd className="m-0 break-all text-text-strong-950">
          {plan.target.connectionName} / {plan.name}
        </dd>
        <dt className="text-text-sub-600">
          {t('raccoon.copyDialog.fingerprintTemplate')}
        </dt>
        <dd className="m-0 break-all text-text-strong-950">
          {plan.target.fingerprintLabel} / {plan.target.fingerprintPlatform} /{' '}
          {plan.target.fingerprintGpu || t('raccoon.copyDialog.generatedOnTarget')}
        </dd>
        <dt className="text-text-sub-600">{t('raccoon.copyDialog.planProxyLabel')}</dt>
        <dd className="m-0 break-all text-text-strong-950">{plan.proxy.label}</dd>
        <dt className="text-text-sub-600">Folder</dt>
        <dd className="m-0 break-all text-text-strong-950">{folder}</dd>
        <dt className="text-text-sub-600">{t('raccoon.copyDialog.planTagsLabel')}</dt>
        <dd className="m-0 break-all text-text-strong-950">
          {plan.tags.length
            ? plan.tags.map((tag) => tag.name).join(', ')
            : t('raccoon.copyDialog.none')}
        </dd>
        <dt className="text-text-sub-600">{t('raccoon.copyDialog.planEngineLabel')}</dt>
        <dd className="m-0 text-text-strong-950">{plan.target.kernelVersion}</dd>
      </dl>
      <section>
        <h3 className="m-0 text-secondary font-medium text-text-strong-950">
          {t('raccoon.copyDialog.fieldMappingTitle')}
        </h3>
        <ul className="m-0 mt-1 flex list-none flex-col p-0">
          {plan.fields.map((field) => (
            <li
              key={field.key}
              className="flex items-start justify-between gap-3 border-b border-stroke-soft-200 py-2 last:border-b-0"
            >
              <div className="min-w-0">
                <p className="m-0 text-secondary text-text-strong-950">{field.label}</p>
                <p className="m-0 text-help text-text-sub-600">{field.detail}</p>
              </div>
              <span
                className={`shrink-0 text-help font-medium ${DISPOSITION_CLASS[field.disposition]}`}
              >
                {dispositionLabel(t, field.disposition)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {plan.deferred.length > 0 ? (
        <section>
          <h3 className="m-0 text-secondary font-medium text-text-strong-950">
            {t('raccoon.copyDialog.deferredTitle')}
          </h3>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {plan.deferred.map((item) => (
              <li key={item.key} className="text-help text-text-sub-600">
                <span className="text-text-strong-950">{item.label}</span>: {item.reason}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {plan.warnings.length > 0 ? (
        <section>
          <h3 className="m-0 text-secondary font-medium text-text-strong-950">
            {t('raccoon.copyDialog.warningsTitle')}
          </h3>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {plan.warnings.map((warning) => (
              <li key={warning} className="text-help text-warning-text">
                {warning}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

function CreatedSummary({
  created,
  plan,
}: {
  created: BrowserWindow
  plan: CopyPlan | null
}) {
  const t = useT()
  return (
    <div className="flex flex-col gap-4">
      <dl className="m-0 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-secondary">
        <dt className="text-text-sub-600">{t('raccoon.copyDialog.targetProfileLabel')}</dt>
        <dd className="m-0 break-all text-text-strong-950">{created.name}</dd>
        <dt className="text-text-sub-600">Workspace</dt>
        <dd className="m-0 break-all text-text-strong-950">
          {plan?.target.connectionName ?? created.connectionId}
        </dd>
        <dt className="text-text-sub-600">Profile ID</dt>
        <dd className="m-0 break-all font-mono text-help text-text-strong-950">
          {created.id}
        </dd>
        <dt className="text-text-sub-600">
          {t('raccoon.copyDialog.fingerprintTemplate')}
        </dt>
        <dd className="m-0 break-all text-text-strong-950">
          {plan?.target.fingerprintLabel ?? t('raccoon.copyDialog.targetTemplateFallback')}
        </dd>
      </dl>
      {created.connectionId !== workspace.state.connectionId ? (
        <p className="m-0 text-help text-text-sub-600">
          {t('raccoon.copyDialog.otherWorkspaceHint')}
        </p>
      ) : null}
    </div>
  )
}
