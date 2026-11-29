import { useMemo } from 'react'
import DOMPurify from 'dompurify'
import { safeMailStyle } from '@nexus/plugin-contracts/mail-style'
import { Textarea } from '@proxyshard/shardx-ui-kit'

const ALLOWED_TAGS = [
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
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'sup',
  'sub',
  'small',
]

DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName !== 'style') return
  const safe = data.attrValue
    .split(';')
    .flatMap((declaration) => {
      const separator = declaration.indexOf(':')
      if (separator <= 0) return []
      const property = declaration.slice(0, separator).trim().toLowerCase()
      const value = declaration.slice(separator + 1).trim()
      return safeMailStyle(property, value) ? [`${property}: ${value}`] : []
    })
    .join('; ')
  if (safe) data.attrValue = safe
  else data.keepAttr = false
})

export function MailBody({
  html,
  body,
  plainText,
}: {
  html: string | null
  body: string
  plainText: boolean
}) {
  const safeHtml = useMemo(
    () =>
      html?.trim() && !plainText
        ? DOMPurify.sanitize(html, {
            ALLOWED_TAGS,
            ALLOWED_ATTR: ['style'],
            ALLOW_DATA_ATTR: false,
            ALLOW_ARIA_ATTR: false,
            FORBID_TAGS: ['a', 'img', 'iframe', 'object', 'embed', 'form', 'svg', 'math'],
          })
        : '',
    [html, plainText],
  )

  return safeHtml ? (
    <div
      role="region"
      aria-label="邮件正文"
      className="mail-html mt-3 min-w-0 wrap-anywhere text-secondary text-text-strong-950"
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  ) : (
    <Textarea className="mt-3" label="邮件正文" rows={16} readOnly value={body} />
  )
}
