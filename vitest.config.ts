import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const rootPath = (relativePath: string) =>
  fileURLToPath(new URL(relativePath, import.meta.url))

export const sharedAliases = [
  {
    find: '@nexus/plugin-contracts/mail-style',
    replacement: rootPath('./packages/plugin-contracts/src/mail-style.ts'),
  },
  {
    find: '@nexus/plugin-contracts/proxy-pool',
    replacement: rootPath('./packages/plugin-contracts/src/proxy-pool.ts'),
  },
  {
    find: '@nexus/plugin-contracts/vinted-helper',
    replacement: rootPath('./packages/plugin-contracts/src/vinted-helper.ts'),
  },
  {
    find: '@nexus/plugin-contracts/products',
    replacement: rootPath('./packages/plugin-contracts/src/products.ts'),
  },
  {
    find: '@nexus/plugin-contracts/vinted-accounts',
    replacement: rootPath('./packages/plugin-contracts/src/vinted-accounts.ts'),
  },
  {
    find: '@nexus/plugin-contracts/entity-ref',
    replacement: rootPath('./packages/plugin-contracts/src/entity-ref.ts'),
  },
  {
    find: '@nexus/plugin-contracts/account-pool',
    replacement: rootPath('./packages/plugin-contracts/src/account-pool.ts'),
  },
  {
    find: '@nexus/plugin-contracts/virtual-cards',
    replacement: rootPath('./packages/plugin-contracts/src/virtual-cards.ts'),
  },
  {
    find: '@nexus/plugin-sdk/ui',
    replacement: rootPath('./packages/plugin-sdk/src/ui.ts'),
  },
  {
    find: '@nexus/plugin-sdk/agent',
    replacement: rootPath('./packages/plugin-sdk/src/agent.ts'),
  },
  {
    find: '@nexus/plugin-sdk/configuration',
    replacement: rootPath('./packages/plugin-sdk/src/configuration.ts'),
  },
  {
    find: '@nexus/plugin-sdk/sync',
    replacement: rootPath('./packages/plugin-sdk/src/sync.ts'),
  },
  {
    find: '@nexus/plugin-sdk/lifecycle',
    replacement: rootPath('./packages/plugin-sdk/src/lifecycle.ts'),
  },
  {
    find: /^@nexus\/plugin-sdk$/,
    replacement: rootPath('./packages/plugin-sdk/src/index.ts'),
  },
  {
    find: '@nexus/contracts/assistant',
    replacement: rootPath('./packages/contracts/src/assistant.ts'),
  },
  {
    find: '@nexus/contracts/browser',
    replacement: rootPath('./packages/contracts/src/browser.ts'),
  },
  {
    find: '@nexus/assistant-runtime',
    replacement: rootPath('./packages/assistant-runtime/src/index.ts'),
  },
  {
    find: '@nexus/contracts/configuration',
    replacement: rootPath('./packages/contracts/src/configuration.ts'),
  },
  {
    find: '@nexus/contracts/script-tasks',
    replacement: rootPath('./packages/contracts/src/script-tasks.ts'),
  },
  {
    find: /^@nexus\/contracts$/,
    replacement: rootPath('./packages/contracts/src/index.ts'),
  },
]

const desktopV2Aliases = [
  ...sharedAliases,
  {
    find: /^@proxyshard\/shardx-ui-kit$/,
    replacement: rootPath('./apps/desktop-v2/ui-kit/src/index.ts'),
  },
  { find: '@', replacement: rootPath('./apps/desktop-v2/ui-kit/src') },
]

