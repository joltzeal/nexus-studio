import type { AgentTarget } from './api'
import type { AgentAccountSummary, LoginMethod } from './accounts-api'
import { defaultSiteForPlatform } from './accounts-api'
import { agentConnectionId, agentNative } from './native-boundary'

export interface StoreMoney {
  amount: string
  currency: string
}

export interface StorePhoto {
  id: string
  url: string
  fullUrl: string
}

export type StoreAccountStatus =
  | 'active'
  | 'blocked'
  | 'logged_out'
  | 'limited'
  | 'pending'
  | 'unknown'

export type StoreWalletStatus = 'observed' | 'not_activated' | 'unavailable' | 'skipped'

export interface StoreProfile {
  platformId: string
  siteCode: string
  accountId: string
  windowId: string
  windowName: string
  accountLabel: string
  platformOrigin: string
  platformUserId: string | null
  username: string
  homepageUrl: string
  accountStatus: StoreAccountStatus
  followerCount: number | null
  feedbackCount: number | null
  rating: number | null
  walletStatus: StoreWalletStatus
  walletAvailable: StoreMoney | null
  walletPending: StoreMoney | null
  bankCount: number | null
  unreadMessages: number
  unreadNotifications: number | null
  totalConversations: number
  pendingOrders: number | null
  summary: string
  tags: string[]
  syncedAt: string
  activeListings: number
  totalListings: number
  storedConversations: number
  unreadConversations: number
}

export type StoreListingStatus =
  | 'active'
  | 'reserved'
  | 'draft'
  | 'hidden'
  | 'closed'
  | 'processing'
  | 'sold'
  | 'absent'

export interface StoreListing {
  platformId: string
  accountId: string
  id: string
  windowId: string
  title: string
  description: string
  price: StoreMoney | null
  totalItemPrice: StoreMoney | null
  serviceFee: StoreMoney | null
  status: StoreListingStatus
  condition: string
  brand: string
  size: string
  category: string
  url: string
  photos: StorePhoto[]
  viewCount: number | null
  favouriteCount: number | null
  flags: Record<string, boolean>
  observedAt: string
  updatedAt: string
}

export interface StoreConversation {
  platformId: string
  accountId: string
  id: string
  windowId: string
  oppositeUserId: string | null
  oppositeUserName: string
  oppositeAvatarUrl: string
  itemId: string | null
  itemTitle: string
  itemPrice: StoreMoney | null
  itemPhotoUrl: string
  lastMessagePreview: string
  lastMessageAt: string | null
  isUnread: boolean
  unreadCount: number
  hasOffer: boolean
  offerText: string
  observedAt: string
  updatedAt: string
}

export interface StoreMessage {
  id: string
  senderRole: 'buyer' | 'seller' | 'system' | 'unknown'
  body: string
  attachments: string[]
  offer: StoreMoney | null
  sentAt: string | null
  observedAt: string
}

