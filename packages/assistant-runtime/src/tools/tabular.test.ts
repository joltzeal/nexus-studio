import { describe, expect, it } from 'vitest'
import {
  buildExportArtifactBuffer,
  parseDelimitedText,
  parseDocumentBuffer,
  queryTableBuffer,
} from './tabular.js'

describe('tabular parser, query engine, and export builder', () => {
  it('parses RFC-4180 CSV with BOM, quoted commas, and numeric coercion', () => {
    const csv =
      '\uFEFFsku,title,price,category\nA1,"Desk Lamp, Warm",39.99,Home\nA2,"Mug",14.5,Kitchen\n'
    const parsed = parseDelimitedText(csv)
    expect(parsed.columns).toEqual(['sku', 'title', 'price', 'category'])
    expect(parsed.rows).toEqual([
      { sku: 'A1', title: 'Desk Lamp, Warm', price: 39.99, category: 'Home' },
      { sku: 'A2', title: 'Mug', price: 14.5, category: 'Kitchen' },
    ])
  })

  it('filters, deduplicates, groups, aggregates, and sorts tables deterministically', () => {
    const csv = [
      'asin,category,price,reviews',
      'B01,Home,45,120',
      'B01,Home,45,120',
      'B02,Home,35,80',
      'B03,Kitchen,18,500',
      'B04,Kitchen,55,40',
    ].join('\n')
    const base64 = Buffer.from(csv, 'utf8').toString('base64')

    const grouped = queryTableBuffer({
      dataBase64: base64,
      mimeType: 'text/csv',
      query: {
        filters: [{ column: 'price', op: 'gte', value: 25 }],
        dedupeBy: ['asin'],
        groupBy: ['category'],
        aggregations: [
          { op: 'count', alias: 'skuCount' },
          { op: 'avg', column: 'price', alias: 'avgPrice' },
        ],
        sortBy: [{ column: 'avgPrice', direction: 'desc' }],
      },
    })

    expect(grouped.totalRows).toBe(5)
    expect(grouped.rows).toEqual([
      { category: 'Kitchen', skuCount: 1, avgPrice: 55 },
      { category: 'Home', skuCount: 2, avgPrice: 40 },
    ])
  })

  it('builds valid XLSX, CSV (with UTF-8 BOM), JSON, and Markdown exports and round-trips XLSX', () => {
    const rows = [
      { SKU: 'SKU-01', 名称: '折叠台灯', 售价: 39.99, 推荐: true },
      { SKU: 'SKU-02', 名称: '磁吸杯架', 售价: 24.5, 推荐: false },
    ]

    const xlsx = buildExportArtifactBuffer({
      format: 'xlsx',
      fileName: '选品报告',
      title: 'US 选品',
      columns: ['SKU', '名称', '售价', '推荐'],
      rows,
    })
    expect(xlsx.fileName).toBe('选品报告.xlsx')
    expect(xlsx.rowCount).toBe(2)

    const reparsed = parseDocumentBuffer({
      dataBase64: xlsx.dataBase64,
      mimeType: xlsx.mimeType,
      fileName: xlsx.fileName,
    })
    expect(reparsed.kind).toBe('table')
    expect(reparsed.activeSheet).toBe('US 选品')
    expect(reparsed.columns).toEqual(['SKU', '名称', '售价', '推荐'])
    expect(reparsed.previewRows).toEqual(rows)

    const csvExport = buildExportArtifactBuffer({
      format: 'csv',
      fileName: 'export',
      rows,
    })
    const csvText = Buffer.from(csvExport.dataBase64, 'base64').toString('utf8')
    expect(csvText.startsWith('\uFEFF')).toBe(true)
    expect(csvText).toContain('折叠台灯')

    const mdExport = buildExportArtifactBuffer({
      format: 'markdown',
      fileName: 'summary',
      title: '调研结论',
      rows,
    })
    expect(Buffer.from(mdExport.dataBase64, 'base64').toString('utf8')).toContain(
      '# 调研结论',
    )
  })
})
