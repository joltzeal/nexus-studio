import { useRef, useState, type DragEvent } from 'react'
import { Button, IconButton, Input, cn } from '@proxyshard/shardx-ui-kit'
import type { InitialImage } from '../../../raccoon/plugins/ai-image/reference-transfer'
import type { StoredFile } from '../../../raccoon/plugins/ai-image/types'
import { CloseIcon, UploadIcon } from '../../../shared/icons'
import { RecordImage } from './RecordImage'

export interface Reference {
  key: string
  name: string
  state: 'uploading' | 'ready' | 'failed'
  file: StoredFile | null
  error: string | null
  local?: File
  remote?: InitialImage
  preview?: string
}

export function AddReference({
  count,
  limit,
  disabled,
  onFiles,
}: {
  count: number
  limit: number
  disabled: boolean
  onFiles: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const full = count >= limit
  function files(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setDragging(false)
    if (disabled || full) return
    const selected = [...event.dataTransfer.files]
    if (selected.length > 0) onFiles(selected)
  }
  return (
    <section
      aria-label="添加参考图片"
      aria-busy={disabled || undefined}
      className={cn(
        'flex flex-wrap items-center gap-3 rounded-control border border-dashed border-stroke-soft-200 p-3',
        dragging && !disabled && !full && 'border-primary-base bg-primary-tint',
      )}
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = disabled || full ? 'none' : 'copy'
        if (!disabled && !full) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={files}
    >
      <span className="flex size-[36px] shrink-0 items-center justify-center rounded-full bg-bg-weak-50 text-text-soft-400">
        <UploadIcon className="size-[16px]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-body text-text-strong-950">
          {full ? '已达到参考图上限' : '拖入图片，或从本机选择'}
        </p>
        <p className="m-0 mt-0.5 text-help text-text-sub-600">
          PNG、JPEG、WebP / 单张最多 8 MiB / 已选择 {count}/{limit} 张
        </p>
      </div>
      <Button
        size="xsmall"
        mode="stroke"
        variant="neutral"
        disabled={disabled || full}
        onClick={() => input.current?.click()}
      >
        选择图片
      </Button>
      <Input
        ref={input}
        wrapperClassName="sr-only"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple={limit > 1}
        disabled={disabled || full}
        tabIndex={-1}
        aria-label="选择本地参考图片"
        onChange={(event) => {
          const selected = [...(event.target.files ?? [])]
          event.target.value = ''
          if (selected.length > 0) onFiles(selected)
        }}
      />
    </section>
  )
}

export function ReferenceCard({
  reference,
  index,
  disabled,
  onRemove,
  onRetry,
}: {
  reference: Reference
  index: number
  disabled: boolean
  onRemove: () => void
  onRetry: () => void
}) {
  const status =
    reference.error ??
    (reference.state === 'ready'
      ? '已上传'
      : reference.state === 'failed'
        ? '上传失败'
        : reference.remote && !reference.local
          ? '正在从来源传输'
          : '正在上传')
  return (
    <figure className="m-0 flex min-w-0 flex-col overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-white-0">
      <div className="relative aspect-[4/3] overflow-hidden bg-bg-weak-50">
        {reference.preview ? (
          <img
            src={reference.preview}
            alt={reference.name}
            className="size-full object-contain"
          />
        ) : reference.file ? (
          <RecordImage file={reference.file} alt={reference.name} className="size-full" />
        ) : (
          <span className="flex size-full flex-col items-center justify-center gap-1 p-3 text-center text-help text-text-soft-400">
            <UploadIcon className="size-[16px]" />
            {reference.remote && !reference.local ? '等待来源图片传输' : '等待图片预览'}
          </span>
        )}
        <span className="absolute left-1.5 top-1.5 rounded-chip-sm bg-bg-raised px-1.5 py-0.5 text-micro text-text-sub-600 shadow-[var(--shadow-xs)]">
          图 {index + 1}
        </span>
        <IconButton
          label={`移除 ${reference.name}`}
          icon={<CloseIcon className="size-[12px]" />}
          size="3xsmall"
          mode="ghost"
          variant="neutral"
          disabled={disabled}
          className="absolute right-1.5 top-1.5 bg-bg-raised shadow-[var(--shadow-xs)]"
          onClick={onRemove}
        />
        {reference.state === 'uploading' && (
          <span
            aria-hidden="true"
            className="absolute bottom-2 right-2 size-3.5 animate-spin rounded-full border-2 border-stroke-soft-200 border-t-primary-base"
          />
        )}
      </div>
      <figcaption className="flex min-w-0 flex-col gap-1 p-2">
        <span className="truncate text-help text-text-strong-950">{reference.name}</span>
        <span
          role="status"
          className={cn(
            'line-clamp-2 text-micro',
            reference.error || reference.state === 'failed'
              ? 'text-error-text'
              : 'text-text-sub-600',
          )}
        >
          {status}
        </span>
        {reference.state === 'failed' && (
          <Button
            size="3xsmall"
            mode="ghost"
            variant="neutral"
            className="self-start"
            disabled={disabled}
            onClick={onRetry}
          >
            重试上传
          </Button>
        )}
      </figcaption>
    </figure>
  )
}
