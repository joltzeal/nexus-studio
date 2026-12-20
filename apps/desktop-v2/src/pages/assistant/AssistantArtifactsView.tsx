import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertModal,
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  SegmentControl,
  cn,
} from '@proxyshard/shardx-ui-kit'
import type {
  AssistantExportFileItem,
  AssistantExportPreview,
} from '@nexus/contracts/assistant'
import {
  AssistantIcon,
  CopyIcon,
  DeleteIcon,
  ExternalLinkIcon,
  FileGlyphIcon,
  FolderIcon,
  RefreshIcon,
  SearchIcon,
  SpinnerIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { assistantApi } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'
import { AssistantMarkdown } from '../../features/assistant/AssistantMarkdown'

type FormatFilter = 'all' | 'xlsx' | 'csv' | 'markdown' | 'json'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatDate(ts: number): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

export function AssistantArtifactsView({
  onOpenChatWithExport,
}: {
  onOpenChatWithExport: () => void
}) {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const startSessionWithExport = useAssistant((s) => s.startSessionWithExport)

  const [items, setItems] = useState<AssistantExportFileItem[]>([])
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all')
  const [selectedRelPath, setSelectedRelPath] = useState<string | null>(null)
  const [preview, setPreview] = useState<AssistantExportPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [deletingItem, setDeletingItem] = useState<AssistantExportFileItem | null>(null)
  const [attaching, setAttaching] = useState(false)

  const loadList = useCallback(async () => {
    if (!nativeAvailable) return
    setLoading(true)
    try {
      const list = await assistantApi.listExports()
      setItems(list)
      setSelectedRelPath((prev) =>
        prev && list.some((i) => i.relPath === prev) ? prev : (list[0]?.relPath ?? null),
      )
    } catch (error) {
      toast.fail({ title: t('assistant.artifacts.loadFailed'), detail: error })
    } finally {
      setLoading(false)
    }
  }, [nativeAvailable, t])

  useEffect(() => {
    void loadList()
  }, [loadList])

  useEffect(() => {
    if (!nativeAvailable || !selectedRelPath) {
      setPreview(null)
      setPreviewError(null)
      return
    }
    let cancelled = false
    setPreviewLoading(true)
    setPreviewError(null)
    void assistantApi
      .previewExport(selectedRelPath)
      .then((res) => {
        if (!cancelled) setPreview(res)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setPreview(null)
          setPreviewError(
            error instanceof Error ? error.message : t('assistant.artifacts.previewFailed'),
          )
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [nativeAvailable, selectedRelPath, t])

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return items.filter((item) => {
      if (formatFilter !== 'all' && item.format !== formatFilter) return false
      if (needle && !item.fileName.toLowerCase().includes(needle)) return false
      return true
    })
  }, [items, formatFilter, search])

  const selectedItem = useMemo(
    () => items.find((i) => i.relPath === selectedRelPath) ?? null,
    [items, selectedRelPath],
  )

  const handleDelete = async () => {
    if (!deletingItem) return
    try {
      await assistantApi.deleteExport(deletingItem.relPath)
      toast.ok(t('assistant.artifacts.deleted'))
      setDeletingItem(null)
      await loadList()
    } catch (error) {
      toast.fail({ title: t('assistant.artifacts.deleteFailed'), detail: error })
    }
  }

  const handleStartChatWithArtifact = async (item: AssistantExportFileItem) => {
    setAttaching(true)
    try {
      const ok = await startSessionWithExport(
        item.relPath,
        item.fileName,
        t('assistant.artifacts.followUpPrompt', { file: item.fileName }),
      )
      if (ok) {
        onOpenChatWithExport()
      }
    } finally {
      setAttaching(false)
    }
  }

  const handleCopyPreviewText = async () => {
    if (!preview?.text) return
    try {
      await navigator.clipboard.writeText(preview.text)
      toast.ok(t('assistant.artifacts.copied'))
    } catch {
      // Ignore clipboard permission errors in sandboxed webviews.
    }
  }

  return (
    <div className="flex min-h-0 flex-1 gap-panel overflow-hidden">
      {/* Left list pane */}
      <div className="tile flex w-[320px] shrink-0 flex-col overflow-hidden">
        <div className="flex flex-col gap-2 border-b border-stroke-soft-200 p-3">
          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <Input
                inputSize="small"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('assistant.artifacts.searchPlaceholder')}
                leftIcon={<SearchIcon className="size-3.5" />}
              />
            </div>
            <IconButton
              size="small"
              label={t('assistant.scheduleRefresh')}
              icon={<RefreshIcon className="size-3.5" />}
              disabled={loading}
              onClick={() => void loadList()}
            />
          </div>
          <SegmentControl
            size="small"
            value={formatFilter}
            onChange={(val) => setFormatFilter(val as FormatFilter)}
            items={[
              { value: 'all', label: t('assistant.page.filterAll') },
              { value: 'xlsx', label: t('assistant.artifacts.formatXlsx') },
              { value: 'csv', label: t('assistant.artifacts.formatCsv') },
              { value: 'markdown', label: t('assistant.artifacts.formatMd') },
              { value: 'json', label: t('assistant.artifacts.formatJson') },
            ]}
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="px-3 py-8 text-center text-secondary text-text-soft-400">
              {t('assistant.artifacts.empty')}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {filtered.map((item) => {
                const active = item.relPath === selectedRelPath
                return (
                  <div
                    key={item.relPath}
                    className={cn(
                      'group flex flex-col gap-1.5 rounded-control border px-2.5 py-2 transition-hover',
                      active
                        ? 'border-primary-base bg-bg-active'
                        : 'border-transparent bg-bg-weak-50 hover:bg-bg-hover',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        contentAlign="start"
                        className="min-w-0 flex-1 shrink px-0 font-medium text-text-strong-950"
                        leftIcon={<FileGlyphIcon className="size-3.5 text-primary-text" />}
                        onClick={() => setSelectedRelPath(item.relPath)}
                      >
                        {item.fileName}
                      </Button>
                      <Badge size="small" color="gray" variant="soft">
                        {item.format.toUpperCase()}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-micro text-text-soft-400">
                      <span data-numeric="" className="mono">
                        {formatBytes(item.byteSize)}
                      </span>
                      <span className="truncate">{formatDate(item.modifiedAt)}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right preview pane */}
      <div className="tile flex min-w-0 flex-1 flex-col overflow-hidden">
        {!selectedItem ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<FileGlyphIcon className="size-[21px] text-text-soft-400" />}
              headingLevel={3}
              title={t('assistant.artifacts.emptyTitle')}
              hint={t('assistant.artifacts.emptyHint')}
            />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-soft-200 px-4 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <FileGlyphIcon className="size-3.5 shrink-0 text-primary-text" />
                <span className="truncate text-ui font-semibold text-text-strong-950">
                  {selectedItem.fileName}
                </span>
                <Badge size="small" color="gray" variant="soft">
                  {selectedItem.format.toUpperCase()}
                </Badge>
                {preview?.truncated && (
                  <Badge size="small" color="warning" variant="soft">
                    {t('assistant.artifacts.truncatedBadge')}
                  </Badge>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <Button
                  size="small"
                  mode="filled"
                  variant="primary"
                  isLoading={attaching}
                  leftIcon={<AssistantIcon className="size-3.5" />}
                  onClick={() => void handleStartChatWithArtifact(selectedItem)}
                >
                  {t('assistant.artifacts.discussInNewChat')}
                </Button>
                {preview?.kind === 'text' && preview.text && (
                  <IconButton
                    size="small"
                    label={t('assistant.copyMessage')}
                    icon={<CopyIcon className="size-3.5" />}
                    onClick={() => void handleCopyPreviewText()}
                  />
                )}
                <IconButton
                  size="small"
                  label={t('assistant.exportOpen')}
                  icon={<ExternalLinkIcon className="size-3.5" />}
                  onClick={() =>
                    void assistantApi.openExport(selectedItem.relPath).catch((error) => {
                      toast.fail({
                        title: t('assistant.exportOpenFailed'),
                        detail: error,
                      })
                    })
                  }
                />
                <IconButton
                  size="small"
                  label={t('assistant.exportReveal')}
                  icon={<FolderIcon className="size-3.5" />}
                  onClick={() =>
                    void assistantApi.revealExport(selectedItem.relPath).catch((error) => {
                      toast.fail({
                        title: t('assistant.exportRevealFailed'),
                        detail: error,
                      })
                    })
                  }
                />
                <IconButton
                  size="small"
                  label={t('assistant.delete')}
                  icon={<DeleteIcon className="size-3.5" />}
                  onClick={() => setDeletingItem(selectedItem)}
                />
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-4">
              {previewLoading ? (
                <div className="flex items-center gap-2 py-8 text-secondary text-text-sub-600">
                  <SpinnerIcon className="size-3.5 animate-spin text-primary-text" />
                  <span>{t('assistant.artifacts.previewLoading')}</span>
                </div>
              ) : previewError ? (
                <div
                  role="alert"
                  className="rounded-control bg-error-tint px-3 py-2.5 text-secondary text-error-text"
                >
                  {previewError}
                </div>
              ) : preview?.kind === 'table' ? (
                <div className="flex flex-col gap-2">
                  <div className="text-micro text-text-soft-400">
                    {t('assistant.artifacts.tableMeta', {
                      rows: String(preview.totalRows ?? preview.rows?.length ?? 0),
                      cols: String(preview.columns?.length ?? 0),
                    })}
                  </div>
                  <div className="overflow-auto rounded-control border border-stroke-soft-200">
                    <table className="w-full border-collapse text-left text-secondary">
                      <thead className="bg-bg-weak-50">
                        <tr>
                          {(preview.columns ?? []).map((col) => (
                            <th
                              key={col}
                              className="border-b border-stroke-soft-200 px-3 py-2 font-medium whitespace-nowrap text-text-strong-950"
                            >
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stroke-soft-200">
                        {(preview.rows ?? []).map((row, idx) => (
                          <tr key={idx} className="hover:bg-bg-hover">
                            {(preview.columns ?? []).map((col) => {
                              const val = row[col]
                              const cell =
                                val === null || val === undefined
                                  ? ''
                                  : typeof val === 'object'
                                    ? JSON.stringify(val)
                                    : String(val)
                              return (
                                <td
                                  key={col}
                                  className="max-w-[260px] truncate px-3 py-1.5 text-text-sub-600"
                                >
                                  {cell}
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : preview?.kind === 'text' ? (
                preview.format === 'markdown' ? (
                  <div data-selectable="" className="mx-auto max-w-[780px]">
                    <AssistantMarkdown content={preview.text ?? ''} />
                  </div>
                ) : (
                  <pre
                    data-selectable=""
                    className="mono m-0 overflow-auto rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3 text-micro whitespace-pre-wrap text-text-strong-950"
                  >
                    {preview.text ?? ''}
                  </pre>
                )
              ) : null}
            </div>
          </>
        )}
      </div>

      <AlertModal
        open={deletingItem !== null}
        onClose={() => setDeletingItem(null)}
        status="error"
        title={t('assistant.artifacts.deleteConfirmTitle')}
        description={deletingItem?.fileName ?? ''}
        confirmLabel={t('assistant.delete')}
        cancelLabel={t('confirm.cancel')}
        onConfirm={() => void handleDelete()}
      />
    </div>
  )
}
