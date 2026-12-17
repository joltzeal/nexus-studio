import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import {
  Alert,
  Badge,
  Button,
  Chip,
  IconButton,
  Input,
  Tag,
  Textarea,
  Tooltip,
  cn,
  useContextMenu,
  type MenuItem,
} from '@proxyshard/shardx-ui-kit'
import {
  ASSISTANT_MAX_ATTACHMENT_BYTES,
  ASSISTANT_MAX_ATTACHMENTS_PER_MESSAGE,
  type AssistantEntityMention,
  type AssistantEntityMentionKind,
  type AssistantReasoningEffort,
} from '@nexus/contracts/assistant'
import {
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  ImageUploadIcon,
  NavAutomationIcon,
  NavBrowsersIcon,
  NavExtensionsIcon,
  NavProxiesIcon,
  PlayIcon,
  StopIcon,
  TagIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { toast } from '../../shared/model/toast'
import { useWorkspace } from '../../raccoon/store'
import { useProfileUi } from '../../entities/profile/lib/useProfileUi'
import { assistantApi } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'

interface SlashCommandItem {
  id: string
  command: string
  title: string
  description: string
  template: string
  custom: boolean
}

const ACCEPTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

function reasoningLabel(
  t: ReturnType<typeof useT>,
  effort: AssistantReasoningEffort,
): string {
  switch (effort) {
    case 'none':
      return t('assistant.reasoning.none')
    case 'low':
      return t('assistant.reasoning.low')
    case 'medium':
      return t('assistant.reasoning.medium')
    case 'high':
      return t('assistant.reasoning.high')
  }
}

export function mentionKindIcon(kind: AssistantEntityMentionKind) {
  switch (kind) {
    case 'profile':
      return <NavBrowsersIcon className="size-3.5" />
    case 'folder':
      return <FolderIcon className="size-3.5" />
    case 'proxy':
      return <NavProxiesIcon className="size-3.5" />
    case 'tag':
      return <TagIcon className="size-3.5" />
    case 'automation':
    case 'script_task':
      return <NavAutomationIcon className="size-3.5" />
    case 'plugin_entity':
      return <NavExtensionsIcon className="size-3.5" />
    case 'template':
      return <GlobeIcon className="size-3.5" />
  }
}

function mentionKindLabel(
  t: ReturnType<typeof useT>,
  kind: AssistantEntityMentionKind,
): string {
  switch (kind) {
    case 'profile':
      return t('assistant.mentionKind.profile')
    case 'folder':
      return t('assistant.mentionKind.folder')
    case 'proxy':
      return t('assistant.mentionKind.proxy')
    case 'tag':
      return t('assistant.mentionKind.tag')
    case 'template':
      return t('assistant.mentionKind.template')
    case 'automation':
      return t('assistant.mentionKind.automation')
    case 'script_task':
      return t('assistant.mentionKind.scriptTask')
    case 'plugin_entity':
      return t('assistant.mentionKind.pluginEntity')
  }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'))
    reader.readAsDataURL(file)
  })
}

