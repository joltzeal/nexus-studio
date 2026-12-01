import {
  ACCOUNT_POOL_CAPABILITY,
  AccountBatchUpdateResultSchema,
  AccountBindingsListResultSchema,
  AccountEntityRecordSchema,
  AccountFilePayloadSchema,
  AccountImportReportSchema,
  AccountListResultSchema,
  AccountProfileBindResultSchema,
  AccountProfileUnbindResultSchema,
  AccountRemoveResultSchema,
  AccountSaveResultSchema,
  AccountTotpBatchResultSchema,
  AccountTotpResultSchema,
  PlatformDefinitionSchema,
  PlatformListResultSchema,
  PlatformRemoveResultSchema,
  PlatformSaveResultSchema,
  ProfileBindingRecordSchema,
  type AccountBatchUpdateInput,
  type AccountEntityRecord,
  type AccountExportInput,
  type AccountFilePayload,
  type AccountImportInput,
  type AccountImportReport,
  type AccountSaveInput,
  type AccountSaveResult,
  type AccountTotpBatchResult,
  type AccountTotpResult,
  type PlatformDefinition,
  type PlatformInput,
  type PlatformListResult,
  type ProfileBindingRecord,
} from '@nexus/plugin-contracts/account-pool'
import { callPlugin } from '../call'
import type { PluginView } from '../types'

export const DEFAULT_GENERIC_ACCOUNT_POOL_ID = 'studio.account-pool'

const CORE_ACCOUNT_POOL_METHODS = [
  'accountPool.platforms.list',
  'accountPool.platforms.save',
  'accountPool.accounts.list',
  'accountPool.accounts.save',
  'accountPool.accounts.remove',
] as const

export function supportsGenericAccountPool(plugin: PluginView | undefined): boolean {
  if (!plugin || !plugin.enabled || plugin.state !== 'running') return false
  if (
    !plugin.capabilities.includes(ACCOUNT_POOL_CAPABILITY) ||
    !plugin.granted.includes(ACCOUNT_POOL_CAPABILITY)
  ) {
    return false
  }
  return CORE_ACCOUNT_POOL_METHODS.every((method) => plugin.methods.includes(method))
}

function parseAccountGetResult(raw: unknown): {
  platform: PlatformDefinition
  account: AccountEntityRecord
  bindings: ProfileBindingRecord[]
  storageDurable: boolean
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid account detail response')
  }
  const obj = raw as Record<string, unknown>
  if (
    !Array.isArray(obj.bindings) ||
    obj.bindings.length > 2000 ||
    typeof obj.storageDurable !== 'boolean'
  ) {
    throw new Error('Invalid account detail response')
  }
  return {
    platform: PlatformDefinitionSchema.parse(obj.platform),
    account: AccountEntityRecordSchema.parse(obj.account),
    bindings: obj.bindings.map((entry) => ProfileBindingRecordSchema.parse(entry)),
    storageDurable: obj.storageDurable,
  }
}

