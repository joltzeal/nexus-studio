import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  DialogModal,
  Input,
  SegmentControl,
  Select,
  Switch,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import type {
  ProviderSubscription,
  ProxyProduct,
} from '@nexus/plugin-contracts/proxy-pool'
import {
  errorMessage,
  SCHEMES,
  type Scheme,
} from '../../../raccoon/plugins/proxy-pool/model'
import {
  PROXY_PRODUCT_LABELS,
  proxySiteApi,
} from '../../../raccoon/plugins/proxy-pool/providers'
import {
  ExpiryDateTimePicker,
  formatLocalDateTimeValue,
  parseLocalDateTimeValue,
} from './ExpiryDateTimePicker'
import { PluginFileUploadField } from '../PluginUploadField'

const maxFileSize = 500_000

function localDateTime(iso: string | null | undefined) {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return formatLocalDateTimeValue(date)
}

function validateManualText(text: string): string {
  const normalized = text.replace(/^\uFEFF/, '')
  if (new TextEncoder().encode(normalized).byteLength > maxFileSize)
    throw new Error('代理文本不能超过 500000 字节')
  if (!normalized.trim()) throw new Error('请粘贴代理列表，每行一条')
  if (normalized.split(/\r?\n/).filter((line) => line.trim() !== '').length > 1000)
    throw new Error('最多包含 1000 条代理')
  return text
}

async function readTxt(file: File) {
  if (!/\.txt$/i.test(file.name) || file.size < 1 || file.size > maxFileSize)
    throw new Error('请选择 1 至 500000 字节的 TXT 文件')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error('无法读取 TXT，请确认文件使用 UTF-8 编码')
  }
  if (!text.trim()) throw new Error('TXT 文件没有代理记录')
  if (text.split(/\r?\n/).filter((line) => line.trim() !== '').length > 1000)
    throw new Error('TXT 文件最多包含 1000 条代理')
  return text
}

