import type { LaunchPersistentContextOptions } from 'cloakbrowser'
import { resolveOnlineProxyGeo } from './online-proxy-geo.js'

function proxyUrlString(
  proxy: NonNullable<LaunchPersistentContextOptions['proxy']>,
): string {
  if (typeof proxy === 'string') return proxy
  const url = new URL(proxy.server)
  if (proxy.username) url.username = proxy.username
  if (proxy.password) url.password = proxy.password
  return url.toString()
}

export async function prepareBrowserProxy(
  input: LaunchPersistentContextOptions,
  signal: AbortSignal,
): Promise<LaunchPersistentContextOptions> {
  const args = input.args ?? []
  const nativePassthrough = args.includes('--fingerprint=off')
  if (!input.proxy || nativePassthrough) {
    const cleanedArgs = args.filter((arg) => arg !== '--fingerprint-webrtc-ip=auto')
    return {
      ...input,
      geoip: false,
      ...(cleanedArgs.length !== args.length ? { args: cleanedArgs } : {}),
    }
  }

  const explicitWebrtcArg = args.find((arg) => arg.startsWith('--fingerprint-webrtc-ip='))
  const wantsAutoWebrtc = explicitWebrtcArg === '--fingerprint-webrtc-ip=auto'
  const hasManualWebrtc = explicitWebrtcArg !== undefined && !wantsAutoWebrtc

  if (!input.geoip && !wantsAutoWebrtc) {
    return input.geoip === false ? input : { ...input, geoip: false }
  }

  let proxy: string
  try {
    proxy = proxyUrlString(input.proxy)
  } catch {
    throw new Error('PROFILE_GEO_PROXY_CONNECT_FAILED')
  }

  const hasExplicitLocale =
    Boolean(input.locale) || args.some((arg) => arg.startsWith('--fingerprint-locale='))
  const hasExplicitTimezone =
    Boolean(input.timezone) ||
    args.some((arg) => arg.startsWith('--fingerprint-timezone='))

  const geo = await resolveOnlineProxyGeo(proxy, signal, {
    requireTimezone: Boolean(input.geoip) && !hasExplicitTimezone,
    requireLocale: Boolean(input.geoip) && !hasExplicitLocale,
  })
  signal.throwIfAborted()

  const timezone = input.geoip ? input.timezone || geo.timezone : input.timezone
  const locale = input.geoip ? input.locale || geo.locale : input.locale
  const nextArgs = hasManualWebrtc
    ? [...args]
    : [
        ...args.filter((arg) => !arg.startsWith('--fingerprint-webrtc-ip=')),
        `--fingerprint-webrtc-ip=${geo.ip}`,
      ]

  return {
    ...input,
    geoip: false,
    ...(timezone ? { timezone } : {}),
    ...(locale && !args.some((arg) => arg.startsWith('--fingerprint-locale='))
      ? { locale }
      : {}),
    args: nextArgs,
  }
}
