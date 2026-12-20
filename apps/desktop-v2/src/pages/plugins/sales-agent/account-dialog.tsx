import { useEffect, useMemo, useState } from 'react'
import { Input, Select, Textarea } from '@proxyshard/shardx-ui-kit'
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
  bindAccount,
  defaultSiteForPlatform,
  FALLBACK_SITES,
  getAccount,
  saveAccount,
  sitesForPlatform,
  unbindAccount,
  type AccountStatus,
  type AgentAccountDetail,
  type LoginMethod,
  type SiteSpec,
} from './accounts-api'
import { agentError, type AgentTarget } from './api'

const NONE_VALUE = '__none__'

const LOGIN_METHOD_OPTIONS: { value: LoginMethod; label: string }[] = [
  { value: 'email', label: '邮箱' },
  { value: 'google', label: 'Google' },
  { value: 'apple', label: 'Apple' },
  { value: 'facebook', label: 'Facebook' },
]

const STATUS_OPTIONS: { value: AccountStatus; label: string }[] = [
  { value: 'unknown', label: '待核对' },
  { value: 'active', label: '正常' },
  { value: 'pending', label: '审核中' },
  { value: 'limited', label: '受限' },
  { value: 'blocked', label: '已封禁' },
]

export function AccountDialog({
  open,
  connectionId,
  accountId,
  siteCatalog = FALLBACK_SITES,
  targets,
  onClose,
  onSaved,
}: {
  open: boolean
  connectionId: string
  accountId: string | null
  siteCatalog?: readonly SiteSpec[]
  targets: readonly AgentTarget[]
  onClose: () => void
  onSaved: (detail: AgentAccountDetail) => void
}) {
  const isEdit = Boolean(accountId)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | undefined>()
  const [initialWindowId, setInitialWindowId] = useState<string | null>(null)

  const [platformId, setPlatformId] = useState('vinted')
  const [siteCode, setSiteCode] = useState('US')
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('email')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [phone, setPhone] = useState('')
  const [emailOtpUrl, setEmailOtpUrl] = useState('')
  const [smsOtpUrl, setSmsOtpUrl] = useState('')
  const [status, setStatus] = useState<AccountStatus>('unknown')
  const [homepageUrl, setHomepageUrl] = useState('')
  const [note, setNote] = useState('')
  const [windowId, setWindowId] = useState<string>(NONE_VALUE)

  const siteOptions = useMemo(
    () => sitesForPlatform(platformId, siteCatalog),
    [platformId, siteCatalog],
  )

  const profileOptions = useMemo(
    () => [
      { value: NONE_VALUE, label: '暂不绑定' },
      ...targets.map((t) => ({
        value: t.id,
        label: `${t.name || t.id.slice(0, 8)}${t.account && t.account.id !== accountId ? '（已绑定其他）' : ''}`,
      })),
    ],
    [targets, accountId],
  )

  useEffect(() => {
    if (!open) return
    let active = true
    setError(null)
    if (!accountId) {
      setPlatformId('vinted')
      setSiteCode('US')
      setLoginMethod('email')
      setAccount('')
      setPassword('')
      setPhone('')
      setEmailOtpUrl('')
      setSmsOtpUrl('')
      setStatus('unknown')
      setHomepageUrl('')
      setNote('')
      setWindowId(NONE_VALUE)
      setExpectedUpdatedAt(undefined)
      setInitialWindowId(null)
      setLoading(false)
      return
    }
    setLoading(true)
    void getAccount(accountId)
      .then((detail) => {
        if (!active) return
        setPlatformId(detail.platformId || 'vinted')
        setSiteCode(detail.siteCode || defaultSiteForPlatform(detail.platformId))
        setLoginMethod(detail.loginMethod)
        setAccount(detail.account)
        setPassword(detail.password)
        setPhone(detail.phone)
        setEmailOtpUrl(detail.emailOtpUrl)
        setSmsOtpUrl(detail.smsOtpUrl)
        setStatus(detail.status)
        setHomepageUrl(detail.homepageUrl)
        setNote(detail.note)
        setWindowId(detail.windowId || NONE_VALUE)
        setInitialWindowId(detail.windowId)
        setExpectedUpdatedAt(detail.updatedAt)
      })
      .catch((cause) => {
        if (active) setError(agentError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, accountId])

  function handlePlatformChange(nextPlatform: string) {
    setPlatformId(nextPlatform)
    const nextSites = sitesForPlatform(nextPlatform, siteCatalog)
    if (!nextSites.some((s) => s.code === siteCode)) {
      setSiteCode(nextSites[0]?.code ?? defaultSiteForPlatform(nextPlatform))
    }
  }

  async function handleSubmit() {
    if (saving || loading) return
    if (!account.trim()) {
      setError('请填写账号。')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const saved = await saveAccount(connectionId, {
        id: accountId ?? undefined,
        expectedUpdatedAt,
        platformId,
        siteCode,
        loginMethod,
        account: account.trim(),
        password,
        phone: phone.trim(),
        emailOtpUrl: emailOtpUrl.trim(),
        smsOtpUrl: smsOtpUrl.trim(),
        status,
        homepageUrl: homepageUrl.trim(),
        note: note.trim(),
      })
      const nextWindow = windowId === NONE_VALUE ? null : windowId
      if (initialWindowId && initialWindowId !== nextWindow) {
        await unbindAccount(initialWindowId)
      }
      if (nextWindow && nextWindow !== initialWindowId) {
        await bindAccount(connectionId, saved.id, nextWindow)
      }
      const finalDetail =
        nextWindow !== initialWindowId ? await getAccount(saved.id) : saved
      onSaved(finalDetail)
      onClose()
    } catch (cause) {
      setError(agentError(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onClose()
      }}
    >
      <DialogContent className="sales-agent-dialog max-w-[540px]" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑账号' : '新建账号'}</DialogTitle>
        </DialogHeader>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="grid max-h-[65vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="acct-platform">平台</FieldLabel>
            <Select
              size="xsmall"
              aria-label="平台"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={platformId}
              disabled={loading || saving}
              options={ACCOUNT_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))}
              onChange={handlePlatformChange}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-site">站点</FieldLabel>
            <Select
              size="xsmall"
              aria-label="站点"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={siteCode}
              disabled={loading || saving}
              options={siteOptions.map((s) => ({ value: s.code, label: s.label }))}
              onChange={setSiteCode}
            />
          </Field>

          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="acct-name">账号</FieldLabel>
            <Input
              id="acct-name"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={account}
              disabled={loading || saving}
              placeholder="邮箱或用户名"
              onChange={(e) => setAccount(e.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-login-method">登录方式</FieldLabel>
            <Select
              size="xsmall"
              aria-label="登录方式"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={loginMethod}
              disabled={loading || saving}
              options={LOGIN_METHOD_OPTIONS}
              onChange={(v) => setLoginMethod(v as LoginMethod)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-status">状态</FieldLabel>
            <Select
              size="xsmall"
              aria-label="状态"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={status}
              disabled={loading || saving}
              options={STATUS_OPTIONS}
              onChange={(v) => setStatus(v as AccountStatus)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-password">密码</FieldLabel>
            <Input
              id="acct-password"
              type="password"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={password}
              disabled={loading || saving}
              placeholder="选填"
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-phone">手机号</FieldLabel>
            <Input
              id="acct-phone"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={phone}
              disabled={loading || saving}
              placeholder="选填"
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>

          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="acct-window">绑定 Profile</FieldLabel>
            <Select
              size="xsmall"
              aria-label="绑定 Profile"
              className={`w-full ${SELECT_CONTROL_CLASS}`}
              value={windowId}
              disabled={loading || saving}
              options={profileOptions}
              onChange={setWindowId}
            />
          </Field>

          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="acct-homepage">主页链接</FieldLabel>
            <Input
              id="acct-homepage"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={homepageUrl}
              disabled={loading || saving}
              placeholder="选填"
              onChange={(e) => setHomepageUrl(e.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-email-otp">邮箱接码链接</FieldLabel>
            <Input
              id="acct-email-otp"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={emailOtpUrl}
              disabled={loading || saving}
              placeholder="选填"
              onChange={(e) => setEmailOtpUrl(e.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="acct-sms-otp">短信接码链接</FieldLabel>
            <Input
              id="acct-sms-otp"
              inputSize="xsmall"
              className={FIELD_CONTROL_CLASS}
              value={smsOtpUrl}
              disabled={loading || saving}
              placeholder="选填"
              onChange={(e) => setSmsOtpUrl(e.target.value)}
            />
          </Field>

          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="acct-note">备注</FieldLabel>
            <Textarea
              id="acct-note"
              rows={2}
              className={FIELD_CONTROL_CLASS}
              value={note}
              disabled={loading || saving}
              placeholder="选填"
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </div>

        <DialogFooter>
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className={OUTLINE_BUTTON_CLASS}
              disabled={saving}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={loading || saving}
              onClick={() => void handleSubmit()}
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
