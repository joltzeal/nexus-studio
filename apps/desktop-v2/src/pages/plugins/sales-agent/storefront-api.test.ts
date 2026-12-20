import { describe, expect, it, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  accountStatusLabel,
  formatStoreMoney,
  listStoreConversations,
  listStoreListings,
  listStoreMessages,
  listStoreProfiles,
  listingFlagLabels,
  listingStatusLabel,
  mergeShopsWithTargets,
  platformDisplayName,
} from './storefront-api'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}))

describe('storefront-api', () => {
  it('reads profiles, listings, conversations, and messages scoped by connectionId', async () => {
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke)
      .mockResolvedValueOnce({
        platforms: ['vinted'],
        items: [
          {
            platformId: 'vinted',
            accountId: 'acc-1',
            windowId: 'win-1',
            windowName: 'US-01',
            accountLabel: 'shop@example.com',
            platformOrigin: 'https://www.vinted.com',
            platformUserId: '3215485911',
            username: 'ps_victoire',
            homepageUrl: 'https://www.vinted.com/member/3215485911',
            accountStatus: 'active',
            followerCount: 12,
            feedbackCount: 5,
            rating: 4.9,
            walletStatus: 'observed',
            walletAvailable: { amount: '18.50', currency: 'USD' },
            walletPending: { amount: '0.00', currency: 'USD' },
            bankCount: 1,
            unreadMessages: 2,
            unreadNotifications: 1,
            totalConversations: 4,
            pendingOrders: 0,
            summary: '在架 3 件，会话 4（未读 2）',
            tags: ['正常', '有在售商品'],
            syncedAt: '2026-12-18T12:00:00Z',
            activeListings: 3,
            totalListings: 4,
            storedConversations: 4,
            unreadConversations: 2,
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            platformId: 'vinted',
            accountId: 'acc-1',
            id: '10835982923',
            windowId: 'win-1',
            title: 'Vintage Wool Coat',
            description: 'Warm winter coat',
            price: { amount: '24.00', currency: 'USD' },
            totalItemPrice: { amount: '26.20', currency: 'USD' },
            serviceFee: { amount: '2.20', currency: 'USD' },
            status: 'active',
            condition: 'Very good',
            brand: 'Uniqlo',
            size: 'M',
            category: 'Coats',
            url: 'https://www.vinted.com/items/10835982923',
            photos: [{ id: '1', url: 'https://images.vinted.net/1.jpg', fullUrl: 'https://images.vinted.net/1-full.jpg' }],
            viewCount: 38,
            favouriteCount: 6,
            flags: { transactionPermitted: true, canEdit: true, isClosed: false },
            observedAt: '2026-12-18T12:00:00Z',
            updatedAt: '2026-12-18T12:00:00Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            platformId: 'vinted',
            accountId: 'acc-1',
            id: '9001',
            windowId: 'win-1',
            oppositeUserId: '5511',
            oppositeUserName: 'buyer_amy',
            oppositeAvatarUrl: '',
            itemId: '10835982923',
            itemTitle: 'Vintage Wool Coat',
            itemPrice: { amount: '24.00', currency: 'USD' },
            itemPhotoUrl: '',
            lastMessagePreview: 'Can you do $20?',
            lastMessageAt: '2026-12-18T11:30:00Z',
            isUnread: true,
            unreadCount: 1,
            hasOffer: true,
            offerText: '20.00 USD',
            observedAt: '2026-12-18T12:00:00Z',
            updatedAt: '2026-12-18T12:00:00Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: 'm1',
            senderRole: 'buyer',
            body: 'Can you do $20?',
            attachments: [],
            offer: { amount: '20.00', currency: 'USD' },
            sentAt: '2026-12-18T11:30:00Z',
            observedAt: '2026-12-18T12:00:00Z',
          },
        ],
      })

    const profiles = await listStoreProfiles('conn-1', 'vinted')
    expect(profiles.platforms).toEqual(['vinted'])
    expect(profiles.items[0]).toMatchObject({
      username: 'ps_victoire',
      activeListings: 3,
      unreadMessages: 2,
      walletAvailable: { amount: '18.50', currency: 'USD' },
    })

    const listings = await listStoreListings('conn-1', {
      platformId: 'vinted',
      accountId: 'acc-1',
      status: 'active',
      query: 'coat',
    })
    expect(listings.items[0]).toMatchObject({
      id: '10835982923',
      brand: 'Uniqlo',
      viewCount: 38,
      photos: [{ id: '1', url: 'https://images.vinted.net/1.jpg', fullUrl: 'https://images.vinted.net/1-full.jpg' }],
    })

    const convs = await listStoreConversations('conn-1', {
      platformId: 'vinted',
      accountId: 'acc-1',
      filter: 'unread',
    })
    expect(convs.items[0]).toMatchObject({
      id: '9001',
      oppositeUserName: 'buyer_amy',
      hasOffer: true,
      offerText: '20.00 USD',
    })

    const messages = await listStoreMessages('conn-1', {
      platformId: 'vinted',
      accountId: 'acc-1',
      conversationId: '9001',
    })
    expect(messages.items[0]).toMatchObject({
      id: 'm1',
      senderRole: 'buyer',
      body: 'Can you do $20?',
    })
  })

  it('formats C-end labels cleanly without technical boolean keys and merges unsynced targets', () => {
    expect(platformDisplayName('vinted')).toBe('Vinted')
    expect(formatStoreMoney({ amount: '24.00', currency: 'USD' })).toBe('$24.00')
    expect(formatStoreMoney({ amount: '15.00', currency: 'EUR' })).toBe('€15.00')
    expect(accountStatusLabel('blocked')).toBe('已封禁')
    expect(listingStatusLabel('reserved')).toBe('已预订')
    expect(
      listingFlagLabels(
        { transaction_permitted: true, can_edit: true, is_closed: false, is_hidden: false },
        'active',
      ),
    ).toEqual(['可下单', '可编辑'])

    const merged = mergeShopsWithTargets(
      [],
      [
        {
          id: 'win-2',
          name: 'US-02',
          provider: 'shardbrowser',
          state: 'stopped',
          direct: false,
          unavailable: null,
          account: {
            id: 'acc-2',
            account: 'fresh@example.com',
            status: 'active',
            loginMethod: 'email',
            note: '',
          },
        },
      ],
      null,
    )
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      accountId: 'acc-2',
      windowId: 'win-2',
      displayName: 'fresh@example.com',
      synced: false,
      canRun: true,
    })
  })
})
