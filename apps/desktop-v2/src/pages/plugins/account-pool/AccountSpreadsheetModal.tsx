import { useRef, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  DialogModal,
  SegmentControl,
  Select,
} from '@proxyshard/shardx-ui-kit'
import type {
  AccountFilePayload,
  AccountImportReport,
  PlatformDefinition,
} from '@nexus/plugin-contracts/account-pool'
import { toast } from '../../../shared/model/toast'
import type { AccountPoolClient } from '../../../raccoon/plugins/account-pool/api'

function triggerBrowserDownload(payload: AccountFilePayload) {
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

function readFileAsBase64(file: File): Promise<string> {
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

export function AccountSpreadsheetModal({
  open,
  platforms,
  initialPlatformId,
  selectedAccountIds,
  client,
  onImported,
  onClose,
}: {
  open: boolean
  platforms: readonly PlatformDefinition[]
  initialPlatformId: string | null
  selectedAccountIds: readonly string[]
  client: AccountPoolClient
  onImported: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<'import' | 'export'>('import')
  const [platformId, setPlatformId] = useState<string>(
    initialPlatformId ?? platforms[0]?.id ?? '',
  )
  const [format, setFormat] = useState<'csv' | 'xlsx'>('xlsx')
  const [includeSecrets, setIncludeSecrets] = useState(false)
  const [onlySelected, setOnlySelected] = useState(false)
  const [chosenFile, setChosenFile] = useState<File | null>(null)
  const [report, setReport] = useState<AccountImportReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const targetPlatform =
    platforms.find((p) => p.id === platformId) ?? platforms[0] ?? null

  if (!targetPlatform) return null

  const handleDownloadTemplate = async () => {
    setBusy(true)
    setError(null)
    try {
      const file = await client.downloadTemplate(targetPlatform.id, format)
      triggerBrowserDownload(file)
      toast.ok('模板已生成下载')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '模板生成失败')
    } finally {
      setBusy(false)
    }
  }

  const handleImport = async () => {
    if (!chosenFile || busy) return
    setBusy(true)
    setError(null)
    try {
      const base64 = await readFileAsBase64(chosenFile)
      const res = await client.importAccounts({
        platformId: targetPlatform.id,
        filename: chosenFile.name,
        base64,
      })
      setReport(res)
      onImported()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }

  const handleExport = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const file = await client.exportAccounts({
        platformId: targetPlatform.id,
        ...(onlySelected && selectedAccountIds.length > 0
          ? { accountIds: [...selectedAccountIds] }
          : {}),
        includeSecrets,
        format,
      })
      triggerBrowserDownload(file)
      toast.ok('导出文件已生成')
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      size="md"
      title="动态表格导入与导出"
      confirmLabel={tab === 'import' ? '开始导入' : '导出文件'}
      cancelLabel="关闭"
      isLoading={busy}
      isDisabled={tab === 'import' && !chosenFile}
      bodyClassName="flex flex-col gap-4 py-inset"
      onCancel={() => {
        if (!busy) onClose()
      }}
      onClose={() => {
        if (!busy) onClose()
      }}
      onConfirm={() => {
        if (tab === 'import') void handleImport()
        else void handleExport()
      }}
    >
      <SegmentControl
        size="xsmall"
        semantics="tabs"
        aria-label="导入与导出切换"
        value={tab}
        items={[
          { value: 'import', label: '表格导入' },
          { value: 'export', label: '表格导出' },
        ]}
        onChange={(next) => {
          setTab(next as 'import' | 'export')
          setError(null)
        }}
      />

      {error && (
        <Alert status="error" variant="lighter" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Select
          size="xsmall"
          label="目标平台"
          value={targetPlatform.id}
          options={platforms.map((p) => ({ value: p.id, label: p.name }))}
          onChange={(val) => {
            setPlatformId(val)
            setReport(null)
          }}
        />
        <Select
          size="xsmall"
          label="文件格式"
          value={format}
          options={[
            { value: 'xlsx', label: 'Excel 工作簿 (.xlsx)' },
            { value: 'csv', label: 'UTF-8 逗号分隔 (.csv)' },
          ]}
          onChange={(val) => setFormat(val as 'csv' | 'xlsx')}
        />
      </div>

      {tab === 'import' ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3 rounded-tile bg-bg-weak-50 p-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-secondary font-medium text-text-strong-950">
                {`${targetPlatform.name} 专属表头模板`}
              </span>
              <span className="text-micro text-text-sub-600">
                自动按自定义字段顺序生成表头；同名唯一键账号支持幂等更新并保留实体关联
              </span>
            </div>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={busy}
              onClick={() => void handleDownloadTemplate()}
            >
              下载模板
            </Button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-tile bg-bg-weak-50 p-3">
            <span className="min-w-0 truncate text-secondary text-text-sub-600">
              {chosenFile
                ? `已选择：${chosenFile.name}`
                : '请选择 .xlsx 或 .csv 文件（上限 512 KB）'}
            </span>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              选择本地文件
            </Button>
          </div>

          <FileTriggerInput
            inputRef={fileRef}
            onPickFile={(file) => {
              setChosenFile(file)
              setReport(null)
            }}
          />

          {report && (
            <Alert
              status={report.errors.length > 0 ? 'warning' : 'success'}
              variant="lighter"
              title={`导入完成：新增 ${report.created} 条 / 更新 ${report.updated} 条 / 跳过 ${report.skipped} 条`}
            >
              {report.errors.length > 0 && (
                <div className="mt-1 flex max-h-[120px] flex-col gap-0.5 overflow-y-auto text-micro">
                  {report.errors.map((err, i) => (
                    <span key={i}>{`第 ${err.row} 行：${err.message}`}</span>
                  ))}
                </div>
              )}
            </Alert>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 rounded-tile bg-bg-weak-50 p-3">
          <Checkbox
            checked={includeSecrets}
            label="导出包含密码与二步验证密钥明文（请妥善保管导出文件）"
            onChange={(e) => setIncludeSecrets(e.target.checked)}
          />
          {selectedAccountIds.length > 0 && (
            <Checkbox
              checked={onlySelected}
              label={`仅导出当前已勾选的账号 (${selectedAccountIds.length} 条)`}
              onChange={(e) => setOnlySelected(e.target.checked)}
            />
          )}
        </div>
      )}
    </DialogModal>
  )
}

function FileTriggerInput({
  inputRef,
  onPickFile,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  onPickFile: (file: File | null) => void
}) {
  return (
    <span className="sr-only">
      <HiddenNativeFilePicker inputRef={inputRef} onPickFile={onPickFile} />
    </span>
  )
}

function HiddenNativeFilePicker({
  inputRef,
  onPickFile,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  onPickFile: (file: File | null) => void
}) {
  return (
    <div
      ref={(node) => {
        if (!node || node.firstChild) return
        const el = document.createElement('input')
        el.type = 'file'
        el.accept =
          '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        el.onchange = () => {
          onPickFile(el.files?.[0] ?? null)
        }
        ;(inputRef as { current: HTMLInputElement | null }).current = el
        node.appendChild(el)
      }}
    />
  )
}
