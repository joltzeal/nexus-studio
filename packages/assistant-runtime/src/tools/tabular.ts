import { deflateRawSync, inflateRawSync, inflateSync } from 'node:zlib'
import type { AssistantExportFormat } from '@nexus/contracts/assistant'

/**
 * Zero-dependency document/tabular parser, deterministic table query engine,
 * and Markdown/CSV/JSON/XLSX export artifact builder.
 */

export type TableRow = Record<string, string | number | boolean | null>

export interface ParsedDocumentOutput {
  kind: 'table' | 'text'
  mimeType: string
  fileName?: string
  sheetNames?: string[]
  activeSheet?: string
  columns?: string[]
  totalRows?: number
  previewRows?: TableRow[]
  textPreview?: string
  totalChars?: number
  truncated: boolean
  note?: string
}

export interface TableFilterSpec {
  column: string
  op:
    | 'eq'
    | 'neq'
    | 'contains'
    | 'not_contains'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'in'
    | 'is_empty'
    | 'not_empty'
  value?: unknown
}

export interface TableAggregationSpec {
  op: 'count' | 'sum' | 'avg' | 'min' | 'max'
  column?: string
  alias: string
}

export interface TableQueryParams {
  sheet?: string
  filters?: TableFilterSpec[]
  dedupeBy?: string[]
  groupBy?: string[]
  aggregations?: TableAggregationSpec[]
  sortBy?: Array<{ column: string; direction?: 'asc' | 'desc' }>
  select?: string[]
  offset?: number
  limit?: number
}

export interface TableQueryOutput {
  sheet?: string
  totalRows: number
  matchedRows: number
  returnedRows: number
  columns: string[]
  rows: TableRow[]
}

export interface BuildExportParams {
  format: AssistantExportFormat
  fileName: string
  title?: string
  content?: string
  columns?: string[]
  rows?: TableRow[]
  data?: unknown
}

export interface BuiltExportArtifact {
  fileName: string
  format: AssistantExportFormat
  mimeType: string
  dataBase64: string
  byteSize: number
  rowCount?: number
}

// ── RFC-4180 CSV / TSV parser ────────────────────────────────────────────────

