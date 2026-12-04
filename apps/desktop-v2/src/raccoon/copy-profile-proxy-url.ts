import {
  isProtected,
  profileRefusal,
  type ProfileMeta,
} from '../entities/profile'
import type { ProxyEntry } from '../entities/proxy'
import { clip, copySecret } from '../shared/lib/clipboard'
import { t } from '../shared/i18n'
import { toast } from '../shared/model/toast'
import { proxyPoolApi } from './plugins/proxy-pool/api'
import type { ProxyRow } from './plugins/proxy-pool/model'
import { useProxyPoolCache } from './plugins/proxy-pool/pool-cache'
import {
  isPoolProxyChoice,
  poolDefaultChoice,
  poolProxyEndpoint,
} from './profile-proxy'
import { isNativeRaccoon } from './runtime'
import { workspace } from './store'

const UNRESOLVED_PROXY_HOST = 'unresolved.invalid'

function isRealLibraryProxy(proxy: ProxyEntry | null): proxy is ProxyEntry {
  return Boolean(
    proxy &&
    proxy.host &&
    proxy.host.trim().toLowerCase() !== UNRESOLVED_PROXY_HOST &&
    !proxy.id.startsWith('plugin:'),
  )
}

function isUsableProxyUrl(url: string | null | undefined): url is string {
  if (!url) return false
  const trimmed = url.trim()
  if (!trimmed) return false
  return !/^https?:\/\/unresolved\.invalid(?::\d+)?(?:\/|$)/i.test(trimmed)
}

function bracketHost(host: string): string {
  const trimmed = host.trim()
  if (trimmed.includes(':') && !trimmed.startsWith('[')) return `[${trimmed}]`
  return trimmed
}

export function formatLibraryProxyUrl(proxy: ProxyEntry): string {
  const hasAuth = Boolean(proxy.username || proxy.password)
  const auth = hasAuth
    ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password)}@`
    : ''
  return `${proxy.kind}://${auth}${bracketHost(proxy.host)}:${proxy.port}`
}

export function formatPoolRowProxyUrl(row: ProxyRow): string {
  const scheme = row.checkedScheme ?? row.schemes[0] ?? 'socks5'
  const password = row.password ?? ''
  const hasAuth = Boolean(row.username || password)
  const auth = hasAuth
    ? `${encodeURIComponent(row.username)}:${encodeURIComponent(password)}@`
    : ''
  return `${scheme}://${auth}${bracketHost(row.host)}:${row.port}`
}

function hasCredentialsInUrl(url: string): boolean {
  const afterScheme = url.indexOf('://')
  const body = afterScheme >= 0 ? url.slice(afterScheme + 3) : url
  return body.includes('@')
}

export function canCopyProfileProxyUrl(
  profile: ProfileMeta,
  proxy: ProxyEntry | null,
): boolean {
  if (isProtected(profile)) return false
  if (profileRefusal(profile, 'take_out')) return false
  if (isPoolProxyChoice(profile.proxy_id)) return true
  if (isRealLibraryProxy(proxy)) return true
  if (isNativeRaccoon()) {
    const nativeWindow = workspace.state.profiles.find((row) => row.id === profile.id)
    if (isUsableProxyUrl(nativeWindow?.proxy)) return true
  }
  return false
}

export async function copyProfileProxyUrl(
  profile: ProfileMeta,
  proxy: ProxyEntry | null,
): Promise<void> {
  if (isProtected(profile)) return
  const refused = profileRefusal(profile, 'take_out')
  if (refused) {
    toast.fail({ title: t('commands.copyFailed'), detail: refused })
    return
  }

  try {
    let url: string | null = null

    if (isPoolProxyChoice(profile.proxy_id)) {
      const explicitEndpoint = poolProxyEndpoint(profile.proxy_id)
      let targetId =
        explicitEndpoint !== null
          ? String(explicitEndpoint)
          : useProxyPoolCache.getState().defaultEndpointId

      if (!targetId && profile.proxy_id === poolDefaultChoice) {
        const cfg = await proxyPoolApi.config().catch(() => null)
        targetId = cfg?.defaultEndpointId ?? null
      }
      if (!targetId) {
        toast.fail({
          title: t('commands.copyFailed'),
          detail: t('raccoon.proxyCopy.noPoolEndpoint'),
        })
        return
      }
      const exported = await proxyPoolApi.exportUrls([targetId], null).catch(() => null)
      if (isUsableProxyUrl(exported?.urls[0])) {
        url = exported.urls[0].trim()
      } else {
        const cached =
          useProxyPoolCache.getState().endpointsById.get(targetId) ??
          (await proxyPoolApi.get(Number(targetId)).catch(() => null))
        if (cached && cached.host.trim().toLowerCase() !== UNRESOLVED_PROXY_HOST) {
          url = formatPoolRowProxyUrl(cached)
        }
      }
    } else if (isRealLibraryProxy(proxy)) {
      url = formatLibraryProxyUrl(proxy)
    } else if (isNativeRaccoon()) {
      const nativeWindow = workspace.state.profiles.find((row) => row.id === profile.id)
      if (isUsableProxyUrl(nativeWindow?.proxy)) {
        url = nativeWindow.proxy.trim()
      }
    }

    if (!isUsableProxyUrl(url)) {
      toast.fail({
        title: t('commands.copyFailed'),
        detail: t('raccoon.proxyCopy.unavailable'),
      })
      return
    }

    if (hasCredentialsInUrl(url)) await copySecret(url)
    else await clip.write(url)

    toast.ok(t('raccoon.proxyCopy.copiedToast'))
  } catch (error) {
    toast.fail({ title: t('commands.copyFailed'), detail: error })
  }
}
