import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
import { sharedAliases } from '../../../../../../vitest.config.ts'

export default defineConfig({
  resolve: {
    alias: [
      ...sharedAliases,
      {
        find: /^@proxyshard\/shardx-ui-kit$/,
        replacement: fileURLToPath(
          new URL('../../../../ui-kit/src/index.ts', import.meta.url),
        ),
      },
      {
        find: '@',
        replacement: fileURLToPath(new URL('../../../../ui-kit/src', import.meta.url)),
      },
    ],
  },
  test: {
    environment: 'node',
    testTimeout: 10_000,
    restoreMocks: true,
    include: ['apps/desktop-v2/src/pages/plugins/sales-agent/**/*.test.{ts,tsx}'],
  },
})
