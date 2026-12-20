import { agentConnectionId, agentNative } from './native-boundary'

export type AccountStatus = 'unknown' | 'active' | 'pending' | 'limited' | 'blocked'
export type LoginMethod = 'email' | 'google' | 'apple' | 'facebook'

export interface SiteSpec {
  platformId: string
  code: string
  label: string
  domain: string
  origin: string
  currency: string
  locale: string
}

export interface BankAccountView {
  id: string
  name: string
  accountNumber: string
  routingNumber: string
  spendingType: string
  hideName: boolean
  isDefault: boolean
  observedAt: string
}

export interface AccountMoney {
  amount: string
  currency: string
}

export interface AgentAccountSummary {
  id: string
  connectionId: string
  platformId: string
  siteCode: string
  loginMethod: LoginMethod
  account: string
  phone: string
  note: string
  status: AccountStatus
  platformUserId: string | null
  homepageUrl: string
  mailbox: Record<string, unknown> | null
  address: Record<string, unknown> | null
  observation: Record<string, unknown>
  walletAvailable: AccountMoney | null
  walletPending: AccountMoney | null
  bankCount: number
  hasPassword: boolean
  hasEmailOtp: boolean
  hasSmsOtp: boolean
  windowId: string | null
  bindingRevision: string | null
  boundAt: string | null
  createdAt: string
  updatedAt: string
}

export interface AgentAccountDetail extends Omit<
  AgentAccountSummary,
  'bankCount' | 'hasPassword' | 'hasEmailOtp' | 'hasSmsOtp'
> {
  password: string
  emailOtpUrl: string
  smsOtpUrl: string
  bankAccounts: BankAccountView[]
}

export interface AgentAccountBinding {
  windowId: string
  accountId: string
  revision?: string
  boundAt: string
  account: {
    id: string
    platformId?: string
    siteCode?: string
    account: string
    loginMethod: LoginMethod
    status: AccountStatus
    note: string
    platformUserId?: string | null
    homepageUrl?: string
  } | null
}

export interface AccountSaveInput {
  id?: string
  expectedUpdatedAt?: string
  platformId: string
  siteCode: string
  loginMethod: LoginMethod
  account: string
  password?: string
  phone?: string
  emailOtpUrl?: string
  smsOtpUrl?: string
  note?: string
  status: AccountStatus
  platformUserId?: string | null
  homepageUrl?: string
}

export interface AccountImportRow {
  platformId: string
  siteCode: string
  loginMethod?: LoginMethod
  account: string
  password?: string
  phone?: string
  emailOtpUrl?: string
  smsOtpUrl?: string
  note?: string
  status?: AccountStatus
  homepageUrl?: string
}

export interface AccountImportResult {
  total: number
  inserted: number
  updated: number
  skipped: number
}

