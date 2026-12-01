import { Button, IconButton, cn } from '@proxyshard/shardx-ui-kit'
import type { InitialImage } from '../../../raccoon/plugins/ai-image/reference-transfer'
import type { StoredFile } from '../../../raccoon/plugins/ai-image/types'
import { CloseIcon, UploadIcon } from '../../../shared/icons'
import { PluginImageUploadField } from '../PluginUploadField'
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
  return (
    <PluginImageUploadField
      ariaLabel="添加参考图片"
      inputAriaLabel="选择本地参考图片"
      title="拖入图片，或从本机选择"
      fullTitle="已达到参考图上限"
      buttonLabel="选择图片"
      hint={`PNG、JPEG、WebP / 单张最多 8 MiB / 已选择 ${count}/${limit} 张`}
      accept="image/jpeg,image/png,image/webp"
      count={count}
      limit={limit}
      disabled={disabled}
      onFiles={onFiles}
    />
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
