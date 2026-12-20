import { useEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'

const EMAIL_ALLOWED_TAGS = [
  'a',
  'img',
  'style',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'colgroup',
  'col',
  'caption',
  'p',
  'div',
  'span',
  'br',
  'hr',
  'b',
  'strong',
  'em',
  'i',
  'u',
  's',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'center',
  'font',
  'sup',
  'sub',
  'small',
  'mark',
  'section',
  'article',
  'header',
  'footer',
]

const EMAIL_ALLOWED_ATTR = [
  'href',
  'src',
  'alt',
  'title',
  'width',
  'height',
  'align',
  'valign',
  'bgcolor',
  'color',
  'border',
  'cellpadding',
  'cellspacing',
  'colspan',
  'rowspan',
  'dir',
  'lang',
  'style',
  'class',
  'target',
  'rel',
  'data-blocked-src',
]

const EMAIL_FORBID_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'svg',
  'math',
  'meta',
  'base',
  'link',
  'noscript',
]

function sanitizeEmailDocument(
  rawHtml: string,
  inlineImages: Record<string, string> | undefined,
  showRemoteImages: boolean,
): { sanitizedHtml: string; blockedRemoteCount: number } {
  const parser = new DOMParser()
  const clean = DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: EMAIL_ALLOWED_TAGS,
    ALLOWED_ATTR: EMAIL_ALLOWED_ATTR,
    FORBID_TAGS: EMAIL_FORBID_TAGS,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    KEEP_CONTENT: true,
    FORCE_BODY: true,
    ADD_TAGS: ['style'],
  })
  const doc = parser.parseFromString(clean, 'text/html')

  // Rewrite links safely: allow http(s) and mailto only.
  doc.querySelectorAll('a').forEach((anchor) => {
    const rawHref = (anchor.getAttribute('href') ?? '').trim()
    if (!rawHref) {
      anchor.removeAttribute('href')
      return
    }
    if (/^(https?:|mailto:)/i.test(rawHref)) {
      anchor.setAttribute('href', rawHref)
      anchor.setAttribute('rel', 'noopener noreferrer')
    } else {
      anchor.removeAttribute('href')
    }
  })

  // Resolve cid: inline images and optionally block external tracking images.
  let blockedRemoteCount = 0
  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim()
    if (!src) return
    if (/^cid:/i.test(src)) {
      const cid = src.slice(4).replace(/^<|>$/g, '').trim()
      const dataUrl = inlineImages?.[cid]
      if (dataUrl && dataUrl.startsWith('data:image/')) {
        img.setAttribute('src', dataUrl)
      } else {
        img.removeAttribute('src')
      }
      return
    }
    if (/^data:image\//i.test(src)) {
      return
    }
    if (/^https?:/i.test(src)) {
      if (!showRemoteImages) {
        img.setAttribute('data-blocked-src', src)
        img.removeAttribute('src')
        blockedRemoteCount += 1
        img.style.display = 'none'
      }
      return
    }
    img.removeAttribute('src')
  })

  // Strip CSS url(...) references to remote trackers when remote images are blocked.
  if (!showRemoteImages) {
    doc.querySelectorAll('style').forEach((styleEl) => {
      if (styleEl.textContent) {
        styleEl.textContent = styleEl.textContent.replace(
          /url\s*\(\s*['"]?https?:[^)]+\)/gi,
          'none',
        )
      }
    })
  }

  return { sanitizedHtml: doc.body.innerHTML, blockedRemoteCount }
}

function readHostThemePalette(): {
  text: string
  bg: string
  link: string
  border: string
  isDark: boolean
} {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      text: 'inherit',
      bg: 'transparent',
      link: 'inherit',
      border: 'currentColor',
      isDark: false,
    }
  }
  const root = document.documentElement
  const style = getComputedStyle(root)
  const themeAttr = root.getAttribute('data-theme')
  const isDark = themeAttr === 'dark'
  return {
    text: style.getPropertyValue('--text-strong-950').trim() || (isDark ? 'CanvasText' : 'CanvasText'),
    bg: 'transparent',
    link: style.getPropertyValue('--primary-text').trim() || style.getPropertyValue('--color-primary-base').trim() || 'LinkText',
    border: style.getPropertyValue('--stroke-soft-200').trim() || 'GrayText',
    isDark,
  }
}

export interface MailHtmlFrameProps {
  html: string | null
  body: string
  plainText: boolean
  paperMode: boolean
  showRemoteImages: boolean
  inlineImages?: Record<string, string> | undefined
  onBlockedImagesChange?: ((count: number) => void) | undefined
  onOpenLink?: ((url: string) => void) | undefined
  onMailto?: ((email: string) => void) | undefined
  onHoverLink?: ((url: string | null) => void) | undefined
}

