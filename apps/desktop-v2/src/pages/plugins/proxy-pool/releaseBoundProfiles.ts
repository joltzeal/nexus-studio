import { nativeApi } from '../../../raccoon/api'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import {
  preservedProfileMetadata,
  RaccoonWindowSchema,
  type RaccoonWindow,
} from '../../../raccoon/profile-metadata'
import { profileProxyBinding } from '../../../raccoon/profile-proxy'
import { workspace } from '../../../raccoon/store'
import { listAllProxies, proxyPoolApi } from '../../../raccoon/plugins/proxy-pool/api'
import {
  EMPTY_QUERY,
  errorMessage,
  PROXY_PLUGIN_ID,
} from '../../../raccoon/plugins/proxy-pool/model'

export function filterBoundPoolProfiles(
  profiles: readonly RaccoonWindow[],
  endpointIds: readonly (string | number)[],
  defaultEndpointId: string | number | null = null,
): RaccoonWindow[] {
  const targets = new Set(
    endpointIds
      .map((id) => Number(id))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  )
  if (targets.size === 0) return []
  const defaultNumeric =
    defaultEndpointId === null || defaultEndpointId === undefined
      ? null
      : Number(defaultEndpointId)
  const includesDefault =
    defaultNumeric !== null &&
    Number.isSafeInteger(defaultNumeric) &&
    targets.has(defaultNumeric)

  return profiles.filter((profile) => {
    if (profile.proxyMode !== 'plugin' || profile.proxyPlugin !== PROXY_PLUGIN_ID) {
      return false
    }
    if (profile.proxyEndpoint === null) {
      return includesDefault
    }
    return targets.has(Number(profile.proxyEndpoint))
  })
}

export async function findBoundPoolProfiles(
  endpointIds: readonly (string | number)[],
  options?: { defaultEndpointId?: string | number | null },
): Promise<RaccoonWindow[]> {
  if (!isNativeRaccoon() || endpointIds.length === 0) return []
  const allProfiles = RaccoonWindowSchema.array().parse(
    await nativeApi.call('browser_window_list', { connectionId: null }),
  )
  let defaultId = options?.defaultEndpointId
  if (defaultId === undefined) {
    try {
      defaultId = (await proxyPoolApi.config()).defaultEndpointId
    } catch {
      defaultId = null
    }
  }
  return filterBoundPoolProfiles(allProfiles, endpointIds, defaultId ?? null)
}

export async function findProviderTargetBoundProfiles(target: {
  kind: 'account' | 'subscription'
  id: string
}): Promise<{ endpointIds: string[]; boundProfiles: RaccoonWindow[] }> {
  const [rows, config] = await Promise.all([
    listAllProxies(EMPTY_QUERY),
    proxyPoolApi.config().catch(() => null),
  ])
  const endpointIds = rows
    .filter((row) =>
      target.kind === 'account'
        ? row.origin?.accountId === target.id
        : row.origin?.subscriptionId === target.id,
    )
    .map((row) => row.id)
  if (endpointIds.length === 0 || !isNativeRaccoon()) {
    return { endpointIds, boundProfiles: [] }
  }
  const boundProfiles = await findBoundPoolProfiles(endpointIds, {
    defaultEndpointId: config?.defaultEndpointId ?? null,
  })
  return { endpointIds, boundProfiles }
}

export function formatBoundProfilesPreview(profiles: readonly RaccoonWindow[]): string {
  const names = profiles.slice(0, 3).map((item) => item.name)
  return profiles.length > 3
    ? `${names.join('、')} 等 ${profiles.length} 个配置`
    : names.join('、')
}

export async function releaseBoundPoolProfiles(
  profiles: readonly RaccoonWindow[],
): Promise<number> {
  if (!isNativeRaccoon() || profiles.length === 0) return 0
  const failures: string[] = []
  let touchedActiveWorkspace = false
  let released = 0

  for (const profile of profiles) {
    try {
      await nativeApi.call('browser_window_update', {
        input: {
          id: profile.id,
          name: profile.name,
          settings: profile.settings,
          groupId: profile.groupId,
          ...preservedProfileMetadata(profile),
          ...profileProxyBinding(null),
        },
      })
      released += 1
      if (profile.connectionId === workspace.state.connectionId) {
        touchedActiveWorkspace = true
      }
    } catch (cause) {
      failures.push(`${profile.name}（${errorMessage(cause)}）`)
    }
  }

  if (touchedActiveWorkspace) {
    await workspace.refresh().catch(() => {})
  }

  if (failures.length > 0) {
    throw new Error(`无法自动释放以下配置的代理绑定，请先停止对应配置后重试：${failures.join('；')}`)
  }

  return released
}