export function ManualProviderSubscriptionDialog({
  accountId,
  providerId,
  providerName,
  products,
  editing,
  onClose,
  onSaved,
}: {
  accountId: string
  providerId?: string
  providerName: string
  products: ProxyProduct[]
  editing: ProviderSubscription | null
  onClose: () => void
  onSaved: (result: Awaited<ReturnType<typeof proxySiteApi.saveManual>>) => void
}) {
  const initialExpiry = localDateTime(editing?.expiresAt)
  const initialProduct = editing?.productType ?? products[0] ?? ''
  const initialScheme: Scheme = editing?.scheme ?? 'http'
  const [name, setName] = useState(editing?.name ?? '')
  const [product, setProduct] = useState(initialProduct)
  const [expiry, setExpiry] = useState(initialExpiry)
  const [enabled, setEnabled] = useState(editing?.enabled ?? true)
  const [scheme, setScheme] = useState<Scheme>(initialScheme)
  const [inputMode, setInputMode] = useState<'file' | 'text'>(
    providerId === 'webshare' ? 'text' : 'file',
  )
  const [file, setFile] = useState<File | null>(null)
  const [rawText, setRawText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saving = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  async function save() {
    if (saving.current) return
    const productType = products.find((item) => item === product)
    if (!name.trim() || !productType) {
      setError('请填写订阅名称并选择产品类型')
      return
    }
    const parsedExpiry = parseLocalDateTimeValue(expiry)
    if (!parsedExpiry) {
      setError('请选择有效的到期日期和时间')
      return
    }
    if (!editing && inputMode === 'file' && !file) {
      setError('请上传代理 TXT 文件')
      return
    }
    if (!editing && inputMode === 'text' && !rawText.trim()) {
      setError('请粘贴代理列表，每行一条')
      return
    }
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      const text =
        inputMode === 'file'
          ? file
            ? await readTxt(file)
            : undefined
          : rawText.trim()
            ? validateManualText(rawText)
            : undefined
      if (!mounted.current) return
      const result = await proxySiteApi.saveManual({
        ...(editing ? { id: editing.id } : {}),
        accountId,
        name: name.trim(),
        productType,
        enabled,
        scheme,
        expiresAt:
          expiry === initialExpiry && editing?.expiresAt
            ? editing.expiresAt
            : parsedExpiry.toISOString(),
        ...(text === undefined ? {} : { text }),
      })
      if (mounted.current) onSaved(result)
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause))
    } finally {
      saving.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <DialogModal
      open
      title={editing ? `编辑 ${providerName} 手动订阅` : `新建 ${providerName} 手动订阅`}
      size="lg"
      dirty={
        name !== (editing?.name ?? '') ||
        product !== initialProduct ||
        expiry !== initialExpiry ||
        enabled !== (editing?.enabled ?? true) ||
        scheme !== initialScheme ||
        file !== null ||
        rawText.trim() !== ''
      }
      onOpenChange={(open) => {
        if (!open && !saving.current) onClose()
      }}
      onCancel={() => {
        if (!saving.current) onClose()
      }}
      confirmLabel="保存订阅"
      onConfirm={() => void save()}
      isLoading={busy}
    >
      <fieldset disabled={busy} className="flex flex-col gap-4 py-4">
        <Input
          label="订阅名称"
          type="text"
          inputSize="xsmall"
          maxLength={128}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Select
            label="产品类型"
            size="xsmall"
            disabled={busy}
            value={product}
            options={products.map((value) => ({
              value,
              label: PROXY_PRODUCT_LABELS[value],
            }))}
            onChange={(value) => {
              const next = products.find((item) => item === value)
              if (next) setProduct(next)
            }}
          />
          <Select
            label="代理协议"
            size="xsmall"
            disabled={busy}
            value={scheme}
            hint={
              editing && !file
                ? '修改后将同步更新当前订阅下所有代理的协议类型。'
                : '支持代理 URL、主机:端口、主机:端口:用户名:密码。'
            }
            options={SCHEMES.map((value) => ({ value, label: value.toUpperCase() }))}
            onChange={(value) => {
              const next = SCHEMES.find((item) => item === value)
              if (next) setScheme(next)
            }}
          />
        </div>
        <ExpiryDateTimePicker
          label="到期时间（本地时间）"
          disabled={busy}
          value={expiry}
          onChange={(next) => {
            setExpiry(next)
            setError(null)
          }}
        />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-secondary text-text-sub-600">
              {editing ? '替换代理成员（可选）' : '代理来源'}
            </span>
            <SegmentControl
              fit
              size="xsmall"
              semantics="tabs"
              aria-label="代理输入方式"
              value={inputMode}
              onChange={(next) => {
                if (busy || (next !== 'file' && next !== 'text')) return
                setInputMode(next)
                setError(null)
              }}
              items={[
                { value: 'file', label: '上传 TXT 文件' },
                { value: 'text', label: '粘贴多行文本' },
              ]}
            />
          </div>
          {inputMode === 'file' ? (
            <PluginFileUploadField
              label={editing ? '替换代理 TXT（可选）' : '代理 TXT'}
              title="拖入 UTF-8 TXT 代理文件到此处，或从本机选择"
              hint={
                editing
                  ? '留空可只续期、修改订阅信息或切换代理协议。上传后会替换订阅的代理列表。'
                  : 'UTF-8，每行一条，最多 1000 条、500000 字节。'
              }
              accept=".txt,text/plain"
              disabled={busy}
              selectedFile={file ? { name: file.name, size: file.size } : null}
              onClear={() => {
                setFile(null)
                setError(null)
              }}
              onFiles={(files) => {
                setFile(files[0] ?? null)
                setError(null)
              }}
            />
          ) : (
            <Textarea
              label={editing ? '替换代理列表（可选）' : '代理列表'}
              technical
              rows={8}
              maxLength={maxFileSize}
              value={rawText}
              placeholder={
                '203.0.113.10:8080:username:password\nsocks5://username:password@203.0.113.11:1080'
              }
              hint={
                editing
                  ? '每行一条，支持 主机:端口:用户名:密码、主机:端口 或标准 URL（最多 1000 条）。留空可仅修改订阅信息或协议。'
                  : '每行一条，支持 主机:端口:用户名:密码、主机:端口 或标准 URL，最多 1000 条、500000 字节。'
              }
              onChange={(event) => {
                setRawText(event.target.value)
                setError(null)
              }}
            />
          )}
        </div>
        <Switch
          label="启用订阅"
          checked={enabled}
          disabled={busy}
          onChange={setEnabled}
        />
        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}
      </fieldset>
    </DialogModal>
  )
}
