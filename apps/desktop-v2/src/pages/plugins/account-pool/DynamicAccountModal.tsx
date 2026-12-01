import { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  DialogModal,
  IconButton,
  Input,
  Select,
  Switch,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import {
  explainTotpSecretError,
  validatePlatformAccountValues,
  type AccountEntityRecord,
  type AccountSaveResult,
  type FieldDefinition,
  type PlatformDefinition,
  type SharedEntityConflict,
} from '@nexus/plugin-contracts/account-pool'
import type { EntityRefRecord } from '@nexus/plugin-contracts/entity-ref'
import { CopyIcon, EyeIcon, EyeOffIcon } from '../../../shared/icons'
import { clip } from '../../../shared/lib/clipboard'
import { useNow } from '../../../shared/lib/useNow'
import { toast } from '../../../shared/model/toast'
import { EntityFormField, type LiveEntityResolution } from '../entity-ref'
import { computeTotpCodeSync } from './totpPreview'

function defaultFieldValue(field: FieldDefinition): unknown {
  if (field.type === 'boolean') return false
  if (field.type === 'multi_select') return []
  if (field.type === 'entity_ref') {
    return field.entityRefConfig?.cardinality === 'many' ? [] : null
  }
  return ''
}

function toDatetimeLocalValue(isoOrText: unknown): string {
  if (typeof isoOrText !== 'string' || !isoOrText.trim()) return ''
  const ms = Date.parse(isoOrText)
  if (Number.isNaN(ms)) return isoOrText
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function DynamicAccountModal({
  open,
  platforms,
  initialPlatformId,
  account,
  resolutions,
  occupancyByPointerKey,
  onSubmit,
  onClose,
}: {
  open: boolean
  platforms: readonly PlatformDefinition[]
  initialPlatformId: string | null
  account: AccountEntityRecord | null
  resolutions: Readonly<Record<string, LiveEntityResolution>>
  occupancyByPointerKey?: Readonly<Record<string, number>>
  onSubmit: (input: {
    id?: string
    platformId: string
    statusCode: string
    values: Record<string, unknown>
    expectedRevision?: string
    confirmSharedEntities: boolean
  }) => Promise<AccountSaveResult>
  onClose: () => void
}) {
  const nowMs = useNow(1000)
  const [platformId, setPlatformId] = useState<string>('')
  const [statusCode, setStatusCode] = useState<string>('')
  const [draftValues, setDraftValues] = useState<Record<string, unknown>>({})
  const [revealedSecretIds, setRevealedSecretIds] = useState<Set<string>>(new Set())
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [sharedConflicts, setSharedConflicts] = useState<SharedEntityConflict[] | null>(
    null,
  )
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const activePlatform =
    platforms.find((p) => p.id === platformId) ?? platforms[0] ?? null

  useEffect(() => {
    if (!open) return
    setSubmitError(null)
    setFieldErrors({})
    setSharedConflicts(null)
    setRevealedSecretIds(new Set())

    if (account) {
      const plat = platforms.find((p) => p.id === account.platformId) ?? null
      setPlatformId(account.platformId)
      setStatusCode(account.statusCode)
      const initial: Record<string, unknown> = {}
      if (plat) {
        for (const f of plat.fields) {
          if (f.type === 'totp') {
            // Never echo raw Base32 TOTP secret back into editable text; blank keeps existing secret
            initial[f.id] = ''
            continue
          }
          const val = account.values[f.id]
          if (f.type === 'datetime') {
            initial[f.id] = toDatetimeLocalValue(val)
          } else {
            initial[f.id] =
              val === null || val === undefined ? defaultFieldValue(f) : val
          }
        }
      }
      setDraftValues(initial)
    } else {
      const targetPlat =
        platforms.find((p) => p.id === initialPlatformId) ?? platforms[0] ?? null
      setPlatformId(targetPlat?.id ?? '')
      setStatusCode(targetPlat?.defaultStatusCode ?? '')
      const initial: Record<string, unknown> = {}
      if (targetPlat) {
        for (const f of targetPlat.fields) {
          initial[f.id] = defaultFieldValue(f)
        }
      }
      setDraftValues(initial)
    }
  }, [open, account, initialPlatformId, platforms])

  useEffect(() => {
    if (revealedSecretIds.size === 0) return
    const hideAll = () => setRevealedSecretIds(new Set())
    window.addEventListener('blur', hideAll)
    return () => window.removeEventListener('blur', hideAll)
  }, [revealedSecretIds])

  const switchPlatform = (nextPlatformId: string) => {
    const plat = platforms.find((p) => p.id === nextPlatformId)
    if (!plat) return
    setPlatformId(plat.id)
    setStatusCode(plat.defaultStatusCode)
    const initial: Record<string, unknown> = {}
    for (const f of plat.fields) {
      initial[f.id] = defaultFieldValue(f)
    }
    setDraftValues(initial)
    setFieldErrors({})
    setSharedConflicts(null)
    setSubmitError(null)
  }

  const updateValue = (fieldId: string, val: unknown) => {
    setDraftValues((prev) => ({ ...prev, [fieldId]: val }))
    setSharedConflicts(null)
    setSubmitError(null)
    setFieldErrors((prev) => {
      if (!prev[fieldId]) return prev
      const next = { ...prev }
      delete next[fieldId]
      return next
    })
  }

  const buildEffectiveRawValues = useMemo(() => {
    if (!activePlatform) return {}
    const merged: Record<string, unknown> = { ...draftValues }
    if (account) {
      for (const f of activePlatform.fields) {
        if (f.type !== 'totp') continue
        const rawDraft = draftValues[f.id]
        const draftStr = typeof rawDraft === 'string' ? rawDraft : ''
        const existingSeed = account.values[f.id]
        if (
          draftStr.trim() === '' &&
          typeof existingSeed === 'string' &&
          existingSeed.length > 0
        ) {
          merged[f.id] = existingSeed
        }
      }
    }
    return merged
  }, [activePlatform, draftValues, account])

  const save = async (confirmShared: boolean) => {
    if (!activePlatform || busy) return
    setSubmitError(null)
    const localValidation = validatePlatformAccountValues(
      activePlatform,
      buildEffectiveRawValues,
    )
    if (!localValidation.ok) {
      const nextErrors: Record<string, string> = {}
      for (const issue of localValidation.issues) {
        if (!nextErrors[issue.fieldId]) {
          nextErrors[issue.fieldId] = issue.message
        }
      }
      setFieldErrors(nextErrors)
      setSubmitError(
        localValidation.issues.length === 1
          ? localValidation.issues[0]!.message
          : `共有 ${localValidation.issues.length} 个字段需要修正，请查看下方红字提示`,
      )
      return
    }

    setFieldErrors({})
    setBusy(true)
    try {
      const res = await onSubmit({
        ...(account ? { id: account.id, expectedRevision: account.revision } : {}),
        platformId: activePlatform.id,
        statusCode: statusCode || activePlatform.defaultStatusCode,
        values: localValidation.values,
        confirmSharedEntities: confirmShared,
      })
      if (res.outcome === 'shared_entity_conflict') {
        setSharedConflicts(res.conflicts)
        return
      }
      onClose()
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '保存账号失败'
      setSubmitError(msg)
      // Highlight unique fields inline if duplicate error occurred
      if (msg.includes('已存在相同') && activePlatform.displayRule.uniqueFieldIds.length > 0) {
        const dupErrors: Record<string, string> = {}
        for (const fid of activePlatform.displayRule.uniqueFieldIds) {
          dupErrors[fid] = msg
        }
        setFieldErrors(dupErrors)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!activePlatform) return null

  return (
    <DialogModal
      open={open}
      size="lg"
      title={
        account ? `编辑 ${activePlatform.name} 账号` : `新建 ${activePlatform.name} 账号`
      }
      subtitle="账号凭据仅保存在本机插件私有目录；2FA 字段自动计算并展示 6 位动态验证码。"
      confirmLabel={
        sharedConflicts ? '确认共用并保存' : account ? '保存修改' : '创建账号'
      }
      confirmVariant="primary"
      cancelLabel="取消"
      isLoading={busy}
      bodyClassName="flex flex-col gap-4 py-inset"
      onCancel={() => {
        if (!busy) onClose()
      }}
      onClose={() => {
        if (!busy) onClose()
      }}
      onConfirm={() => void save(Boolean(sharedConflicts))}
    >
      {submitError && (
        <Alert status="error" variant="lighter" onClose={() => setSubmitError(null)}>
          {submitError}
        </Alert>
      )}

      {sharedConflicts && (
        <Alert status="warning" variant="lighter" title="检测到跨账号共用关联项">
          <div className="flex flex-col gap-1">
            {sharedConflicts.map((c) => (
              <span key={c.fieldId}>
                {`${c.fieldLabel}「${c.entityTitle}」已被 ${c.conflictingAccountTitles.join('、')} 使用。再次点击底部「确认共用并保存」可继续保存。`}
              </span>
            ))}
          </div>
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!account && platforms.length > 1 ? (
          <Select
            size="xsmall"
            label="所属平台"
            value={activePlatform.id}
            options={platforms.map((p) => ({ value: p.id, label: p.name }))}
            onChange={switchPlatform}
          />
        ) : (
          <Input
            inputSize="xsmall"
            label="所属平台"
            value={activePlatform.name}
            disabled
          />
        )}
        <Select
          size="xsmall"
          label="账号状态"
          value={statusCode || activePlatform.defaultStatusCode}
          options={activePlatform.statusOptions.map((s) => ({
            value: s.code,
            label: s.label,
          }))}
          onChange={setStatusCode}
        />
      </div>

      <div className="row-line flex flex-col gap-3.5 pt-4">
        {activePlatform.fields.map((field) => {
          const val = draftValues[field.id]
          const reqLabel = field.required ? `${field.label} *` : field.label
          const errMsg = fieldErrors[field.id]

          if (field.type === 'entity_ref') {
            const cfg = field.entityRefConfig
            return (
              <EntityFormField
                key={field.id}
                label={field.label}
                required={field.required}
                cardinality={cfg?.cardinality ?? 'one'}
                filter={cfg?.filter ?? null}
                value={val as EntityRefRecord | EntityRefRecord[] | null}
                resolutions={resolutions}
                occupancyByPointerKey={occupancyByPointerKey}
                disabled={busy}
                error={errMsg}
                onChange={(next) => updateValue(field.id, next)}
              />
            )
          }

          if (field.type === 'totp') {
            const typedStr = typeof val === 'string' ? val : ''
            const existingSeed =
              account && typeof account.values[field.id] === 'string'
                ? (account.values[field.id] as string)
                : ''
            const activeSeed = typedStr.trim() || existingSeed
            const liveOtp = activeSeed ? computeTotpCodeSync(activeSeed, nowMs) : null
            const liveInvalidMsg =
              typedStr.trim() && !liveOtp
                ? explainTotpSecretError(field.label, typedStr)
                : undefined

            return (
              <div
                key={field.id}
                className="flex flex-col gap-2 rounded-surface bg-bg-weak-50 p-3"
              >
                <Input
                  inputSize="xsmall"
                  secret
                  type="password"
                  label={
                    existingSeed && !typedStr.trim()
                      ? `${field.label}（已配置，留空保持不变）`
                      : reqLabel
                  }
                  placeholder={
                    existingSeed
                      ? '如需更换，请粘贴新的 Base32 密钥或 otpauth:// 链接'
                      : '粘贴 Base32 密钥（如 JBSWY3DPEHPK3PXP）或 otpauth:// 链接'
                  }
                  value={typedStr}
                  error={errMsg ?? liveInvalidMsg}
                  hint={
                    !liveOtp && !errMsg && !liveInvalidMsg
                      ? '填入后自动计算 6 位动态验证码，界面不会直接展示密钥原文'
                      : undefined
                  }
                  onChange={(e) => updateValue(field.id, e.target.value)}
                />

                {liveOtp && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-bg-white-0 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className="text-secondary text-text-sub-600">
                        {typedStr.trim() ? '实时动态码预览：' : '当前 OTP 动态码：'}
                      </span>
                      <span
                        data-totp-live-code={field.id}
                        className="mono text-ui font-medium text-text-strong-950 tabular-nums"
                      >
                        {liveOtp.formatted}
                      </span>
                      <Badge
                        size="small"
                        color={liveOtp.remainingSeconds <= 5 ? 'warning' : 'information'}
                      >
                        {`${liveOtp.remainingSeconds}s`}
                      </Badge>
                    </div>
                    <Button
                      size="3xsmall"
                      mode="stroke"
                      variant="neutral"
                      leftIcon={<CopyIcon className="size-3.5" />}
                      onClick={() => {
                        void clip.write(liveOtp.code).then(
                          () => toast.ok(`${field.label}动态码已复制`),
                          (cause) =>
                            toast.fail({ title: '复制动态码失败', detail: cause }),
                        )
                      }}
                    >
                      复制动态码
                    </Button>
                  </div>
                )}
              </div>
            )
          }

          if (field.type === 'secret') {
            const revealed = revealedSecretIds.has(field.id)
            return (
              <Input
                key={field.id}
                inputSize="xsmall"
                secret
                type={revealed ? 'text' : 'password'}
                label={reqLabel}
                placeholder={field.placeholder || `输入${field.label}`}
                value={typeof val === 'string' ? val : ''}
                error={errMsg}
                onChange={(e) => updateValue(field.id, e.target.value)}
                rightIcon={
                  <IconButton
                    size="3xsmall"
                    label={revealed ? '隐藏密码' : '显示密码'}
                    icon={
                      revealed ? (
                        <EyeOffIcon className="size-3.5" />
                      ) : (
                        <EyeIcon className="size-3.5" />
                      )
                    }
                    onClick={() =>
                      setRevealedSecretIds((prev) => {
                        const next = new Set(prev)
                        if (next.has(field.id)) next.delete(field.id)
                        else next.add(field.id)
                        return next
                      })
                    }
                  />
                }
              />
            )
          }

          if (field.type === 'textarea') {
            return (
              <Textarea
                key={field.id}
                rows={3}
                label={reqLabel}
                placeholder={field.placeholder || `输入${field.label}`}
                value={typeof val === 'string' ? val : ''}
                error={errMsg}
                onChange={(e) => updateValue(field.id, e.target.value)}
              />
            )
          }

          if (field.type === 'boolean') {
            return (
              <div
                key={field.id}
                className="flex items-center justify-between rounded-control bg-bg-weak-50 px-3 py-2"
              >
                <span className="text-field-label text-text-strong-950">
                  {reqLabel}
                </span>
                <Switch
                  checked={Boolean(val)}
                  aria-label={field.label}
                  onChange={(on) => updateValue(field.id, on)}
                />
              </div>
            )
          }

          if (field.type === 'select') {
            return (
              <Select
                key={field.id}
                size="xsmall"
                label={reqLabel}
                error={errMsg}
                value={typeof val === 'string' ? val : ''}
                options={[
                  ...(field.required ? [] : [{ value: '', label: '未选择' }]),
                  ...field.options.map((o) => ({ value: o.value, label: o.label })),
                ]}
                onChange={(v) => updateValue(field.id, v)}
              />
            )
          }

          if (field.type === 'multi_select') {
            const selectedArr = Array.isArray(val) ? (val as string[]) : []
            return (
              <div key={field.id} className="flex flex-col gap-1.5">
                <span className="text-field-label text-text-strong-950">
                  {reqLabel}
                </span>
                <div
                  className={`flex flex-wrap items-center gap-3 rounded-control bg-bg-weak-50 p-2.5 ${
                    errMsg ? 'border border-error-base' : ''
                  }`}
                >
                  {field.options.map((opt) => {
                    const checked = selectedArr.includes(opt.value)
                    return (
                      <Checkbox
                        key={opt.value}
                        checked={checked}
                        label={opt.label}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...selectedArr, opt.value]
                            : selectedArr.filter((v) => v !== opt.value)
                          updateValue(field.id, next)
                        }}
                      />
                    )
                  })}
                </div>
                {errMsg && (
                  <p className="m-0 text-secondary text-error-text">{errMsg}</p>
                )}
              </div>
            )
          }

          return (
            <Input
              key={field.id}
              inputSize="xsmall"
              technical={field.type === 'url'}
              type={field.type === 'datetime' ? 'datetime-local' : 'text'}
              inputMode={field.type === 'number' ? 'decimal' : undefined}
              label={reqLabel}
              placeholder={
                field.placeholder ||
                (field.type === 'url'
                  ? 'https://example.com'
                  : field.semanticHint === 'email'
                    ? 'name@example.com'
                    : '')
              }
              rightAddon={field.type === 'number' ? (field.unit ?? undefined) : undefined}
              value={typeof val === 'string' ? val : ''}
              error={errMsg}
              onChange={(e) => updateValue(field.id, e.target.value)}
            />
          )
        })}
      </div>
    </DialogModal>
  )
}