export function RichComposer({ configured }: { configured: boolean }) {
  const t = useT()
  const settings = useAssistant((s) => s.settings)
  const providers = useAssistant((s) => s.providers)
  const isRunning = useAssistant((s) => s.activeRunId !== null || s.startingRun)
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const selectedProviderOverride = useAssistant((s) => s.selectedProviderOverride)
  const selectedModelOverride = useAssistant((s) => s.selectedModelOverride)
  const reasoningOverride = useAssistant((s) => s.reasoningEffortOverride)
  const setModelOverride = useAssistant((s) => s.setModelOverride)
  const setReasoningOverride = useAssistant((s) => s.setReasoningOverride)
  const pendingPromptText = useAssistant((s) => s.pendingPromptText)
  const consumePendingPrompt = useAssistant((s) => s.consumePendingPrompt)
  const sendMessage = useAssistant((s) => s.sendMessage)
  const cancelActiveRun = useAssistant((s) => s.cancelActiveRun)
  const contextAttached = useAssistant((s) => s.contextAttached)
  const setContextAttached = useAssistant((s) => s.setContextAttached)
  const stagedMentions = useAssistant((s) => s.stagedMentions)
  const addStagedMention = useAssistant((s) => s.addStagedMention)
  const removeStagedMention = useAssistant((s) => s.removeStagedMention)
  const stagedImages = useAssistant((s) => s.stagedImages)
  const attachImageFile = useAssistant((s) => s.attachImageFile)
  const removeStagedImage = useAssistant((s) => s.removeStagedImage)

  const ws = useWorkspace()
  const selectedCount = useProfileUi((s) => s.selected.size)
  const connection = ws.connections.find((c) => c.id === ws.connectionId)

  const [draft, setDraft] = useState('')
  const [popoverMode, setPopoverMode] = useState<'none' | 'slash' | 'mention'>('none')
  const [popoverQuery, setPopoverQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [mentionResults, setMentionResults] = useState<AssistantEntityMention[]>([])
  const [mentionLoading, setMentionLoading] = useState(false)
  const [dragging, setDragging] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const modelMenu = useContextMenu()
  const reasoningMenu = useContextMenu()

  useEffect(() => {
    if (!pendingPromptText || !configured || !nativeAvailable || isRunning) return
    const next = consumePendingPrompt()
    if (next) {
      void sendMessage(next)
    }
  }, [
    pendingPromptText,
    configured,
    nativeAvailable,
    isRunning,
    consumePendingPrompt,
    sendMessage,
  ])

  const activeProviderId = selectedProviderOverride ?? settings.primaryProviderId
  const activeModelId = selectedModelOverride ?? settings.primaryModelId
  const activeEffort = reasoningOverride ?? settings.reasoningEffort

  const activeModel = useMemo(() => {
    const provider = providers.find((p) => p.id === activeProviderId)
    return provider?.models.find((m) => m.id === activeModelId) ?? null
  }, [providers, activeProviderId, activeModelId])

  const activeModelLabel =
    activeModel?.label ?? activeModelId ?? t('assistant.selectModel')

  const modelMenuItems = useMemo<MenuItem[]>(() => {
    const enabled = providers.filter((p) => p.enabled && p.models.length > 0)
    if (enabled.length === 0) {
      return [
        {
          label: t('assistant.openSettingsToConfigure'),
          onSelect: () => {
            void useNav.getState().openSettings('assistant')
          },
        },
      ]
    }
    const items: MenuItem[] = []
    for (const provider of enabled) {
      for (const model of provider.models) {
        items.push({
          type: 'radio',
          label: model.label,
          hint: provider.name,
          checked: provider.id === activeProviderId && model.id === activeModelId,
          onSelect: () => setModelOverride(provider.id, model.id),
        })
      }
    }
    return items
  }, [providers, activeProviderId, activeModelId, setModelOverride, t])

  const reasoningItems: MenuItem[] = (
    ['none', 'low', 'medium', 'high'] as AssistantReasoningEffort[]
  ).map((effort) => ({
    type: 'radio',
    label: reasoningLabel(t, effort),
    checked: activeEffort === effort,
    onSelect: () => setReasoningOverride(effort),
  }))

  const slashCommands = useMemo<SlashCommandItem[]>(() => {
    const builtins: SlashCommandItem[] = [
      {
        id: 'builtin-diagnose',
        command: 'diagnose',
        title: t('assistant.slash.diagnoseTitle'),
        description: t('assistant.slash.diagnoseDesc'),
        template: t('assistant.slash.diagnoseTemplate'),
        custom: false,
      },
      {
        id: 'builtin-batch-create',
        command: 'batch-create',
        title: t('assistant.slash.batchCreateTitle'),
        description: t('assistant.slash.batchCreateDesc'),
        template: t('assistant.slash.batchCreateTemplate'),
        custom: false,
      },
      {
        id: 'builtin-run-script',
        command: 'run-script',
        title: t('assistant.slash.runScriptTitle'),
        description: t('assistant.slash.runScriptDesc'),
        template: t('assistant.slash.runScriptTemplate'),
        custom: false,
      },
      {
        id: 'builtin-browse',
        command: 'browse',
        title: t('assistant.slash.browseTitle'),
        description: t('assistant.slash.browseDesc'),
        template: t('assistant.slash.browseTemplate'),
        custom: false,
      },
      {
        id: 'builtin-sales',
        command: 'sales',
        title: t('assistant.slash.salesTitle'),
        description: t('assistant.slash.salesDesc'),
        template: t('assistant.slash.salesTemplate'),
        custom: false,
      },
      {
        id: 'builtin-summary',
        command: 'summary',
        title: t('assistant.slash.summaryTitle'),
        description: t('assistant.slash.summaryDesc'),
        template: t('assistant.slash.summaryTemplate'),
        custom: false,
      },
    ]
    const custom: SlashCommandItem[] = settings.customPrompts.map((p) => ({
      id: p.id,
      command: p.command,
      title: p.title,
      description: p.description,
      template: p.template,
      custom: true,
    }))
    const all = [...builtins, ...custom]
    const needle = popoverQuery.trim().toLowerCase()
    if (!needle) return all
    return all.filter(
      (item) =>
        item.command.toLowerCase().includes(needle) ||
        item.title.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle),
    )
  }, [settings.customPrompts, popoverQuery, t])

  useEffect(() => {
    if (popoverMode !== 'mention') return
    if (!nativeAvailable) {
      setMentionResults([])
      setMentionLoading(false)
      return
    }
    let cancelled = false
    setMentionLoading(true)
    const timer = window.setTimeout(() => {
      void assistantApi
        .searchMentions({
          connectionId: ws.connectionId ?? null,
          query: popoverQuery,
          limit: 12,
        })
        .then((items) => {
          if (!cancelled) setMentionResults(items)
        })
        .catch(() => {
          if (!cancelled) setMentionResults([])
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false)
        })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [popoverMode, popoverQuery, nativeAvailable, ws.connectionId])

  useEffect(() => {
    setActiveIndex(0)
  }, [popoverMode, popoverQuery])

  const updateTriggersFromText = (value: string) => {
    const slashMatch = /^\/([a-z0-9_-]*)$/i.exec(value)
    if (slashMatch) {
      setPopoverMode('slash')
      setPopoverQuery(slashMatch[1] ?? '')
      return
    }
    const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(value)
    if (mentionMatch) {
      setPopoverMode('mention')
      setPopoverQuery(mentionMatch[1] ?? '')
      return
    }
    if (popoverMode !== 'none') {
      setPopoverMode('none')
      setPopoverQuery('')
    }
  }

  const applySlashCommand = useCallback((item: SlashCommandItem) => {
    setDraft(item.template)
    setPopoverMode('none')
    setPopoverQuery('')
    textareaRef.current?.focus()
  }, [])

  const applyMention = useCallback(
    (mention: AssistantEntityMention) => {
      addStagedMention(mention)
      setDraft((prev) => prev.replace(/(?:^|\s)@[^\s@]*$/, (m) => (m.startsWith(' ') ? ' ' : '')))
      setPopoverMode('none')
      setPopoverQuery('')
      textareaRef.current?.focus()
    },
    [addStagedMention],
  )

  const handleImageFiles = useCallback(
    async (files: File[]) => {
      if (!nativeAvailable) {
        toast.info(t('assistant.imagePreviewOnlyNotice'))
        return
      }
      const remaining = ASSISTANT_MAX_ATTACHMENTS_PER_MESSAGE - stagedImages.length
      if (remaining <= 0) {
        toast.err(
          t('assistant.imageLimitReached', {
            max: String(ASSISTANT_MAX_ATTACHMENTS_PER_MESSAGE),
          }),
        )
        return
      }
      for (const file of files.slice(0, remaining)) {
        if (!ACCEPTED_IMAGE_TYPES.has(file.type)) {
          toast.err(t('assistant.imageUnsupportedType'))
          continue
        }
        if (file.size > ASSISTANT_MAX_ATTACHMENT_BYTES) {
          toast.err(t('assistant.imageTooLarge'))
          continue
        }
        try {
          const base64 = await readFileAsBase64(file)
          await attachImageFile({
            mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp',
            dataBase64: base64,
            ...(file.name ? { name: file.name } : {}),
          })
        } catch (error) {
          toast.fail({ title: t('assistant.imageAttachFailed'), detail: error })
        }
      }
    },
    [nativeAvailable, stagedImages.length, attachImageFile, t],
  )

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(event.clipboardData?.items ?? [])
    const files: File[] = []
    for (const item of items) {
      if (item.kind === 'file' && ACCEPTED_IMAGE_TYPES.has(item.type)) {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      event.preventDefault()
      void handleImageFiles(files)
    }
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
    event.preventDefault()
    setDragging(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragging(false)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false)
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
      ACCEPTED_IMAGE_TYPES.has(f.type),
    )
    if (files.length === 0) return
    event.preventDefault()
    void handleImageFiles(files)
  }

  const canSend =
    nativeAvailable &&
    configured &&
    !isRunning &&
    (draft.trim().length > 0 || stagedImages.length > 0)

  const handleSubmit = async () => {
    if (!canSend) return
    const text = draft
    setDraft('')
    setPopoverMode('none')
    setPopoverQuery('')
    await sendMessage(text)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (popoverMode === 'slash' && slashCommands.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((prev) => (prev + 1) % slashCommands.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((prev) => (prev - 1 + slashCommands.length) % slashCommands.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const target = slashCommands[activeIndex] ?? slashCommands[0]
        if (target) applySlashCommand(target)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setPopoverMode('none')
        return
      }
    }

    if (popoverMode === 'mention') {
      if (event.key === 'Escape') {
        event.preventDefault()
        setPopoverMode('none')
        return
      }
      if (mentionResults.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActiveIndex((prev) => (prev + 1) % mentionResults.length)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActiveIndex(
            (prev) => (prev - 1 + mentionResults.length) % mentionResults.length,
          )
          return
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          const target = mentionResults[activeIndex] ?? mentionResults[0]
          if (target) applyMention(target)
          return
        }
      }
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      void handleSubmit()
    }
  }

  const showVisionWarning =
    stagedImages.length > 0 && activeModel !== null && !activeModel.vision

  return (
    <div
      data-assistant-composer=""
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative shrink-0 border-t border-stroke-soft-200 bg-bg-white-0 p-2.5"
    >
      {popoverMode !== 'none' && (
        <div
          role="listbox"
          aria-label={
            popoverMode === 'slash'
              ? t('assistant.slashMenuLabel')
              : t('assistant.mentionMenuLabel')
          }
          className="absolute right-2.5 bottom-full left-2.5 z-(--layer-overlay) mb-1.5 max-h-[220px] overflow-y-auto rounded-control border border-stroke-soft-200 bg-bg-white-0 p-1 shadow-lg"
        >
          {popoverMode === 'slash' ? (
            slashCommands.length === 0 ? (
              <div className="px-2.5 py-2 text-secondary text-text-soft-400">
                {t('assistant.slashNoMatch')}
              </div>
            ) : (
              slashCommands.map((item, idx) => (
                <Button
                  key={item.id}
                  size="3xsmall"
                  mode="ghost"
                  variant="neutral"
                  className={cn(
                    'flex h-auto w-full items-start justify-between gap-2 px-2 py-1.5 text-left',
                    idx === activeIndex && 'bg-bg-active',
                  )}
                  onClick={() => applySlashCommand(item)}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span className="mono text-secondary font-medium text-primary-text">
                        /{item.command}
                      </span>
                      <span className="truncate text-secondary text-text-strong-950">
                        {item.title}
                      </span>
                    </span>
                    {item.description && (
                      <span className="truncate text-micro text-text-soft-400">
                        {item.description}
                      </span>
                    )}
                  </span>
                </Button>
              ))
            )
          ) : mentionLoading ? (
            <div className="px-2.5 py-2 text-secondary text-text-soft-400">
              {t('assistant.mentionSearching')}
            </div>
          ) : mentionResults.length === 0 ? (
            <div className="px-2.5 py-2 text-secondary text-text-soft-400">
              {nativeAvailable
                ? t('assistant.mentionNoMatch')
                : t('assistant.mentionPreviewEmpty')}
            </div>
          ) : (
            mentionResults.map((item, idx) => (
              <Button
                key={`${item.kind}:${item.id}`}
                size="3xsmall"
                mode="ghost"
                variant="neutral"
                leftIcon={mentionKindIcon(item.kind)}
                className={cn(
                  'flex h-auto w-full items-center justify-between gap-2 px-2 py-1.5 text-left',
                  idx === activeIndex && 'bg-bg-active',
                )}
                onClick={() => applyMention(item)}
              >
                <span className="min-w-0 flex-1 truncate text-secondary text-text-strong-950">
                  {item.label}
                </span>
                <Badge size="small" color="gray" variant="soft">
                  {mentionKindLabel(t, item.kind)}
                </Badge>
              </Button>
            ))
          )}
        </div>
      )}

      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <Tooltip content={t('assistant.contextToggleHint')} side="top">
          <Chip
            size="xsmall"
            tone="primary"
            selected={contextAttached}
            onClick={() => setContextAttached(!contextAttached)}
          >
            {contextAttached
              ? (connection?.name ?? t('assistant.noWorkspace'))
              : t('assistant.contextDetached')}
          </Chip>
        </Tooltip>
        {contextAttached && selectedCount > 0 && (
          <Badge size="small" color="primary" variant="soft">
            {t('assistant.selectedProfilesBadge', { count: String(selectedCount) })}
          </Badge>
        )}
      </div>

      {(stagedMentions.length > 0 || stagedImages.length > 0) && (
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          {stagedMentions.map((mention) => (
            <Tag
              key={`${mention.kind}:${mention.id}`}
              variant="stroke"
              leftIcon={mentionKindIcon(mention.kind)}
              removeLabel={t('assistant.removeMention', { label: mention.label })}
              onRemove={() => removeStagedMention(mention.kind, mention.id)}
            >
              @{mention.label}
            </Tag>
          ))}
          {stagedImages.map((img) => (
            <div
              key={img.attachmentId}
              className="relative flex items-center gap-1 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-1"
            >
              <img
                src={img.previewUrl}
                alt={img.name ?? t('assistant.attachedImageAlt')}
                className="size-[36px] rounded-chip object-cover"
              />
              <IconButton
                size="3xsmall"
                label={t('assistant.removeImage')}
                icon={<CloseIcon className="size-3.5" />}
                onClick={() => removeStagedImage(img.attachmentId)}
              />
            </div>
          ))}
        </div>
      )}

      {showVisionWarning && (
        <Alert status="warning" variant="lighter" role="status" className="mb-1.5">
          {t('assistant.visionUnsupportedWarning')}
        </Alert>
      )}

      <div
        className={cn(
          'flex flex-col gap-2 rounded-control border p-2',
          dragging
            ? 'border-primary-base bg-primary-tint'
            : 'border-stroke-soft-200 bg-bg-weak-50',
        )}
      >
        <Textarea
          ref={textareaRef}
          rows={2}
          disabled={!nativeAvailable || !configured}
          value={draft}
          onChange={(e) => {
            const next = e.target.value
            setDraft(next)
            updateTriggersFromText(next)
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={
            !nativeAvailable
              ? t('assistant.previewDisabledPlaceholder')
              : !configured
                ? t('assistant.unconfiguredPlaceholder')
                : t('assistant.composerPlaceholder')
          }
          className="!min-h-[44px] !max-h-[140px] !border-0 !bg-transparent !p-0 !shadow-none"
        />

        <Input
          ref={fileInputRef}
          wrapperClassName="sr-only"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          tabIndex={-1}
          aria-label={t('assistant.attachImage')}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (files.length > 0) void handleImageFiles(files)
          }}
        />

        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              aria-label={t('assistant.insertMention')}
              disabled={!nativeAvailable || !configured}
              onClick={() => {
                setPopoverMode((prev) => (prev === 'mention' ? 'none' : 'mention'))
                setPopoverQuery('')
              }}
            >
              @
            </Button>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              aria-label={t('assistant.insertSlashCommand')}
              disabled={!nativeAvailable || !configured}
              onClick={() => {
                setPopoverMode((prev) => (prev === 'slash' ? 'none' : 'slash'))
                setPopoverQuery('')
              }}
            >
              /
            </Button>
            <IconButton
              size="3xsmall"
              disabled={!nativeAvailable || !configured}
              label={t('assistant.attachImage')}
              icon={<ImageUploadIcon className="size-3.5" />}
              onClick={() => fileInputRef.current?.click()}
            />
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              className="max-w-[140px]"
              onClick={(e) =>
                modelMenu.openFrom(e.currentTarget, modelMenuItems, {
                  heading: t('assistant.modelMenuHeading'),
                })
              }
            >
              <span className="truncate">{activeModelLabel}</span>
            </Button>
            <Button
              size="3xsmall"
              mode="ghost"
              variant="neutral"
              onClick={(e) =>
                reasoningMenu.openFrom(e.currentTarget, reasoningItems, {
                  heading: t('assistant.reasoningHeading'),
                })
              }
            >
              {reasoningLabel(t, activeEffort)}
            </Button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {isRunning ? (
              <Button
                size="3xsmall"
                variant="error"
                mode="lighter"
                leftIcon={<StopIcon className="size-3.5" />}
                onClick={() => void cancelActiveRun()}
              >
                {t('assistant.stop')}
              </Button>
            ) : (
              <Button
                size="3xsmall"
                disabled={!canSend}
                leftIcon={<PlayIcon className="size-3.5" />}
                onClick={() => void handleSubmit()}
              >
                {t('assistant.send')}
              </Button>
            )}
          </div>
        </div>
      </div>

      {modelMenu.node}
      {reasoningMenu.node}
    </div>
  )
}
