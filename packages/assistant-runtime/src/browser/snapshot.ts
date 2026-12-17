export interface SnapshotElementRecord {
  ref: string
  tag: string
  role: string
  name: string
  type?: string
  placeholder?: string
  value?: string
  href?: string
  disabled?: boolean
  checked?: boolean | null
  expanded?: boolean | null
}

export interface PageSnapshotPayload {
  url: string
  title: string
  elements: SnapshotElementRecord[]
  textExcerpt: string
}

export interface FormattedSnapshotResult {
  origin: string
  framedText: string
  refCount: number
  truncated: boolean
}

const DEFAULT_MAX_SNAPSHOT_CHARS = 8_000
const HARD_MAX_SNAPSHOT_CHARS = 14_000
const SAFE_REF_RE = /^e\d{1,5}$/

export function isValidElementRef(ref: string): boolean {
  return SAFE_REF_RE.test(ref.trim())
}

export function extractSafeOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin
    }
    return parsed.protocol.replace(/:$/, '') || 'unknown'
  } catch {
    return 'unknown'
  }
}

export function validateNavigableUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 4096) {
    throw new Error('URL must be a non-empty http:// or https:// address')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid URL: ${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Blocked unsupported URL scheme "${parsed.protocol}"; only http:// and https:// are allowed`,
    )
  }
  return parsed
}

export function validateLoopbackCdpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Invalid CDP WebSocket endpoint')
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'http:') {
    throw new Error('CDP endpoint must use ws:// or http://')
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host !== '127.0.0.1' &&
    host !== 'localhost' &&
    host !== '::1' &&
    host !== '[::1]'
  ) {
    throw new Error(`Blocked non-loopback CDP host: ${host}`)
  }
  return parsed
}

export function sanitizeInlineText(raw: string | undefined, maxLen = 160): string {
  if (!raw) return ''
  const collapsed = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (collapsed.length <= maxLen) return collapsed
  return `${collapsed.slice(0, maxLen)}…`
}

export function redactPasswordValue(
  inputType: string | undefined,
  value: string | undefined,
): string {
  if (inputType && inputType.toLowerCase() === 'password') {
    return '[REDACTED]'
  }
  return sanitizeInlineText(value, 120)
}

/**
 * Wraps untrusted web page content in explicit framing tags while neutralizing
 * any closing tag sequence inside the page body to defend against prompt injection.
 */
