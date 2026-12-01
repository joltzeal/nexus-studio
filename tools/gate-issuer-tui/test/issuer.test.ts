import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  discoverLocalPluginMetadata,
  issueLabCodes,
  issuePluginCards,
  resolveIssuablePlugins,
  revokeLabTarget,
  revokePluginTarget,
  type HttpTransport,
} from '../src/client.ts'
import { loadGateConfig, saveGateProxy } from '../src/config.ts'
import { BatchWriter, maskCode, readBatchRows, readLedgerEntries } from '../src/ledger.ts'

test('loads isolated operator configs and persists optional 0600 proxy files', async () => {
  const home = await mkdtemp(join(tmpdir(), 'raccoon-tui-test-'))
  try {
    const labDir = join(home, '.config/raccoon/lab-license-worker')
    const pluginDir = join(home, '.config/raccoon/license-worker')
    await mkdir(labDir, { recursive: true })
    await mkdir(pluginDir, { recursive: true })
    await writeFile(join(labDir, 'ADMIN_TOKEN'), 'lab-secret\n', { mode: 0o600 })
    await writeFile(join(pluginDir, 'ADMIN_TOKEN'), 'plugin-secret\n', { mode: 0o600 })

    const lab = await loadGateConfig('laboratory', home)
    const plugin = await loadGateConfig('plugin', home)
    assert.equal(lab.origin, 'https://raccoon-lab-license.maridar.workers.dev')
    assert.equal(plugin.origin, 'https://raccoon-plugin-license.maridar.workers.dev')
    assert.equal(lab.hasAdminToken, true)
    assert.equal(plugin.hasAdminToken, true)

    await saveGateProxy('laboratory', 'socks5h://127.0.0.1:7890', home)
    const withProxy = await loadGateConfig('laboratory', home)
    assert.equal(withProxy.proxy, 'socks5h://127.0.0.1:7890')

    await saveGateProxy('laboratory', null, home)
    const cleared = await loadGateConfig('laboratory', home)
    assert.equal(cleared.proxy, null)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('issues and revokes RLAB- and RAC- codes independently and writes 0600 ledger batches', async () => {
  const home = await mkdtemp(join(tmpdir(), 'raccoon-ledger-test-'))
  try {
    const calls: Array<{ url: string; body?: string }> = []
    const fakeTransport: HttpTransport = async ({ url, body }) => {
      calls.push({ url, body })
      if (url.endsWith('/v1/admin/cards') && url.includes('lab-license')) {
        return {
          status: 201,
          durationMs: 12,
          bodyText: JSON.stringify({
            sku: 'custom-14d',
            codes: ['RLAB-ABCDEFGH1234567890ABCDEF'],
          }),
        }
      }
      if (url.endsWith('/v1/admin/cards') && url.includes('plugin-license')) {
        return {
          status: 201,
          durationMs: 15,
          bodyText: JSON.stringify({
            codes: ['RAC-1234567890ABCDEF12345678'],
          }),
        }
      }
      return {
        status: 200,
        durationMs: 10,
        bodyText: JSON.stringify({
          revoked: true,
          passRevoked: true,
          licenseRevoked: false,
        }),
      }
    }

    const labCfg = {
      gate: 'laboratory' as const,
      title: 'Lab',
      configDir: '/tmp',
      origin: 'https://raccoon-lab-license.maridar.workers.dev',
      adminToken: 'lab-tok',
      proxy: null,
      hasAdminToken: true,
    }
    const pluginCfg = {
      gate: 'plugin' as const,
      title: 'Plugin',
      configDir: '/tmp',
      origin: 'https://raccoon-plugin-license.maridar.workers.dev',
      adminToken: 'plug-tok',
      proxy: null,
      hasAdminToken: true,
    }

    const labIssued = await issueLabCodes(
      labCfg,
      { durationDays: 14, count: 1, note: 'partner' },
      fakeTransport,
    )
    assert.equal(labIssued.sku, 'custom-14d')
    assert.equal(labIssued.codes[0], 'RLAB-ABCDEFGH1234567890ABCDEF')

    const writer = await BatchWriter.create({
      gate: 'laboratory',
      skuSummary: labIssued.sku,
      note: 'partner',
      customHome: home,
    })
    await writer.appendCodes(labIssued.sku, labIssued.codes)
    const ledgerEntry = await writer.finalizeLedger()
    assert.ok(ledgerEntry)
    assert.equal(ledgerEntry.previews[0], maskCode('RLAB-ABCDEFGH1234567890ABCDEF'))

    if (process.platform !== 'win32') {
      const info = await stat(writer.filePath)
      assert.equal(info.mode & 0o777, 0o600)
    }

    const rows = await readBatchRows(writer.filePath)
    assert.deepEqual(rows, [{ sku: 'custom-14d', code: 'RLAB-ABCDEFGH1234567890ABCDEF' }])
    const history = await readLedgerEntries(10, home)
    assert.equal(history.length, 1)

    const pluginCodes = await issuePluginCards(
      pluginCfg,
      { sku: 'sim8-month', count: 1 },
      fakeTransport,
    )
    assert.equal(pluginCodes[0], 'RAC-1234567890ABCDEF12345678')

    const labRev = await revokeLabTarget(
      labCfg,
      { code: labIssued.codes[0] },
      fakeTransport,
    )
    assert.equal(labRev.revoked, true)
    assert.equal(labRev.passRevoked, true)

    const plugRev = await revokePluginTarget(
      pluginCfg,
      { card: pluginCodes[0] },
      fakeTransport,
    )
    assert.equal(plugRev.revoked, true)
    assert.equal(calls.length, 4)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('discovers studio.account-pool and auto-discovers newly added plugins from manifests/migrations', async () => {
  const fakeRepo = await mkdtemp(join(tmpdir(), 'raccoon-repo-discover-'))
  try {
    await mkdir(join(fakeRepo, 'plugins/brand-new-tool'), { recursive: true })
    await writeFile(
      join(fakeRepo, 'plugins/brand-new-tool/nexus.plugin.ts'),
      `export default { id: 'studio.brand-new-tool', name: '全新工具插件' }\n`,
    )
    await mkdir(join(fakeRepo, 'apps/license-worker/migrations'), { recursive: true })
    await writeFile(
      join(fakeRepo, 'apps/license-worker/migrations/0099_new_tool.sql'),
      `INSERT INTO products (sku, plugin_id, duration_months, price_cny) VALUES
        ('brand-new-tool-month', 'studio.brand-new-tool', 1, 1500),
        ('brand-new-tool-quarter', 'studio.brand-new-tool', 3, 3000),
        ('brand-new-tool-year', 'studio.brand-new-tool', 12, 10000);\n`,
    )

    const meta = await discoverLocalPluginMetadata(fakeRepo)
    assert.equal(meta.labels['studio.account-pool'], '账号池')
    assert.equal(meta.labels['studio.brand-new-tool'], '全新工具插件')
    assert.ok(meta.licensedPluginIds.includes('studio.account-pool'))
    assert.ok(meta.licensedPluginIds.includes('studio.brand-new-tool'))

    // Simulate remote Worker D1 having account-pool synced, while brand-new-tool is still pending D1 apply
    const resolved = await resolveIssuablePlugins(
      [
        {
          sku: 'account-pool-month',
          pluginId: 'studio.account-pool',
          durationMonths: 1,
          priceCny: 1500,
        },
        {
          sku: 'account-pool-year',
          pluginId: 'studio.account-pool',
          durationMonths: 12,
          priceCny: 10000,
        },
      ],
      fakeRepo,
    )

    const accountPool = resolved.find((p) => p.pluginId === 'studio.account-pool')
    assert.ok(accountPool)
    assert.equal(accountPool.label, '账号池')
    assert.equal(accountPool.remoteReady, true)
    assert.deepEqual(
      accountPool.skus.map((s) => s.sku),
      ['account-pool-month', 'account-pool-year'],
    )

    const brandNew = resolved.find((p) => p.pluginId === 'studio.brand-new-tool')
    assert.ok(brandNew)
    assert.equal(brandNew.label, '全新工具插件')
    assert.equal(brandNew.remoteReady, false)
  } finally {
    await rm(fakeRepo, { recursive: true, force: true })
  }
})
