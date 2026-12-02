import { pluginApi } from '../plugins/api'
import { refreshPluginCatalog } from '../plugins/catalog'
import { useRaccoonSpace } from './store'

export type UpgradePluginResult =
  | { kind: 'upgraded'; version: string }
  | { kind: 'open_store' }

export async function upgradeRequiredPlugin(
  pluginId: string,
): Promise<UpgradePluginResult> {
  const market = await pluginApi.refreshMarket().catch(() => null)
  const entry = market?.entries.find((item) => item.id === pluginId)
  if (!entry || (entry.state !== 'update' && entry.state !== 'install')) {
    return { kind: 'open_store' }
  }
  const updated = await pluginApi.installMarket(entry)
  await Promise.all([
    refreshPluginCatalog(),
    useRaccoonSpace.getState().load(),
  ])
  return { kind: 'upgraded', version: updated.version }
}
