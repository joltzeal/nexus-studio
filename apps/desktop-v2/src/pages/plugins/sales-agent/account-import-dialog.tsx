import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Checkbox,
  Input,
  SegmentControl,
  Select,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import { PluginFileUploadField, type SelectedUploadFileInfo } from '../PluginUploadField'
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FIELD_CONTROL_CLASS,
  Field,
  FieldLabel,
  OUTLINE_BUTTON_CLASS,
  SELECT_CONTROL_CLASS,
} from './controls'
import {
  ACCOUNT_PLATFORMS,
  defaultSiteForPlatform,
  FALLBACK_SITES,
  importAccountsChunked,
  listAccounts,
  setAccountMailbox,
  sitesForPlatform,
  type AccountImportResult,
  type AccountStatus,
  type LoginMethod,
  type SiteSpec,
} from './accounts-api'
import {
  buildImportTemplateCsv,
  downloadTextFile,
  parseAccountImportText,
} from './account-import'
import { agentError } from './api'
import { emailApi, supportsEmailBase } from '../../../raccoon/plugins/email/api'
import type { MailboxView } from '../../../raccoon/plugins/email/model'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'

type ImportMode = 'file' | 'paste' | 'email'

export function AccountImportDialog({
  open,
  connectionId,
  existingAccountEmails = [],
  siteCatalog = FALLBACK_SITES,
  onClose,
  onImported,
}: {
  open: boolean
  connectionId: string
  existingAccountEmails?: readonly string[]
  siteCatalog?: readonly SiteSpec[]
  onClose: () => void
  onImported: (result: AccountImportResult) => void
}) {
  const emailPlugin = usePluginCatalog((state) =>
    state.plugins.find((item) => item.id === 'studio.email'),
  )
  const emailAvailable = supportsEmailBase(emailPlugin)

  const [mode, setMode] = useState<ImportMode>('file')
  const [platformId, setPlatformId] = useState('vinted')
  const [siteCode, setSiteCode] = useState('US')
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('email')
  const [status, setStatus] = useState<AccountStatus>('unknown')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // File & paste state
  const [selectedFile, setSelectedFile] = useState<SelectedUploadFileInfo | null>(null)
  const [fileText, setFileText] = useState('')
  const [pasteText, setPasteText] = useState('')

  // Email plugin state
  const [mailboxes, setMailboxes] = useState<MailboxView[]>([])
  const [mailLoading, setMailLoading] = useState(false)
  const [mailSearch, setMailSearch] = useState('')
  const [pickedMailIds, setPickedMailIds] = useState<Set<string>>(() => new Set())

  const siteOptions = useMemo(
    () => sitesForPlatform(platformId, siteCatalog),
    [platformId, siteCatalog],
  )

  const existingSet = useMemo(
    () => new Set(existingAccountEmails.map((email) => email.trim().toLowerCase())),
    [existingAccountEmails],
  )

  useEffect(() => {
    if (!open) return
    setError(null)
  }, [open, mode])

  useEffect(() => {
    if (!open || mode !== 'email' || !emailAvailable) return
    let active = true
    setMailLoading(true)
    setError(null)
    void emailApi
      .listAllMailboxes()
      .then((res) => {
        if (!active) return
        setMailboxes(res.items.filter((m) => m.enabled))
      })
      .catch((cause) => {
        if (active) setError(agentError(cause))
      })
      .finally(() => {
        if (active) setMailLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, mode, emailAvailable])

  const filteredMailboxes = useMemo(() => {
    const q = mailSearch.trim().toLowerCase()
    if (!q) return mailboxes
    return mailboxes.filter((m) => m.email.toLowerCase().includes(q))
  }, [mailboxes, mailSearch])

  const textSource = mode === 'file' ? fileText : pasteText
  const parsed = useMemo(
    () =>
      mode === 'email'
        ? { rows: [], errors: [], detectedHeader: false }
        : parseAccountImportText(textSource, {
            platformId,
            siteCode,
            loginMethod,
            status,
          }),
    [mode, textSource, platformId, siteCode, loginMethod, status],
  )

  function handlePlatformChange(nextPlatform: string) {
    setPlatformId(nextPlatform)
    const nextSites = sitesForPlatform(nextPlatform, siteCatalog)
    if (!nextSites.some((s) => s.code === siteCode)) {
      setSiteCode(nextSites[0]?.code ?? defaultSiteForPlatform(nextPlatform))
    }
  }

  async function handleFiles(files: File[]) {
    const file = files[0]
    if (!file) return
    setError(null)
    if (file.size > 5 * 1024 * 1024) {
      setError('文件大小不能超过 5 MB。')
      return
    }
    try {
      const content = await file.text()
      setFileText(content)
      setSelectedFile({ name: file.name, size: file.size })
    } catch {
      setError('文件读取失败，请确认使用 UTF-8 编码的 CSV 或 TXT 文件。')
    }
  }

  function toggleMail(id: string, checked: boolean) {
    setPickedMailIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function selectAllFiltered() {
    const selectable = filteredMailboxes.filter(
      (m) => !existingSet.has(m.email.trim().toLowerCase()),
    )
    setPickedMailIds(new Set(selectable.map((m) => m.id)))
  }

  async function handleImport() {
    if (busy) return
    setError(null)

    if (mode === 'email') {
      const chosen = mailboxes.filter((m) => pickedMailIds.has(m.id))
      if (chosen.length === 0) {
        setError('请选择至少一个邮箱。')
        return
      }
      setBusy(true)
      try {
        const result = await importAccountsChunked(
          connectionId,
          chosen.map((m) => ({
            platformId,
            siteCode,
            loginMethod,
            account: m.email,
            status,
            note: note.trim() || undefined,
          })),
        )
        const latestAccounts = await listAccounts(connectionId, {
          platformId,
          siteCode,
        })
        const byEmail = new Map(
          latestAccounts.map((a) => [a.account.trim().toLowerCase(), a]),
        )
        for (const m of chosen) {
          const matched = byEmail.get(m.email.trim().toLowerCase())
          if (matched && !matched.mailbox) {
            await setAccountMailbox(matched.id, {
              pluginId: 'studio.email',
              mailboxId: m.id,
              email: m.email,
              linkedAt: new Date().toISOString(),
            })
          }
        }
        setPickedMailIds(new Set())
        onImported(result)
        onClose()
      } catch (cause) {
        setError(agentError(cause))
      } finally {
        setBusy(false)
      }
      return
    }

    if (parsed.rows.length === 0) {
      setError('没有可导入的有效账号记录。')
      return
    }
    setBusy(true)
    try {
      const result = await importAccountsChunked(connectionId, parsed.rows)
      setFileText('')
      setSelectedFile(null)
      setPasteText('')
      onImported(result)
      onClose()
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setBusy(false)
    }
  }

  const readyCount = mode === 'email' ? pickedMailIds.size : parsed.rows.length

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent className="sales-agent-dialog max-w-[600px]" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>批量导入账号</DialogTitle>
        </DialogHeader>

        <SegmentControl
          value={mode}
          onChange={(next) => {
            if (next === 'file' || next === 'paste' || next === 'email') {
              setMode(next)
            }
          }}
          size="xsmall"
          fit
          items={[
            { value: 'file', label: '文件导入' },
            { value: 'paste', label: '粘贴导入' },
            { value: 'email', label: '从邮箱导入' },
          ]}
        />

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="import-platform">默认平台</FieldLabel>
            <Select
              size="xsmall"
              aria-label="默认平台"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={platformId}
              disabled={busy}
              options={ACCOUNT_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))}
              onChange={handlePlatformChange}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="import-site">默认站点</FieldLabel>
            <Select
              size="xsmall"
              aria-label="默认站点"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={siteCode}
              disabled={busy}
              options={siteOptions.map((s) => ({ value: s.code, label: s.label }))}
              onChange={setSiteCode}
            />
          </Field>
        </div>

        {mode === 'file' ? (
          <div className="flex flex-col gap-3">
            <PluginFileUploadField
              ariaLabel="选择账号导入文件"
              inputAriaLabel="上传 CSV 或 TSV 文件"
              title="选择 CSV / TSV / TXT 文件"
              loadingTitle="正在读取文件…"
              dragTitle="松开以导入文件"
              hint="支持中英文表头自动识别，UTF-8 编码，最大 5 MB"
              buttonLabel="选择文件"
              replaceButtonLabel="更换文件"
              clearLabel="清除"
              cancelLabel="取消"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
              disabled={busy}
              selectedFile={selectedFile}
              onFiles={(files) => void handleFiles(files)}
              onClear={() => {
                setSelectedFile(null)
                setFileText('')
              }}
              actions={
                <Button
                  size="sm"
                  variant="outline"
                  className={OUTLINE_BUTTON_CLASS}
                  disabled={busy}
                  onClick={() =>
                    downloadTextFile('ecom-accounts-template.csv', buildImportTemplateCsv())
                  }
                >
                  下载模板
                </Button>
              }
            />
          </div>
        ) : null}

        {mode === 'paste' ? (
          <Field>
            <FieldLabel htmlFor="import-text">
              账号列表（支持表头，或每行：账号,密码,手机号,接码链接,备注）
            </FieldLabel>
            <Textarea
              id="import-text"
              rows={6}
              className={FIELD_CONTROL_CLASS}
              value={pasteText}
              disabled={busy}
              placeholder="example@outlook.com,pass123,+1234567890,,备注"
              onChange={(e) => setPasteText(e.target.value)}
            />
          </Field>
        ) : null}

        {mode === 'email' ? (
          !emailAvailable ? (
            <Alert variant="destructive">
              <AlertDescription>邮箱插件未启用或未运行，请先在插件中心启用。</AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-col gap-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Select
                  size="xsmall"
                  aria-label="登录方式"
                  className={`w-full ${SELECT_CONTROL_CLASS}`}
                  value={loginMethod}
                  disabled={busy}
                  options={[
                    { value: 'email', label: '邮箱' },
                    { value: 'google', label: 'Google' },
                    { value: 'apple', label: 'Apple' },
                    { value: 'facebook', label: 'Facebook' },
                  ]}
                  onChange={(v) => setLoginMethod(v as LoginMethod)}
                />
                <Select
                  size="xsmall"
                  aria-label="初始状态"
                  className={`w-full ${SELECT_CONTROL_CLASS}`}
                  value={status}
                  disabled={busy}
                  options={[
                    { value: 'unknown', label: '待核对' },
                    { value: 'active', label: '正常' },
                    { value: 'pending', label: '审核中' },
                  ]}
                  onChange={(v) => setStatus(v as AccountStatus)}
                />
                <Input
                  inputSize="xsmall"
                  aria-label="备注"
                  className={FIELD_CONTROL_CLASS}
                  value={note}
                  disabled={busy}
                  placeholder="统一备注（选填）"
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>

              <div className="flex items-center gap-2">
                <Input
                  inputSize="xsmall"
                  aria-label="搜索邮箱"
                  className={`flex-1 ${FIELD_CONTROL_CLASS}`}
                  value={mailSearch}
                  disabled={busy}
                  placeholder="搜索邮箱地址"
                  onChange={(e) => setMailSearch(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  className={OUTLINE_BUTTON_CLASS}
                  disabled={busy || filteredMailboxes.length === 0}
                  onClick={selectAllFiltered}
                >
                  选未建号
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={OUTLINE_BUTTON_CLASS}
                  disabled={busy || pickedMailIds.size === 0}
                  onClick={() => setPickedMailIds(new Set())}
                >
                  清空
                </Button>
              </div>

              <div className="flex max-h-[220px] flex-col gap-1 overflow-y-auto rounded-control border border-stroke-soft-200 p-2">
                {mailLoading ? (
                  <div className="py-4 text-center text-help text-text-sub-600">
                    正在读取邮箱列表…
                  </div>
                ) : filteredMailboxes.length === 0 ? (
                  <div className="py-4 text-center text-help text-text-sub-600">
                    暂无可用邮箱
                  </div>
                ) : (
                  filteredMailboxes.map((m) => {
                    const dup = existingSet.has(m.email.trim().toLowerCase())
                    const checked = pickedMailIds.has(m.id)
                    return (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-control px-2 py-1.5 hover:bg-bg-hover"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Checkbox
                            checked={checked}
                            disabled={busy}
                            onCheckedChange={(val) => toggleMail(m.id, val === true)}
                          />
                          <span className="truncate text-ui text-text-strong-950">
                            {m.email}
                          </span>
                        </div>
                        {dup ? (
                          <Badge size="small" color="warning" variant="soft">
                            已存在
                          </Badge>
                        ) : null}
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          )
        ) : null}

        {mode !== 'email' && (parsed.rows.length > 0 || parsed.errors.length > 0) ? (
          <div className="flex flex-col gap-1.5 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2.5 text-help">
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-strong-950 tabular-nums">
                有效 {parsed.rows.length} 条
                {parsed.errors.length > 0 ? `，异常 ${parsed.errors.length} 条` : ''}
              </span>
              {parsed.detectedHeader ? (
                <Badge size="small" color="success" variant="soft">
                  已识别表头
                </Badge>
              ) : null}
            </div>
            {parsed.errors.slice(0, 5).map((item) => (
              <div key={`${item.line}-${item.reason}`} className="text-error-base">
                第 {item.line} 行：{item.reason}
              </div>
            ))}
            {parsed.errors.length > 5 ? (
              <div className="text-text-sub-600">
                另有 {parsed.errors.length - 5} 条异常已忽略
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="text-help text-text-sub-600 tabular-nums">
          待导入 {readyCount} 条
        </div>

        <DialogFooter>
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className={OUTLINE_BUTTON_CLASS}
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={busy || readyCount === 0}
              onClick={() => void handleImport()}
            >
              {busy ? '导入中…' : `导入 ${readyCount} 条`}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