export const FALLBACK_SITES: readonly SiteSpec[] = [
  // Vinted — 27 active regional marketplaces
  { platformId: 'vinted', code: 'US', label: '美国 (US)', domain: 'vinted.com', origin: 'https://www.vinted.com', currency: 'USD', locale: 'en-US' },
  { platformId: 'vinted', code: 'GB', label: '英国 (GB)', domain: 'vinted.co.uk', origin: 'https://www.vinted.co.uk', currency: 'GBP', locale: 'en-GB' },
  { platformId: 'vinted', code: 'FR', label: '法国 (FR)', domain: 'vinted.fr', origin: 'https://www.vinted.fr', currency: 'EUR', locale: 'fr-FR' },
  { platformId: 'vinted', code: 'DE', label: '德国 (DE)', domain: 'vinted.de', origin: 'https://www.vinted.de', currency: 'EUR', locale: 'de-DE' },
  { platformId: 'vinted', code: 'ES', label: '西班牙 (ES)', domain: 'vinted.es', origin: 'https://www.vinted.es', currency: 'EUR', locale: 'es-ES' },
  { platformId: 'vinted', code: 'IT', label: '意大利 (IT)', domain: 'vinted.it', origin: 'https://www.vinted.it', currency: 'EUR', locale: 'it-IT' },
  { platformId: 'vinted', code: 'NL', label: '荷兰 (NL)', domain: 'vinted.nl', origin: 'https://www.vinted.nl', currency: 'EUR', locale: 'nl-NL' },
  { platformId: 'vinted', code: 'BE', label: '比利时 (BE)', domain: 'vinted.be', origin: 'https://www.vinted.be', currency: 'EUR', locale: 'fr-BE' },
  { platformId: 'vinted', code: 'PL', label: '波兰 (PL)', domain: 'vinted.pl', origin: 'https://www.vinted.pl', currency: 'PLN', locale: 'pl-PL' },
  { platformId: 'vinted', code: 'PT', label: '葡萄牙 (PT)', domain: 'vinted.pt', origin: 'https://www.vinted.pt', currency: 'EUR', locale: 'pt-PT' },
  { platformId: 'vinted', code: 'AT', label: '奥地利 (AT)', domain: 'vinted.at', origin: 'https://www.vinted.at', currency: 'EUR', locale: 'de-AT' },
  { platformId: 'vinted', code: 'CZ', label: '捷克 (CZ)', domain: 'vinted.cz', origin: 'https://www.vinted.cz', currency: 'CZK', locale: 'cs-CZ' },
  { platformId: 'vinted', code: 'SK', label: '斯洛伐克 (SK)', domain: 'vinted.sk', origin: 'https://www.vinted.sk', currency: 'EUR', locale: 'sk-SK' },
  { platformId: 'vinted', code: 'LT', label: '立陶宛 (LT)', domain: 'vinted.lt', origin: 'https://www.vinted.lt', currency: 'EUR', locale: 'lt-LT' },
  { platformId: 'vinted', code: 'LU', label: '卢森堡 (LU)', domain: 'vinted.lu', origin: 'https://www.vinted.lu', currency: 'EUR', locale: 'fr-LU' },
  { platformId: 'vinted', code: 'SE', label: '瑞典 (SE)', domain: 'vinted.se', origin: 'https://www.vinted.se', currency: 'SEK', locale: 'sv-SE' },
  { platformId: 'vinted', code: 'DK', label: '丹麦 (DK)', domain: 'vinted.dk', origin: 'https://www.vinted.dk', currency: 'DKK', locale: 'da-DK' },
  { platformId: 'vinted', code: 'FI', label: '芬兰 (FI)', domain: 'vinted.fi', origin: 'https://www.vinted.fi', currency: 'EUR', locale: 'fi-FI' },
  { platformId: 'vinted', code: 'HU', label: '匈牙利 (HU)', domain: 'vinted.hu', origin: 'https://www.vinted.hu', currency: 'HUF', locale: 'hu-HU' },
  { platformId: 'vinted', code: 'RO', label: '罗马尼亚 (RO)', domain: 'vinted.ro', origin: 'https://www.vinted.ro', currency: 'RON', locale: 'ro-RO' },
  { platformId: 'vinted', code: 'HR', label: '克罗地亚 (HR)', domain: 'vinted.hr', origin: 'https://www.vinted.hr', currency: 'EUR', locale: 'hr-HR' },
  { platformId: 'vinted', code: 'GR', label: '希腊 (GR)', domain: 'vinted.gr', origin: 'https://www.vinted.gr', currency: 'EUR', locale: 'el-GR' },
  { platformId: 'vinted', code: 'IE', label: '爱尔兰 (IE)', domain: 'vinted.ie', origin: 'https://www.vinted.ie', currency: 'EUR', locale: 'en-IE' },
  { platformId: 'vinted', code: 'EE', label: '爱沙尼亚 (EE)', domain: 'vinted.ee', origin: 'https://www.vinted.ee', currency: 'EUR', locale: 'et-EE' },
  { platformId: 'vinted', code: 'LV', label: '拉脱维亚 (LV)', domain: 'vinted.lv', origin: 'https://www.vinted.lv', currency: 'EUR', locale: 'lv-LV' },
  { platformId: 'vinted', code: 'SI', label: '斯洛文尼亚 (SI)', domain: 'vinted.si', origin: 'https://www.vinted.si', currency: 'EUR', locale: 'sl-SI' },
  { platformId: 'vinted', code: 'AU', label: '澳大利亚 (AU)', domain: 'vinted.com.au', origin: 'https://www.vinted.com.au', currency: 'AUD', locale: 'en-AU' },
  // Poshmark — US & CA only
  { platformId: 'poshmark', code: 'US', label: '美国 (US)', domain: 'poshmark.com', origin: 'https://poshmark.com', currency: 'USD', locale: 'en-US' },
  { platformId: 'poshmark', code: 'CA', label: '加拿大 (CA)', domain: 'poshmark.ca', origin: 'https://poshmark.ca', currency: 'CAD', locale: 'en-CA' },
  // Depop
  { platformId: 'depop', code: 'US', label: '美国 (US)', domain: 'depop.com', origin: 'https://www.depop.com', currency: 'USD', locale: 'en-US' },
  { platformId: 'depop', code: 'GB', label: '英国 (GB)', domain: 'depop.com', origin: 'https://www.depop.com/uk', currency: 'GBP', locale: 'en-GB' },
  { platformId: 'depop', code: 'AU', label: '澳大利亚 (AU)', domain: 'depop.com', origin: 'https://www.depop.com/au', currency: 'AUD', locale: 'en-AU' },
  // Mercari
  { platformId: 'mercari', code: 'JP', label: '日本 (JP)', domain: 'jp.mercari.com', origin: 'https://jp.mercari.com', currency: 'JPY', locale: 'ja-JP' },
  { platformId: 'mercari', code: 'US', label: '美国 (US)', domain: 'mercari.com', origin: 'https://www.mercari.com', currency: 'USD', locale: 'en-US' },
  { platformId: 'mercari', code: 'TW', label: '台湾 (TW)', domain: 'mercari.com', origin: 'https://www.mercari.com/tw', currency: 'TWD', locale: 'zh-TW' },
  { platformId: 'mercari', code: 'HK', label: '香港 (HK)', domain: 'mercari.com', origin: 'https://www.mercari.com/hk', currency: 'HKD', locale: 'zh-HK' },
  // eBay
  { platformId: 'ebay', code: 'US', label: '美国 (US)', domain: 'ebay.com', origin: 'https://www.ebay.com', currency: 'USD', locale: 'en-US' },
  { platformId: 'ebay', code: 'GB', label: '英国 (GB)', domain: 'ebay.co.uk', origin: 'https://www.ebay.co.uk', currency: 'GBP', locale: 'en-GB' },
  { platformId: 'ebay', code: 'DE', label: '德国 (DE)', domain: 'ebay.de', origin: 'https://www.ebay.de', currency: 'EUR', locale: 'de-DE' },
  { platformId: 'ebay', code: 'CA', label: '加拿大 (CA)', domain: 'ebay.ca', origin: 'https://www.ebay.ca', currency: 'CAD', locale: 'en-CA' },
  { platformId: 'ebay', code: 'AU', label: '澳大利亚 (AU)', domain: 'ebay.com.au', origin: 'https://www.ebay.com.au', currency: 'AUD', locale: 'en-AU' },
  { platformId: 'ebay', code: 'FR', label: '法国 (FR)', domain: 'ebay.fr', origin: 'https://www.ebay.fr', currency: 'EUR', locale: 'fr-FR' },
  { platformId: 'ebay', code: 'IT', label: '意大利 (IT)', domain: 'ebay.it', origin: 'https://www.ebay.it', currency: 'EUR', locale: 'it-IT' },
  { platformId: 'ebay', code: 'ES', label: '西班牙 (ES)', domain: 'ebay.es', origin: 'https://www.ebay.es', currency: 'EUR', locale: 'es-ES' },
  { platformId: 'ebay', code: 'NL', label: '荷兰 (NL)', domain: 'ebay.nl', origin: 'https://www.ebay.nl', currency: 'EUR', locale: 'nl-NL' },
  { platformId: 'ebay', code: 'BE', label: '比利时 (BE)', domain: 'ebay.be', origin: 'https://www.ebay.be', currency: 'EUR', locale: 'fr-BE' },
  { platformId: 'ebay', code: 'AT', label: '奥地利 (AT)', domain: 'ebay.at', origin: 'https://www.ebay.at', currency: 'EUR', locale: 'de-AT' },
  { platformId: 'ebay', code: 'CH', label: '瑞士 (CH)', domain: 'ebay.ch', origin: 'https://www.ebay.ch', currency: 'CHF', locale: 'de-CH' },
  // Grailed
  { platformId: 'grailed', code: 'US', label: '全球 (US)', domain: 'grailed.com', origin: 'https://www.grailed.com', currency: 'USD', locale: 'en-US' },
]

