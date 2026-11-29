import { SCHEMES, type Scheme } from './model.ts'

export type ParsedProxyLink = {
  scheme: Scheme
  host: string
  port: number
  username: string
  password: string
}

const MAX_LENGTH = 4096

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function toPort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value)) return null
  const port = Number(value)
  return port >= 1 && port <= 65535 ? port : null
}

function splitHostPort(value: string): { host: string; port: string } | null {
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end < 0) return null
    const rest = value.slice(end + 1)
    if (!rest.startsWith(':')) return null
    return { host: value.slice(1, end), port: rest.slice(1) }
  }
  const index = value.lastIndexOf(':')
  if (index <= 0) return null
  return { host: value.slice(0, index), port: value.slice(index + 1) }
}

function parseUserinfo(scheme: Scheme, rest: string): ParsedProxyLink | null {
  const at = rest.lastIndexOf('@')
  if (at <= 0) return null
  const parts = splitHostPort(rest.slice(at + 1))
  if (!parts || parts.host === '') return null
  const port = toPort(parts.port)
  if (port === null) return null
  const userinfo = rest.slice(0, at)
  const colon = userinfo.indexOf(':')
  const username = decode(colon < 0 ? userinfo : userinfo.slice(0, colon))
  const password = decode(colon < 0 ? '' : userinfo.slice(colon + 1))
  if (username === null || password === null) return null
  return { scheme, host: parts.host, port, username, password }
}

/** `host:port[:username[:password]]`; the password may contain colons. */
function parseColonChain(scheme: Scheme, rest: string): ParsedProxyLink | null {
  const head = rest.startsWith('[')
    ? rest.slice(0, rest.indexOf(']') + 1)
    : (rest.split(':')[0] ?? '')
  const tail = rest.slice(head.length)
  if (head === '' || !tail.startsWith(':')) return null
  const fields = tail.slice(1).split(':')
  const port = toPort(fields[0] ?? '')
  if (port === null) return null
  const username = decode(fields.length > 1 ? (fields[1] ?? '') : '')
  const password = decode(fields.length > 2 ? fields.slice(2).join(':') : '')
  if (username === null || password === null) return null
  return {
    scheme,
    host: head.replace(/^\[|\]$/g, ''),
    port,
    username,
    password,
  }
}

/**
 * Reads the spellings proxy providers commonly hand out:
 *
 *   socks5://user:password@host:port
 *   http://host:port:username:password
 *
 * A colon-chain password may itself contain `@` or `:`, so a failed userinfo
 * read falls through to the colon-chain parser instead of rejecting the link.
 */
export function parseProxyLink(raw: string): ParsedProxyLink | null {
  let value = raw.trim()
  if (value === '' || value.length > MAX_LENGTH || /\s/.test(value)) return null
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('<') && value.endsWith('>'))
  ) {
    value = value.slice(1, -1).trim()
  }
  const separator = value.indexOf('://')
  if (separator <= 0) return null
  const scheme = value.slice(0, separator).toLowerCase() as Scheme
  if (!SCHEMES.includes(scheme)) return null
  let rest = value.slice(separator + 3)
  if (rest.endsWith('/')) rest = rest.slice(0, -1)
  if (rest === '') return null
  return parseUserinfo(scheme, rest) ?? parseColonChain(scheme, rest)
}
