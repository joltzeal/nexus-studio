import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SalesAgentPage } from './index'
import { StorefrontInboxView } from './storefront-inbox'
import { StorefrontListingsView } from './storefront-listings'
import { StorefrontShopsView } from './storefront-shops'
import type { StoreShopItem } from './storefront-api'
import { agentDependencyPlugins, agentPlugin } from './test-data'
import { PluginNavigationIcon } from '../../../raccoon/plugins/PluginNavigationIcon'

vi.mock('../../../raccoon/runtime', () => ({ isNativeRaccoon: () => true }))
vi.mock('../../../widgets/PageHeader', async () => {
  const React = await import('react')
  return {
    PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) =>
      React.createElement('header', null, title, actions),
    PageBody: ({ children }: { children: React.ReactNode }) =>
      React.createElement('main', null, children),
  }
})
vi.mock('../../../raccoon/plugins/catalog', async () => {
  const fixtures = await import('./test-data')
  const state = {
    plugins: [fixtures.agentPlugin(), ...fixtures.agentDependencyPlugins()],
    error: null,
  }
  return { usePluginCatalog: (select: (value: typeof state) => unknown) => select(state) }
})

const sampleShop: StoreShopItem = {
  key: 'vinted:acc-1',
  platformId: 'vinted',
  siteCode: 'US',
  accountId: 'acc-1',
  windowId: 'win-1',
  windowName: 'US-01',
  displayName: 'ps_victoire',
  accountLabel: 'shop@example.com',
  username: 'ps_victoire',
  homepageUrl: 'https://www.vinted.com/member/3215485911',
  accountStatus: 'active',
  synced: true,
  syncedAt: '2026-12-18T12:00:00Z',
  followerCount: 12,
  feedbackCount: 5,
  rating: 4.9,
  walletStatus: 'observed',
  walletAvailable: { amount: '18.50', currency: 'USD' },
  walletPending: { amount: '0.00', currency: 'USD' },
  bankCount: 1,
  activeListings: 3,
  totalListings: 4,
  totalConversations: 2,
  unreadMessages: 1,
  pendingOrders: 0,
  summary: '在架 3 件',
  tags: ['正常', '有在售商品'],
  canRun: true,
  unavailableReason: null,
}

describe('desktop-v2 Ecom Agent storefront console', () => {
  it('renders the 4-view C-end storefront console without footer prose or technical jargon', () => {
    const markup = renderToStaticMarkup(
      <SalesAgentPage connectionId="local" onManage={vi.fn()} />,
    )
    for (const label of [
      'Ecom Agent',
      '新建任务',
      '店铺总览',
      '橱窗商品',
      '全部会话',
      '任务中心',
      '店铺总数',
      '在售商品',
      '可用余额',
    ]) {
      expect(markup.includes(label), label).toBe(true)
    }
    expect(markup).not.toContain('刷新全部')
    expect(markup).not.toContain('刷新店铺')
    expect(markup).not.toContain('任务在 Raccoon 运行期间执行')
    expect(markup).not.toContain('connectionId')
    expect(markup).not.toContain('SQLite')
    expect(markup).not.toContain('零暴露')
    expect(markup).not.toContain('执行与通知设置')
    expect(markup).not.toContain('模型与执行设置')
    expect(markup).toContain('data-list-column')
    expect(markup).not.toContain('data-plugin-card')
    expect(markup).not.toContain('legacy-pages')
    expect(markup).not.toContain('text-muted-foreground')
    expect(markup).not.toContain('bg-bg-raised')
    expect(markup).toContain('border border-stroke-soft-200')
  })

  it('renders 3-column listings and 3-column inbox workbenches cleanly', () => {
    const shopsMarkup = renderToStaticMarkup(
      <StorefrontShopsView
        shops={[sampleShop]}
        loading={false}
        error={null}
        busyShopKey={null}
        onRetryLoad={vi.fn()}
        onWarmupShop={vi.fn()}
        onPublishForShop={vi.fn()}
        onOpenListings={vi.fn()}
        onOpenInbox={vi.fn()}
        onNewTask={vi.fn()}
      />,
    )
    expect(shopsMarkup).toContain('ps_victoire')
    expect(shopsMarkup).toContain('Vinted')
    expect(shopsMarkup).toContain('$18.50')

    const listingsMarkup = renderToStaticMarkup(
      <StorefrontListingsView
        connectionId="local"
        shops={[sampleShop]}
        platformFilter={null}
        initialAccountId="acc-1"
        initialListingId={null}
        revision={0}
        onPublishForShop={vi.fn()}
      />,
    )
    expect(listingsMarkup).toContain('aria-label="账号列表"')
    expect(listingsMarkup).toContain('aria-label="账号商品列表"')
    expect(listingsMarkup).toContain('aria-label="商品详情"')
    expect(listingsMarkup).toContain('ps_victoire')

    const inboxMarkup = renderToStaticMarkup(
      <StorefrontInboxView
        connectionId="local"
        shops={[sampleShop]}
        platformFilter={null}
        initialAccountId="acc-1"
        revision={0}
        onJumpToListing={vi.fn()}
        onBatchCreated={vi.fn()}
      />,
    )
    expect(inboxMarkup).toContain('aria-label="会话账号列表"')
    expect(inboxMarkup).toContain('aria-label="账号会话列表"')
    expect(inboxMarkup).toContain('aria-label="消息正文"')
    expect(inboxMarkup).toContain('仅未读')
    expect(inboxMarkup).toContain('ps_victoire')
  })

  it('shows clean empty prompt when no Workspace is selected', () => {
    const markup = renderToStaticMarkup(
      <SalesAgentPage connectionId={null} onManage={vi.fn()} />,
    )
    expect(markup).toContain('请先选择 Workspace')
    expect(markup).toContain('任务中心')
    expect(markup).not.toContain('刷新全部')
  })

  it('renders declared paths with inherited ink and preserves the missing-icon fallback', () => {
    const icon = { viewBox: '0 0 24 24' as const, paths: ['M3 4h8v9z', 'M4 8h4'] }
    const markup = renderToStaticMarkup(
      <PluginNavigationIcon
        plugin={agentPlugin({
          ui: { protocolVersion: 1, navigation: { icon }, services: [] },
        })}
        className="size-3.5"
      />,
    )
    expect(markup).toContain('stroke="currentColor"')
    expect(markup).toContain('fill="none"')
    expect(markup).toContain('aria-hidden="true"')
    expect(markup).toContain('d="M3 4h8v9z"')
    expect(markup).not.toContain('<image')
    const fallback = renderToStaticMarkup(
      <PluginNavigationIcon plugin={null} className="size-3.5" />,
    )
    expect(fallback).toContain('<svg')
    expect(fallback).not.toContain('M3 4h8v9z')
    expect(agentDependencyPlugins()).toHaveLength(2)
  })
})
