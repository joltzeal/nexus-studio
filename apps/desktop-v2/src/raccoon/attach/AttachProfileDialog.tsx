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
import { useWorkspace, workspace } from '../store'
import { useAttachProfiles } from './store'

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
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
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
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const items = await workspace.discover(connId)
      setRemote(items)
    } catch (cause) {
      setRemote([])
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [state.connectionId])

  useEffect(() => {
    void loadRemote()
  }, [loadRemote])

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
    if (!trimmedQuery) return remote
    return remote.filter(
      (item) =>
        item.name.toLowerCase().includes(trimmedQuery) ||
        item.id.toLowerCase().includes(trimmedQuery),
    )
  }, [remote, trimmedQuery])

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
  const busy = loading || submitting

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

  const unattachedTotal = remote.filter((item) => !attachedIds.has(item.id)).length

  return (
    <DialogModal
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) close()
      }}
      title={t('raccoon.attach.title')}
      subtitle={t('raccoon.attach.subtitle', {
        provider: connection?.name ?? '',
      })}
      size="lg"
      showClose={!submitting}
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
          <div className="ml-auto flex items-center gap-2">
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={submitting}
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
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              value={query}
              placeholder={t('raccoon.attach.searchPlaceholder')}
              disabled={loading || submitting}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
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
