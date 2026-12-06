import { useProfileUi } from '../entities/profile'
import { useProxy } from '../entities/proxy'
import { useTags } from '../entities/tag'
import {
  closeProfileForm,
  useProfileForm,
} from '../features/profile-form/model/useProfileForm'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { nativeError } from './api'
import type { RaccoonWindow } from './profile-metadata'
import { workspace } from './store'

export type NativeProfileBatchOptions = {
  session: number
  connectionId: string
  count: number
  names: readonly string[]
  onOperationId: (operationId: string) => void
  createOne: (item: {
    index: number
    name: string
    operationId: string
  }) => Promise<RaccoonWindow>
  afterCreate?: (created: RaccoonWindow, index: number) => Promise<void>
  onComplete?: () => void
}

/**
 * Runs sequential native profile creation for ProfileFormDialog batch mode,
 * keeping per-item operation IDs, progress feedback, early stop, and honest
 * partial-failure recovery consistent across all providers.
 */
export async function runNativeProfileBatch(
  opts: NativeProfileBatchOptions,
): Promise<boolean> {
  const {
    session,
    connectionId,
    count,
    names,
    onOperationId,
    createOne,
    afterCreate,
    onComplete,
  } = opts
  const current = () => useProfileForm.getState().session === session
  const createdIds: string[] = []
  let activeOperationId = ''

  if (current()) {
    useProfileForm.setState({
      batchProgress: { total: count, completed: 0, stopRequested: false },
    })
  }

  try {
    for (let index = 0; index < count; index++) {
      if (!current()) return false
      if (useProfileForm.getState().batchProgress?.stopRequested) break
      if (workspace.state.connectionId !== connectionId) {
        throw new Error(t('raccoon.formCommon.workspaceSwitched'))
      }
      const name = names[index]!
      const operationId = crypto.randomUUID()
      activeOperationId = operationId
      onOperationId(operationId)
      const created = await createOne({ index, name, operationId })
      createdIds.push(created.id)
      if (afterCreate) {
        await afterCreate(created, index)
      }
      if (current()) {
        const stopRequested =
          useProfileForm.getState().batchProgress?.stopRequested ?? false
        useProfileForm.setState({
          batchProgress: {
            total: count,
            completed: createdIds.length,
            stopRequested,
          },
        })
      }
    }
  } catch (cause) {
    const message = nativeError(cause).message
    await useTags
      .getState()
      .reload()
      .catch(() => {})
    if (workspace.state.pendingCreateId !== activeOperationId) {
      onOperationId(crypto.randomUUID())
    }
    if (current()) {
      const remaining = count - createdIds.length
      useProfileForm.setState({
        status: 'error',
        batchProgress: null,
        ...(createdIds.length > 0 ? { batchCount: String(remaining) } : {}),
        error:
          createdIds.length > 0
            ? t('profileForm.batchPartialFailed', {
                done: createdIds.length,
                total: count,
                detail: message,
              })
            : message,
      })
    }
    if (createdIds.length > 0) {
      toast.fail({
        title: t('profileForm.batchPartialToast', {
          done: createdIds.length,
          total: count,
        }),
        detail: cause,
      })
    }
    return false
  }

  await useTags
    .getState()
    .reload()
    .catch(() => {})
  if (!current()) return false

  if (createdIds.length < count) {
    const remaining = count - createdIds.length
    useProfileForm.setState({
      status: 'idle',
      batchProgress: null,
      batchCount: String(remaining),
    })
    toast.ok(
      t('profileForm.batchStopped', {
        done: createdIds.length,
        total: count,
      }),
    )
    return false
  }

  onComplete?.()
  closeProfileForm()
  toast.saved(
    createdIds.length === 1
      ? t('profileForm.batchCreatedOne')
      : t('profileForm.batchCreated', { n: createdIds.length }),
  )
  if (createdIds.length === 1) {
    useProfileUi.getState().openPeek(createdIds[0]!)
  }
  return true
}

/**
 * Ensures the global proxy library is loaded before opening a profile form.
 * When already ready in memory, triggers a non-blocking background refresh so
 * opening the dialog does not stall on full-table proxy-usage scans.
 */
export function ensureProxiesForForm(): Promise<void> {
  const store = useProxy.getState()
  if (store.status === 'ready') {
    void store.reload().catch(() => {})
    return Promise.resolve()
  }
  return store.reload()
}

/**
 * Ensures installed kernel status is populated before opening a create form.
 * When already loaded in memory, triggers a non-blocking background refresh so
 * clicking New Profile does not stall on disk verification or Node inventory.
 */
export function ensureKernelsForForm(
  provider: 'shardbrowser' | 'cloakbrowser' | 'aliasmode' | 'camoufox',
): Promise<void> {
  const ready =
    provider === 'cloakbrowser'
      ? workspace.state.cloakKernels !== null
      : provider === 'camoufox'
        ? workspace.state.camoufoxKernels !== null
        : provider === 'aliasmode'
          ? workspace.state.aliasChromiumKernels !== null &&
            workspace.state.aliasFirefoxKernels !== null
          : workspace.state.kernels !== null
  if (ready) {
    void workspace.loadKernels(provider).catch(() => {})
    return Promise.resolve()
  }
  return workspace.loadKernels(provider)
}

export function existingWorkspaceSeeds(): number[] {
  return workspace.state.profiles.flatMap((row) =>
    typeof row.settings.fingerprintSeed === 'number'
      ? [row.settings.fingerprintSeed]
      : [],
  )
}

export function existingShardPresetIds(): string[] {
  return workspace.state.profiles.flatMap((row) => {
    const shard = row.settings.shardbrowser
    if (!shard || typeof shard !== 'object' || Array.isArray(shard)) return []
    const meta = (shard as Record<string, unknown>)._meta
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return []
    const id = (meta as Record<string, unknown>).gpu_preset_id
    return typeof id === 'string' && id ? [id] : []
  })
}
