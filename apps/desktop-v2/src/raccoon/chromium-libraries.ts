import type { BrowserConnection } from '@nexus/contracts/browser'

export function providerSupportsChromiumLibraries(
  providerId: string | null | undefined,
): boolean {
  return (
    providerId === 'shardbrowser' ||
    providerId === 'cloakbrowser' ||
    providerId === 'aliasmode'
  )
}

export function connectionSupportsChromiumBookmarks(
  connection: BrowserConnection | null | undefined,
): boolean {
  if (!connection) return false
  if (typeof connection.capabilities?.bookmarks === 'boolean') {
    return connection.capabilities.bookmarks
  }
  return providerSupportsChromiumLibraries(connection.providerId)
}

export function connectionSupportsChromiumExtensions(
  connection: BrowserConnection | null | undefined,
): boolean {
  if (!connection) return false
  if (typeof connection.capabilities?.extensions === 'boolean') {
    return connection.capabilities.extensions
  }
  return providerSupportsChromiumLibraries(connection.providerId)
}

export function profileSupportsChromiumExtensions(
  providerId: string | null | undefined,
  aliasEngine?: string | null,
): boolean {
  if (providerId === 'shardbrowser' || providerId === 'cloakbrowser') return true
  if (providerId === 'aliasmode') return aliasEngine !== 'firefox'
  return false
}
