import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { raccoonOperatorRoot, type GateKind } from './config.ts'

export interface IssuedRow {
  sku: string
  code: string
}

export interface LedgerEntry {
  id: string
  issuedAt: string
  gate: GateKind
  skuSummary: string
  count: number
  note: string | null
  filePath: string
  previews: string[]
}

export function maskCode(code: string): string {
  if (code.length <= 12) return `${code.slice(0, 5)}••••`
  return `${code.slice(0, 9)}••••••${code.slice(-4)}`
}

function compactTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

function safeSlug(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48) || 'batch'
}

export class BatchWriter {
  readonly id: string
  readonly issuedAt: string
  readonly gate: GateKind
  readonly skuSummary: string
  readonly note: string | null
  readonly filePath: string
  private readonly ledgerPath: string
  private rows: IssuedRow[] = []

  private constructor(params: {
    id: string
    issuedAt: string
    gate: GateKind
    skuSummary: string
    note: string | null
    filePath: string
    ledgerPath: string
  }) {
    this.id = params.id
    this.issuedAt = params.issuedAt
    this.gate = params.gate
    this.skuSummary = params.skuSummary
    this.note = params.note
    this.filePath = params.filePath
    this.ledgerPath = params.ledgerPath
  }

  static async create(params: {
    gate: GateKind
    skuSummary: string
    note?: string | null
    customHome?: string
  }): Promise<BatchWriter> {
    const now = new Date()
    const id = randomBytes(4).toString('hex')
    const baseDir = join(raccoonOperatorRoot(params.customHome), 'issued-cards')
    const subDir = join(baseDir, params.gate === 'laboratory' ? 'lab' : 'plugin')
    await mkdir(subDir, { recursive: true, mode: 0o700 })
    await chmod(baseDir, 0o700)
    await chmod(subDir, 0o700)

    const fileName = `${compactTimestamp(now)}-${safeSlug(params.skuSummary)}-${id}.tsv`
    const filePath = join(subDir, fileName)
    const handle = await open(filePath, 'wx', 0o600)
    try {
      await handle.writeFile('sku\tcode\tnote\tissued_at\n', 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }

    return new BatchWriter({
      id,
      issuedAt: now.toISOString(),
      gate: params.gate,
      skuSummary: params.skuSummary,
      note: params.note?.trim() || null,
      filePath,
      ledgerPath: join(baseDir, 'ledger.jsonl'),
    })
  }

  async appendCodes(sku: string, codes: string[]): Promise<void> {
    if (codes.length === 0) return
    const cleanNote = (this.note ?? '').replace(/[\t\r\n]+/g, ' ')
    const content =
      codes.map((code) => `${sku}\t${code}\t${cleanNote}\t${this.issuedAt}`).join('\n') +
      '\n'
    const handle = await open(this.filePath, 'a', 0o600)
    try {
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    for (const code of codes) {
      this.rows.push({ sku, code })
    }
  }

  async finalizeLedger(): Promise<LedgerEntry | null> {
    if (this.rows.length === 0) return null
    const entry: LedgerEntry = {
      id: this.id,
      issuedAt: this.issuedAt,
      gate: this.gate,
      skuSummary: this.skuSummary,
      count: this.rows.length,
      note: this.note,
      filePath: this.filePath,
      previews: this.rows.slice(0, 5).map((row) => maskCode(row.code)),
    }
    const handle = await open(this.ledgerPath, 'a', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(entry)}\n`, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    return entry
  }

  savedRows(): IssuedRow[] {
    return [...this.rows]
  }
}

export async function readLedgerEntries(
  limit = 30,
  customHome?: string,
): Promise<LedgerEntry[]> {
  const ledgerPath = join(raccoonOperatorRoot(customHome), 'issued-cards', 'ledger.jsonl')
  try {
    const raw = await readFile(ledgerPath, 'utf8')
    const parsed = raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as LedgerEntry]
        } catch {
          return []
        }
      })
    return parsed.reverse().slice(0, limit)
  } catch {
    return []
  }
}

export async function readBatchRows(filePath: string): Promise<IssuedRow[]> {
  const raw = await readFile(filePath, 'utf8')
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  return lines.slice(1).flatMap((line) => {
    const [sku, code] = line.split('\t')
    return sku && code ? [{ sku, code }] : []
  })
}

export function copyToSystemClipboard(text: string): boolean {
  const candidates: Array<[string, string[]]> =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : process.platform === 'win32'
        ? [['clip', []]]
        : [
            ['wl-copy', []],
            ['xclip', ['-selection', 'clipboard']],
          ]

  for (const [cmd, args] of candidates) {
    const res = spawnSync(cmd, args, { input: text, encoding: 'utf8' })
    if (res.status === 0 && !res.error) return true
  }
  return false
}
