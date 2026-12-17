import {
  checkGateHealth,
  listLabSkus,
  listPluginProducts,
  resolveIssuablePlugins,
} from './client.ts'
import { loadGateConfig } from './config.ts'
import { runInteractiveTui } from './tui.ts'

async function runSelfCheck(): Promise<void> {
  const lab = await loadGateConfig('laboratory')
  const plugin = await loadGateConfig('plugin')

  const [labHealth, labSkus] = await Promise.all([checkGateHealth(lab), listLabSkus(lab)])
  const [pluginHealth, pluginProducts] = await Promise.all([
    checkGateHealth(plugin),
    listPluginProducts(plugin),
  ])
  const resolvedPlugins = await resolveIssuablePlugins(pluginProducts)
  const pendingRemoteD1Sync = resolvedPlugins
    .filter((p) => !p.remoteReady)
    .map((p) => p.pluginId)

  console.log(
    JSON.stringify(
      {
        account: process.env.CLOUDFLARE_ACCOUNT_ID || '<configured-cloudflare-account>',
        laboratoryGate: {
          origin: lab.origin,
          healthy: labHealth.ok,
          latencyMs: labHealth.durationMs,
          presetSkus: labSkus.map((s) => s.sku),
        },
        pluginGate: {
          origin: plugin.origin,
          healthy: pluginHealth.ok,
          latencyMs: pluginHealth.durationMs,
          enabledProducts: pluginProducts.length,
          configuredPlugins: resolvedPlugins.length,
          pendingRemoteD1Sync,
        },
      },
      null,
      2,
    ),
  )
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      [
        'Raccoon 双门禁验证码本地签发工具 (TUI)',
        '',
        '用法:',
        '  pnpm run gate:tui           启动交互式终端发卡界面（亦兼容 rtk proxy 包装运行）',
        '  pnpm run gate:tui -- --check 执行非交互双门禁连通性与管理鉴权自检',
      ].join('\n'),
    )
    return
  }
  if (args.includes('--check')) {
    await runSelfCheck()
    return
  }
  await runInteractiveTui()
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