export function MailHtmlFrame({
  html,
  body,
  plainText,
  paperMode,
  showRemoteImages,
  inlineImages,
  onBlockedImagesChange,
  onOpenLink,
  onMailto,
  onHoverLink,
}: MailHtmlFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(140)

  const sanitized = useMemo(() => {
    if (!html || !html.trim() || plainText) {
      return { sanitizedHtml: '', blockedRemoteCount: 0 }
    }
    return sanitizeEmailDocument(html, inlineImages, showRemoteImages)
  }, [html, inlineImages, plainText, showRemoteImages])

  useEffect(() => {
    onBlockedImagesChange?.(sanitized.blockedRemoteCount)
  }, [sanitized.blockedRemoteCount, onBlockedImagesChange])

  const srcDoc = useMemo(() => {
    if (!sanitized.sanitizedHtml) return ''
    const palette = readHostThemePalette()
    const baseBg = paperMode ? '#ffffff' : 'transparent'
    const baseColor = paperMode ? '#18181b' : palette.text
    const scheme = paperMode ? 'light' : palette.isDark ? 'dark' : 'light'
    const linkColor = paperMode ? '#0969da' : palette.link

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${showRemoteImages ? 'https: http:' : ''}; style-src 'unsafe-inline'; font-src data:;" />
<style>
  :root { color-scheme: ${scheme}; }
  html, body {
    margin: 0;
    padding: ${paperMode ? '14px 16px' : '2px 0'};
    background: ${baseBg};
    color: ${baseColor};
    font-family: -apple-system, BlinkMacSystemFont, "Inter Variable", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 13px;
    line-height: 1.62;
    word-break: break-word;
    overflow-wrap: anywhere;
    overflow-x: hidden !important;
    max-width: 100% !important;
    -webkit-user-select: text !important;
    user-select: text !important;
    cursor: auto;
  }
  *, *::before, *::after {
    box-sizing:border-box!important;
    max-width: 100% !important;
    -webkit-user-select: text !important;
    user-select: text !important;
  }
  a {
    color: ${linkColor};
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  img {
    max-width: 100% !important;
    height: auto !important;
  }
  table {
    max-width: 100% !important;
    width: auto;
    border-collapse: collapse;
    table-layout: auto;
  }
  td, th {
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  pre, code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    white-space: pre-wrap !important;
    word-break: break-word !important;
    overflow-wrap: anywhere !important;
  }
  blockquote {
    margin: 8px 0;
    padding-left: 12px;
    border-left: 2px solid ${paperMode ? '#d4d4d8' : palette.border};
    opacity: 0.85;
  }
  p { margin: 0 0 8px; }
  p:last-child { margin-bottom: 0; }
</style>
</head>
<body>${sanitized.sanitizedHtml}</body>
</html>`
  }, [paperMode, sanitized.sanitizedHtml, showRemoteImages])

  useEffect(() => {
    const iframe = iframeRef.current
    if (!iframe || !srcDoc) return

    let observer: ResizeObserver | null = null
    let cleanupListeners: (() => void) | null = null

    const attach = () => {
      cleanupListeners?.()
      observer?.disconnect()
      const doc = iframe.contentDocument
      if (!doc?.body) return

      const measure = () => {
        const nextHeight = Math.max(
          48,
          Math.ceil(Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight)),
        )
        setHeight(nextHeight)
      }

      const handleClick = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null
        const anchor = target?.closest('a') as HTMLAnchorElement | null
        if (!anchor) return
        const href = (anchor.getAttribute('href') ?? '').trim()
        if (!href) return
        event.preventDefault()
        event.stopPropagation()
        if (/^mailto:/i.test(href)) {
          onMailto?.(href.slice(7).split('?')[0] ?? '')
          return
        }
        if (/^https?:/i.test(href)) {
          onOpenLink?.(href)
        }
      }

      const handleMouseOver = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null
        const anchor = target?.closest('a') as HTMLAnchorElement | null
        if (anchor) {
          const href = (anchor.getAttribute('href') ?? '').trim()
          onHoverLink?.(href || null)
        }
      }

      const handleMouseOut = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null
        if (target?.closest('a')) onHoverLink?.(null)
      }

      doc.addEventListener('click', handleClick, true)
      doc.addEventListener('mouseover', handleMouseOver)
      doc.addEventListener('mouseout', handleMouseOut)

      cleanupListeners = () => {
        doc.removeEventListener('click', handleClick, true)
        doc.removeEventListener('mouseover', handleMouseOver)
        doc.removeEventListener('mouseout', handleMouseOut)
        onHoverLink?.(null)
      }

      measure()
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(measure)
        observer.observe(doc.body)
      }
      doc.querySelectorAll('img').forEach((img) => {
        img.addEventListener('load', measure, { once: true })
        img.addEventListener('error', measure, { once: true })
      })
    }

    iframe.addEventListener('load', attach)
    attach()

    return () => {
      iframe.removeEventListener('load', attach)
      observer?.disconnect()
      cleanupListeners?.()
    }
  }, [srcDoc, onHoverLink, onMailto, onOpenLink])

  if (plainText || !sanitized.sanitizedHtml) {
    return (
      <pre
        data-selectable
        className="m-0 min-w-0 whitespace-pre-wrap break-words rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3 font-mono text-secondary leading-relaxed text-text-strong-950"
      >
        {body || '（空正文）'}
      </pre>
    )
  }

  return (
    <div
      className={`min-w-0 overflow-hidden rounded-control ${
        paperMode ? 'border border-stroke-soft-200 bg-static-white' : ''
      }`}
    >
      <iframe
        ref={iframeRef}
        aria-label="邮件正文"
        sandbox="allow-same-origin"
        scrolling="no"
        srcDoc={srcDoc}
        style={{ height }}
        className="block w-full min-w-0 border-0 bg-transparent"
      />
    </div>
  )
}
