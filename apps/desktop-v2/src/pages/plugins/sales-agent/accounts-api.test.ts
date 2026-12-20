import { describe, expect, it } from 'vitest'
import {
  defaultSiteForPlatform,
  FALLBACK_SITES,
  findSiteSpec,
  siteLabel,
  sitesForPlatform,
  type AgentAccountSummary,
} from './accounts-api'
import { mergeShopsWithAccounts, type StoreProfile } from './storefront-api'

function sampleAccount(overrides: Partial<AgentAccountSummary> = {}): AgentAccountSummary {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    connectionId: 'conn-1',
    platformId: 'vinted',
    siteCode: 'FR',
    loginMethod: 'email',
    account: 'seller-fr@example.com',
    phone: '',
    note: '',
    status: 'active',
    platformUserId: null,
    homepageUrl: '',
    mailbox: null,
    address: null,
    observation: {},
    walletAvailable: { amount: '12.50', currency: 'EUR' },
    walletPending: null,
    bankCount: 1,
    hasPassword: true,
    hasEmailOtp: false,
    hasSmsOtp: false,
    windowId: null,
    bindingRevision: null,
    boundAt: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  }
}

function sampleProfile(overrides: Partial<StoreProfile> = {}): StoreProfile {
  return {
    platformId: 'vinted',
    siteCode: 'US',
    accountId: '00000000-0000-4000-8000-000000000002',
    windowId: '00000000-0000-4000-8000-000000000099',
    windowName: 'US-01',
    accountLabel: 'seller-us@example.com',
    platformOrigin: 'https://www.vinted.com',
    platformUserId: '3215485911',
    username: 'ps_victoire',
    homepageUrl: 'https://www.vinted.com/member/3215485911',
    accountStatus: 'active',
    followerCount: 10,
    feedbackCount: 5,
    rating: 5,
    walletStatus: 'observed',
    walletAvailable: { amount: '25.00', currency: 'USD' },
    walletPending: { amount: '6.00', currency: 'USD' },
    bankCount: 2,
    unreadMessages: 1,
    unreadNotifications: 0,
    totalConversations: 3,
    pendingOrders: 0,
    summary: '',
    tags: ['正常'],
    syncedAt: '2026-12-18T12:00:00.000Z',
    activeListings: 4,
    totalListings: 5,
    storedConversations: 3,
    unreadConversations: 1,
    ...overrides,
  }
}

describe('multi-country site catalog', () => {
  it('includes 27 Vinted sites, active Poshmark US/CA only, Depop, Mercari, eBay, and Grailed', () => {
    expect(sitesForPlatform('vinted')).toHaveLength(27)
    expect(sitesForPlatform('vinted').some((s) => s.code === 'AU')).toBe(true)
    expect(sitesForPlatform('poshmark').map((s) => s.code)).toEqual(['US', 'CA'])
    expect(sitesForPlatform('depop').map((s) => s.code)).toEqual(['US', 'GB', 'AU'])
    expect(sitesForPlatform('mercari').map((s) => s.code)).toEqual(['JP', 'US', 'TW', 'HK'])
    expect(sitesForPlatform('ebay')).toHaveLength(12)
    expect(sitesForPlatform('grailed').map((s) => s.code)).toEqual(['US'])
    expect(FALLBACK_SITES.length).toBe(49)
  })

  it('normalizes UK to GB and safely tolerates null/undefined catalog', () => {
    expect(findSiteSpec('vinted', 'uk', null)?.code).toBe('GB')
    expect(siteLabel('vinted', 'UK', undefined)).toBe('英国 (GB)')
    expect(sitesForPlatform('poshmark', null)).toHaveLength(2)
    expect(defaultSiteForPlatform('mercari')).toBe('JP')
    expect(defaultSiteForPlatform('vinted')).toBe('US')
  })
})

describe('mergeShopsWithAccounts', () => {
  it('includes unbound accounts, merges bound profiles, and filters by platform and site', () => {
    const unboundFr = sampleAccount()
    const boundUs = sampleAccount({
      id: '00000000-0000-4000-8000-000000000002',
      siteCode: 'US',
      account: 'seller-us@example.com',
      windowId: '00000000-0000-4000-8000-000000000099',
    })
    const poshCa = sampleAccount({
      id: '00000000-0000-4000-8000-000000000003',
      platformId: 'poshmark',
      siteCode: 'CA',
      account: 'posh-ca@example.com',
    })
    const profileUs = sampleProfile()

    const all = mergeShopsWithAccounts([profileUs], [unboundFr, boundUs, poshCa], [], null, null)
    expect(all).toHaveLength(3)

    const fr = all.find((item) => item.accountId === unboundFr.id)
    expect(fr?.bound).toBe(false)
    expect(fr?.siteCode).toBe('FR')
    expect(fr?.walletAvailable).toEqual({ amount: '12.50', currency: 'EUR' })
    expect(fr?.bankCount).toBe(1)

    const us = all.find((item) => item.accountId === boundUs.id)
    expect(us?.synced).toBe(true)
    expect(us?.displayName).toBe('ps_victoire')
    expect(us?.activeListings).toBe(4)

    expect(
      mergeShopsWithAccounts([profileUs], [unboundFr, boundUs, poshCa], [], 'poshmark', null),
    ).toHaveLength(1)
    expect(
      mergeShopsWithAccounts([profileUs], [unboundFr, boundUs, poshCa], [], 'vinted', 'FR'),
    ).toHaveLength(1)
  })
})
