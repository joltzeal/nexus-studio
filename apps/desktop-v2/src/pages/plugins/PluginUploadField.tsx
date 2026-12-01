import {
  useEffect,
  useId,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Button, IconButton, Input, cn } from '@proxyshard/shardx-ui-kit'
import {
  CloseIcon,
  FileGlyphIcon,
  FileUploadGlyphIcon,
  ImageFileIcon,
  ImageUploadIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'

export interface SelectedUploadFileInfo {
  name: string
  size?: number | null
  meta?: string | null
}

export function formatUploadBytes(bytes: number | null | undefined): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return null
  }
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    const kib = bytes / 1024
    return `${kib >= 100 ? Math.round(kib) : kib.toFixed(1)} KB`
  }
  const mib = bytes / (1024 * 1024)
  return `${mib >= 100 ? Math.round(mib) : mib.toFixed(1)} MB`
}

function hasFilePayload(event: DragEvent<HTMLElement>): boolean {
  if ((event.dataTransfer?.files?.length ?? 0) > 0) return true
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes('Files')
}

function useDropzoneState(options: {
  disabled: boolean
  multiple: boolean
  onFiles: (files: File[]) => void
}) {
  const { disabled, multiple, onFiles } = options
  const depthRef = useRef(0)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (disabled) {
      depthRef.current = 0
      setDragging(false)
    }
  }, [disabled])

  const onDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!hasFilePayload(event)) return
    event.preventDefault()
    event.stopPropagation()
    if (disabled) return
    depthRef.current += 1
    setDragging(true)
  }

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasFilePayload(event)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
    }
    if (!disabled && !dragging) {
      setDragging(true)
    }
  }

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!hasFilePayload(event)) return
    event.preventDefault()
    event.stopPropagation()
    depthRef.current = Math.max(0, depthRef.current - 1)
    if (depthRef.current === 0) {
      setDragging(false)
    }
  }

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasFilePayload(event)) return
    event.preventDefault()
    event.stopPropagation()
    depthRef.current = 0
    setDragging(false)
    if (disabled) return
    const list = Array.from(event.dataTransfer?.files ?? [])
    if (list.length === 0) return
    onFiles(multiple ? list : list.slice(0, 1))
  }

  return {
    dragging: dragging && !disabled,
    handlers: {
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
    },
  }
}

export interface PluginFileUploadFieldProps {
  label?: string
  ariaLabel?: string
  inputAriaLabel?: string
  title?: string
  loadingTitle?: string
  dragTitle?: string
  hint?: string
  buttonLabel?: string
  replaceButtonLabel?: string
  clearLabel?: string
  cancelLabel?: string
  accept: string
  multiple?: boolean
  disabled?: boolean
  isLoading?: boolean
  selectedFile?: SelectedUploadFileInfo | null
  actions?: ReactNode
  className?: string
  onFiles: (files: File[]) => void
  onClear?: () => void
  onCancel?: () => void
  onChooseClick?: () => void
}

