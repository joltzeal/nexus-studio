export function mapsBuildKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let key = value.trim()
  if (/^(?:export\s+)?[A-Z][A-Z0-9_]*=/.test(key)) {
    key = key.replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*=/, '').trim()
  }
  if (
    key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) ||
      (key.startsWith("'") && key.endsWith("'")))
  ) {
    key = key.slice(1, -1).trim()
  }
  return key.length >= 10 && key.length <= 512 && !/\s/.test(key) ? key : null
}