export function parseDelimitedText(
  raw: string,
  delimiter?: ',' | '\t',
): { columns: string[]; rows: TableRow[] } {
  const text = raw.replace(/^\uFEFF/, '')
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const sep =
    delimiter ??
    ((firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)
      ? '\t'
      : ',')

  const matrix: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true
    } else if (ch === sep) {
      row.push(field)
      field = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      row.push(field)
      matrix.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      matrix.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    matrix.push(row)
  }

  const nonEmpty = matrix.filter((r) => r.some((cell) => cell.trim().length > 0))
  if (nonEmpty.length === 0) return { columns: [], rows: [] }

  const headerRaw = nonEmpty[0]!
  const columns: string[] = []
  const seen = new Map<string, number>()
  for (let idx = 0; idx < headerRaw.length; idx++) {
    const base = headerRaw[idx]?.trim() || `col_${idx + 1}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    columns.push(count === 0 ? base : `${base}_${count + 1}`)
  }

  const rows: TableRow[] = []
  for (let r = 1; r < nonEmpty.length; r++) {
    const cells = nonEmpty[r]!
    const obj: TableRow = {}
    for (let c = 0; c < columns.length; c++) {
      obj[columns[c]!] = coerceCellValue(cells[c] ?? '')
    }
    rows.push(obj)
  }
  return { columns, rows }
}

function coerceCellValue(raw: string): string | number | boolean | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed) && trimmed.length <= 15) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  return raw
}

// ── Minimal zero-dependency ZIP reader & writer (for OOXML .xlsx) ────────────

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  // Locate End of Central Directory signature 0x06054b50
  let eocdOffset = -1
  const minOffset = Math.max(0, buf.length - 65_557)
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new Error('无效的 XLSX/ZIP 文件结构（缺少中央目录结尾）')
  }
  const cdCount = buf.readUInt16LE(eocdOffset + 10)
  let cdOffset = buf.readUInt32LE(eocdOffset + 16)
  const entries = new Map<string, Buffer>()

  for (let idx = 0; idx < cdCount; idx++) {
    if (cdOffset + 46 > buf.length || buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      break
    }
    const method = buf.readUInt16LE(cdOffset + 10)
    const compSize = buf.readUInt32LE(cdOffset + 20)
    const nameLen = buf.readUInt16LE(cdOffset + 28)
    const extraLen = buf.readUInt16LE(cdOffset + 30)
    const commentLen = buf.readUInt16LE(cdOffset + 32)
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42)
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8')
    cdOffset += 46 + nameLen + extraLen + commentLen

    if (
      localHeaderOffset + 30 > buf.length ||
      buf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      continue
    }
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen
    const slice = buf.subarray(dataStart, dataStart + compSize)
    if (method === 0) {
      entries.set(name, Buffer.from(slice))
    } else if (method === 8) {
      entries.set(name, inflateRawSync(slice))
    }
  }
  return entries
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function buildZipBuffer(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8')
    const raw = file.content
    const compressed = deflateRawSync(raw)
    const checksum = crc32(raw)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8) // DEFLATE
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

// ── OOXML .xlsx reader & writer ──────────────────────────────────────────────

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) =>
      String.fromCodePoint(Number.parseInt(h, 16)),
    )
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number.parseInt(d, 10)))
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref.toUpperCase())?.[0] ?? ''
  let col = 0
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, col - 1)
}

function indexToColRef(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

export function parseXlsxBuffer(
  buf: Buffer,
  requestedSheet?: string,
): {
  sheetNames: string[]
  activeSheet: string
  columns: string[]
  rows: TableRow[]
} {
  const entries = readZipEntries(buf)

  // Parse sharedStrings.xml if present
  const sharedStrings: string[] = []
  const sstBuf = entries.get('xl/sharedStrings.xml')
  if (sstBuf) {
    const sstXml = sstBuf.toString('utf8')
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g
    let siMatch: RegExpExecArray | null
    while ((siMatch = siRe.exec(sstXml)) !== null) {
      const inner = siMatch[1] ?? ''
      const texts: string[] = []
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(inner)) !== null) {
        texts.push(decodeXmlEntities(tm[1] ?? ''))
      }
      sharedStrings.push(texts.join(''))
    }
  }

  // Parse workbook & rels for sheet list
  const relTargets = new Map<string, string>()
  const relsBuf = entries.get('xl/_rels/workbook.xml.rels')
  if (relsBuf) {
    const relsXml = relsBuf.toString('utf8')
    const relRe = /<Relationship\b([^>]+?)\/?>(?:<\/Relationship>)?/g
    let rm: RegExpExecArray | null
    while ((rm = relRe.exec(relsXml)) !== null) {
      const attrs = rm[1] ?? ''
      const id = /\bId="([^"]+)"/.exec(attrs)?.[1]
      const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1]
      if (id && target) {
        const cleanTarget = target.replace(/^\/+/, '')
        relTargets.set(
          id,
          cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`,
        )
      }
    }
  }

  const sheets: Array<{ name: string; path: string }> = []
  const wbBuf = entries.get('xl/workbook.xml')
  if (wbBuf) {
    const wbXml = wbBuf.toString('utf8')
    const sheetRe = /<sheet\b([^>]+?)\/?>(?:<\/sheet>)?/g
    let sm: RegExpExecArray | null
    let fallbackIndex = 1
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      const attrs = sm[1] ?? ''
      const name = decodeXmlEntities(
        /\bname="([^"]+)"/.exec(attrs)?.[1] ?? `Sheet${fallbackIndex}`,
      )
      const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1]
      const path =
        (rid && relTargets.get(rid)) || `xl/worksheets/sheet${fallbackIndex}.xml`
      sheets.push({ name, path })
      fallbackIndex += 1
    }
  }
  if (sheets.length === 0) {
    const firstSheetPath = [...entries.keys()].find((k) =>
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(k),
    )
    if (!firstSheetPath) throw new Error('XLSX 文件中未找到工作表')
    sheets.push({ name: 'Sheet1', path: firstSheetPath })
  }

  const target = requestedSheet
    ? (sheets.find((s) => s.name === requestedSheet) ?? sheets[0]!)
    : sheets[0]!
  const sheetBuf = entries.get(target.path)
  if (!sheetBuf) {
    throw new Error(`无法读取工作表 ${target.name}`)
  }
  const sheetXml = sheetBuf.toString('utf8')

  const rawRows: Array<Array<string | number | boolean | null>> = []
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  while ((rowMatch = rowRe.exec(sheetXml)) !== null) {
    const rowBody = rowMatch[1] ?? ''
    const cells: Array<string | number | boolean | null> = []
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch: RegExpExecArray | null
    let cursor = 0
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? ''
      const body = cellMatch[2] ?? ''
      const refAttr = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1]
      const colIdx = refAttr ? colRefToIndex(refAttr) : cursor
      cursor = colIdx + 1
      const cellType = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? ''

      let value: string | number | boolean | null = null
      if (cellType === 's') {
        const idxStr = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]
        const idx = idxStr ? Number.parseInt(idxStr, 10) : Number.NaN
        value = Number.isFinite(idx) ? (sharedStrings[idx] ?? '') : ''
      } else if (cellType === 'inlineStr') {
        const texts: string[] = []
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g
        let tm: RegExpExecArray | null
        while ((tm = tRe.exec(body)) !== null) {
          texts.push(decodeXmlEntities(tm[1] ?? ''))
        }
        value = texts.join('')
      } else if (cellType === 'b') {
        const vStr = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]?.trim()
        value = vStr === '1'
      } else {
        const vStr = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]
        if (vStr !== undefined) {
          const decoded = decodeXmlEntities(vStr)
          if (cellType === 'str' || cellType === 'e') {
            value = decoded
          } else {
            const num = Number(decoded)
            value = Number.isFinite(num) && decoded.trim() !== '' ? num : decoded
          }
        }
      }
      while (cells.length < colIdx) cells.push(null)
      cells[colIdx] = value
    }
    if (cells.some((c) => c !== null && c !== '')) {
      rawRows.push(cells)
    }
  }

  if (rawRows.length === 0) {
    return {
      sheetNames: sheets.map((s) => s.name),
      activeSheet: target.name,
      columns: [],
      rows: [],
    }
  }

  const headerCells = rawRows[0]!
  const colCount = Math.max(...rawRows.map((r) => r.length))
  const columns: string[] = []
  const seen = new Map<string, number>()
  for (let c = 0; c < colCount; c++) {
    const rawName =
      headerCells[c] !== null && headerCells[c] !== undefined
        ? String(headerCells[c]).trim()
        : ''
    const base = rawName || `col_${c + 1}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    columns.push(count === 0 ? base : `${base}_${count + 1}`)
  }

  const rows: TableRow[] = []
  for (let r = 1; r < rawRows.length; r++) {
    const cells = rawRows[r]!
    const obj: TableRow = {}
    for (let c = 0; c < columns.length; c++) {
      obj[columns[c]!] = cells[c] ?? null
    }
    rows.push(obj)
  }

  return {
    sheetNames: sheets.map((s) => s.name),
    activeSheet: target.name,
    columns,
    rows,
  }
}

export function buildXlsxBuffer(
  columns: readonly string[],
  rows: readonly TableRow[],
  sheetName = 'Sheet1',
): Buffer {
  const safeSheetName = sheetName.replace(/[\\/*?:[\]]/g, '_').slice(0, 31) || 'Sheet1'
  const headerXml = columns
    .map((col, idx) => {
      const ref = `${indexToColRef(idx)}1`
      return `<c r="${ref}" t="inlineStr" s="1"><is><t>${escapeXml(col)}</t></is></c>`
    })
    .join('')

  const bodyRowsXml = rows
    .map((row, rowIdx) => {
      const excelRow = rowIdx + 2
      const cellsXml = columns
        .map((col, colIdx) => {
          const val = row[col]
          if (val === null || val === undefined) return ''
          const ref = `${indexToColRef(colIdx)}${excelRow}`
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`
          }
          if (typeof val === 'boolean') {
            return `<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(val))}</t></is></c>`
        })
        .join('')
      return `<row r="${excelRow}">${cellsXml}</row>`
    })
    .join('')

  const colsXml = columns
    .map((col, idx) => {
      const maxLen = Math.min(
        48,
        Math.max(
          10,
          col.length + 4,
          ...rows.slice(0, 100).map((r) => String(r[col] ?? '').length + 2),
        ),
      )
      return `<col min="${idx + 1}" max="${idx + 1}" width="${maxLen}" customWidth="1"/>`
    })
    .join('')

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    (colsXml ? `<cols>${colsXml}</cols>` : '') +
    `<sheetData><row r="1">${headerXml}</row>${bodyRowsXml}</sheetData>` +
    `</worksheet>`

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
    `</styleSheet>`

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`

  const wbRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(wbRelsXml, 'utf8') },
    { name: 'xl/styles.xml', content: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(sheetXml, 'utf8') },
  ])
}

// ── Lightweight PDF text extractor ───────────────────────────────────────────

function decodePdfLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
}

function extractTextOperators(content: string): string[] {
  const out: string[] = []
  const tjRe = /\(((?:\\.|[^\\)])*)\)\s*Tj/g
  let m: RegExpExecArray | null
  while ((m = tjRe.exec(content)) !== null) {
    const piece = decodePdfLiteral(m[1] ?? '').trim()
    if (piece) out.push(piece)
  }
  const tjArrayRe = /\[([\s\S]*?)\]\s*TJ/g
  let am: RegExpExecArray | null
  while ((am = tjArrayRe.exec(content)) !== null) {
    const segs: string[] = []
    const litRe = /\(((?:\\.|[^\\)])*)\)/g
    let lm: RegExpExecArray | null
    while ((lm = litRe.exec(am[1] ?? '')) !== null) {
      segs.push(decodePdfLiteral(lm[1] ?? ''))
    }
    const joined = segs.join('').trim()
    if (joined) out.push(joined)
  }
  return out
}

export function extractPdfText(buf: Buffer): string {
  const latin = buf.toString('latin1')
  const pieces: string[] = []

  // Extract from uncompressed content streams directly
  pieces.push(...extractTextOperators(latin))

  // Decompress FlateDecode streams
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let sm: RegExpExecArray | null
  while ((sm = streamRe.exec(latin)) !== null) {
    const rawStream = Buffer.from(sm[1] ?? '', 'latin1')
    try {
      const inflated = inflateSync(rawStream).toString('latin1')
      pieces.push(...extractTextOperators(inflated))
    } catch {
      // Non-Flate or encrypted stream; ignore safely.
    }
  }

  return pieces
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ── JSON tabular extraction ──────────────────────────────────────────────────

function parseJsonAsTableOrText(
  raw: string,
):
  | { kind: 'table'; columns: string[]; rows: TableRow[] }
  | { kind: 'text'; text: string } {
  const trimmed = raw.trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // Try JSONL
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length > 0) {
      try {
        const objs = lines.map((l) => JSON.parse(l))
        if (objs.every((o) => o && typeof o === 'object' && !Array.isArray(o))) {
          parsed = objs
        } else {
          return { kind: 'text', text: raw }
        }
      } catch {
        return { kind: 'text', text: raw }
      }
    } else {
      return { kind: 'text', text: raw }
    }
  }

  let arrayCandidate: unknown[] | null = null
  if (Array.isArray(parsed)) {
    arrayCandidate = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    for (const key of ['rows', 'items', 'data', 'records', 'products', 'results']) {
      if (Array.isArray(obj[key])) {
        arrayCandidate = obj[key] as unknown[]
        break
      }
    }
  }

  if (
    arrayCandidate &&
    arrayCandidate.length > 0 &&
    arrayCandidate.every(
      (item) => item && typeof item === 'object' && !Array.isArray(item),
    )
  ) {
    const colSet = new Set<string>()
    for (const item of arrayCandidate) {
      for (const k of Object.keys(item as Record<string, unknown>)) {
        colSet.add(k)
      }
    }
    const columns = [...colSet]
    const rows: TableRow[] = arrayCandidate.map((item) => {
      const rec = item as Record<string, unknown>
      const row: TableRow = {}
      for (const col of columns) {
        const v = rec[col]
        if (v === null || v === undefined) row[col] = null
        else if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          row[col] = v
        } else {
          row[col] = JSON.stringify(v)
        }
      }
      return row
    })
    return { kind: 'table', columns, rows }
  }

  return { kind: 'text', text: JSON.stringify(parsed, null, 2) }
}

function loadTableFromBuffer(
  buf: Buffer,
  mimeType: string,
  sheet?: string,
): { sheetNames?: string[]; activeSheet?: string; columns: string[]; rows: TableRow[] } {
  const mime = mimeType.toLowerCase()
  if (mime === 'text/csv') {
    return parseDelimitedText(buf.toString('utf8'), ',')
  }
  if (mime === 'text/tab-separated-values') {
    return parseDelimitedText(buf.toString('utf8'), '\t')
  }
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return parseXlsxBuffer(buf, sheet)
  }
  if (mime === 'application/json') {
    const res = parseJsonAsTableOrText(buf.toString('utf8'))
    if (res.kind !== 'table') {
      throw new Error('该 JSON 文件不是结构化表格数组，请使用 parse_attachment 读取原文')
    }
    return { columns: res.columns, rows: res.rows }
  }
  throw new Error(
    `文件类型 ${mimeType} 不是结构化表格（仅支持 CSV、TSV、XLSX、JSON 数组）`,
  )
}

export function parseDocumentBuffer(params: {
  dataBase64: string
  mimeType: string
  fileName?: string
  sheet?: string
  maxRows?: number
  maxChars?: number
}): ParsedDocumentOutput {
  const buf = Buffer.from(params.dataBase64, 'base64')
  const mime = params.mimeType.toLowerCase()
  const maxRows = Math.min(100, Math.max(1, params.maxRows ?? 30))
  const maxChars = Math.min(20_000, Math.max(500, params.maxChars ?? 10_000))

  if (
    mime === 'text/csv' ||
    mime === 'text/tab-separated-values' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    const table = loadTableFromBuffer(buf, mime, params.sheet)
    return {
      kind: 'table',
      mimeType: params.mimeType,
      ...(params.fileName ? { fileName: params.fileName } : {}),
      ...(table.sheetNames ? { sheetNames: table.sheetNames } : {}),
      ...(table.activeSheet ? { activeSheet: table.activeSheet } : {}),
      columns: table.columns,
      totalRows: table.rows.length,
      previewRows: table.rows.slice(0, maxRows),
      truncated: table.rows.length > maxRows,
      ...(table.rows.length > maxRows
        ? {
            note: `共 ${table.rows.length} 行，当前展示前 ${maxRows} 行；如需筛选、排序、去重或聚合请调用 query_table。`,
          }
        : {}),
    }
  }

  if (mime === 'application/json') {
    const res = parseJsonAsTableOrText(buf.toString('utf8'))
    if (res.kind === 'table') {
      return {
        kind: 'table',
        mimeType: params.mimeType,
        ...(params.fileName ? { fileName: params.fileName } : {}),
        columns: res.columns,
        totalRows: res.rows.length,
        previewRows: res.rows.slice(0, maxRows),
        truncated: res.rows.length > maxRows,
      }
    }
    const truncated = res.text.length > maxChars
    return {
      kind: 'text',
      mimeType: params.mimeType,
      ...(params.fileName ? { fileName: params.fileName } : {}),
      textPreview: truncated ? `${res.text.slice(0, maxChars)}\n…[已截断]` : res.text,
      totalChars: res.text.length,
      truncated,
    }
  }

  if (mime === 'application/pdf') {
    const extracted = extractPdfText(buf)
    if (!extracted) {
      return {
        kind: 'text',
        mimeType: params.mimeType,
        ...(params.fileName ? { fileName: params.fileName } : {}),
        textPreview: '',
        totalChars: 0,
        truncated: false,
        note: '未能从该 PDF 提取纯文本（可能是纯图片扫描件或加密 PDF），建议截图后作为图片上传让视觉模型识别。',
      }
    }
    const truncated = extracted.length > maxChars
    return {
      kind: 'text',
      mimeType: params.mimeType,
      ...(params.fileName ? { fileName: params.fileName } : {}),
      textPreview: truncated ? `${extracted.slice(0, maxChars)}\n…[已截断]` : extracted,
      totalChars: extracted.length,
      truncated,
    }
  }

  // Plain text / Markdown
  const text = buf.toString('utf8').replace(/^\uFEFF/, '')
  const truncated = text.length > maxChars
  return {
    kind: 'text',
    mimeType: params.mimeType,
    ...(params.fileName ? { fileName: params.fileName } : {}),
    textPreview: truncated ? `${text.slice(0, maxChars)}\n…[已截断]` : text,
    totalChars: text.length,
    truncated,
  }
}

// ── Deterministic Table Query Engine ─────────────────────────────────────────

function toNumeric(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string') {
    const cleaned = val.replace(/[$,¥€£,\s%]/g, '')
    if (!cleaned) return null
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function matchesFilter(row: TableRow, filter: TableFilterSpec): boolean {
  const cell = row[filter.column]
  const isEmpty = cell === null || cell === undefined || String(cell).trim() === ''
  switch (filter.op) {
    case 'is_empty':
      return isEmpty
    case 'not_empty':
      return !isEmpty
    case 'eq':
      if (typeof cell === 'number' && toNumeric(filter.value) !== null) {
        return cell === toNumeric(filter.value)
      }
      return String(cell ?? '').toLowerCase() === String(filter.value ?? '').toLowerCase()
    case 'neq':
      return !matchesFilter(row, { ...filter, op: 'eq' })
    case 'contains':
      return String(cell ?? '')
        .toLowerCase()
        .includes(String(filter.value ?? '').toLowerCase())
    case 'not_contains':
      return !String(cell ?? '')
        .toLowerCase()
        .includes(String(filter.value ?? '').toLowerCase())
    case 'in': {
      const list = Array.isArray(filter.value) ? filter.value : [filter.value]
      const cellStr = String(cell ?? '').toLowerCase()
      return list.some((v) => String(v ?? '').toLowerCase() === cellStr)
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const left = toNumeric(cell)
      const right = toNumeric(filter.value)
      if (left === null || right === null) return false
      if (filter.op === 'gt') return left > right
      if (filter.op === 'gte') return left >= right
      if (filter.op === 'lt') return left < right
      return left <= right
    }
  }
}

export function queryTableBuffer(params: {
  dataBase64: string
  mimeType: string
  query: TableQueryParams
}): TableQueryOutput {
  const buf = Buffer.from(params.dataBase64, 'base64')
  const loaded = loadTableFromBuffer(buf, params.mimeType, params.query.sheet)
  const totalRows = loaded.rows.length

  let working = loaded.rows
  let columns = [...loaded.columns]

  if (params.query.filters && params.query.filters.length > 0) {
    working = working.filter((row) =>
      params.query.filters!.every((f) => matchesFilter(row, f)),
    )
  }

  if (params.query.dedupeBy && params.query.dedupeBy.length > 0) {
    const keys = params.query.dedupeBy
    const seen = new Set<string>()
    working = working.filter((row) => {
      const k = JSON.stringify(keys.map((col) => row[col] ?? null))
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }

  if (
    (params.query.groupBy && params.query.groupBy.length > 0) ||
    (params.query.aggregations && params.query.aggregations.length > 0)
  ) {
    const groupCols = params.query.groupBy ?? []
    const aggs =
      params.query.aggregations && params.query.aggregations.length > 0
        ? params.query.aggregations
        : [{ op: 'count' as const, alias: 'count' }]

    const buckets = new Map<string, { keyValues: TableRow; items: TableRow[] }>()
    for (const row of working) {
      const keyObj: TableRow = {}
      for (const col of groupCols) keyObj[col] = row[col] ?? null
      const bucketKey = JSON.stringify(groupCols.map((c) => keyObj[c]))
      const existing = buckets.get(bucketKey)
      if (existing) {
        existing.items.push(row)
      } else {
        buckets.set(bucketKey, { keyValues: keyObj, items: [row] })
      }
    }

    const groupedRows: TableRow[] = []
    for (const { keyValues, items } of buckets.values()) {
      const outRow: TableRow = { ...keyValues }
      for (const agg of aggs) {
        if (agg.op === 'count') {
          outRow[agg.alias] = items.length
          continue
        }
        const nums = items
          .map((item) => (agg.column ? toNumeric(item[agg.column]) : null))
          .filter((n): n is number => n !== null)
        if (nums.length === 0) {
          outRow[agg.alias] = null
        } else if (agg.op === 'sum') {
          outRow[agg.alias] = Number(nums.reduce((a, b) => a + b, 0).toFixed(6))
        } else if (agg.op === 'avg') {
          outRow[agg.alias] = Number(
            (nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(6),
          )
        } else if (agg.op === 'min') {
          outRow[agg.alias] = Math.min(...nums)
        } else if (agg.op === 'max') {
          outRow[agg.alias] = Math.max(...nums)
        }
      }
      groupedRows.push(outRow)
    }
    working = groupedRows
    columns = [...groupCols, ...aggs.map((a) => a.alias)]
  }

  if (params.query.sortBy && params.query.sortBy.length > 0) {
    const sorters = params.query.sortBy
    working = [...working].sort((a, b) => {
      for (const s of sorters) {
        const dir = s.direction === 'desc' ? -1 : 1
        const av = a[s.column]
        const bv = b[s.column]
        if (av === bv) continue
        if (av === null || av === undefined) return 1
        if (bv === null || bv === undefined) return -1
        const an = toNumeric(av)
        const bn = toNumeric(bv)
        if (an !== null && bn !== null) {
          if (an !== bn) return (an < bn ? -1 : 1) * dir
        } else {
          const cmp = String(av).localeCompare(String(bv))
          if (cmp !== 0) return cmp * dir
        }
      }
      return 0
    })
  }

  const matchedRows = working.length
  const offset = Math.max(0, Math.trunc(params.query.offset ?? 0))
  const limit = Math.min(200, Math.max(1, Math.trunc(params.query.limit ?? 50)))
  let sliced = working.slice(offset, offset + limit)

  if (params.query.select && params.query.select.length > 0) {
    const selected = params.query.select
    columns = selected
    sliced = sliced.map((row) => {
      const next: TableRow = {}
      for (const col of selected) next[col] = row[col] ?? null
      return next
    })
  }

  return {
    ...(loaded.activeSheet ? { sheet: loaded.activeSheet } : {}),
    totalRows,
    matchedRows,
    returnedRows: sliced.length,
    columns,
    rows: sliced,
  }
}

// ── Export Artifact Builder ──────────────────────────────────────────────────

function sanitizeExportFileName(raw: string, ext: string): string {
  const base = Array.from(raw.trim())
    .map((ch) => (ch.charCodeAt(0) < 32 || '/\\:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\.+$/g, '')
    .slice(0, 100)
  const clean = base || `report-${Date.now()}`
  const suffix = `.${ext}`
  return clean.toLowerCase().endsWith(suffix) ? clean : `${clean}${suffix}`
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return ''
  const str = String(val)
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function deriveColumnsFromRows(
  provided: string[] | undefined,
  rows: TableRow[] | undefined,
): string[] {
  if (provided && provided.length > 0) return provided
  const set = new Set<string>()
  for (const row of rows ?? []) {
    for (const k of Object.keys(row)) set.add(k)
  }
  return [...set]
}

export function buildExportArtifactBuffer(
  params: BuildExportParams,
): BuiltExportArtifact {
  switch (params.format) {
    case 'markdown': {
      const fileName = sanitizeExportFileName(params.fileName, 'md')
      let md = params.content?.trim() ?? ''
      if (!md && params.rows && params.rows.length > 0) {
        const cols = deriveColumnsFromRows(params.columns, params.rows)
        const header = `| ${cols.join(' | ')} |`
        const sep = `| ${cols.map(() => '---').join(' | ')} |`
        const body = params.rows
          .map(
            (r) =>
              `| ${cols
                .map((c) =>
                  String(r[c] ?? '')
                    .replace(/\|/g, '\\|')
                    .replace(/\r?\n/g, ' '),
                )
                .join(' | ')} |`,
          )
          .join('\n')
        md = `${params.title ? `# ${params.title}\n\n` : ''}${header}\n${sep}\n${body}\n`
      }
      if (!md) throw new Error('导出 Markdown 需要提供 content 或 rows')
      const buf = Buffer.from(md, 'utf8')
      return {
        fileName,
        format: 'markdown',
        mimeType: 'text/markdown',
        dataBase64: buf.toString('base64'),
        byteSize: buf.byteLength,
        ...(params.rows ? { rowCount: params.rows.length } : {}),
      }
    }
    case 'csv': {
      const fileName = sanitizeExportFileName(params.fileName, 'csv')
      const rows = params.rows ?? []
      const cols = deriveColumnsFromRows(params.columns, rows)
      if (cols.length === 0) throw new Error('导出 CSV 需要至少提供 columns 或非空 rows')
      const lines = [
        cols.map(escapeCsvCell).join(','),
        ...rows.map((r) => cols.map((c) => escapeCsvCell(r[c])).join(',')),
      ]
      // Prefix UTF-8 BOM so Excel opens Chinese characters without mojibake.
      const buf = Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8')
      return {
        fileName,
        format: 'csv',
        mimeType: 'text/csv',
        dataBase64: buf.toString('base64'),
        byteSize: buf.byteLength,
        rowCount: rows.length,
      }
    }
    case 'json': {
      const fileName = sanitizeExportFileName(params.fileName, 'json')
      const payload =
        params.data !== undefined
          ? params.data
          : params.rows !== undefined
            ? params.rows
            : params.content !== undefined
              ? { content: params.content }
              : null
      if (payload === null) throw new Error('导出 JSON 需要提供 data、rows 或 content')
      const buf = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8')
      return {
        fileName,
        format: 'json',
        mimeType: 'application/json',
        dataBase64: buf.toString('base64'),
        byteSize: buf.byteLength,
        ...(Array.isArray(payload) ? { rowCount: payload.length } : {}),
      }
    }
    case 'xlsx': {
      const fileName = sanitizeExportFileName(params.fileName, 'xlsx')
      const rows = params.rows ?? []
      const cols = deriveColumnsFromRows(params.columns, rows)
      if (cols.length === 0) throw new Error('导出 XLSX 需要至少提供 columns 或非空 rows')
      const buf = buildXlsxBuffer(cols, rows, params.title || 'Report')
      return {
        fileName,
        format: 'xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        dataBase64: buf.toString('base64'),
        byteSize: buf.byteLength,
        rowCount: rows.length,
      }
    }
  }
}
