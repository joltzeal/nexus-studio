import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Modal,
  SegmentControl,
  Select,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import { emailApi } from '../../../raccoon/plugins/email/api'
import {
  IMAP_PRESET_OPTIONS,
  type ConnectionTestResult,
  type ImapPresetId,
  type MailTransport,
} from '../../../raccoon/plugins/email/model'
import { openExternalUrl } from '../../../raccoon/external-url'
import { toast } from '../../../shared/model/toast'
import {
  EMAIL_INPUT_ON_SURFACE,
  EMAIL_INPUT_ON_WEAK,
  EMAIL_SELECT_ON_SURFACE,
  EMAIL_SELECT_ON_WEAK,
} from './field-styles'

type TabId = 'gmail' | 'outlook' | 'imap'

export function AddMailboxDialog({
  initialTab = 'gmail',
  supportsV2,
  onClose,
  onSaved,
  onOpenOutlookImport,
}: {
  initialTab?: TabId
  supportsV2: boolean
  onClose: () => void
  onSaved: () => void
  onOpenOutlookImport: () => void
}) {
  const [tab, setTab] = useState<TabId>(initialTab)
  const [group, setGroup] = useState('')
  const [pinned, setPinned] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // OAuth loopback state
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [oauthSessionId, setOauthSessionId] = useState<string | null>(null)
  const [oauthAuthUrl, setOauthAuthUrl] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Outlook single-entry / device fallback
  const [msTransport, setMsTransport] = useState<MailTransport>('graph')

  // Generic IMAP/SMTP state
  const [preset, setPreset] = useState<ImapPresetId>('fastmail')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [imapHost, setImapHost] = useState('imap.fastmail.com')
  const [imapPort, setImapPort] = useState('993')
  const [imapSecure, setImapSecure] = useState(true)
  const [smtpHost, setSmtpHost] = useState('smtp.fastmail.com')
  const [smtpPort, setSmtpPort] = useState('465')
  const [smtpSecure, setSmtpSecure] = useState(true)
  const [bulkMode, setBulkMode] = useState(false)
  const [bulkText, setBulkText] = useState('')
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
      if (oauthSessionId) void emailApi.cancelOAuth(oauthSessionId).catch(() => {})
    }
  }, [oauthSessionId])

  function applyPreset(nextId: ImapPresetId) {
    setPreset(nextId)
    const found = IMAP_PRESET_OPTIONS.find((item) => item.id === nextId)
    if (!found) return
    setImapHost(found.imapHost)
    setImapPort(String(found.imapPort))
    setImapSecure(found.imapSecure)
    setSmtpHost(found.smtpHost)
    setSmtpPort(String(found.smtpPort))
    setSmtpSecure(found.smtpSecure)
    setTestResult(null)
  }

  async function startBrowserOAuth(provider: 'gmail' | 'microsoft') {
    if (!supportsV2) {
      setError('当前邮箱插件版本不支持浏览器 OAuth，请前往插件中心更新至 2.0.0。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const session = await emailApi.startOAuth({
        provider,
        ...(oauthClientId.trim() ? { clientId: oauthClientId.trim() } : {}),
        ...(oauthClientSecret.trim() ? { clientSecret: oauthClientSecret.trim() } : {}),
        group: group.trim(),
        pinned,
      })
      setOauthSessionId(session.sessionId)
      setOauthAuthUrl(session.authUrl)
      await openExternalUrl(session.authUrl)
      toast.ok('已在浏览器中打开授权页面，请完成登录')

      if (pollRef.current) clearInterval(pollRef.current)
      pollRef.current = setInterval(() => {
        void emailApi
          .pollOAuthStatus(session.sessionId)
          .then((status) => {
            if (status.status === 'pending') return
            if (pollRef.current) {
              clearInterval(pollRef.current)
              pollRef.current = null
            }
            setOauthSessionId(null)
            setBusy(false)
            if (status.status === 'authorized') {
              toast.ok(`已成功接入 ${status.email ?? '邮箱'}`)
              onSaved()
            } else {
              setError(status.error ?? '授权未完成，请重试')
            }
          })
          .catch(() => {
            if (pollRef.current) {
              clearInterval(pollRef.current)
              pollRef.current = null
            }
            setBusy(false)
            setError('检查授权状态失败，请重试')
          })
      }, 2000)
    } catch (cause) {
      setBusy(false)
      setError(cause instanceof Error ? cause.message : '无法发起浏览器授权')
    }
  }

  async function handleTestConnection() {
    setBusy(true)
    setError(null)
    setTestResult(null)
    try {
      const result = await emailApi.testConnection({
        email: email.trim(),
        password,
        imapHost: imapHost.trim(),
        imapPort: Number(imapPort) || 993,
        imapSecure,
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 465,
        smtpSecure,
      })
      setTestResult(result)
      toast.ok('邮箱服务器连接测试通过')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '连接测试失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveImap() {
    if (!supportsV2) {
      setError('当前邮箱插件版本不支持通用 IMAP/SMTP，请更新插件至 2.0.0。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (bulkMode) {
        const report = await emailApi.importGenericMailboxes({
          text: bulkText,
          preset,
          imapHost: imapHost.trim(),
          imapPort: Number(imapPort) || 993,
          imapSecure,
          smtpHost: smtpHost.trim(),
          smtpPort: Number(smtpPort) || 465,
          smtpSecure,
          group: group.trim(),
          pinned,
        })
        toast.ok(`导入完成：新增 ${report.inserted} 个，跳过 ${report.skipped} 个`)
        onSaved()
        return
      }
      await emailApi.saveMailbox({
        provider: 'imap',
        transport: 'imap_smtp',
        authMode: 'password',
        email: email.trim(),
        password,
        clientId: '',
        imapPreset: preset,
        imapHost: imapHost.trim(),
        imapPort: Number(imapPort) || 993,
        imapSecure,
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 465,
        smtpSecure,
        pinned,
        note: '',
        group: group.trim(),
        enabled: true,
      })
      toast.ok(`已接入 ${email.trim()}`)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存邮箱失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title="添加邮箱账户"
      size="lg"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <div className="flex flex-col gap-3 py-1">
        <SegmentControl
          fit
          size="xsmall"
          semantics="tabs"
          aria-label="邮箱协议"
          value={tab}
          onChange={(value) => {
            setTab(value as TabId)
            setError(null)
          }}
          items={[
            { value: 'gmail', label: 'Gmail OAuth' },
            { value: 'outlook', label: 'Outlook / M365' },
            { value: 'imap', label: '通用 IMAP / SMTP' },
          ]}
        />

        {error && (
          <Alert status="error" variant="lighter">
            {error}
          </Alert>
        )}

        {tab === 'gmail' && (
          <div className="flex flex-col gap-3 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3">
            <p className="m-0 text-secondary text-text-sub-600">
              使用 Google OAuth 2.0（PKCE 本机回环）授权接入 Gmail API，支持原生会话、标签、增量同步、收发与附件下载。
            </p>
            <Input
              className={EMAIL_INPUT_ON_WEAK}
              inputSize="xsmall"
              label="Google OAuth Client ID（桌面应用类型）"
              value={oauthClientId}
              disabled={busy}
              onChange={(event) => setOauthClientId(event.target.value)}
              hint="若已在环境中配置 RACCOON_GMAIL_OAUTH_CLIENT_ID，此处可留空"
            />
            <Input
              className={EMAIL_INPUT_ON_WEAK}
              inputSize="xsmall"
              type="password"
              label="Client Secret（可选）"
              value={oauthClientSecret}
              disabled={busy}
              onChange={(event) => setOauthClientSecret(event.target.value)}
            />
            {oauthAuthUrl && oauthSessionId && (
              <Alert status="information" variant="lighter">
                等待浏览器完成授权…{' '}
                <Button
                  size="3xsmall"
                  mode="ghost"
                  variant="primary"
                  onClick={() => void openExternalUrl(oauthAuthUrl)}
                >
                  重新打开授权页
                </Button>
              </Alert>
            )}
            <Button
              size="small"
              variant="primary"
              mode="filled"
              disabled={busy}
              onClick={() => void startBrowserOAuth('gmail')}
            >
              {busy && oauthSessionId ? '等待授权回调…' : '使用 Google 账号授权登录'}
            </Button>
          </div>
        )}

        {tab === 'outlook' && (
          <div className="flex flex-col gap-3 rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-3">
            <p className="m-0 text-secondary text-text-sub-600">
              支持通过浏览器 OAuth 登录 Microsoft Graph，或继续使用原有的四段式批量导入（Graph / OAuth IMAP）。
            </p>
            <Select
              className={EMAIL_SELECT_ON_WEAK}
              label="默认通道"
              size="xsmall"
              value={msTransport}
              onChange={(value) => setMsTransport(value as MailTransport)}
              options={[
                { value: 'graph', label: 'Microsoft Graph' },
                { value: 'imap', label: 'OAuth IMAP' },
              ]}
            />
            <Input
              className={EMAIL_INPUT_ON_WEAK}
              inputSize="xsmall"
              label="Microsoft OAuth Client ID（可选）"
              value={oauthClientId}
              disabled={busy}
              onChange={(event) => setOauthClientId(event.target.value)}
              hint="若已在环境中配置 RACCOON_MICROSOFT_OAUTH_CLIENT_ID，此处可留空"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="small"
                variant="primary"
                mode="filled"
                disabled={busy}
                onClick={() => void startBrowserOAuth('microsoft')}
              >
                浏览器 OAuth 登录 (Graph)
              </Button>
              <Button
                size="small"
                variant="neutral"
                mode="stroke"
                disabled={busy}
                onClick={() => {
                  onClose()
                  onOpenOutlookImport()
                }}
              >
                四段式批量导入
              </Button>
            </div>
          </div>
        )}

        {tab === 'imap' && (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Select
                className={`min-w-[180px] flex-1 ${EMAIL_SELECT_ON_SURFACE}`}
                label="服务商预设"
                size="xsmall"
                value={preset}
                onChange={(value) => applyPreset(value as ImapPresetId)}
                options={IMAP_PRESET_OPTIONS.map((item) => ({
                  value: item.id,
                  label: item.label,
                }))}
              />
              <Checkbox
                label="批量导入多行"
                checked={bulkMode}
                onCheckedChange={(checked) => setBulkMode(checked === true)}
              />
            </div>

            {bulkMode ? (
              <Textarea
                className={EMAIL_INPUT_ON_SURFACE}
                label="批量邮箱资料"
                rows={5}
                value={bulkText}
                onChange={(event) => setBulkText(event.target.value)}
                placeholder="邮箱----密码 或 邮箱----密码----imapHost:993----smtpHost:465"
              />
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  className={EMAIL_INPUT_ON_SURFACE}
                  inputSize="xsmall"
                  label="邮箱地址"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@domain.com"
                />
                <Input
                  className={EMAIL_INPUT_ON_SURFACE}
                  inputSize="xsmall"
                  type="password"
                  label="密码 / 应用专用密码"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                className={EMAIL_INPUT_ON_SURFACE}
                inputSize="xsmall"
                label="IMAP 服务器"
                value={imapHost}
                onChange={(event) => setImapHost(event.target.value)}
              />
              <div className="flex items-end gap-2">
                <Input
                  className={`flex-1 ${EMAIL_INPUT_ON_SURFACE}`}
                  inputSize="xsmall"
                  label="IMAP 端口"
                  value={imapPort}
                  onChange={(event) => setImapPort(event.target.value)}
                />
                <Checkbox
                  label="SSL/TLS"
                  checked={imapSecure}
                  onCheckedChange={(checked) => setImapSecure(checked === true)}
                />
              </div>
              <Input
                className={EMAIL_INPUT_ON_SURFACE}
                inputSize="xsmall"
                label="SMTP 服务器（发信）"
                value={smtpHost}
                onChange={(event) => setSmtpHost(event.target.value)}
              />
              <div className="flex items-end gap-2">
                <Input
                  className={`flex-1 ${EMAIL_INPUT_ON_SURFACE}`}
                  inputSize="xsmall"
                  label="SMTP 端口"
                  value={smtpPort}
                  onChange={(event) => setSmtpPort(event.target.value)}
                />
                <Checkbox
                  label="SSL/TLS"
                  checked={smtpSecure}
                  onCheckedChange={(checked) => setSmtpSecure(checked === true)}
                />
              </div>
            </div>

            {testResult && (
              <Alert status="success" variant="lighter">
                {`连接成功：IMAP ${testResult.imapLatencyMs} ms${
                  testResult.smtpOk && testResult.smtpLatencyMs !== null
                    ? ` / SMTP ${testResult.smtpLatencyMs} ms`
                    : ''
                }`}
              </Alert>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 border-t border-stroke-soft-200 pt-2.5 sm:grid-cols-2">
          <Input
            className={EMAIL_INPUT_ON_SURFACE}
            inputSize="xsmall"
            label="所属分组（可选）"
            maxLength={64}
            value={group}
            onChange={(event) => setGroup(event.target.value)}
            placeholder="例如：主力个人 / Vinted 英国"
          />
          <div className="flex items-end pb-1">
            <Checkbox
              label="标记为常用置顶（收件箱默认靠前）"
              checked={pinned}
              onCheckedChange={(checked) => setPinned(checked === true)}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div>
            {tab === 'imap' && !bulkMode && (
              <Button
                size="small"
                mode="stroke"
                variant="neutral"
                disabled={busy || !email.trim() || !password || !imapHost.trim()}
                onClick={() => void handleTestConnection()}
              >
                测试连接
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button size="small" mode="stroke" variant="neutral" onClick={onClose}>
              取消
            </Button>
            {tab === 'imap' && (
              <Button
                size="small"
                variant="primary"
                mode="filled"
                disabled={
                  busy ||
                  (bulkMode ? !bulkText.trim() : !email.trim() || !password || !imapHost.trim())
                }
                onClick={() => void handleSaveImap()}
              >
                保存并接入
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