export function wrapUntrustedWebContent(origin: string, body: string): string {
  const safeOrigin = sanitizeInlineText(origin, 200).replace(/"/g, '&quot;') || 'unknown'
  const neutralized = body.replace(
    /<\/untrusted_web_content>/gi,
    '</untrusted_web_content_escaped>',
  )
  return `<untrusted_web_content origin="${safeOrigin}">\n${neutralized}\n</untrusted_web_content>`
}

export function formatAriaSnapshot(
  payload: PageSnapshotPayload,
  maxChars = DEFAULT_MAX_SNAPSHOT_CHARS,
): FormattedSnapshotResult {
  const limit = Math.min(HARD_MAX_SNAPSHOT_CHARS, Math.max(500, Math.floor(maxChars)))
  const origin = extractSafeOrigin(payload.url)
  const lines: string[] = [
    `URL: ${sanitizeInlineText(payload.url, 400)}`,
    `Title: ${sanitizeInlineText(payload.title, 200) || '(untitled)'}`,
    `Interactive elements (${payload.elements.length}):`,
  ]

  for (const el of payload.elements) {
    const roleOrTag = el.role || el.tag
    const namePart = el.name ? ` "${sanitizeInlineText(el.name, 100)}"` : ''
    const attrs: string[] = []
    if (el.type && el.tag === 'input') attrs.push(`type=${el.type}`)
    if (el.placeholder)
      attrs.push(`placeholder="${sanitizeInlineText(el.placeholder, 60)}"`)
    const safeVal = redactPasswordValue(el.type, el.value)
    if (safeVal) attrs.push(`value="${safeVal}"`)
    if (el.href) attrs.push(`href="${sanitizeInlineText(el.href, 120)}"`)
    if (el.disabled) attrs.push('disabled')
    if (el.checked === true) attrs.push('checked')
    if (el.expanded === true) attrs.push('expanded')
    const attrStr = attrs.length > 0 ? ` (${attrs.join(', ')})` : ''
    lines.push(`[${el.ref}] ${roleOrTag}${namePart}${attrStr}`)
  }

  const excerpt = sanitizeInlineText(payload.textExcerpt, 2400)
  if (excerpt) {
    lines.push('', 'Visible text excerpt:', excerpt)
  }

  const joined = lines.join('\n')
  let truncated = false
  let body = joined
  if (joined.length > limit) {
    truncated = true
    body = `${joined.slice(0, limit)}\n…[truncated ${joined.length - limit} chars]`
  }

  return {
    origin,
    framedText: wrapUntrustedWebContent(origin, body),
    refCount: payload.elements.length,
    truncated,
  }
}

/**
 * Self-contained DOM script evaluated in the target page to tag visible interactive
 * elements with `data-raccoon-ai-ref="eN"` and return a compact ARIA summary.
 * Password input values are redacted inside the browser before crossing IPC.
 */
export const BROWSER_DOM_SNAPSHOT_SCRIPT = `(() => {
  const MAX_ELEMENTS = 250;
  const selector = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[contenteditable="true"]'
  ].join(',');

  document.querySelectorAll('[data-raccoon-ai-ref]').forEach((node) => {
    node.removeAttribute('data-raccoon-ai-ref');
  });

  const nodes = Array.from(document.querySelectorAll(selector));
  const elements = [];
  let refIdx = 0;

  for (const el of nodes) {
    if (elements.length >= MAX_ELEMENTS) break;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number(style.opacity) === 0 ||
      (rect.width === 0 && rect.height === 0)
    ) {
      continue;
    }

    refIdx += 1;
    const ref = 'e' + refIdx;
    el.setAttribute('data-raccoon-ai-ref', ref);

    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || '').trim() || tag;
    const ariaLabel = (el.getAttribute('aria-label') || '').trim();
    const labelText = el.labels && el.labels.length > 0
      ? Array.from(el.labels).map((l) => l.textContent || '').join(' ').trim()
      : '';
    const innerText = (el.innerText || el.textContent || '').trim();
    const name = (ariaLabel || labelText || innerText || el.getAttribute('title') || '').slice(0, 140);
    const inputType = tag === 'input' ? ((el.getAttribute('type') || 'text').toLowerCase()) : undefined;
    const placeholder = el.getAttribute('placeholder') || undefined;

    let value;
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (inputType === 'password') {
        value = '[REDACTED]';
      } else {
        value = String(el.value || '').slice(0, 140);
      }
    }

    const href = tag === 'a' ? (el.getAttribute('href') || undefined) : undefined;
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
    const checked =
      inputType === 'checkbox' || inputType === 'radio'
        ? Boolean(el.checked)
        : el.getAttribute('aria-checked') === 'true'
          ? true
          : null;
    const expandedAttr = el.getAttribute('aria-expanded');
    const expanded = expandedAttr === 'true' ? true : expandedAttr === 'false' ? false : null;

    elements.push({
      ref,
      tag,
      role,
      name,
      ...(inputType ? { type: inputType } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(value ? { value } : {}),
      ...(href ? { href } : {}),
      ...(disabled ? { disabled } : {}),
      ...(checked !== null ? { checked } : {}),
      ...(expanded !== null ? { expanded } : {}),
    });
  }

  const textExcerpt = (document.body ? (document.body.innerText || '') : '').slice(0, 3000);
  return {
    url: window.location.href || '',
    title: document.title || '',
    elements,
    textExcerpt,
  };
})()`
