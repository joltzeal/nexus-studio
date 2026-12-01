import {
  VIRTUAL_CARD_CAPABILITY,
  VirtualCardBindProfileResultSchema,
  VirtualCardCreateTagResultSchema,
  VirtualCardFilePayloadSchema,
  VirtualCardImportReportSchema,
  VirtualCardListResultSchema,
  VirtualCardRemoveResultSchema,
  VirtualCardSaveResultSchema,
  VirtualCardSetAccountsResultSchema,
  VirtualCardToggleTagsResultSchema,
  VirtualCardUnbindProfileResultSchema,
  type VirtualCardBindProfileInput,
  type VirtualCardBindProfileResult,
  type VirtualCardBinFacet,
  type VirtualCardBusinessTag,
  type VirtualCardBusinessTagFacet,
  type VirtualCardCountryFacet,
  type VirtualCardCreateTagInput,
  type VirtualCardCreateTagResult,
  type VirtualCardExportInput,
  type VirtualCardFilePayload,
  type VirtualCardImportFileInput,
  type VirtualCardImportReport,
  type VirtualCardImportTextInput,
  type VirtualCardInput,
  type VirtualCardProfileBinding,
  type VirtualCardRecord,
  type VirtualCardRemoveResult,
  type VirtualCardSaveResult,
  type VirtualCardSetAccountsInput,
  type VirtualCardSetAccountsResult,
  type VirtualCardToggleTagsInput,
  type VirtualCardToggleTagsResult,
  type VirtualCardUnbindProfileInput,
  type VirtualCardUnbindProfileResult,
} from '@nexus/plugin-contracts/virtual-cards'
import { callPlugin } from '../call'
import type { PluginView } from '../types'

export const VIRTUAL_CARDS_PLUGIN_ID = 'studio.virtual-cards'

const CORE_VIRTUAL_CARD_METHODS = [
  'virtualCards.list',
  'virtualCards.save',
  'virtualCards.remove',
] as const

export function supportsVirtualCardsPlugin(plugin: PluginView | undefined): boolean {
  if (!plugin || !plugin.enabled || !plugin.state || plugin.state !== 'running') {
    return false
  }
  if (
    !plugin.capabilities.includes(VIRTUAL_CARD_CAPABILITY) ||
    !plugin.granted.includes(VIRTUAL_CARD_CAPABILITY)
  ) {
    return false
  }
  return CORE_VIRTUAL_CARD_METHODS.every((method) => plugin.methods.includes(method))
}

export function createVirtualCardsClient(
  pluginId = VIRTUAL_CARDS_PLUGIN_ID,
  expectedIdentity?: string,
) {
  return {
    async listAllCards(
      filters: {
        keyword?: string
        bin?: string
        country?: string
        expiryState?: 'all' | 'valid' | 'expired'
        businessTagId?: string
        bindingState?: 'all' | 'bound' | 'unbound'
        accountState?: 'all' | 'linked' | 'unlinked'
      } = {},
    ): Promise<{
      items: VirtualCardRecord[]
      businessTags: VirtualCardBusinessTag[]
      profileBindings: VirtualCardProfileBinding[]
      facets: {
        bins: VirtualCardBinFacet[]
        countries: VirtualCardCountryFacet[]
        businessTags: VirtualCardBusinessTagFacet[]
      }
      total: number
      unfilteredTotal: number
      revision: string
      storageDurable: boolean
    }> {
      const pageSize = 150
      const baseQuery = {
        keyword: filters.keyword ?? '',
        bin: filters.bin ?? '',
        country: filters.country ?? '',
        expiryState: filters.expiryState ?? 'all',
        businessTagId: filters.businessTagId ?? '',
        bindingState: filters.bindingState ?? 'all',
        accountState: filters.accountState ?? 'all',
      }
      const first = await callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.list',
        {
          ...baseQuery,
          page: 1,
          pageSize,
        },
        (raw) => VirtualCardListResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )

      const items = [...first.items]
      const pages = Math.max(1, Math.ceil(first.total / pageSize))
      for (let page = 2; page <= pages; page += 1) {
        const next = await callPlugin(
          pluginId,
          VIRTUAL_CARD_CAPABILITY,
          'virtualCards.list',
          {
            ...baseQuery,
            page,
            pageSize,
            revision: first.revision,
          },
          (raw) => VirtualCardListResultSchema.parse(raw),
          20_000,
          expectedIdentity,
        )
        items.push(...next.items)
      }

      return {
        items,
        businessTags: first.businessTags,
        profileBindings: first.profileBindings,
        facets: first.facets,
        total: first.total,
        unfilteredTotal: first.unfilteredTotal,
        revision: first.revision,
        storageDurable: first.storageDurable,
      }
    },

    saveCard(input: VirtualCardInput): Promise<VirtualCardSaveResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.save',
        input,
        (raw) => VirtualCardSaveResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )
    },

    toggleBusinessTags(
      input: VirtualCardToggleTagsInput,
    ): Promise<VirtualCardToggleTagsResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.tags.toggle',
        input,
        (raw) => VirtualCardToggleTagsResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    createBusinessTag(
      input: VirtualCardCreateTagInput,
    ): Promise<VirtualCardCreateTagResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.tags.create',
        input,
        (raw) => VirtualCardCreateTagResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    setCardAccounts(
      input: VirtualCardSetAccountsInput,
    ): Promise<VirtualCardSetAccountsResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.accounts.set',
        input,
        (raw) => VirtualCardSetAccountsResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    bindProfile(
      input: VirtualCardBindProfileInput,
    ): Promise<VirtualCardBindProfileResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.profile.bind',
        input,
        (raw) => VirtualCardBindProfileResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    unbindProfile(
      input: VirtualCardUnbindProfileInput,
    ): Promise<VirtualCardUnbindProfileResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.profile.unbind',
        input,
        (raw) => VirtualCardUnbindProfileResultSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    importText(input: VirtualCardImportTextInput): Promise<VirtualCardImportReport> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.importText',
        input,
        (raw) => VirtualCardImportReportSchema.parse(raw),
        60_000,
        expectedIdentity,
      )
    },

    importFile(input: VirtualCardImportFileInput): Promise<VirtualCardImportReport> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.importFile',
        input,
        (raw) => VirtualCardImportReportSchema.parse(raw),
        60_000,
        expectedIdentity,
      )
    },

    downloadTemplate(format: 'csv' | 'xlsx'): Promise<VirtualCardFilePayload> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.template',
        { format },
        (raw) => VirtualCardFilePayloadSchema.parse(raw),
        15_000,
        expectedIdentity,
      )
    },

    exportCards(input: VirtualCardExportInput): Promise<VirtualCardFilePayload> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.export',
        input,
        (raw) => VirtualCardFilePayloadSchema.parse(raw),
        30_000,
        expectedIdentity,
      )
    },

    removeCards(cardIds: string[]): Promise<VirtualCardRemoveResult> {
      return callPlugin(
        pluginId,
        VIRTUAL_CARD_CAPABILITY,
        'virtualCards.remove',
        { cardIds },
        (raw) => VirtualCardRemoveResultSchema.parse(raw),
        20_000,
        expectedIdentity,
      )
    },
  }
}

export type VirtualCardsClient = ReturnType<typeof createVirtualCardsClient>
