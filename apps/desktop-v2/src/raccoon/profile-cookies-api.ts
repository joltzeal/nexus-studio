import { nativeApi } from './api'
import { workspace } from './store'

function activeProfile(profileId: string) {
  const connectionId = workspace.state.connectionId
  const profile = workspace.state.profiles.find((row) => row.id === profileId)
  if (!connectionId || !profile || profile.connectionId !== connectionId) {
    throw new Error('Profile 不属于当前 Workspace')
  }
  return { connectionId, profile }
}

function cookieContext(profileId: string): string {
  const { connectionId, profile } = activeProfile(profileId)
  if (profile.providerId !== 'shardbrowser' && profile.providerId !== 'bitbrowser') {
    throw new Error('当前浏览器接入不支持 Cookie 导入导出')
  }
  return connectionId
}

function cdpContext(profileId: string): string {
  const { connectionId, profile } = activeProfile(profileId)
  if (
    profile.providerId !== 'shardbrowser' &&
    profile.providerId !== 'cloakbrowser' &&
    profile.providerId !== 'bitbrowser'
  ) {
    throw new Error('当前浏览器接入不支持读取调试地址')
  }
  return connectionId
}

function shardProfileContext(profileId: string): string {
  const { connectionId, profile } = activeProfile(profileId)
  if (profile.providerId !== 'shardbrowser') {
    throw new Error('此操作仅支持 ShardBrowser Profile')
  }
  return connectionId
}

export type ClearLocalDataOptions = {
  cookies: boolean
  cache: boolean
  siteData: boolean
  history: boolean
}

export type ClearLocalDataScope = 'cookies' | 'cache' | 'siteData' | 'history'

export type ClearLocalDataResult = {
  profileId: string
  removedEntries: number
  freedBytes: number
  clearedScopes: ClearLocalDataScope[]
}

const CLEAR_LOCAL_DATA_SCOPES = new Set<string>(['cookies', 'cache', 'siteData', 'history'])

function bitProfileContext(profileId: string): string {
  const { connectionId, profile } = activeProfile(profileId)
  if (profile.providerId !== 'bitbrowser') {
    throw new Error('此操作仅支持比特浏览器 Profile')
  }
  return connectionId
}

function bitConnectionContext(): string {
  const connectionId = workspace.state.connectionId
  const connection = workspace.state.connections.find((row) => row.id === connectionId)
  if (!connectionId || connection?.providerId !== 'bitbrowser') {
    throw new Error('此操作仅支持比特浏览器 Workspace')
  }
  return connectionId
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('操作返回数量格式无效')
  }
  return value
}

export async function nativeCookiesImport(
  profileId: string,
  cookies: unknown[],
): Promise<number> {
  const connectionId = cookieContext(profileId)
  return count(
    await nativeApi.call('shardbrowser_cookies_import', {
      connectionId,
      profileId,
      cookies,
    }),
  )
}

export async function nativeCookiesExportToFile(
  profileId: string,
  path: string,
): Promise<number> {
  const connectionId = cookieContext(profileId)
  return count(
    await nativeApi.call('shardbrowser_cookies_export_to_file', {
      connectionId,
      profileId,
      path,
    }),
  )
}

export async function nativeProfileCdp(profileId: string) {
  const value = await nativeApi.call('shardbrowser_profile_cdp', {
    connectionId: cdpContext(profileId),
    profileId,
  })
  if (!value || typeof value !== 'object') throw new Error('调试地址格式无效')
  const row = value as Record<string, unknown>
  if (
    typeof row.port !== 'number' ||
    !Number.isInteger(row.port) ||
    row.port < 1 ||
    row.port > 65535 ||
    typeof row.http_url !== 'string' ||
    row.http_url !== `http://127.0.0.1:${row.port}` ||
    typeof row.web_socket_debugger_url !== 'string'
  )
    throw new Error('调试地址格式无效')
  const socket = new URL(row.web_socket_debugger_url)
  if (
    socket.protocol !== 'ws:' ||
    socket.hostname !== '127.0.0.1' ||
    Number(socket.port) !== row.port ||
    socket.username ||
    socket.password ||
    socket.search ||
    socket.hash ||
    !/^\/devtools\/browser\/[\w-]+$/.test(socket.pathname)
  )
    throw new Error('调试地址格式无效')
  return {
    port: row.port,
    http_url: row.http_url,
    web_socket_debugger_url: row.web_socket_debugger_url,
  }
}