export function createAccountPoolClient(pluginId: string, expectedIdentity?: string) {
  return {
    listPlatforms(): Promise<PlatformListResult> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.platforms.list',
        {},
        (raw) => PlatformListResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    savePlatform(
      input: PlatformInput,
    ): Promise<{ platform: PlatformDefinition; storageDurable: boolean }> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.platforms.save',
        input,
        (raw) => PlatformSaveResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )
    },

    removePlatform(platformId: string, confirmDeleteAccounts: boolean) {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.platforms.remove',
        { platformId, confirmDeleteAccounts },
        (raw) => PlatformRemoveResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )
    },

    async listAllAccounts(
      filters: {
        platformId?: string | null
        statusCode?: string | null
        keyword?: string
        profileBindingState?: 'all' | 'bound' | 'unbound'
      } = {},
    ): Promise<{
      platforms: PlatformDefinition[]
      accounts: AccountEntityRecord[]
      bindings: ProfileBindingRecord[]
      revision: string
      storageDurable: boolean
    }> {
      const pageSize = 50
      const first = await callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.list',
        {
          platformId: filters.platformId ?? null,
          statusCode: filters.statusCode ?? null,
          keyword: filters.keyword ?? '',
          profileBindingState: filters.profileBindingState ?? 'all',
          page: 1,
          pageSize,
        },
        (raw) => AccountListResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )

      const accounts = [...first.items]
      const bindingsMap = new Map<string, ProfileBindingRecord>()
      for (const b of first.bindings) bindingsMap.set(b.windowId, b)

      const totalPages = Math.max(1, Math.ceil(first.total / pageSize))
      for (let page = 2; page <= totalPages; page += 1) {
        const next = await callPlugin(
          pluginId,
          ACCOUNT_POOL_CAPABILITY,
          'accountPool.accounts.list',
          {
            platformId: filters.platformId ?? null,
            statusCode: filters.statusCode ?? null,
            keyword: filters.keyword ?? '',
            profileBindingState: filters.profileBindingState ?? 'all',
            page,
            pageSize,
            revision: first.revision,
          },
          (raw) => AccountListResultSchema.parse(raw),
          20_000,
          expectedIdentity,
        )
        for (const item of next.items) accounts.push(item)
        for (const b of next.bindings) bindingsMap.set(b.windowId, b)
      }

      return {
        platforms: first.platforms,
        accounts,
        bindings: [...bindingsMap.values()],
        revision: first.revision,
        storageDurable: first.storageDurable,
      }
    },

    getAccount(accountId: string): Promise<{
      platform: PlatformDefinition
      account: AccountEntityRecord
      bindings: ProfileBindingRecord[]
      storageDurable: boolean
    }> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.get',
        { accountId },
        parseAccountGetResult,
        15_000,
        expectedIdentity,
      )
    },

    saveAccount(input: AccountSaveInput): Promise<AccountSaveResult> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.save',
        input,
        (raw) => AccountSaveResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )
    },

    batchUpdate(input: AccountBatchUpdateInput) {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.batchUpdate',
        input,
        (raw) => AccountBatchUpdateResultSchema.parse(raw),
        30_000,
        expectedIdentity,
      )
    },

    removeAccounts(accountIds: string[]) {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.remove',
        { accountIds },
        (raw) => AccountRemoveResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )
    },

    readTotp(accountId: string, fieldId: string): Promise<AccountTotpResult> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.totp',
        { accountId, fieldId },
        (raw) => AccountTotpResultSchema.parse(raw),
        10_000,
        expectedIdentity,
      )
    },

    readTotpBatch(accountIds?: string[]): Promise<AccountTotpBatchResult> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.totpBatch',
        accountIds ? { accountIds } : {},
        (raw) => AccountTotpBatchResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    downloadTemplate(
      platformId: string,
      format: 'csv' | 'xlsx',
    ): Promise<AccountFilePayload> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.template',
        { platformId, format },
        (raw) => AccountFilePayloadSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    importAccounts(input: AccountImportInput): Promise<AccountImportReport> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.import',
        input,
        (raw) => AccountImportReportSchema.parse(raw),
        60_000,
        expectedIdentity,
      )
    },

    exportAccounts(input: AccountExportInput): Promise<AccountFilePayload> {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.accounts.export',
        input,
        (raw) => AccountFilePayloadSchema.parse(raw),
        30_000,
        expectedIdentity,
      )
    },

    listBindings() {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.bindings.list',
        {},
        (raw) => AccountBindingsListResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    bindProfile(accountId: string, windowId: string, confirmDuplicates = false) {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.bindings.bind',
        { accountId, windowId, confirmDuplicates },
        (raw) => AccountProfileBindResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    unbindProfile(windowId: string) {
      return callPlugin(
        pluginId,
        ACCOUNT_POOL_CAPABILITY,
        'accountPool.bindings.unbind',
        { windowId },
        (raw) => AccountProfileUnbindResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },
  }
}

export type AccountPoolClient = ReturnType<typeof createAccountPoolClient>
