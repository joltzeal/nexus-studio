import { memo, useMemo, type ComponentPropsWithoutRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Streamdown } from 'streamdown'
import { code } from '@streamdown/code'
import { mermaid } from '@streamdown/mermaid'
import { cn } from '@proxyshard/shardx-ui-kit'
import { isNativeRaccoon } from '../../raccoon/runtime'

const STREAMDOWN_PLUGINS = { code, mermaid }

function isSafeExternalUrl(href: string | undefined): string | null {
  if (!href) return null
  const trimmed = href.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
  } catch {
    return null
  }
  return null
}

function SafeLink({ href, children, ...rest }: ComponentPropsWithoutRef<'a'>) {
  const safeUrl = isSafeExternalUrl(href)
  return (
    <a
      {...rest}
      href={safeUrl ?? '#'}
      rel="noreferrer noopener"
      onClick={(e) => {
        e.preventDefault()
        if (!safeUrl) return
        if (isNativeRaccoon()) {
          void invoke('external_url_open', { url: safeUrl }).catch(() => {})
        } else {
          window.open(safeUrl, '_blank', 'noopener,noreferrer')
        }
      }}
    >
      {children}
    </a>
  )
}

export const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  streaming = false,
  className,
}: {
  content: string
  streaming?: boolean
  className?: string
}) {
  const components = useMemo(() => ({ a: SafeLink }), [])
  return (
    <div
      data-selectable=""
      className={cn('assistant-prose min-w-0 break-words text-ui text-text-strong-950', className)}
    >
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        plugins={STREAMDOWN_PLUGINS}
        components={components}
      >
        {content}
      </Streamdown>
    </div>
  )
})
