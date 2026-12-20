import {
  defaultSiteForPlatform,
  type AccountImportRow,
  type AccountStatus,
  type AgentAccountSummary,
  type LoginMethod,
} from './accounts-api'

export const IMPORT_TEMPLATE_HEADERS = [
  '平台',
  '站点',
  '登录方式',
  '账号',
  '密码',
  '手机号',
  '邮箱接码地址',
  '手机接码地址',
  '账号状态',
  '主页链接',
  '备注',
] as const

type ImportField =
  | 'platformId'
  | 'siteCode'
  | 'loginMethod'
  | 'account'
  | 'password'
  | 'phone'
  | 'emailOtpUrl'
  | 'smsOtpUrl'
  | 'status'
  | 'homepageUrl'
  | 'note'

const HEADER_ALIASES: Record<ImportField, readonly string[]> = {
  platformId: ['平台', 'platform', 'platformid', 'marketplace'],
  siteCode: ['站点', '国家', 'site', 'sitecode', 'market', 'region', 'country'],
  loginMethod: ['登录方式', '登录类型', '登录', '方式', 'loginmethod', 'login', 'method', 'type'],
  account: ['账号', '账户', '帐户', '邮箱', '用户名', 'account', 'email', 'username', 'user'],
  password: ['密码', 'password', 'pass', 'pwd'],
  phone: ['手机号', '手机号码', '手机', '电话', 'phone', 'mobile', 'tel'],
  emailOtpUrl: [
    '邮箱接码地址',
    '邮箱接码链接',
    '邮箱验证码地址',
    '邮箱验证码链接',
    '邮箱otp',
    '邮箱otp地址',
    'emailotp',
    'emailotpurl',
    'emailotpaddress',
  ],
  smsOtpUrl: [
    '手机接码地址',
    '手机接码链接',
    '短信接码地址',
    '短信接码链接',
    '接码地址',
    '接码链接',
    '接码',
    'otp地址',
    'otpurl',
    'smsotp',
    'smsotpurl',
    'smsotpaddress',
  ],
  status: ['账号状态', '账户状态', '状态', 'status', 'state'],
  homepageUrl: [
    '主页链接',
    '主页地址',
    '主页',
    '个人主页',
    '店铺链接',
    'homepage',
    'homepageurl',
    'profile',
    'profileurl',
    'url',
  ],
  note: ['备注', '说明', 'note', 'notes', 'remark', 'comment'],
}

export interface ImportRowIssue {
  line: number
  reason: string
}

export interface ParsedImportBatch {
  rows: AccountImportRow[]
  errors: ImportRowIssue[]
  detectedHeader: boolean
}

function normalizeHeaderToken(value: string): string {
  return value.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s_\-()（）]/g, '')
}

function detectField(header: string): ImportField | null {
  const token = normalizeHeaderToken(header)
  if (!token) return null
  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [
    ImportField,
    readonly string[],
  ][]) {
    if (aliases.some((alias) => normalizeHeaderToken(alias) === token)) {
      return field
    }
  }
  return null
}

function normalizeLoginMethod(raw: string): LoginMethod {
  const val = raw.trim().toLowerCase()
  if (val.includes('google') || val.includes('谷歌')) return 'google'
  if (val.includes('apple') || val.includes('苹果')) return 'apple'
  if (val.includes('facebook') || val === 'fb' || val.includes('脸书')) return 'facebook'
  return 'email'
}

function normalizeStatus(raw: string): AccountStatus {
  const val = raw.trim().toLowerCase()
  if (val === 'active' || val === '正常' || val === '可用') return 'active'
  if (val === 'pending' || val === '审核中' || val === '待核对') return 'pending'
  if (val === 'limited' || val === '受限' || val === '限流') return 'limited'
  if (val === 'blocked' || val === '封禁' || val === '已封禁' || val === '禁用') {
    return 'blocked'
  }
  return 'unknown'
}

function parseDelimiter(line: string): string {
  if (line.includes('\t')) return '\t'
  if (line.includes(',')) return ','
  if (line.includes(';')) return ';'
  if (line.includes('|')) return '|'
  return ','
}

function splitCsvLine(line: string, delimiter: string): string[] {
  if (delimiter !== ',') {
    return line.split(delimiter).map((part) => part.trim())
  }
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current.trim())
  return fields
}