export interface StoreShopItem {
  key: string
  platformId: string
  siteCode: string
  accountId: string
  windowId: string
  windowName: string
  displayName: string
  accountLabel: string
  username: string
  homepageUrl: string
  accountStatus: StoreAccountStatus
  synced: boolean
  syncedAt: string | null
  followerCount: number | null
  feedbackCount: number | null
  rating: number | null
  walletStatus: StoreWalletStatus
  walletAvailable: StoreMoney | null
  walletPending: StoreMoney | null
  bankCount: number | null
  activeListings: number
  totalListings: number
  totalConversations: number
  unreadMessages: number
  pendingOrders: number | null
  summary: string
  tags: string[]
  canRun: boolean
  unavailableReason: string | null
  bound?: boolean
  loginMethod?: LoginMethod
  phone?: string
  note?: string
  hasPassword?: boolean
  hasEmailOtp?: boolean
  hasSmsOtp?: boolean
  mailbox?: Record<string, unknown> | null
  address?: Record<string, unknown> | null
  updatedAt?: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function optStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function optNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function parseMoney(value: unknown): StoreMoney | null {
  const obj = asRecord(value)
  if (!obj) return null
  const amount = str(obj.amount).trim()
  const currency = str(obj.currency).trim()
  return amount && currency ? { amount, currency } : null
}

function parsePhotos(value: unknown): StorePhoto[] {
  if (!Array.isArray(value)) return []
  const out: StorePhoto[] = []
  for (const entry of value) {
    const obj = asRecord(entry)
    if (!obj) continue
    const url = str(obj.url).trim()
    const fullUrl = str(obj.fullUrl).trim() || url
    if (!url && !fullUrl) continue
    out.push({
      id: str(obj.id),
      url: url || fullUrl,
      fullUrl,
    })
  }
  return out
}

function parseFlags(value: unknown): Record<string, boolean> {
  const obj = asRecord(value)
  if (!obj) return {}
  const out: Record<string, boolean> = {}
  for (const [key, item] of Object.entries(obj)) {
    if (typeof item === 'boolean') out[key] = item
  }
  return out
}

function parseAccountStatus(value: unknown): StoreAccountStatus {
  switch (value) {
    case 'active':
    case 'blocked':
    case 'logged_out':
    case 'limited':
    case 'pending':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

function parseWalletStatus(value: unknown): StoreWalletStatus {
  switch (value) {
    case 'observed':
    case 'not_activated':
    case 'unavailable':
    case 'skipped':
      return value
    default:
      return 'skipped'
  }
}

function parseListingStatus(value: unknown): StoreListingStatus {
  switch (value) {
    case 'active':
    case 'reserved':
    case 'draft':
    case 'hidden':
    case 'closed':
    case 'processing':
    case 'sold':
    case 'absent':
      return value
    default:
      return 'active'
  }
}

function parseProfile(value: unknown): StoreProfile | null {
  const obj = asRecord(value)
  if (!obj) return null
  const platformId = str(obj.platformId).trim()
  const accountId = str(obj.accountId).trim()
  const windowId = str(obj.windowId).trim()
  if (!platformId || !accountId || !windowId) return null
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
    : []
  return {
    platformId,
    siteCode: str(obj.siteCode).trim().toUpperCase() || defaultSiteForPlatform(platformId),
    accountId,
    windowId,
    windowName: str(obj.windowName),
    accountLabel: str(obj.accountLabel),
    platformOrigin: str(obj.platformOrigin),
    platformUserId: optStr(obj.platformUserId),
    username: str(obj.username),
    homepageUrl: str(obj.homepageUrl),
    accountStatus: parseAccountStatus(obj.accountStatus),
    followerCount: optNum(obj.followerCount),
    feedbackCount: optNum(obj.feedbackCount),
    rating: optNum(obj.rating),
    walletStatus: parseWalletStatus(obj.walletStatus),
    walletAvailable: parseMoney(obj.walletAvailable),
    walletPending: parseMoney(obj.walletPending),
    bankCount: optNum(obj.bankCount),
    unreadMessages: Math.max(0, num(obj.unreadMessages)),
    unreadNotifications: optNum(obj.unreadNotifications),
    totalConversations: Math.max(0, num(obj.totalConversations)),
    pendingOrders: optNum(obj.pendingOrders),
    summary: str(obj.summary),
    tags,
    syncedAt: str(obj.syncedAt),
    activeListings: Math.max(0, num(obj.activeListings)),
    totalListings: Math.max(0, num(obj.totalListings)),
    storedConversations: Math.max(0, num(obj.storedConversations)),
    unreadConversations: Math.max(0, num(obj.unreadConversations)),
  }
}

function parseListing(value: unknown): StoreListing | null {
  const obj = asRecord(value)
  if (!obj) return null
  const platformId = str(obj.platformId).trim()
  const accountId = str(obj.accountId).trim()
  const id = str(obj.id).trim()
  if (!platformId || !accountId || !id) return null
  return {
    platformId,
    accountId,
    id,
    windowId: str(obj.windowId),
    title: str(obj.title) || '未命名商品',
    description: str(obj.description),
    price: parseMoney(obj.price),
    totalItemPrice: parseMoney(obj.totalItemPrice),
    serviceFee: parseMoney(obj.serviceFee),
    status: parseListingStatus(obj.status),
    condition: str(obj.condition),
    brand: str(obj.brand),
    size: str(obj.size),
    category: str(obj.category),
    url: str(obj.url),
    photos: parsePhotos(obj.photos),
    viewCount: optNum(obj.viewCount),
    favouriteCount: optNum(obj.favouriteCount),
    flags: parseFlags(obj.flags),
    observedAt: str(obj.observedAt),
    updatedAt: str(obj.updatedAt),
  }
}

function parseConversation(value: unknown): StoreConversation | null {
  const obj = asRecord(value)
  if (!obj) return null
  const platformId = str(obj.platformId).trim()
  const accountId = str(obj.accountId).trim()
  const id = str(obj.id).trim()
  if (!platformId || !accountId || !id) return null
  return {
    platformId,
    accountId,
    id,
    windowId: str(obj.windowId),
    oppositeUserId: optStr(obj.oppositeUserId),
    oppositeUserName: str(obj.oppositeUserName) || '买家',
    oppositeAvatarUrl: str(obj.oppositeAvatarUrl),
    itemId: optStr(obj.itemId),
    itemTitle: str(obj.itemTitle),
    itemPrice: parseMoney(obj.itemPrice),
    itemPhotoUrl: str(obj.itemPhotoUrl),
    lastMessagePreview: str(obj.lastMessagePreview),
    lastMessageAt: optStr(obj.lastMessageAt),
    isUnread: Boolean(obj.isUnread),
    unreadCount: Math.max(0, num(obj.unreadCount)),
    hasOffer: Boolean(obj.hasOffer),
    offerText: str(obj.offerText),
    observedAt: str(obj.observedAt),
    updatedAt: str(obj.updatedAt),
  }
}

function parseMessage(value: unknown): StoreMessage | null {
  const obj = asRecord(value)
  if (!obj) return null
  const id = str(obj.id).trim()
  if (!id) return null
  const role =
    obj.senderRole === 'buyer' ||
    obj.senderRole === 'seller' ||
    obj.senderRole === 'system'
      ? obj.senderRole
      : 'unknown'
  const attachments = Array.isArray(obj.attachments)
    ? obj.attachments.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  return {
    id,
    senderRole: role,
    body: str(obj.body),
    attachments,
    offer: parseMoney(obj.offer),
    sentAt: optStr(obj.sentAt),
    observedAt: str(obj.observedAt),
  }
}

export async function listStoreProfiles(
  connectionId: string,
  platformId?: string | null,
): Promise<{ items: StoreProfile[]; platforms: string[] }> {
  const scope = agentConnectionId(connectionId)
  const raw = await agentNative('sales_agent_store_profiles', {
    connectionId: scope,
    ...(platformId ? { platformId } : {}),
  })
  const obj = asRecord(raw)
  if (!obj || !Array.isArray(obj.items)) {
    throw new Error('店铺数据格式无效，请刷新重试。')
  }
  const items = obj.items
    .map(parseProfile)
    .filter((item): item is StoreProfile => item !== null)
  const platforms = Array.isArray(obj.platforms)
    ? obj.platforms.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : []
  return { items, platforms }
}

export async function listStoreListings(
  connectionId: string,
  params: {
    platformId?: string | null
    accountId?: string | null
    status?: string | null
    query?: string | null
  } = {},
): Promise<{ items: StoreListing[] }> {
  const scope = agentConnectionId(connectionId)
  const raw = await agentNative('sales_agent_store_listings', {
    connectionId: scope,
    ...(params.platformId ? { platformId: params.platformId } : {}),
    ...(params.accountId ? { accountId: params.accountId } : {}),
    ...(params.status && params.status !== 'all' ? { status: params.status } : {}),
    ...(params.query?.trim() ? { query: params.query.trim() } : {}),
  })
  const obj = asRecord(raw)
  if (!obj || !Array.isArray(obj.items)) {
    throw new Error('橱窗商品数据格式无效，请刷新重试。')
  }
  return {
    items: obj.items
      .map(parseListing)
      .filter((item): item is StoreListing => item !== null),
  }
}

export async function listStoreConversations(
  connectionId: string,
  params: {
    platformId?: string | null
    accountId?: string | null
    filter?: 'all' | 'unread' | 'offer'
    query?: string | null
  } = {},
): Promise<{ items: StoreConversation[] }> {
  const scope = agentConnectionId(connectionId)
  const raw = await agentNative('sales_agent_store_conversations', {
    connectionId: scope,
    ...(params.platformId ? { platformId: params.platformId } : {}),
    ...(params.accountId ? { accountId: params.accountId } : {}),
    ...(params.filter && params.filter !== 'all' ? { filter: params.filter } : {}),
    ...(params.query?.trim() ? { query: params.query.trim() } : {}),
  })
  const obj = asRecord(raw)
  if (!obj || !Array.isArray(obj.items)) {
    throw new Error('会话数据格式无效，请刷新重试。')
  }
  return {
    items: obj.items
      .map(parseConversation)
      .filter((item): item is StoreConversation => item !== null),
  }
}

export async function listStoreMessages(
  connectionId: string,
  params: {
    platformId: string
    accountId: string
    conversationId: string
  },
): Promise<{ items: StoreMessage[] }> {
  const scope = agentConnectionId(connectionId)
  const raw = await agentNative('sales_agent_store_messages', {
    connectionId: scope,
    platformId: params.platformId,
    accountId: params.accountId,
    conversationId: params.conversationId,
  })
  const obj = asRecord(raw)
  if (!obj || !Array.isArray(obj.items)) {
    throw new Error('消息正文数据格式无效，请刷新重试。')
  }
  return {
    items: obj.items
      .map(parseMessage)
      .filter((item): item is StoreMessage => item !== null),
  }
}

const PLATFORM_NAMES: Record<string, string> = {
  vinted: 'Vinted',
  depop: 'Depop',
  poshmark: 'Poshmark',
  mercari: 'Mercari',
  ebay: 'eBay',
  grailed: 'Grailed',
}

export function platformDisplayName(platformId: string): string {
  const key = platformId.trim().toLowerCase()
  if (!key) return '其他平台'
  return PLATFORM_NAMES[key] ?? `${key.slice(0, 1).toUpperCase()}${key.slice(1)}`
}

const CURRENCY_SYMBOL: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  CAD: 'CA$',
  AUD: 'A$',
}

export function formatStoreMoney(money: StoreMoney | null | undefined): string {
  if (!money) return '—'
  const sym = CURRENCY_SYMBOL[money.currency.toUpperCase()]
  return sym ? `${sym}${money.amount}` : `${money.amount} ${money.currency}`
}

export function accountStatusLabel(status: StoreAccountStatus): string {
  switch (status) {
    case 'active':
      return '正常'
    case 'blocked':
      return '已封禁'
    case 'logged_out':
      return '未登录'
    case 'limited':
      return '受限'
    case 'pending':
      return '待核对'
    default:
      return '待同步'
  }
}

export function accountStatusColor(
  status: StoreAccountStatus,
): 'success' | 'error' | 'warning' | 'gray' {
  switch (status) {
    case 'active':
      return 'success'
    case 'blocked':
      return 'error'
    case 'logged_out':
    case 'limited':
      return 'warning'
    default:
      return 'gray'
  }
}

export function listingStatusLabel(status: StoreListingStatus): string {
  switch (status) {
    case 'active':
      return '在售'
    case 'reserved':
      return '已预订'
    case 'draft':
      return '草稿'
    case 'hidden':
      return '已隐藏'
    case 'closed':
      return '已下架'
    case 'processing':
      return '审核中'
    case 'sold':
      return '已售出'
    case 'absent':
      return '已移除'
  }
}

export function listingStatusColor(
  status: StoreListingStatus,
): 'success' | 'warning' | 'information' | 'gray' {
  switch (status) {
    case 'active':
      return 'success'
    case 'reserved':
    case 'processing':
      return 'warning'
    case 'sold':
      return 'information'
    default:
      return 'gray'
  }
}

export function listingFlagLabels(
  flags: Record<string, boolean>,
  status: StoreListingStatus,
): string[] {
  const tags: string[] = []
  if (flags.transactionPermitted === true || flags.transaction_permitted === true) {
    tags.push('可下单')
  }
  if (flags.canEdit === true || flags.can_edit === true) {
    tags.push('可编辑')
  }
  if (flags.isReserved === true || flags.is_reserved === true || status === 'reserved') {
    tags.push('已预订')
  }
  if (flags.isHidden === true || flags.is_hidden === true || status === 'hidden') {
    tags.push('已隐藏')
  }
  if (flags.isDraft === true || flags.is_draft === true || status === 'draft') {
    tags.push('草稿')
  }
  if (flags.isClosed === true || flags.is_closed === true || status === 'closed') {
    tags.push('已下架')
  }
  if (
    flags.isProcessing === true ||
    flags.is_processing === true ||
    status === 'processing'
  ) {
    tags.push('处理中')
  }
  return [...new Set(tags)]
}

export function formatRelativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '未同步'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '未同步'
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay === 1) return '昨天'
  if (diffDay < 7) return `${diffDay} 天前`
  const date = new Date(ts)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

/**
 * Merges persisted storefront profiles with bound Workspace targets so newly
 * bound shops appear right away and can trigger a one-click sync before any
 * storefront snapshot exists in SQLite.
 */
export function mergeShopsWithTargets(
  profiles: readonly StoreProfile[],
  targets: readonly AgentTarget[],
  platformFilter: string | null,
): StoreShopItem[] {
  const targetByWindow = new Map(targets.map((target) => [target.id, target]))
  const targetByAccount = new Map(
    targets
      .filter((target) => target.account)
      .map((target) => [target.account!.id, target]),
  )
  const seenAccounts = new Set<string>()
  const merged: StoreShopItem[] = []

  for (const profile of profiles) {
    if (platformFilter && profile.platformId !== platformFilter) continue
    const target =
      targetByWindow.get(profile.windowId) ?? targetByAccount.get(profile.accountId)
    seenAccounts.add(`${profile.platformId}:${profile.accountId}`)
    const displayName =
      profile.username ||
      profile.accountLabel ||
      target?.account?.account ||
      profile.windowName ||
      target?.name ||
      '未命名店铺'
    merged.push({
      key: `${profile.platformId}:${profile.accountId}`,
      platformId: profile.platformId,
      siteCode: profile.siteCode || target?.account?.siteCode || defaultSiteForPlatform(profile.platformId),
      accountId: profile.accountId,
      windowId: target?.id ?? profile.windowId,
      windowName: target?.name ?? profile.windowName,
      displayName,
      accountLabel: profile.accountLabel || target?.account?.account || '',
      username: profile.username,
      homepageUrl: profile.homepageUrl,
      accountStatus: profile.accountStatus,
      synced: true,
      syncedAt: profile.syncedAt || null,
      followerCount: profile.followerCount,
      feedbackCount: profile.feedbackCount,
      rating: profile.rating,
      walletStatus: profile.walletStatus,
      walletAvailable: profile.walletAvailable,
      walletPending: profile.walletPending,
      bankCount: profile.bankCount,
      activeListings: profile.activeListings,
      totalListings: profile.totalListings,
      totalConversations: profile.totalConversations,
      unreadMessages: profile.unreadMessages,
      pendingOrders: profile.pendingOrders,
      summary: profile.summary,
      tags: profile.tags,
      canRun: Boolean(target && !target.unavailable),
      unavailableReason: target?.unavailable ?? null,
    })
  }

  for (const target of targets) {
    if (!target.account) continue
    const platformId = target.account.platformId || 'vinted'
    if (platformFilter && platformId !== platformFilter) continue
    const key = `${platformId}:${target.account.id}`
    if (seenAccounts.has(key)) continue
    seenAccounts.add(key)
    merged.push({
      key,
      platformId,
      siteCode: target.account.siteCode || defaultSiteForPlatform(platformId),
      accountId: target.account.id,
      windowId: target.id,
      windowName: target.name,
      displayName: target.account.account || target.name || '未命名店铺',
      accountLabel: target.account.account,
      username: '',
      homepageUrl: target.account.homepageUrl || '',
      accountStatus: parseAccountStatus(target.account.status),
      synced: false,
      syncedAt: null,
      followerCount: null,
      feedbackCount: null,
      rating: null,
      walletStatus: 'skipped',
      walletAvailable: null,
      walletPending: null,
      bankCount: null,
      activeListings: 0,
      totalListings: 0,
      totalConversations: 0,
      unreadMessages: 0,
      pendingOrders: null,
      summary: '',
      tags: [],
      canRun: !target.unavailable,
      unavailableReason: target.unavailable,
      bound: true,
      loginMethod: target.account.loginMethod,
      note: target.account.note,
    })
  }

  return merged
}

/**
 * Unified account + storefront merge: includes unbound accounts, bound accounts,
 * and storefront snapshots so the 店铺总览 tab owns the full account lifecycle.
 */
export function mergeShopsWithAccounts(
  profiles: readonly StoreProfile[],
  accounts: readonly AgentAccountSummary[],
  targets: readonly AgentTarget[],
  platformFilter: string | null,
  siteFilter: string | null = null,
): StoreShopItem[] {
  const targetByWindow = new Map(targets.map((target) => [target.id, target]))
  const targetByAccount = new Map(
    targets
      .filter((target) => target.account)
      .map((target) => [target.account!.id, target]),
  )
  const profileByAccount = new Map(
    profiles.map((profile) => [`${profile.platformId}:${profile.accountId}`, profile]),
  )
  const seenAccounts = new Set<string>()
  const merged: StoreShopItem[] = []

  const normSite = (code: string | null | undefined, plat: string) =>
    (code ?? '').trim().toUpperCase() || defaultSiteForPlatform(plat)

  for (const acct of accounts) {
    const plat = acct.platformId || 'vinted'
    const site = normSite(acct.siteCode, plat)
    if (platformFilter && plat !== platformFilter) continue
    if (siteFilter && site !== siteFilter) continue
    const key = `${plat}:${acct.id}`
    seenAccounts.add(key)
    const profile = profileByAccount.get(key)
    const windowId = acct.windowId ?? profile?.windowId ?? ''
    const target =
      (windowId ? targetByWindow.get(windowId) : undefined) ??
      targetByAccount.get(acct.id)
    const bound = Boolean(acct.windowId || target)
    const displayName =
      profile?.username ||
      acct.account ||
      profile?.accountLabel ||
      target?.name ||
      '未命名账号'
    const obsStatus =
      profile?.accountStatus ?? parseAccountStatus(acct.status)
    merged.push({
      key,
      platformId: plat,
      siteCode: profile?.siteCode || site,
      accountId: acct.id,
      windowId: target?.id ?? windowId,
      windowName: target?.name ?? profile?.windowName ?? '',
      displayName,
      accountLabel: acct.account || profile?.accountLabel || '',
      username: profile?.username ?? '',
      homepageUrl: profile?.homepageUrl || acct.homepageUrl || '',
      accountStatus: obsStatus,
      synced: Boolean(profile),
      syncedAt: profile?.syncedAt || null,
      followerCount: profile?.followerCount ?? null,
      feedbackCount: profile?.feedbackCount ?? null,
      rating: profile?.rating ?? null,
      walletStatus:
        profile?.walletStatus ??
        (acct.walletAvailable || acct.walletPending ? 'observed' : 'skipped'),
      walletAvailable: profile?.walletAvailable ?? acct.walletAvailable ?? null,
      walletPending: profile?.walletPending ?? acct.walletPending ?? null,
      bankCount: profile?.bankCount ?? (acct.bankCount > 0 ? acct.bankCount : null),
      activeListings: profile?.activeListings ?? 0,
      totalListings: profile?.totalListings ?? 0,
      totalConversations: profile?.totalConversations ?? 0,
      unreadMessages: profile?.unreadMessages ?? 0,
      pendingOrders: profile?.pendingOrders ?? null,
      summary: profile?.summary ?? '',
      tags: profile?.tags ?? [],
      canRun: Boolean(target && !target.unavailable),
      unavailableReason: bound
        ? (target?.unavailable ?? null)
        : '未绑定浏览器环境',
      bound,
      loginMethod: acct.loginMethod,
      phone: acct.phone,
      note: acct.note,
      hasPassword: acct.hasPassword,
      hasEmailOtp: acct.hasEmailOtp,
      hasSmsOtp: acct.hasSmsOtp,
      mailbox: acct.mailbox,
      address: acct.address,
      updatedAt: acct.updatedAt,
    })
  }

  for (const profile of profiles) {
    const key = `${profile.platformId}:${profile.accountId}`
    if (seenAccounts.has(key)) continue
    const site = normSite(profile.siteCode, profile.platformId)
    if (platformFilter && profile.platformId !== platformFilter) continue
    if (siteFilter && site !== siteFilter) continue
    seenAccounts.add(key)
    const target =
      targetByWindow.get(profile.windowId) ?? targetByAccount.get(profile.accountId)
    merged.push({
      key,
      platformId: profile.platformId,
      siteCode: site,
      accountId: profile.accountId,
      windowId: target?.id ?? profile.windowId,
      windowName: target?.name ?? profile.windowName,
      displayName:
        profile.username ||
        profile.accountLabel ||
        target?.account?.account ||
        profile.windowName ||
        '未命名店铺',
      accountLabel: profile.accountLabel || target?.account?.account || '',
      username: profile.username,
      homepageUrl: profile.homepageUrl,
      accountStatus: profile.accountStatus,
      synced: true,
      syncedAt: profile.syncedAt || null,
      followerCount: profile.followerCount,
      feedbackCount: profile.feedbackCount,
      rating: profile.rating,
      walletStatus: profile.walletStatus,
      walletAvailable: profile.walletAvailable,
      walletPending: profile.walletPending,
      bankCount: profile.bankCount,
      activeListings: profile.activeListings,
      totalListings: profile.totalListings,
      totalConversations: profile.totalConversations,
      unreadMessages: profile.unreadMessages,
      pendingOrders: profile.pendingOrders,
      summary: profile.summary,
      tags: profile.tags,
      canRun: Boolean(target && !target.unavailable),
      unavailableReason: target?.unavailable ?? null,
      bound: Boolean(target || profile.windowId),
    })
  }

  return merged
}