export const ACCOUNT_PLATFORMS = [
  { id: 'vinted', label: 'Vinted' },
  { id: 'poshmark', label: 'Poshmark' },
  { id: 'depop', label: 'Depop' },
  { id: 'mercari', label: 'Mercari' },
  { id: 'ebay', label: 'eBay' },
  { id: 'grailed', label: 'Grailed' },
] as const

export function sitesForPlatform(
  platformId: string,
  catalog: readonly SiteSpec[] | null | undefined = FALLBACK_SITES,
): SiteSpec[] {
  const source = catalog && catalog.length > 0 ? catalog : FALLBACK_SITES
  const normalized = platformId.trim().toLowerCase() || 'vinted'
  const matches = source.filter((s) => s.platformId === normalized)
  return matches.length > 0 ? matches : source.filter((s) => s.platformId === 'vinted')
}

export function findSiteSpec(
  platformId: string,
  siteCode: string,
  catalog: readonly SiteSpec[] | null | undefined = FALLBACK_SITES,
): SiteSpec | null {
  const source = catalog && catalog.length > 0 ? catalog : FALLBACK_SITES
  const plat = platformId.trim().toLowerCase()
  const code = siteCode.trim().toUpperCase() === 'UK' ? 'GB' : siteCode.trim().toUpperCase()
  return (
    source.find((s) => s.platformId === plat && s.code === code) ??
    FALLBACK_SITES.find((s) => s.platformId === plat && s.code === code) ??
    null
  )
}