function isValidHttpUrl(value: string): boolean {
  if (!value) return true
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export function parseAccountImportText(
  rawText: string,
  defaults: {
    platformId: string
    siteCode: string
    loginMethod?: LoginMethod
    status?: AccountStatus
  },
): ParsedImportBatch {
  const cleaned = rawText.replace(/^\uFEFF/, '')
  const rawLines = cleaned.split(/\r?\n/)
  const nonEmpty: { line: number; text: string }[] = []
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const text = rawLines[idx].trim()
    if (text) nonEmpty.push({ line: idx + 1, text })
  }
  if (nonEmpty.length === 0) {
    return { rows: [], errors: [], detectedHeader: false }
  }

  const delimiter = parseDelimiter(nonEmpty[0].text)
  const firstCells = splitCsvLine(nonEmpty[0].text, delimiter)
  const mappedHeader = firstCells.map(detectField)
  const detectedHeader = mappedHeader.filter(Boolean).length >= 2 || mappedHeader.includes('account')

  const dataLines = detectedHeader ? nonEmpty.slice(1) : nonEmpty
  const rows: AccountImportRow[] = []
  const errors: ImportRowIssue[] = []

  for (const entry of dataLines) {
    const cells = splitCsvLine(entry.text, delimiter)
    const record: Partial<Record<ImportField, string>> = {}
    if (detectedHeader) {
      for (let i = 0; i < mappedHeader.length; i += 1) {
        const field = mappedHeader[i]
        if (field) record[field] = cells[i] ?? ''
      }
    } else {
      record.account = cells[0] ?? ''
      record.password = cells[1] ?? ''
      record.phone = cells[2] ?? ''
      record.emailOtpUrl = cells[3] ?? ''
      record.note = cells[4] ?? ''
    }

    const account = (record.account ?? '').trim()
    if (!account) {
      errors.push({ line: entry.line, reason: '缺少账号' })
      continue
    }
    const emailOtpUrl = (record.emailOtpUrl ?? '').trim()
    const smsOtpUrl = (record.smsOtpUrl ?? '').trim()
    const homepageUrl = (record.homepageUrl ?? '').trim()
    if (!isValidHttpUrl(emailOtpUrl)) {
      errors.push({ line: entry.line, reason: '邮箱接码地址格式无效' })
      continue
    }
    if (!isValidHttpUrl(smsOtpUrl)) {
      errors.push({ line: entry.line, reason: '短信接码地址格式无效' })
      continue
    }
    if (!isValidHttpUrl(homepageUrl)) {
      errors.push({ line: entry.line, reason: '主页链接格式无效' })
      continue
    }
    const platformId = (record.platformId ?? '').trim().toLowerCase() || defaults.platformId
    const rawSite = (record.siteCode ?? '').trim().toUpperCase()
    const siteCode =
      rawSite === 'UK' ? 'GB' : rawSite || defaults.siteCode || defaultSiteForPlatform(platformId)
    rows.push({
      platformId,
      siteCode,
      loginMethod: record.loginMethod
        ? normalizeLoginMethod(record.loginMethod)
        : (defaults.loginMethod ?? 'email'),
      account,
      password: record.password?.trim() || undefined,
      phone: record.phone?.trim() || undefined,
      emailOtpUrl: emailOtpUrl || undefined,
      smsOtpUrl: smsOtpUrl || undefined,
      status: record.status
        ? normalizeStatus(record.status)
        : (defaults.status ?? 'unknown'),
      homepageUrl: homepageUrl || undefined,
      note: record.note?.trim() || undefined,
    })
  }

  return { rows, errors, detectedHeader }
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`
  }
  return value
}

export function buildImportTemplateCsv(): string {
  const example = [
    'vinted',
    'US',
    '邮箱',
    'example@outlook.com',
    'your-password',
    '+1234567890',
    '',
    '',
    '正常',
    '',
    '示例备注',
  ]
  return `\uFEFF${IMPORT_TEMPLATE_HEADERS.map(csvCell).join(',')}\r\n${example.map(csvCell).join(',')}\r\n`
}

export function buildAccountsExportCsv(accounts: readonly AgentAccountSummary[]): string {
  const headers = ['平台', '站点', '账号', '登录方式', '状态', '手机号', '绑定环境', '备注', '更新时间']
  const lines = [headers.map(csvCell).join(',')]
  for (const item of accounts) {
    lines.push(
      [
        item.platformId,
        item.siteCode,
        item.account,
        item.loginMethod,
        item.status,
        item.phone,
        item.windowId ? '已绑定' : '未绑定',
        item.note,
        item.updatedAt,
      ]
        .map((val) => csvCell(String(val ?? '')))
        .join(','),
    )
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
