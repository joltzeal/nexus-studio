import { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  DialogModal,
  SegmentControl,
  Select,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import {
  parseVirtualCardTextBlocks,
  type VirtualCardFilePayload,
  type VirtualCardImportReport,
} from '@nexus/plugin-contracts/virtual-cards'
import { toast } from '../../../shared/model/toast'
import type { VirtualCardsClient } from '../../../raccoon/plugins/virtual-cards/api'
import { PluginFileUploadField } from '../PluginUploadField'

function triggerDownload(payload: VirtualCardFilePayload) {
  const bytes = Uint8Array.from(atob(payload.base64), (c) => c.charCodeAt(0))
  const blob = new Blob([bytes], { type: payload.mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = payload.filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      const comma = dataUrl.indexOf(',')
      resolve(comma >= 0 ? dataUrl.slice(comma + 1) : '')
    }
    reader.onerror = () => reject(new Error('读取本地文件失败'))
    reader.readAsDataURL(file)
  })
}

export function VirtualCardImportExportModal({
  open,
  initialTab = 'paste',
  selectedIds,
  client,
  onImported,
  onClose,
}: {
  open: boolean
  initialTab?: 'paste' | 'file' | 'export'
  selectedIds: readonly string[]
  client: VirtualCardsClient
  onImported: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<'paste' | 'file' | 'export'>(initialTab)
  const [pasteText, setPasteText] = useState('')
  const [onDuplicate, setOnDuplicate] = useState<'update' | 'skip'>('update')
  const [chosenFile, setChosenFile] = useState<File | null>(null)
  const [exportFormat, setExportFormat] = useState<'xlsx' | 'csv' | 'txt'>('xlsx')
  const [onlySelected, setOnlySelected] = useState(selectedIds.length > 0)
  const [report, setReport] = useState<VirtualCardImportReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTab(initialTab)
    setOnlySelected(selectedIds.length > 0)
    setError(null)
    setReport(null)
  }, [open, initialTab, selectedIds.length])

  const livePreview = useMemo(() => {
    if (!pasteText.trim()) return null
    return parseVirtualCardTextBlocks(pasteText)
  }, [pasteText])

  const submitPaste = async () => {
    if (!pasteText.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await client.importText({
        text: pasteText,
        onDuplicate,
      })
      setReport(res)
      onImported()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '粘贴导入失败')
    } finally {
      setBusy(false)
    }
  }

  const submitFile = async () => {
    if (!chosenFile || busy) return
    setBusy(true)
    setError(null)
    try {
      const base64 = await readAsBase64(chosenFile)
      const res = await client.importFile({
        filename: chosenFile.name,
        base64,
        onDuplicate,
      })
      setReport(res)
      onImported()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '文件导入失败')
    } finally {
      setBusy(false)
    }
  }

  const submitExport = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const file = await client.exportCards({
        ...(onlySelected && selectedIds.length > 0 ? { cardIds: [...selectedIds] } : {}),
        format: exportFormat,
      })
      triggerDownload(file)
      toast.ok('虚拟卡导出文件已生成')
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }

  const downloadTemplate = async (format: 'csv' | 'xlsx') => {
    setBusy(true)
    setError(null)
    try {
      const payload = await client.downloadTemplate(format)
      triggerDownload(payload)
      toast.ok('模板已下载')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '下载模板失败')
    } finally {
      setBusy(false)
    }
  }

  const confirmDisabled =
    (tab === 'paste' && !pasteText.trim()) || (tab === 'file' && !chosenFile)

  return (
    <DialogModal
      open={open}
      size="lg"
      title="虚拟卡批量导入与导出"
      confirmLabel={tab === 'export' ? '导出明文文件' : '执行导入'}
      cancelLabel="关闭"
      isLoading={busy}
      isDisabled={confirmDisabled}
      bodyClassName="flex flex-col gap-4 py-inset"
      onCancel={() => {
        if (!busy) onClose()
      }}
      onClose={() => {
        if (!busy) onClose()
      }}
      onConfirm={() => {
        if (tab === 'paste') void submitPaste()
        else if (tab === 'file') void submitFile()
        else void submitExport()
      }}
    >
      <SegmentControl
        size="xsmall"
        semantics="tabs"
        aria-label="虚拟卡导入导出方式"
        value={tab}
        items={[
          { value: 'paste', label: '智能文本粘贴导入' },
          { value: 'file', label: 'CSV / XLSX 文件导入' },
          { value: 'export', label: '明文导出' },
        ]}
        onChange={(next) => {
          setTab(next as 'paste' | 'file' | 'export')
          setError(null)
          setReport(null)
        }}
      />

      {error && (
        <Alert status="error" variant="lighter" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {tab === 'paste' && (
        <div className="flex flex-col gap-3">
          <Textarea
            rows={9}
            label="粘贴单张或多张虚拟卡文本（多张之间用空行或分隔线隔开）"
            placeholder={
              '姓名：Ashley Pointer\nfirstname：Ashley\nlastname：Pointer\n手机：07808560282\n邮箱：demo.holder@example.com\n国家：GB\n州/省：WEST MIDLANDS\n城市：Coventry\n地址1：10 Bakewell Close\n邮编：CV3 2FN\n持卡人：Ashley pointer\n卡号：4242424242424242\n有效期：01/31'
            }
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value)
              setReport(null)
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-secondary text-text-sub-600">
              {livePreview
                ? `实时预检：已识别 ${livePreview.cards.length} 张有效虚拟卡${
                    livePreview.errors.length > 0
                      ? `，${livePreview.errors.length} 段格式待修正`
                      : ''
                  }`
                : '支持中英文冒号及常见字段别名自动映射'}
            </span>
            <div className="w-[184px]">
              <Select
                size="xsmall"
                aria-label="同卡号处理方式"
                value={onDuplicate}
                options={[
                  { value: 'update', label: '同卡号：更新资料' },
                  { value: 'skip', label: '同卡号：跳过不改' },
                ]}
                onChange={(v) => setOnDuplicate(v as 'update' | 'skip')}
              />
            </div>
          </div>
        </div>
      )}

      {tab === 'file' && (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-tile bg-bg-weak-50 p-3">
            <span className="text-secondary text-text-sub-600">
              下载标准虚拟卡表头模板（含全部 15 列字段）
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={busy}
                onClick={() => void downloadTemplate('xlsx')}
              >
                下载 XLSX 模板
              </Button>
              <Button
                size="xsmall"
                mode="stroke"
                variant="neutral"
                disabled={busy}
                onClick={() => void downloadTemplate('csv')}
              >
                下载 CSV 模板
              </Button>
            </div>
          </div>

          <PluginFileUploadField
            label="上传卡片表格"
            title="拖入 .xlsx 或 .csv 表格文件，或从本机选择"
            hint="支持 .xlsx 与 .csv 格式 / 自动匹配标准表头与备注列"
            buttonLabel="选择文件"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={busy}
            selectedFile={
              chosenFile ? { name: chosenFile.name, size: chosenFile.size } : null
            }
            onClear={() => {
              setChosenFile(null)
              setReport(null)
            }}
            onFiles={(files) => {
              setChosenFile(files[0] ?? null)
              setReport(null)
            }}
          />

          <Select
            size="xsmall"
            label="同卡号处理策略"
            value={onDuplicate}
            disabled={busy}
            options={[
              { value: 'update', label: '同卡号：更新资料' },
              { value: 'skip', label: '同卡号：跳过不改' },
            ]}
            onChange={(v) => setOnDuplicate(v as 'update' | 'skip')}
          />
        </div>
      )}

      {tab === 'export' && (
        <div className="flex flex-col gap-3 rounded-tile bg-bg-weak-50 p-3">
          <Select
            size="xsmall"
            label="导出格式（全部字段均不脱敏）"
            value={exportFormat}
            options={[
              { value: 'xlsx', label: 'Excel 工作簿 (.xlsx)' },
              { value: 'csv', label: 'UTF-8 逗号分隔表格 (.csv)' },
              { value: 'txt', label: '多行键值标准文本 (.txt)' },
            ]}
            onChange={(v) => setExportFormat(v as 'xlsx' | 'csv' | 'txt')}
          />
          {selectedIds.length > 0 && (
            <Checkbox
              checked={onlySelected}
              label={`仅导出当前勾选的虚拟卡 (${selectedIds.length} 张)`}
              onChange={(e) => setOnlySelected(e.target.checked)}
            />
          )}
        </div>
      )}

      {report && (
        <Alert
          status={report.errors.length > 0 ? 'warning' : 'success'}
          variant="lighter"
          title={`导入结果：新增 ${report.created} 张 / 更新 ${report.updated} 张 / 跳过 ${report.skipped} 张`}
        >
          {report.errors.length > 0 && (
            <div className="mt-1 flex max-h-[120px] flex-col gap-0.5 overflow-y-auto text-micro">
              {report.errors.map((err, i) => (
                <span key={i}>{`第 ${err.index} 项：${err.message}`}</span>
              ))}
            </div>
          )}
        </Alert>
      )}
    </DialogModal>
  )
}
