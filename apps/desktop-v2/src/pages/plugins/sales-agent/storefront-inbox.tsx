import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  EmptyState,
  Input,
  SegmentControl,
  Switch,
  Textarea,
  cn,
} from '@proxyshard/shardx-ui-kit'
import { AssistantIcon, NavShopIcon, SearchIcon } from '../../../shared/icons'
import { toast as appToast } from '../../../shared/model/toast'
import { agentError, createAgentBatch } from './api'
import { FIELD_CONTROL_CLASS, OUTLINE_BUTTON_CLASS, Skeleton } from './controls'
import { ImageOff } from './icons'
import {
  accountStatusColor,
  formatRelativeTime,
  formatStoreMoney,
  listStoreConversations,
  listStoreMessages,
  platformDisplayName,
  type StoreConversation,
  type StoreShopItem,
} from './storefront-api'
import { useAgentQuery } from './use-query'

function statusDotClass(status: StoreShopItem['accountStatus']): string {
  const color = accountStatusColor(status)
  if (color === 'success') return 'bg-success-base'
  if (color === 'error') return 'bg-error-base'
  if (color === 'warning') return 'bg-warning-base'
  return 'bg-text-soft-400'
}

async function openAssistantForReply(
  shop: StoreShopItem,
  conv: StoreConversation,
): Promise<void> {
  const { useAssistant } = await import('../../../raccoon/assistant/store')
  useAssistant.getState().openWithPrompt(
    [
      `请帮我起草一条简洁礼貌的买家回复：`,
      `店铺：${shop.displayName}（${platformDisplayName(conv.platformId)}）`,
      `买家：${conv.oppositeUserName}`,
      conv.itemTitle ? `商品：${conv.itemTitle}` : '',
      conv.itemPrice ? `标价：${formatStoreMoney(conv.itemPrice)}` : '',
      conv.hasOffer && conv.offerText ? `买家议价：${conv.offerText}` : '',
      conv.lastMessagePreview ? `对方最新消息：${conv.lastMessagePreview}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

export function StorefrontInboxView({
  connectionId,
  shops,
  platformFilter,
  initialAccountId,
  revision,
  onJumpToListing,
  onBatchCreated,
}: {
  connectionId: string
  shops: readonly StoreShopItem[]
  platformFilter: string | null
  initialAccountId: string | null
  revision: number
  onJumpToListing: (accountId: string, itemId: string) => void
  onBatchCreated: (batchId: string) => void
}) {
  const [accountSearch, setAccountSearch] = useState('')
  const [unreadAccountsOnly, setUnreadAccountsOnly] = useState(false)
  const [selectedShopKey, setSelectedShopKey] = useState<string | null>(null)
  const [convFilter, setConvFilter] = useState<'all' | 'unread' | 'offer'>('all')
  const [convSearch, setConvSearch] = useState('')
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (!initialAccountId) return
    const match = shops.find((shop) => shop.accountId === initialAccountId)
    if (match) setSelectedShopKey(match.key)
  }, [initialAccountId, shops])

  const filteredShops = useMemo(() => {
    const q = accountSearch.trim().toLowerCase()
    return shops.filter((shop) => {
      if (unreadAccountsOnly && shop.unreadMessages <= 0) return false
      if (!q) return true
      return `${shop.displayName} ${shop.accountLabel} ${shop.windowName}`
        .toLowerCase()
        .includes(q)
    })
  }, [shops, accountSearch, unreadAccountsOnly])

  const activeShop = useMemo(() => {
    if (selectedShopKey) {
      const found = shops.find((shop) => shop.key === selectedShopKey)
      if (found) return found
    }
    return filteredShops[0] ?? shops[0] ?? null
  }, [shops, filteredShops, selectedShopKey])

  const convsQuery = useAgentQuery(
    JSON.stringify([
      'store-conversations',
      connectionId,
      activeShop?.platformId ?? platformFilter,
      activeShop?.accountId ?? null,
      convFilter,
      revision,
    ]),
    () =>
      activeShop
        ? listStoreConversations(connectionId, {
            platformId: activeShop.platformId,
            accountId: activeShop.accountId,
            filter: convFilter,
          })
        : Promise.resolve({ items: [] }),
  )

  const conversations = useMemo(() => {
    const raw = convsQuery.data?.items ?? []
    const q = convSearch.trim().toLowerCase()
    if (!q) return raw
    return raw.filter((item) =>
      `${item.oppositeUserName} ${item.itemTitle} ${item.lastMessagePreview}`
        .toLowerCase()
        .includes(q),
    )
  }, [convsQuery.data, convSearch])

  const activeConv = useMemo(() => {
    if (selectedConvId) {
      const found = conversations.find((item) => item.id === selectedConvId)
      if (found) return found
    }
    return conversations[0] ?? null
  }, [conversations, selectedConvId])

  useEffect(() => {
    setReplyText('')
  }, [activeConv?.id])

  const messagesQuery = useAgentQuery(
    JSON.stringify([
      'store-messages',
      connectionId,
      activeConv?.platformId ?? null,
      activeConv?.accountId ?? null,
      activeConv?.id ?? null,
      revision,
    ]),
    () =>
      activeConv
        ? listStoreMessages(connectionId, {
            platformId: activeConv.platformId,
            accountId: activeConv.accountId,
            conversationId: activeConv.id,
          })
        : Promise.resolve({ items: [] }),
  )

  const messages = messagesQuery.data?.items ?? []

  async function sendReply() {
    if (!activeShop || !activeConv || sending) return
    const text = replyText.trim()
    if (!text) return
    setSending(true)
    try {
      const batch = await createAgentBatch(
        {
          operationId: crypto.randomUUID(),
          preset: 'message',
          confirmDirect: false,
          instruction: '',
          concurrency: 1,
          assignments: [
            {
              windowId: activeShop.windowId,
              productIds: [],
              overrides: [],
              messages: [
                {
                  conversationId: activeConv.id,
                  text,
                },
              ],
            },
          ],
        },
        connectionId,
      )
      setReplyText('')
      appToast.ok('回复任务已提交')
      onBatchCreated(batch.id)
    } catch (cause) {
      appToast.fail({ title: '回复提交失败', detail: agentError(cause) })
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-2">
      {/* Column 1: Accounts */}
      <div
        aria-label="会话账号列表"
        className="list-tile flex min-h-0 w-[220px] shrink-0 flex-col overflow-hidden"
      >
        <div className="flex flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-section-label text-text-strong-950">账号</span>
            <div className="flex items-center gap-1.5">
              <span className="text-micro text-text-sub-600">仅未读</span>
              <Switch
                aria-label="仅看有未读消息的账号"
                checked={unreadAccountsOnly}
                onChange={setUnreadAccountsOnly}
              />
            </div>
          </div>
          <Input
            inputSize="xsmall"
            className={FIELD_CONTROL_CLASS}
            leftIcon={<SearchIcon className="size-3.5" />}
            aria-label="筛选会话账号"
            placeholder="搜索账号"
            value={accountSearch}
            onChange={(event) => setAccountSearch(event.target.value)}
          />
        </div>
        <div
          role="listbox"
          aria-label="店铺账号"
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {filteredShops.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4">
              <EmptyState title="暂无账号" />
            </div>
          ) : (
            filteredShops.map((shop) => {
              const selected = activeShop?.key === shop.key
              return (
                <div
                  key={shop.key}
                  role="option"
                  aria-selected={selected}
                  tabIndex={0}
                  onClick={() => {
                    setSelectedShopKey(shop.key)
                    setSelectedConvId(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedShopKey(shop.key)
                      setSelectedConvId(null)
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 py-2 outline-hidden focus-visible:outline-2',
                    selected ? 'bg-bg-active' : 'hover:bg-bg-hover',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-[6px] shrink-0 rounded-full',
                        statusDotClass(shop.accountStatus),
                      )}
                    />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-ui font-medium text-text-strong-950">
                        {shop.displayName}
                      </span>
                      <span className="truncate text-micro text-text-soft-400">
                        {platformDisplayName(shop.platformId)}
                        {shop.siteCode ? ` / ${shop.siteCode}` : ''}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 tabular-nums">
                    {shop.unreadMessages > 0 ? (
                      <Badge size="small" color="information" variant="soft">
                        {shop.unreadMessages}
                      </Badge>
                    ) : null}
                    <span className="text-micro text-text-soft-400">
                      {shop.synced ? shop.totalConversations : '—'}
                    </span>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Column 2: Conversations for selected account */}
      <div
        aria-label="账号会话列表"
        className="list-tile flex min-h-0 w-[312px] shrink-0 flex-col overflow-hidden"
      >
        <div className="flex flex-col gap-2 border-b border-stroke-soft-200 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-section-label text-text-strong-950">
              {activeShop?.displayName ?? '会话'}
            </span>
            <Badge size="small" color="gray" variant="soft">
              {conversations.length}
            </Badge>
          </div>
          <SegmentControl
            value={convFilter}
            onChange={(next) => {
              if (next === 'all' || next === 'unread' || next === 'offer') {
                setConvFilter(next)
              }
            }}
            size="xsmall"
            items={[
              { value: 'all', label: '全部' },
              { value: 'unread', label: '未读' },
              { value: 'offer', label: '议价' },
            ]}
          />
          <Input
            inputSize="xsmall"
            className={FIELD_CONTROL_CLASS}
            leftIcon={<SearchIcon className="size-3.5" />}
            aria-label="搜索会话"
            placeholder="搜索买家、商品或内容"
            value={convSearch}
            onChange={(event) => setConvSearch(event.target.value)}
          />
        </div>

        <div
          role="listbox"
          aria-label="全部会话"
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {convsQuery.loading && conversations.length === 0 ? (
            <div className="flex flex-col gap-2 p-2">
              <Skeleton className="h-[60px] w-full" />
              <Skeleton className="h-[60px] w-full" />
              <Skeleton className="h-[60px] w-full" />
            </div>
          ) : conversations.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4">
              <EmptyState title="暂无会话" />
            </div>
          ) : (
            conversations.map((conv) => {
              const selected = activeConv?.id === conv.id
              return (
                <div
                  key={`${conv.platformId}:${conv.accountId}:${conv.id}`}
                  role="option"
                  aria-selected={selected}
                  tabIndex={0}
                  onClick={() => setSelectedConvId(conv.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedConvId(conv.id)
                    }
                  }}
                  className={cn(
                    'flex cursor-pointer flex-col gap-1 rounded-control px-2.5 py-2 outline-hidden focus-visible:outline-2',
                    selected ? 'bg-bg-active' : 'hover:bg-bg-hover',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {conv.isUnread ? (
                        <span
                          aria-hidden="true"
                          className="size-[6px] shrink-0 rounded-full bg-primary-base"
                        />
                      ) : null}
                      <span
                        className={cn(
                          'truncate text-ui text-text-strong-950',
                          conv.isUnread ? 'font-semibold' : 'font-medium',
                        )}
                      >
                        {conv.oppositeUserName}
                      </span>
                      {conv.hasOffer ? (
                        <Badge size="small" color="warning" variant="soft">
                          {conv.offerText ? `议价 ${conv.offerText}` : '议价'}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-micro text-text-soft-400 tabular-nums">
                      {formatRelativeTime(conv.lastMessageAt ?? conv.updatedAt)}
                    </span>
                  </div>
                  {conv.itemTitle ? (
                    <span className="truncate text-micro text-text-sub-600">
                      {conv.itemTitle}
                    </span>
                  ) : null}
                  <span className="truncate text-help text-text-sub-600">
                    {conv.lastMessagePreview || '—'}
                  </span>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Column 3: Message thread & reply box */}
      <div
        aria-label="消息正文"
        className="list-tile flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {!activeConv || !activeShop ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState title="选择会话查看消息" />
          </div>
        ) : (
          <>
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-stroke-soft-200 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="m-0 truncate text-section-title text-text-strong-950">
                  {activeConv.oppositeUserName}
                </h3>
                <Badge size="small" color="gray" variant="soft">
                  {activeShop.displayName}
                </Badge>
                {activeConv.isUnread ? (
                  <Badge size="small" color="information" variant="soft">
                    未读
                  </Badge>
                ) : null}
              </div>
            </div>

            {activeConv.itemTitle || activeConv.itemId ? (
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stroke-soft-200 bg-bg-weak-50 px-4 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex size-[36px] shrink-0 items-center justify-center overflow-hidden rounded-control border border-stroke-soft-200 bg-bg-white-0">
                    {activeConv.itemPhotoUrl ? (
                      <img
                        src={activeConv.itemPhotoUrl}
                        alt={activeConv.itemTitle}
                        className="size-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <ImageOff className="size-3.5 text-text-soft-400" />
                    )}
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {activeConv.itemTitle || `商品 #${activeConv.itemId}`}
                    </span>
                    <div className="flex items-center gap-2">
                      {activeConv.itemPrice ? (
                        <span className="text-micro text-text-sub-600 tabular-nums">
                          {formatStoreMoney(activeConv.itemPrice)}
                        </span>
                      ) : null}
                      {activeConv.hasOffer ? (
                        <Badge size="small" color="warning" variant="soft">
                          {activeConv.offerText
                            ? `议价 ${activeConv.offerText}`
                            : '含议价'}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </div>
                {activeConv.itemId ? (
                  <Button
                    size="xsmall"
                    mode="stroke"
                    variant="neutral"
                    className={OUTLINE_BUTTON_CLASS}
                    leftIcon={<NavShopIcon className="size-3.5" />}
                    onClick={() =>
                      onJumpToListing(activeConv.accountId, activeConv.itemId!)
                    }
                  >
                    查看商品
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-4">
              {messages.length > 0 ? (
                messages.map((msg) => {
                  const isSeller = msg.senderRole === 'seller'
                  return (
                    <div
                      key={msg.id}
                      className={cn(
                        'flex flex-col gap-1',
                        isSeller ? 'items-end' : 'items-start',
                      )}
                    >
                      <div
                        data-selectable="true"
                        className={cn(
                          'max-w-[78%] rounded-surface px-3 py-2 text-body whitespace-pre-wrap',
                          isSeller
                            ? 'border border-stroke-sub-300 bg-bg-active text-text-strong-950'
                            : 'border border-stroke-soft-200 bg-bg-weak-50 text-text-strong-950',
                        )}
                      >
                        {msg.body || '—'}
                      </div>
                      <span className="text-micro text-text-soft-400 tabular-nums">
                        {formatRelativeTime(msg.sentAt ?? msg.observedAt)}
                      </span>
                    </div>
                  )
                })
              ) : activeConv.lastMessagePreview ? (
                <div className="flex flex-col items-start gap-1">
                  <div
                    data-selectable="true"
                    className="max-w-[78%] rounded-surface border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2 text-body text-text-strong-950 whitespace-pre-wrap"
                  >
                    {activeConv.lastMessagePreview}
                  </div>
                  <span className="text-micro text-text-soft-400 tabular-nums">
                    {activeConv.lastMessageAt
                      ? new Date(activeConv.lastMessageAt).toLocaleString()
                      : formatRelativeTime(activeConv.updatedAt)}
                  </span>
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center">
                  <EmptyState title="暂无消息内容" />
                </div>
              )}
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-t border-stroke-soft-200 p-3">
              <Textarea
                rows={2}
                aria-label="回复内容"
                className={FIELD_CONTROL_CLASS}
                placeholder="输入回复内容"
                value={replyText}
                disabled={sending || !activeShop.canRun}
                onChange={(event) => setReplyText(event.target.value)}
              />
              <div className="flex items-center justify-between gap-2">
                <Button
                  size="xsmall"
                  mode="stroke"
                  variant="neutral"
                  className={OUTLINE_BUTTON_CLASS}
                  leftIcon={<AssistantIcon className="size-3.5" />}
                  onClick={() => void openAssistantForReply(activeShop, activeConv)}
                >
                  AI 拟稿
                </Button>
                <Button
                  size="xsmall"
                  mode="filled"
                  variant="primary"
                  isLoading={sending}
                  disabled={!activeShop.canRun || sending || !replyText.trim()}
                  onClick={() => void sendReply()}
                >
                  发送回复
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