export function siteLabel(
  platformId: string,
  siteCode: string | null | undefined,
  catalog: readonly SiteSpec[] | null | undefined = FALLBACK_SITES,
): string {
  const code = (siteCode ?? '').trim().toUpperCase()
  if (!code) return '—'
  const spec = findSiteSpec(platformId, code, catalog)
  return spec ? spec.label : code
}

export function defaultSiteForPlatform(platformId: string): string {
  return platformId.trim().toLowerCase() === 'mercari' ? 'JP' : 'US'
}

export function loginMethodLabel(method: LoginMethod): string {
  switch (method) {
    case 'google':
      return 'Google'
    case 'apple':
      return 'Apple'
    case 'facebook':
      return 'Facebook'
    default:
      return '邮箱'
  }
}

export function platformLabel(platformId: string): string {
  const id = platformId.trim().toLowerCase()
  const found = ACCOUNT_PLATFORMS.find((p) => p.id === id)
  return found ? found.label : platformId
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

function parseLoginMethod(value: unknown): LoginMethod {
  switch (value) {
    case 'google':
    case 'apple':
    case 'facebook':
    case 'email':
      return value
    default:
      return 'email'
  }
}

function parseStatus(value: unknown): AccountStatus {
  switch (value) {
    case 'active':
    case 'pending':
    case 'limited':
    case 'blocked':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

function parseMoney(value: unknown): AccountMoney | null {
  const obj = asRecord(value)
  if (!obj) return null
  const amount = str(obj.amount).trim()
  const currency = str(obj.currency).trim()
  return amount && currency ? { amount, currency } : null
}

function parseSummary(value: unknown): AgentAccountSummary | null {
  const obj = asRecord(value)
  if (!obj) return null
  const id = str(obj.id).trim()
  const connectionId = str(obj.connectionId).trim()
  if (!id || !connectionId) return null
  return {
    id,
    connectionId,
    platformId: str(obj.platformId, 'vinted'),
    siteCode: str(obj.siteCode, 'US'),
    loginMethod: parseLoginMethod(obj.loginMethod),
    account: str(obj.account),
    phone: str(obj.phone),
    note: str(obj.note),
    status: parseStatus(obj.status),
    platformUserId: optStr(obj.platformUserId),
    homepageUrl: str(obj.homepageUrl),
    mailbox: asRecord(obj.mailbox),
    address: asRecord(obj.address),
    observation: asRecord(obj.observation) ?? {},
    walletAvailable: parseMoney(obj.walletAvailable),
    walletPending: parseMoney(obj.walletPending),
    bankCount: typeof obj.bankCount === 'number' ? obj.bankCount : 0,
    hasPassword: Boolean(obj.hasPassword),
    hasEmailOtp: Boolean(obj.hasEmailOtp),
    hasSmsOtp: Boolean(obj.hasSmsOtp),
    windowId: optStr(obj.windowId),
    bindingRevision: optStr(obj.bindingRevision),
    boundAt: optStr(obj.boundAt),
    createdAt: str(obj.createdAt),
    updatedAt: str(obj.updatedAt),
  }
}

function parseDetail(value: unknown): AgentAccountDetail {
  const obj = asRecord(value)
  if (!obj) throw new Error('账号详情读取失败。')
  const id = str(obj.id).trim()
  const connectionId = str(obj.connectionId).trim()
  if (!id || !connectionId) throw new Error('账号详情数据不完整。')
  const banks: BankAccountView[] = Array.isArray(obj.bankAccounts)
    ? obj.bankAccounts
        .map((raw) => {
          const b = asRecord(raw)
          if (!b) return null
          return {
            id: str(b.id),
            name: str(b.name),
            accountNumber: str(b.accountNumber),
            routingNumber: str(b.routingNumber),
            spendingType: str(b.spendingType),
            hideName: Boolean(b.hideName),
            isDefault: Boolean(b.isDefault),
            observedAt: str(b.observedAt),
          }
        })
        .filter((item): item is BankAccountView => item !== null)
    : []
  return {
    id,
    connectionId,
    platformId: str(obj.platformId, 'vinted'),
    siteCode: str(obj.siteCode, 'US'),
    loginMethod: parseLoginMethod(obj.loginMethod),
    account: str(obj.account),
    password: str(obj.password),
    phone: str(obj.phone),
    emailOtpUrl: str(obj.emailOtpUrl),
    smsOtpUrl: str(obj.smsOtpUrl),
    note: str(obj.note),
    status: parseStatus(obj.status),
    platformUserId: optStr(obj.platformUserId),
    homepageUrl: str(obj.homepageUrl),
    mailbox: asRecord(obj.mailbox),
    address: asRecord(obj.address),
    observation: asRecord(obj.observation) ?? {},
    walletAvailable: parseMoney(obj.walletAvailable),
    walletPending: parseMoney(obj.walletPending),
    windowId: optStr(obj.windowId),
    bindingRevision: optStr(obj.bindingRevision),
    boundAt: optStr(obj.boundAt),
    createdAt: str(obj.createdAt),
    updatedAt: str(obj.updatedAt),
    bankAccounts: banks,
  }
}

export async function fetchSiteCatalog(): Promise<SiteSpec[]> {
  try {
    const reply = asRecord(await agentNative('sales_agent_site_catalog', {}))
    const raw = reply?.items
    if (!Array.isArray(raw) || raw.length === 0) return [...FALLBACK_SITES]
    const parsed = raw
      .map((item) => {
        const obj = asRecord(item)
        if (!obj) return null
        const platformId = str(obj.platformId).trim()
        const code = str(obj.code).trim()
        const origin = str(obj.origin).trim()
        if (!platformId || !code || !origin) return null
        return {
          platformId,
          code,
          label: str(obj.label, code),
          domain: str(obj.domain),
          origin,
          currency: str(obj.currency),
          locale: str(obj.locale),
        }
      })
      .filter((item): item is SiteSpec => item !== null)
    return parsed.length > 0 ? parsed : [...FALLBACK_SITES]
  } catch {
    return [...FALLBACK_SITES]
  }
}

export async function listAccounts(
  connectionId: string,
  filters: {
    platformId?: string | null
    siteCode?: string | null
    status?: string | null
    query?: string | null
  } = {},
): Promise<AgentAccountSummary[]> {
  agentConnectionId(connectionId)
  const reply = asRecord(
    await agentNative('sales_agent_accounts_list', {
      connectionId,
      platformId: filters.platformId || null,
      siteCode: filters.siteCode || null,
      status: filters.status || null,
      query: filters.query || null,
    }),
  )
  const items = Array.isArray(reply?.items) ? reply.items : []
  return items
    .map(parseSummary)
    .filter((item): item is AgentAccountSummary => item !== null)
}

export async function getAccount(accountId: string): Promise<AgentAccountDetail> {
  return parseDetail(await agentNative('sales_agent_account_get', { accountId }))
}

export async function saveAccount(
  connectionId: string,
  input: AccountSaveInput,
): Promise<AgentAccountDetail> {
  agentConnectionId(connectionId)
  return parseDetail(
    await agentNative('sales_agent_account_save', { connectionId, input }),
  )
}

export async function deleteAccount(
  connectionId: string,
  accountId: string,
): Promise<boolean> {
  agentConnectionId(connectionId)
  const reply = asRecord(
    await agentNative('sales_agent_account_delete', { connectionId, accountId }),
  )
  return Boolean(reply?.deleted)
}

export async function importAccounts(
  connectionId: string,
  rows: AccountImportRow[],
): Promise<AccountImportResult> {
  agentConnectionId(connectionId)
  const reply = asRecord(
    await agentNative('sales_agent_account_import', { connectionId, rows }),
  )
  return {
    total: typeof reply?.total === 'number' ? reply.total : rows.length,
    inserted: typeof reply?.inserted === 'number' ? reply.inserted : 0,
    updated: typeof reply?.updated === 'number' ? reply.updated : 0,
    skipped: typeof reply?.skipped === 'number' ? reply.skipped : 0,
  }
}

export async function bindAccount(
  connectionId: string,
  accountId: string,
  windowId: string,
): Promise<void> {
  agentConnectionId(connectionId)
  await agentNative('sales_agent_account_bind', { connectionId, accountId, windowId })
}

export async function unbindAccount(windowId: string): Promise<void> {
  await agentNative('sales_agent_account_unbind', { windowId })
}

export async function listAccountBindings(
  connectionId: string,
): Promise<{ items: AgentAccountBinding[] }> {
  agentConnectionId(connectionId)
  const reply = asRecord(
    await agentNative('sales_agent_account_bindings', { connectionId }),
  )
  const raw = Array.isArray(reply?.items) ? reply.items : []
  const items: AgentAccountBinding[] = []
  for (const entry of raw) {
    const obj = asRecord(entry)
    if (!obj) continue
    const windowId = str(obj.windowId).trim()
    const accountId = str(obj.accountId).trim()
    const revision = str(obj.revision).trim()
    if (!windowId || !accountId) continue
    const acct = asRecord(obj.account)
    items.push({
      windowId,
      accountId,
      revision,
      boundAt: str(obj.boundAt),
      account: acct
        ? {
            id: str(acct.id),
            platformId: str(acct.platformId, 'vinted'),
            siteCode: str(acct.siteCode, 'US'),
            account: str(acct.account),
            loginMethod: parseLoginMethod(acct.loginMethod),
            status: parseStatus(acct.status),
            note: str(acct.note),
            platformUserId: optStr(acct.platformUserId),
            homepageUrl: str(acct.homepageUrl),
          }
        : null,
    })
  }
  return { items }
}

export async function setAccountMailbox(
  accountId: string,
  mailbox: Record<string, unknown> | null,
): Promise<AgentAccountDetail> {
  return parseDetail(
    await agentNative('sales_agent_account_set_mailbox', { accountId, mailbox }),
  )
}

export async function setAccountAddress(
  accountId: string,
  address: Record<string, unknown> | null,
): Promise<AgentAccountDetail> {
  return parseDetail(
    await agentNative('sales_agent_account_set_address', { accountId, address }),
  )
}

export async function setAccountPhone(
  accountId: string,
  phone: string,
  smsOtpUrl?: string,
): Promise<AgentAccountDetail> {
  return parseDetail(
    await agentNative('sales_agent_account_set_phone', {
      accountId,
      phone,
      smsOtpUrl: smsOtpUrl ?? null,
    }),
  )
}

export async function deleteAccountsBatch(
  connectionId: string,
  accountIds: string[],
): Promise<number> {
  agentConnectionId(connectionId)
  const reply = asRecord(
    await agentNative('sales_agent_account_delete_batch', {
      connectionId,
      accountIds,
    }),
  )
  return typeof reply?.deleted === 'number' ? reply.deleted : 0
}

export async function bindAccountsBatch(
  connectionId: string,
  pairs: { accountId: string; windowId: string }[],
): Promise<{ bound: number; skipped: number }> {
  agentConnectionId(connectionId)
  const reply = asRecord(
    await agentNative('sales_agent_account_bind_batch', {
      connectionId,
      pairs,
    }),
  )
  return {
    bound: typeof reply?.bound === 'number' ? reply.bound : 0,
    skipped: typeof reply?.skipped === 'number' ? reply.skipped : 0,
  }
}

export interface OtpResult {
  code: string | null
  body: string
  truncated: boolean
  fetchedAt: string
}

export async function fetchAccountOtpUrl(url: string): Promise<OtpResult> {
  const reply = asRecord(await agentNative('sales_agent_account_fetch_otp', { url }))
  return {
    code: optStr(reply?.code),
    body: str(reply?.body),
    truncated: Boolean(reply?.truncated),
    fetchedAt: str(reply?.fetchedAt),
  }
}

export interface OrderWatchSettings {
  intervalMinutes: number
  bark: {
    enabled: boolean
    baseUrl: string
    deviceKey: string
  }
  updatedAt: string | null
}

export interface OrderWatchAccountItem {
  accountId: string
  platformId: string
  siteCode: string
  account: string
  status: AccountStatus
  enabled: boolean
  lastCheckedAt: string | null
  lastError: string
  detectedOrders: number
  pendingOrders: number | null
}

export interface OrderWatchSnapshot {
  settings: OrderWatchSettings
  accounts: OrderWatchAccountItem[]
}

function parseOrderWatchSnapshot(value: unknown): OrderWatchSnapshot {
  const root = asRecord(value)
  const rawSettings = asRecord(root?.settings)
  const rawBark = asRecord(rawSettings?.bark)
  const rawAccounts = Array.isArray(root?.accounts) ? root.accounts : []
  return {
    settings: {
      intervalMinutes:
        typeof rawSettings?.intervalMinutes === 'number'
          ? rawSettings.intervalMinutes
          : 30,
      bark: {
        enabled: Boolean(rawBark?.enabled),
        baseUrl: str(rawBark?.baseUrl, 'https://api.day.app'),
        deviceKey: str(rawBark?.deviceKey),
      },
      updatedAt: optStr(rawSettings?.updatedAt),
    },
    accounts: rawAccounts
      .map((entry) => {
        const obj = asRecord(entry)
        if (!obj) return null
        const accountId = str(obj.accountId).trim()
        if (!accountId) return null
        return {
          accountId,
          platformId: str(obj.platformId, 'vinted'),
          siteCode: str(obj.siteCode, 'US'),
          account: str(obj.account),
          status: parseStatus(obj.status),
          enabled: Boolean(obj.enabled),
          lastCheckedAt: optStr(obj.lastCheckedAt),
          lastError: str(obj.lastError),
          detectedOrders: typeof obj.detectedOrders === 'number' ? obj.detectedOrders : 0,
          pendingOrders: typeof obj.pendingOrders === 'number' ? obj.pendingOrders : null,
        }
      })
      .filter((item): item is OrderWatchAccountItem => item !== null),
  }
}

export async function getOrderWatch(
  connectionId: string,
): Promise<OrderWatchSnapshot> {
  agentConnectionId(connectionId)
  return parseOrderWatchSnapshot(
    await agentNative('sales_agent_order_watch_get', { connectionId }),
  )
}

export async function saveOrderWatch(
  connectionId: string,
  input: {
    intervalMinutes: number
    bark: { enabled: boolean; baseUrl: string; deviceKey: string }
  },
): Promise<OrderWatchSnapshot> {
  agentConnectionId(connectionId)
  return parseOrderWatchSnapshot(
    await agentNative('sales_agent_order_watch_save', { connectionId, input }),
  )
}

export async function setOrderWatchEnabled(
  connectionId: string,
  accountId: string,
  enabled: boolean,
): Promise<void> {
  agentConnectionId(connectionId)
  await agentNative('sales_agent_order_watch_set_enabled', {
    connectionId,
    accountId,
    enabled,
  })
}

export async function testOrderWatchBark(connectionId: string): Promise<void> {
  agentConnectionId(connectionId)
  await agentNative('sales_agent_order_watch_bark_test', { connectionId })
}

/** Import arbitrarily large batches by chunking into 500-row transactions. */
export async function importAccountsChunked(
  connectionId: string,
  rows: AccountImportRow[],
): Promise<AccountImportResult> {
  const total: AccountImportResult = { total: 0, inserted: 0, updated: 0, skipped: 0 }
  for (let offset = 0; offset < rows.length; offset += 500) {
    const chunk = rows.slice(offset, offset + 500)
    const part = await importAccounts(connectionId, chunk)
    total.total += part.total
    total.inserted += part.inserted
    total.updated += part.updated
    total.skipped += part.skipped
  }
  return total
}
