export function isValidGeoCustomUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

export function isValidStunServer(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  const stripped = trimmed.replace(/^(?:stuns?:\/\/|stuns?:)/, '').replace(/\/+$/, '')
  if (
    !stripped ||
    stripped.length > 255 ||
    /[\u0000-\u001f\u007f\s/?#@\\]/.test(stripped)
  ) {
    return false
  }
  const colonAt = stripped.lastIndexOf(':')
  const host = colonAt >= 0 ? stripped.slice(0, colonAt) : stripped
  const portText = colonAt >= 0 ? stripped.slice(colonAt + 1) : null
  if (portText !== null) {
    if (!/^\d+$/.test(portText)) return false
    const port = Number(portText)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return (
    host.length > 0 &&
    /^[A-Za-z0-9.-]+$/.test(host) &&
    !host.startsWith('.') &&
    !host.startsWith('-') &&
    !host.endsWith('.') &&
    !host.endsWith('-')
  )
}
