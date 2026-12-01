import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Checkbox,
  DialogModal,
  EmptyState,
  Input,
} from '@proxyshard/shardx-ui-kit'
import type { RemoteProfile } from '@nexus/contracts/browser'
import { useT } from '../../shared/i18n'
import { useDialogLife } from '../../shared/lib/useDialogLife'
import { toast } from '../../shared/model/toast'
import { SelectField } from '../../shared/ui/SelectField'
import { nativeApi } from '../api'
import { useWorkspace, workspace } from '../store'
import { useAttachProfiles } from './store'

function remoteProfileGroupId(item: RemoteProfile): string | null {
  const raw =
    item.providerConfig &&
    typeof item.providerConfig === 'object' &&
    'raw' in item.providerConfig
      ? (item.providerConfig as { raw?: unknown }).raw
      : null
  if (!raw || typeof raw !== 'object') return null
  const groupId = (raw as { groupId?: unknown }).groupId
  return typeof groupId === 'string' && groupId.trim().length > 0 ? groupId : null
}

export function NativeAttachProfileDialog() {
  const open = useAttachProfiles((s) => s.open)
  const life = useDialogLife(open)
  if (!life.mounted) return null
  return <AttachProfileDialogBody key={life.session} open={open} />
}

function AttachProfileDialogBody({ open }: { open: boolean }) {
  const t = useT()
  const close = useAttachProfiles((s) => s.close)
  const state = useWorkspace()
  const connection = state.connections.find((row) => row.id === state.connectionId)
  const initialConnectionId = useRef(state.connectionId)
  const [remote, setRemote] = useState<RemoteProfile[]>([])
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([])
  const [groupFilter, setGroupFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [syncingAll, setSyncingAll] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (state.connectionId !== initialConnectionId.current) {
      close()
    }
  }, [close, state.connectionId])

  const loadRemote = useCallback(async () => {
    const connId = state.connectionId
    if (!connId) {
      setRemote([])
      setGroups([])
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [items, rawGroups] = await Promise.all([
        workspace.discover(connId),
        nativeApi.call('browser_group_list', { connectionId: connId }).catch(() => []),
      ])
      setRemote(items)
      if (Array.isArray(rawGroups)) {
        setGroups(
          rawGroups.flatMap((row) => {
            if (!row || typeof row !== 'object') return []
            const record = row as Record<string, unknown>
            return typeof record.id === 'string' && typeof record.name === 'string'
              ? [{ id: record.id, name: record.name }]
              : []
          }),
        )
      } else {
        setGroups([])
      }
    } catch (cause) {
      setRemote([])
      setGroups([])
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [state.connectionId])

  useEffect(() => {
    void loadRemote()
  }, [loadRemote])

  const groupMap = useMemo(
    () => new Map(groups.map((group) => [group.id, group.name])),
    [groups],
  )

  const attachedIds = useMemo(
    () =>
      new Set(
        state.profiles
          .filter((row) => row.connectionId === state.connectionId)
          .map((row) => row.providerProfileId),
      ),
    [state.connectionId, state.profiles],
  )

  const trimmedQuery = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    return remote.filter((item) => {
      const gid = remoteProfileGroupId(item)
      if (groupFilter !== 'all' && gid !== groupFilter) return false
      if (!trimmedQuery) return true
      const groupName = gid ? (groupMap.get(gid) ?? '').toLowerCase() : ''
      return (
        item.name.toLowerCase().includes(trimmedQuery) ||
        item.id.toLowerCase().includes(trimmedQuery) ||
        groupName.includes(trimmedQuery)
      )
    })
  }, [groupFilter, groupMap, remote, trimmedQuery])

  const selectableIds = useMemo(
    () => filtered.filter((item) => !attachedIds.has(item.id)).map((item) => item.id),
    [attachedIds, filtered],
  )

  const activeSelected = useMemo(
    () => selected.filter((id) => !attachedIds.has(id) && remote.some((r) => r.id === id)),
    [attachedIds, remote, selected],
  )
  const selectedSet = useMemo(() => new Set(activeSelected), [activeSelected])

  const blocked = workspace.attachBlockReason()
  const busy = loading || submitting || syncingAll

  const toggle = (id: string) => {
    if (busy || attachedIds.has(id)) return
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  const selectAllVisible = () => {
    if (busy) return
    setSelected((prev) => [...new Set([...prev, ...selectableIds])])
  }

  const clearSelection = () => {
    if (busy) return
    setSelected([])
  }

  const submit = async () => {
    if (busy || blocked || activeSelected.length === 0 || !state.connectionId) return
    setSubmitting(true)
    setError(null)
    try {
      const created = await workspace.attach(activeSelected, state.connectionId)
      toast.saved(
        created.length === 1
          ? t('raccoon.attach.attachedOne')
          : t('raccoon.attach.attachedMany', { n: created.length }),
      )
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      toast.fail({ title: t('raccoon.attach.failed'), detail: cause })
    } finally {
      setSubmitting(false)
    }
  }

  const syncAll = async () => {
    if (busy || blocked || !state.connectionId) return
    setSyncingAll(true)
    setError(null)
    try {
      const created = await workspace.syncAllVendorProfiles(state.connectionId)
      toast.saved(
        created.length === 0
          ? t('raccoon.attach.syncAllUpToDate')
          : created.length === 1
            ? t('raccoon.attach.attachedOne')
            : t('raccoon.attach.attachedMany', { n: created.length }),
      )
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      toast.fail({ title: t('raccoon.attach.failed'), detail: cause })
    } finally {
      setSyncingAll(false)
    }
  }

  const unattachedTotal = remote.filter((item) => !attachedIds.has(item.id)).length

  return (
    <DialogModal
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting && !syncingAll) close()
      }}
      title={t('raccoon.attach.title')}
      subtitle={t('raccoon.attach.subtitle', {
        provider: connection?.name ?? '',
      })}
      size="lg"
      showClose={!submitting && !syncingAll}
      footer={
        <>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            disabled={busy}
            onClick={() => void loadRemote()}
          >
            {t('raccoon.attach.reload')}
          </Button>
          {unattachedTotal > 0 ? (
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              isLoading={syncingAll}
              disabled={busy || !!blocked}
              onClick={() => void syncAll()}
            >
              {t('raccoon.attach.syncAll', { n: unattachedTotal })}
            </Button>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={submitting || syncingAll}
              onClick={close}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="xsmall"
              isLoading={submitting}
              disabled={busy || !!blocked || activeSelected.length === 0}
              onClick={() => void submit()}
            >
              {t('raccoon.attach.submit', { n: activeSelected.length })}
            </Button>
          </div>
        </>
      }
    >
      <div className="flex flex-col gap-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-[180px] flex-1">
            <Input
              value={query}
              placeholder={t('raccoon.attach.searchPlaceholder')}
              disabled={busy}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {groups.length > 0 ? (
            <div className="w-[180px]">
              <SelectField
                aria-label={t('raccoon.attach.groupFilterLabel')}
                value={groupFilter}
                disabled={busy}
                options={[
                  { value: 'all', label: t('raccoon.attach.allGroups') },
                  ...groups.map((group) => ({ value: group.id, label: group.name })),
                ]}
                onChange={setGroupFilter}
              />
            </div>
          ) : null}
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            disabled={busy || selectableIds.length === 0}
            onClick={selectAllVisible}
          >
            {t('raccoon.attach.selectAll')}
          </Button>
          <Button
            size="xsmall"
            mode="stroke"
            variant="neutral"
            disabled={busy || activeSelected.length === 0}
            onClick={clearSelection}
          >
            {t('raccoon.attach.clear')}
          </Button>
        </div>

        {loading ? (
          <p className="m-0 py-6 text-center text-secondary text-text-sub-600">
            {t('raccoon.attach.loading')}
          </p>
        ) : remote.length === 0 ? (
          <EmptyState
            title={t('raccoon.attach.emptyTitle')}
            hint={t('raccoon.attach.emptyHint')}
          />
        ) : filtered.length === 0 ? (
          <EmptyState title={t('raccoon.attach.noMatches', { q: query.trim() })} />
        ) : (
          <>
            {unattachedTotal === 0 ? (
              <p className="m-0 text-help text-text-sub-600">
                {t('raccoon.attach.allAttachedHint')}
              </p>
            ) : null}
            <ul className="m-0 flex max-h-[320px] list-none flex-col overflow-y-auto p-0">
              {filtered.map((item) => {
                const alreadyAttached = attachedIds.has(item.id)
                const checked = alreadyAttached || selectedSet.has(item.id)
                const gid = remoteProfileGroupId(item)
                const groupName = gid ? groupMap.get(gid) : undefined
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 border-b border-stroke-soft-200 py-2 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1">
                      <Checkbox
                        label={item.name || item.id}
                        checked={checked}
                        disabled={busy || alreadyAttached}
                        onChange={() => toggle(item.id)}
                      />
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {groupName ? (
                        <span className="rounded-chip-sm bg-bg-weak-50 px-1.5 py-0.5 text-help text-text-sub-600">
                          {groupName}
                        </span>
                      ) : null}
                      {item.kernelVersion ? (
                        <span className="font-mono text-help text-text-sub-600">
                          {item.kernelVersion}
                        </span>
                      ) : null}
                      <span className="font-mono text-help text-text-soft-400">
                        {item.id}
                      </span>
                      {alreadyAttached ? (
                        <span className="text-help font-medium text-text-soft-400">
                          {t('raccoon.attach.alreadyAttached')}
                        </span>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        )}

        {blocked ? (
          <p role="alert" className="m-0 text-help text-error-text">
            {blocked}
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