export function PluginFileUploadField({
  label,
  ariaLabel,
  inputAriaLabel,
  title,
  loadingTitle,
  dragTitle,
  hint,
  buttonLabel,
  replaceButtonLabel,
  clearLabel,
  cancelLabel,
  accept,
  multiple = false,
  disabled = false,
  isLoading = false,
  selectedFile = null,
  actions,
  className,
  onFiles,
  onClear,
  onCancel,
  onChooseClick,
}: PluginFileUploadFieldProps) {
  const t = useT()
  const resolvedTitle = title ?? t('raccoon.pluginUpload.dropFileTitle')
  const resolvedDragTitle = dragTitle ?? t('raccoon.pluginUpload.dropFileActive')
  const resolvedButtonLabel = buttonLabel ?? t('raccoon.pluginUpload.chooseFile')
  const resolvedReplaceLabel =
    replaceButtonLabel ?? t('raccoon.pluginUpload.replaceFile')
  const resolvedClearLabel = clearLabel ?? t('raccoon.pluginUpload.clearFile')
  const resolvedCancelLabel = cancelLabel ?? t('raccoon.pluginUpload.cancel')
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const blocked = disabled || isLoading
  const { dragging, handlers } = useDropzoneState({
    disabled: blocked,
    multiple,
    onFiles,
  })

  const triggerPicker = () => {
    if (blocked) return
    if (onChooseClick) {
      onChooseClick()
      return
    }
    inputRef.current?.click()
  }

  const onZoneKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      triggerPicker()
    }
  }

  const sizeLabel = formatUploadBytes(selectedFile?.size)
  const selectedDetail = [
    sizeLabel,
    selectedFile?.meta,
    t('raccoon.pluginUpload.dropFileHint'),
  ]
    .filter(Boolean)
    .join(' / ')

  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={inputId} className="text-field-label text-text-strong-950">
          {label}
        </label>
      )}
      <section
        aria-label={ariaLabel ?? label ?? resolvedTitle}
        aria-busy={isLoading || undefined}
        data-upload-kind="file"
        data-dragging={dragging ? 'true' : undefined}
        tabIndex={blocked ? -1 : 0}
        onKeyDown={onZoneKeyDown}
        onClick={(event) => {
          const target = event.target instanceof Element ? event.target : null
          if (target?.closest('button, input, a, [role="button"]')) return
          triggerPicker()
        }}
        className={cn(
          'flex min-w-0 flex-wrap items-center gap-3 rounded-control border border-dashed p-3 outline-hidden transition-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus)',
          dragging
            ? 'border-primary-base bg-primary-tint'
            : selectedFile
              ? 'border-stroke-soft-200 bg-bg-weak-50 hover:bg-bg-hover'
              : 'border-stroke-soft-200 bg-bg-white-0 hover:bg-bg-hover',
          blocked && 'cursor-not-allowed opacity-60 hover:bg-bg-white-0',
          !blocked && 'cursor-pointer',
        )}
        {...handlers}
      >
        <span
          className={cn(
            'flex size-[36px] shrink-0 items-center justify-center rounded-control border border-stroke-soft-200',
            dragging
              ? 'border-primary-base/30 bg-bg-white-0 text-primary-base'
              : selectedFile
                ? 'bg-bg-white-0 text-primary-text'
                : 'bg-bg-weak-50 text-text-soft-400',
          )}
        >
          {selectedFile && !dragging ? (
            <FileGlyphIcon className="size-[16px]" />
          ) : (
            <FileUploadGlyphIcon className="size-[16px]" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          {dragging ? (
            <p className="m-0 truncate text-body font-medium text-primary-text">
              {resolvedDragTitle}
            </p>
          ) : isLoading && loadingTitle ? (
            <p role="status" className="m-0 text-body font-medium text-text-strong-950">
              {loadingTitle}
            </p>
          ) : selectedFile ? (
            <p
              data-selectable
              className="m-0 truncate text-body font-medium text-text-strong-950"
            >
              {selectedFile.name}
            </p>
          ) : (
            <p className="m-0 text-body text-text-strong-950">{resolvedTitle}</p>
          )}
          {(selectedFile ? selectedDetail : hint) && (
            <p className="m-0 mt-0.5 text-help text-text-sub-600">
              {selectedFile ? selectedDetail : hint}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {actions}
          {isLoading && onCancel && (
            <Button
              type="button"
              size="xsmall"
              mode="ghost"
              variant="neutral"
              onClick={(event) => {
                event.stopPropagation()
                onCancel()
              }}
            >
              {resolvedCancelLabel}
            </Button>
          )}
          {selectedFile && onClear && !isLoading && (
            <IconButton
              type="button"
              size="xsmall"
              mode="ghost"
              variant="neutral"
              label={resolvedClearLabel}
              disabled={blocked}
              icon={<CloseIcon className="size-3.5" />}
              onClick={(event) => {
                event.stopPropagation()
                onClear()
              }}
            />
          )}
          <Button
            type="button"
            size="xsmall"
            mode={selectedFile ? 'stroke' : 'lighter'}
            variant="neutral"
            isLoading={isLoading}
            disabled={blocked}
            onClick={(event) => {
              event.stopPropagation()
              triggerPicker()
            }}
          >
            {selectedFile ? resolvedReplaceLabel : resolvedButtonLabel}
          </Button>
        </div>

        <Input
          id={inputId}
          ref={inputRef}
          wrapperClassName="sr-only"
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={blocked}
          tabIndex={-1}
          aria-label={inputAriaLabel ?? label ?? resolvedButtonLabel}
          onChange={(event) => {
            const list = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (list.length > 0) {
              onFiles(multiple ? list : list.slice(0, 1))
            }
          }}
        />
      </section>
    </div>
  )
}

export interface PluginImageUploadFieldProps {
  label?: string
  ariaLabel?: string
  inputAriaLabel?: string
  title?: string
  fullTitle?: string
  dragTitle?: string
  hint?: string
  buttonLabel?: string
  replaceButtonLabel?: string
  clearLabel?: string
  accept?: string
  count?: number
  limit?: number
  disabled?: boolean
  isLoading?: boolean
  previewUrl?: string | null
  selectedImageName?: string | null
  cancelLabel?: string
  className?: string
  onFiles: (files: File[]) => void
  onCancel?: () => void
  onClear?: () => void
}

export function PluginImageUploadField({
  label,
  ariaLabel,
  inputAriaLabel,
  title,
  fullTitle,
  dragTitle,
  hint,
  buttonLabel,
  replaceButtonLabel,
  clearLabel,
  accept = 'image/png,image/jpeg,image/webp',
  count,
  limit,
  disabled = false,
  isLoading = false,
  previewUrl = null,
  selectedImageName = null,
  cancelLabel,
  className,
  onFiles,
  onCancel,
  onClear,
}: PluginImageUploadFieldProps) {
  const t = useT()
  const resolvedTitle = title ?? t('raccoon.pluginUpload.dropImageTitle')
  const resolvedFullTitle = fullTitle ?? t('raccoon.pluginUpload.imageFull')
  const resolvedDragTitle = dragTitle ?? t('raccoon.pluginUpload.dropImageActive')
  const resolvedHint = hint ?? t('raccoon.pluginUpload.dropImageHint')
  const resolvedButtonLabel = buttonLabel ?? t('raccoon.pluginUpload.chooseImage')
  const resolvedReplaceLabel =
    replaceButtonLabel ?? t('raccoon.pluginUpload.replaceImage')
  const resolvedClearLabel = clearLabel ?? t('raccoon.pluginUpload.clearImage')
  const resolvedCancelLabel = cancelLabel ?? t('raccoon.pluginUpload.cancelUpload')
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const multiple = limit === undefined || limit > 1
  const full = limit !== undefined && count !== undefined && count >= limit
  const blocked = disabled || isLoading || full
  const { dragging, handlers } = useDropzoneState({
    disabled: blocked,
    multiple,
    onFiles,
  })

  const triggerPicker = () => {
    if (blocked) return
    inputRef.current?.click()
  }

  const onZoneKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      triggerPicker()
    }
  }

  const hasSingleSelection = Boolean(previewUrl || selectedImageName)
  const hasCount = count !== undefined && limit !== undefined

  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {(label || hasCount) && (
        <div className="flex items-center justify-between gap-2">
          {label ? (
            <label htmlFor={inputId} className="text-field-label text-text-strong-950">
              {label}
            </label>
          ) : (
            <span />
          )}
          {hasCount && (
            <span className="tabular-nums text-micro text-text-soft-400">
              {t('raccoon.pluginUpload.imageCount', { count, limit })}
            </span>
          )}
        </div>
      )}

      <section
        aria-label={ariaLabel ?? label ?? resolvedTitle}
        aria-busy={isLoading || undefined}
        data-upload-kind="image"
        data-dragging={dragging ? 'true' : undefined}
        tabIndex={blocked ? -1 : 0}
        onKeyDown={onZoneKeyDown}
        onClick={(event) => {
          const target = event.target instanceof Element ? event.target : null
          if (target?.closest('button, input, a, [role="button"]')) return
          triggerPicker()
        }}
        className={cn(
          'flex min-w-0 flex-wrap items-center gap-3 rounded-control border border-dashed p-3 outline-hidden transition-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus)',
          dragging
            ? 'border-primary-base bg-primary-tint'
            : hasSingleSelection
              ? 'border-stroke-soft-200 bg-bg-weak-50 hover:bg-bg-hover'
              : 'border-stroke-soft-200 bg-bg-white-0 hover:bg-bg-hover',
          blocked && 'cursor-not-allowed opacity-60 hover:bg-bg-white-0',
          !blocked && 'cursor-pointer',
        )}
        {...handlers}
      >
        {previewUrl && !dragging ? (
          <span className="flex size-[44px] shrink-0 overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-white-0">
            <img
              src={previewUrl}
              alt={selectedImageName ?? t('raccoon.pluginUpload.imagePreviewAlt')}
              className="size-full object-cover"
            />
          </span>
        ) : (
          <span
            className={cn(
              'flex size-[40px] shrink-0 items-center justify-center rounded-control border border-stroke-soft-200',
              dragging
                ? 'border-primary-base/30 bg-bg-white-0 text-primary-base'
                : hasSingleSelection
                  ? 'bg-bg-white-0 text-primary-text'
                  : 'bg-bg-weak-50 text-text-soft-400',
            )}
          >
            {hasSingleSelection ? (
              <ImageFileIcon className="size-[18px]" />
            ) : (
              <ImageUploadIcon className="size-[18px]" />
            )}
          </span>
        )}

        <div className="min-w-0 flex-1">
          {dragging ? (
            <p className="m-0 truncate text-body font-medium text-primary-text">
              {resolvedDragTitle}
            </p>
          ) : isLoading ? (
            <p role="status" className="m-0 text-body font-medium text-text-strong-950">
              {t('raccoon.pluginUpload.imageUploading')}
            </p>
          ) : full ? (
            <p className="m-0 text-body text-text-sub-600">{resolvedFullTitle}</p>
          ) : selectedImageName ? (
            <p
              data-selectable
              className="m-0 truncate text-body font-medium text-text-strong-950"
            >
              {selectedImageName}
            </p>
          ) : (
            <p className="m-0 text-body text-text-strong-950">{resolvedTitle}</p>
          )}
          <p className="m-0 mt-0.5 text-help text-text-sub-600">
            {hasSingleSelection && !full
              ? t('raccoon.pluginUpload.dropImageReplace', { hint: resolvedHint })
              : resolvedHint}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isLoading && onCancel && (
            <Button
              type="button"
              size="xsmall"
              mode="ghost"
              variant="neutral"
              onClick={(event) => {
                event.stopPropagation()
                onCancel()
              }}
            >
              {resolvedCancelLabel}
            </Button>
          )}
          {hasSingleSelection && onClear && !isLoading && (
            <IconButton
              type="button"
              size="xsmall"
              mode="ghost"
              variant="neutral"
              label={resolvedClearLabel}
              disabled={disabled}
              icon={<CloseIcon className="size-3.5" />}
              onClick={(event) => {
                event.stopPropagation()
                onClear()
              }}
            />
          )}
          <Button
            type="button"
            size="xsmall"
            mode={hasSingleSelection ? 'stroke' : 'lighter'}
            variant="neutral"
            isLoading={isLoading && !onCancel}
            disabled={blocked}
            onClick={(event) => {
              event.stopPropagation()
              triggerPicker()
            }}
          >
            {hasSingleSelection ? resolvedReplaceLabel : resolvedButtonLabel}
          </Button>
        </div>

        <Input
          id={inputId}
          ref={inputRef}
          wrapperClassName="sr-only"
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={blocked}
          tabIndex={-1}
          aria-label={inputAriaLabel ?? label ?? resolvedButtonLabel}
          onChange={(event) => {
            const list = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (list.length > 0) {
              onFiles(multiple ? list : list.slice(0, 1))
            }
          }}
        />
      </section>
    </div>
  )
}