export async function nativeProfileFocus(profileId: string): Promise<void> {
  await nativeApi.call('shardbrowser_profile_focus', {
    connectionId: cdpContext(profileId),
    profileId,
  })
}

export async function nativeProfileSetPin(id: string, pinned: boolean): Promise<boolean> {
  const { connectionId } = activeProfile(id)
  const value = await nativeApi.call('browser_window_set_pin', {
    connectionId,
    id,
    pinned,
  })
  if (typeof value !== 'boolean' || value !== pinned)
    throw new Error('Profile 置顶返回格式无效')
  return value
}

export async function nativeProfileSetColor(
  id: string,
  color: string | null,
): Promise<string | null> {
  const { connectionId } = activeProfile(id)
  const value = await nativeApi.call('browser_window_set_color', {
    connectionId,
    id,
    color: color && color.trim() ? color.trim() : null,
  })
  if (value !== null && typeof value !== 'string')
    throw new Error('Profile 颜色返回格式无效')
  return value
}

export async function nativeBitBrowserClearCookies(profileId: string): Promise<void> {
  const connectionId = bitProfileContext(profileId)
  await nativeApi.call('browser_bitbrowser_clear_cookies', {
    connectionId,
    id: profileId,
  })
}

export async function nativeBitBrowserResetClosing(profileId: string): Promise<void> {
  bitProfileContext(profileId)
  await nativeApi.call('browser_bitbrowser_reset_closing', {
    id: profileId,
  })
  await workspace.refresh().catch(() => {})
}

export async function nativeBitBrowserClearCache(ids: string[]): Promise<number> {
  const connectionId = bitConnectionContext()
  return count(
    await nativeApi.call('browser_bitbrowser_clear_cache', {
      connectionId,
      ids,
    }),
  )
}

export async function nativeBitBrowserArrange(
  mode: 'box' | 'diagonal',
  ids?: string[],
): Promise<number> {
  const connectionId = bitConnectionContext()
  return count(
    await nativeApi.call('browser_bitbrowser_arrange', {
      connectionId,
      mode,
      ...(ids && ids.length > 0 ? { ids } : {}),
    }),
  )
}

export async function nativeShardBrowserClearLocalData(
  profileId: string,
  options: ClearLocalDataOptions,
): Promise<ClearLocalDataResult> {
  const connectionId = shardProfileContext(profileId)
  if (!options.cookies && !options.cache && !options.siteData && !options.history) {
    throw new Error('请至少选择一项要清理的本地数据')
  }
  const value = await nativeApi.call('shardbrowser_profile_clear_local_data', {
    connectionId,
    profileId,
    options,
  })
  if (!value || typeof value !== 'object') {
    throw new Error('清理结果格式无效')
  }
  const row = value as Record<string, unknown>
  if (row.profileId !== profileId) {
    throw new Error('清理结果与目标 Profile 不匹配')
  }
  const removedEntries = count(row.removedEntries)
  const freedBytes = count(row.freedBytes)
  if (
    !Array.isArray(row.clearedScopes) ||
    !row.clearedScopes.every((item) => typeof item === 'string' && CLEAR_LOCAL_DATA_SCOPES.has(item))
  ) {
    throw new Error('清理结果范围格式无效')
  }
  return {
    profileId: row.profileId,
    removedEntries,
    freedBytes,
    clearedScopes: row.clearedScopes as ClearLocalDataScope[],
  }
}