export default defineConfig({
  test: {
    maxWorkers: 2,
    testTimeout: 10_000,
    restoreMocks: true,
    projects: [
      {
        resolve: {
          alias: [...sharedAliases],
        },
        test: {
          name: 'workspace-node',
          environment: 'node',
          testTimeout: 10_000,
          restoreMocks: true,
          include: [
            'packages/*/src/**/*.test.ts',
            'apps/license-worker/test/**/*.test.ts',
            'scripts/**/*.test.mjs',
          ],
        },
      },
      {
        resolve: {
          alias: desktopV2Aliases,
        },
        test: {
          name: 'desktop-v2-node',
          environment: 'node',
          testTimeout: 10_000,
          restoreMocks: true,
          include: [
            'apps/desktop-v2/src/**/*.vitest.ts',
            'apps/desktop-v2/src/raccoon/update.test.ts',
            'apps/desktop-v2/src/raccoon/plugins/products/**/*.test.ts',
            'apps/desktop-v2/src/raccoon/plugins/shared-supply/**/*.test.ts',
            'apps/desktop-v2/src/raccoon/plugins/address-generator/{labels,label-download}.test.ts',
            'apps/desktop-v2/src/raccoon/plugins/ai-image/**/*.test.ts',
            'apps/desktop-v2/src/pages/plugins/sales-agent/**/*.test.{ts,tsx}',
            'apps/desktop-v2/src/pages/plugins/ai-image/**/*.test.{ts,tsx}',
            'apps/desktop-v2/src/pages/plugins/proxy-pool/{api,queue}.test.ts',
          ],
          exclude: [
            '**/node_modules/**',
            '**/.git/**',
            'apps/desktop-v2/src/raccoon/aliasmode-form-adapter.vitest.ts',
            'apps/desktop-v2/src/raccoon/chromium-libraries.vitest.ts',
            'apps/desktop-v2/src/raccoon/cloak-form-adapter.vitest.ts',
            'apps/desktop-v2/src/raccoon/profile-batch-form.vitest.ts',
            'apps/desktop-v2/src/raccoon/companion-ui.test.ts',
            'apps/desktop-v2/src/raccoon/companion-who-payment.vitest.ts',
            'apps/desktop-v2/src/features/manage-extensions/lib/stopAndUpdate.vitest.ts',
            'apps/desktop-v2/src/pages/plugins/vinted-accounts/{AccountForm,Sim8NumberPicker}.vitest.ts',
          ],
        },
      },
      {
        resolve: {
          alias: desktopV2Aliases,
        },
        test: {
          name: 'desktop-v2-jsdom',
          environment: 'jsdom',
          setupFiles: [rootPath('./scripts/vitest-jsdom-setup.mjs')],
          testTimeout: 10_000,
          restoreMocks: true,
          include: [
            'apps/desktop-v2/src/raccoon/aliasmode-form-adapter.vitest.ts',
            'apps/desktop-v2/src/raccoon/chromium-libraries.vitest.ts',
            'apps/desktop-v2/src/raccoon/cloak-form-adapter.vitest.ts',
            'apps/desktop-v2/src/raccoon/profile-batch-form.vitest.ts',
            'apps/desktop-v2/src/raccoon/companion-ui.test.ts',
            'apps/desktop-v2/src/raccoon/companion-who-payment.vitest.ts',
            'apps/desktop-v2/src/features/manage-extensions/lib/stopAndUpdate.vitest.ts',
            'apps/desktop-v2/src/raccoon/attach/*.test.tsx',
            'apps/desktop-v2/src/raccoon/payment-verify/*.test.tsx',
            'apps/desktop-v2/src/raccoon/profile-copy/*.test.tsx',
            'apps/desktop-v2/src/raccoon/profile-clear-data/*.test.tsx',
            'apps/desktop-v2/src/raccoon/plugins/configuration.test.ts',
            'apps/desktop-v2/src/features/manage-profiles/ui/NewProfileButton.test.tsx',
            'apps/desktop-v2/src/features/manage-profiles/ui/ProxyChoiceList.test.tsx',
            'apps/desktop-v2/src/shared/ui/ThemePresetPicker.test.tsx',
            'apps/desktop-v2/src/widgets/ProfileTable/ProfileContextMenu.test.tsx',
            'apps/desktop-v2/src/pages/plugins/PluginConfigurationDialog.test.tsx',
            'apps/desktop-v2/src/pages/plugins/PluginUploadField.test.tsx',
            'apps/desktop-v2/src/pages/plugins/products/**/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/account-pool/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/virtual-cards/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/vinted-accounts/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/vinted-accounts/{AccountForm,Sim8NumberPicker}.vitest.ts',
            'apps/desktop-v2/src/pages/plugins/proxy-pool/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/vinted-monitor/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/address-generator/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/email/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/sim8/*.test.tsx',
            'apps/desktop-v2/src/pages/plugins/script-tasks/*.test.tsx',
            'apps/desktop-v2/src/raccoon/assistant/**/*.test.ts',
            'apps/desktop-v2/src/features/assistant/**/*.test.tsx',
            'apps/desktop-v2/src/pages/assistant/**/*.test.tsx',
          ],
        },
      },
    ],
  },
})
