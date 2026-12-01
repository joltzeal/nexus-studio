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
} from '@proxyshard/shardx-ui-kit'
import {
  isSecretFieldType,
  isUniqueEligibleFieldType,
  type AccountFieldType,
  type FieldDefinition,
  type PlatformDefinition,
  type PlatformIconKey,
  type PlatformInput,
  type PlatformStatusOption,
  type SelectOptionDefinition,
  type SharePolicy,
} from '@nexus/plugin-contracts/account-pool'
import type { SemanticTone } from '@nexus/plugin-contracts/entity-ref'
import {
  AddIcon,
  CloseIcon,
  DeleteIcon,
  SortAscIcon,
  SortDescIcon,
} from '../../../shared/icons'
import { usePluginCatalog } from '../../../raccoon/plugins/catalog'
import { badgeColorForTone } from '../../../raccoon/plugins/entity-ref/tone'
import {
  discoverEntitySources,
  type DiscoveredEntitySource,
} from '../entity-ref'

const FIELD_TYPE_OPTIONS: Array<{ value: AccountFieldType; label: string }> = [
  { value: 'text', label: '文本（账号 / 邮箱 / 手机等）' },
  { value: 'secret', label: '密码 / 敏感凭据（掩码隐藏）' },
  { value: 'totp', label: '2FA 二步验证（自动显示 OTP 动态码）' },
  { value: 'entity_ref', label: '跨插件关联（代理池 / 虚拟卡等）' },
  { value: 'select', label: '下拉单选' },
  { value: 'multi_select', label: '多选标签' },
  { value: 'url', label: '网址链接' },
  { value: 'number', label: '数字 / 金额' },
  { value: 'boolean', label: '开关（是 / 否）' },
  { value: 'textarea', label: '多行备注' },
  { value: 'datetime', label: '日期时间' },
]

const TONE_OPTIONS: Array<{ value: SemanticTone; label: string }> = [
  { value: 'info', label: '蓝色（信息）' },
  { value: 'success', label: '绿色（正常/成功）' },
  { value: 'warning', label: '橙色（提醒/待处理）' },
  { value: 'danger', label: '红色（异常/封禁）' },
  { value: 'neutral', label: '灰色（默认）' },
]

const ICON_OPTIONS: Array<{ value: PlatformIconKey; label: string }> = [
  { value: 'globe', label: '网站 / 平台' },
  { value: 'store', label: '电商 / 店铺' },
  { value: 'user', label: '个人账号' },
  { value: 'mail', label: '邮箱服务' },
  { value: 'key', label: '开发者 / 密钥' },
  { value: 'shield', label: '安全 / 金融' },
  { value: 'layers', label: '业务矩阵' },
  { value: 'tag', label: '通用分类' },
]

const SHARE_POLICY_OPTIONS: Array<{ value: SharePolicy; label: string }> = [
  { value: 'allow', label: '允许多个账号共用同一关联项' },
  { value: 'warn', label: '共用时弹窗提醒确认' },
  { value: 'exclusive', label: '严格独占（禁止多账号共用）' },
]

interface QuickFieldTemplate {
  buttonLabel: string
  label: string
  type: AccountFieldType
  required: boolean
  unique?: boolean
  emailValidation?: boolean
  placeholder?: string
}

const QUICK_FIELD_TEMPLATES: readonly QuickFieldTemplate[] = [
  {
    buttonLabel: '账号/用户名',
    label: '账号',
    type: 'text',
    required: true,
    unique: true,
    placeholder: '输入登录账号或用户名',
  },
  {
    buttonLabel: '邮箱',
    label: '邮箱',
    type: 'text',
    required: true,
    unique: true,
    emailValidation: true,
    placeholder: 'name@example.com',
  },
  {
    buttonLabel: '密码',
    label: '密码',
    type: 'secret',
    required: true,
    placeholder: '输入登录密码',
  },
  {
    buttonLabel: '2FA 动态码',
    label: '2FA 验证码',
    type: 'totp',
    required: false,
    placeholder: '粘贴 Base32 密钥或 otpauth:// 链接',
  },
  {
    buttonLabel: '跨插件关联',
    label: '关联代理/卡片',
    type: 'entity_ref',
    required: false,
  },
  {
    buttonLabel: '手机号',
    label: '手机号',
    type: 'text',
    required: false,
    placeholder: '输入绑定手机号',
  },
  {
    buttonLabel: '下拉单选',
    label: '账号类型',
    type: 'select',
    required: false,
  },
  {
    buttonLabel: '备注',
    label: '备注',
    type: 'textarea',
    required: false,
    placeholder: '选填备注信息',
  },
]

function newUuid(): string {
  return crypto.randomUUID()
}

function generatePlatformSlug(name: string, existingSlug?: string): string {
  if (existingSlug && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(existingSlug)) {
    return existingSlug
  }
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii
  return `plat-${Math.random().toString(36).slice(2, 8)}`
}

function generateFieldKey(index: number, usedKeys: Set<string>): string {
  let n = index
  while (usedKeys.has(`field_${n}`)) n += 1
  const key = `field_${n}`
  usedKeys.add(key)
  return key
}

function generateOptionValue(label: string, existing: readonly SelectOptionDefinition[]): string {
  const used = new Set(existing.map((o) => o.value))
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || `opt_${existing.length + 1}`
  if (!used.has(base)) return base
  let seq = 2
  while (used.has(`${base}_${seq}`)) seq += 1
  return `${base}_${seq}`
}

function createFieldFromTemplate(
  tpl: QuickFieldTemplate,
  existingFields: readonly FieldDefinition[],
): FieldDefinition {
  const usedKeys = new Set(existingFields.map((f) => f.key.toLowerCase()))
  const usedLabels = new Set(existingFields.map((f) => f.label))
  let finalLabel = tpl.label
  let suffix = 2
  while (usedLabels.has(finalLabel)) {
    finalLabel = `${tpl.label} ${suffix}`
    suffix += 1
  }

  return {
    id: newUuid(),
    key: generateFieldKey(existingFields.length + 1, usedKeys),
    label: finalLabel,
    type: tpl.type,
    required: tpl.required,
    placeholder: tpl.placeholder ?? '',
    copyable: true,
    semanticHint: tpl.emailValidation
      ? 'email'
      : tpl.type === 'totp'
        ? 'totp_seed'
        : tpl.type === 'secret'
          ? 'login_secret'
          : 'none',
    pattern: null,
    unit: null,
    options:
      tpl.type === 'select' || tpl.type === 'multi_select'
        ? [
            { value: 'opt_1', label: '个人号', tone: 'info' },
            { value: 'opt_2', label: '企业号', tone: 'success' },
          ]
        : [],
    entityRefConfig:
      tpl.type === 'entity_ref'
        ? {
            cardinality: 'one',
            filter: { capabilities: [], entityTypes: [] },
            sharePolicy: 'allow',
          }
        : null,
  }
}

interface FieldInlineErrors {
  label?: string
  options?: string
  pattern?: string
}

export function PlatformSchemaModal({
  open,
  platform,
  accountCount = 0,
  onSave,
  onDeletePlatform,
  onClose,
}: {
  open: boolean
  platform: PlatformDefinition | null
  accountCount?: number
  onSave: (input: PlatformInput) => Promise<void>
  onDeletePlatform?: (platformId: string) => void
  onClose: () => void
}) {
  const plugins = usePluginCatalog((s) => s.plugins)
  const [entitySources, setEntitySources] = useState<DiscoveredEntitySource[]>([])

  const [name, setName] = useState('')
  const [iconKey, setIconKey] = useState<PlatformIconKey>('globe')
  const [accentTone, setAccentTone] = useState<SemanticTone>('info')
  const [fields, setFields] = useState<FieldDefinition[]>([])
  const [titleFieldId, setTitleFieldId] = useState('')
  const [subtitleFieldId, setSubtitleFieldId] = useState<string>('')
  const [uniqueFieldIds, setUniqueFieldIds] = useState<string[]>([])
  const [statusOptions, setStatusOptions] = useState<PlatformStatusOption[]>([])
  const [defaultStatusCode, setDefaultStatusCode] = useState('active')
  const [confirmRemovedFieldIds, setConfirmRemovedFieldIds] = useState<string[]>([])
  const [optionDraftByField, setOptionDraftByField] = useState<Record<string, string>>({})

  const [nameError, setNameError] = useState<string | undefined>(undefined)
  const [fieldErrors, setFieldErrors] = useState<Record<string, FieldInlineErrors>>({})
  const [statusError, setStatusError] = useState<string | undefined>(undefined)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    void discoverEntitySources(plugins).then(setEntitySources).catch(() => {})
  }, [open, plugins])

  useEffect(() => {
    if (!open) return
    setNameError(undefined)
    setFieldErrors({})
    setStatusError(undefined)
    setSubmitError(null)
    setConfirmRemovedFieldIds([])
    setOptionDraftByField({})

    if (platform) {
      setName(platform.name)
      setIconKey(platform.iconKey)
      setAccentTone(platform.accentTone)
      setFields(structuredClone(platform.fields))
      setTitleFieldId(platform.displayRule.titleFieldId)
      setSubtitleFieldId(platform.displayRule.subtitleFieldId ?? '')
      setUniqueFieldIds([...platform.displayRule.uniqueFieldIds])
      setStatusOptions(structuredClone(platform.statusOptions))
      setDefaultStatusCode(platform.defaultStatusCode)
    } else {
      const fAccount = createFieldFromTemplate(QUICK_FIELD_TEMPLATES[0]!, [])
      const fPassword = createFieldFromTemplate(QUICK_FIELD_TEMPLATES[2]!, [fAccount])
      setName('')
      setIconKey('globe')
      setAccentTone('info')
      setFields([fAccount, fPassword])
      setTitleFieldId(fAccount.id)
      setSubtitleFieldId('')
      setUniqueFieldIds([fAccount.id])
      setStatusOptions([
        { code: 'active', label: '正常', tone: 'success' },
        { code: 'pending', label: '待验证', tone: 'warning' },
        { code: 'blocked', label: '受限/封禁', tone: 'danger' },
      ])
      setDefaultStatusCode('active')
    }
  }, [open, platform])

  const discoveredEntityTypes = useMemo(
    () =>
      Array.from(
        new Map(
          entitySources.map((src) => [
            src.descriptor.entityType,
            `${src.pluginName} / ${src.descriptor.label}`,
          ]),
        ).entries(),
      ),
    [entitySources],
  )

  const clearFieldError = (fieldId: string) => {
    setFieldErrors((prev) => {
      if (!prev[fieldId]) return prev
      const next = { ...prev }
      delete next[fieldId]
      return next
    })
  }

  const updateField = (fieldId: string, patch: Partial<FieldDefinition>) => {
    clearFieldError(fieldId)
    setFields((current) =>
      current.map((field) => {
        if (field.id !== fieldId) return field
        const next: FieldDefinition = { ...field, ...patch }

        if (next.type === 'entity_ref' && !next.entityRefConfig) {
          next.entityRefConfig = {
            cardinality: 'one',
            filter: { capabilities: [], entityTypes: [] },
            sharePolicy: 'allow',
          }
        }
        if (
          (next.type === 'select' || next.type === 'multi_select') &&
          next.options.length === 0
        ) {
          next.options = [
            { value: 'opt_1', label: '选项 1', tone: 'neutral' },
            { value: 'opt_2', label: '选项 2', tone: 'info' },
          ]
        }
        if (next.type === 'totp') {
          next.semanticHint = 'totp_seed'
        } else if (next.type === 'secret') {
          next.semanticHint = 'login_secret'
        } else if (next.type !== 'text' && next.semanticHint === 'email') {
          next.semanticHint = 'none'
        }

        if (isSecretFieldType(next.type)) {
          setUniqueFieldIds((ids) => ids.filter((id) => id !== fieldId))
          if (subtitleFieldId === fieldId) setSubtitleFieldId('')
          if (titleFieldId === fieldId) {
            const fallback = current.find(
              (f) => f.id !== fieldId && !isSecretFieldType(f.type),
            )
            if (fallback) setTitleFieldId(fallback.id)
          }
        }
        if (!isUniqueEligibleFieldType(next.type)) {
          setUniqueFieldIds((ids) => ids.filter((id) => id !== fieldId))
        }
        return next
      }),
    )
  }

  const appendTemplateField = (tpl: QuickFieldTemplate) => {
    setSubmitError(null)
    setFields((current) => {
      const created = createFieldFromTemplate(tpl, current)
      if (tpl.unique && isUniqueEligibleFieldType(created.type)) {
        setUniqueFieldIds((ids) => (ids.includes(created.id) ? ids : [...ids, created.id]))
      }
      if (
        !isSecretFieldType(created.type) &&
        !current.some((f) => f.id === titleFieldId && !isSecretFieldType(f.type))
      ) {
        setTitleFieldId(created.id)
      }
      return [...current, created]
    })
  }

  const moveField = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= fields.length) return
    setFields((current) => {
      const copy = [...current]
      const temp = copy[index]!
      copy[index] = copy[target]!
      copy[target] = temp
      return copy
    })
  }

  const removeField = (fieldId: string) => {
    if (fields.length <= 1) return
    const remaining = fields.filter((f) => f.id !== fieldId)
    setFields(remaining)
    clearFieldError(fieldId)
    if (titleFieldId === fieldId) {
      const nextCandidate = remaining.find((f) => !isSecretFieldType(f.type))
      setTitleFieldId(nextCandidate?.id ?? remaining[0]!.id)
    }
    if (subtitleFieldId === fieldId) setSubtitleFieldId('')
    setUniqueFieldIds((ids) => ids.filter((id) => id !== fieldId))
    if (platform?.fields.some((f) => f.id === fieldId)) {
      setConfirmRemovedFieldIds((ids) =>
        ids.includes(fieldId) ? ids : [...ids, fieldId],
      )
    }
  }

  const addSelectOption = (field: FieldDefinition) => {
    const rawLabel = (optionDraftByField[field.id] ?? '').trim()
    if (!rawLabel) return
    if (field.options.some((o) => o.label === rawLabel)) {
      setFieldErrors((prev) => ({
        ...prev,
        [field.id]: { ...prev[field.id], options: `选项「${rawLabel}」已存在` },
      }))
      return
    }
    const nextOption: SelectOptionDefinition = {
      value: generateOptionValue(rawLabel, field.options),
      label: rawLabel,
      tone: 'neutral',
    }
    updateField(field.id, { options: [...field.options, nextOption] })
    setOptionDraftByField((prev) => ({ ...prev, [field.id]: '' }))
  }

  const removeSelectOption = (field: FieldDefinition, optValue: string) => {
    updateField(field.id, {
      options: field.options.filter((o) => o.value !== optValue),
    })
  }

  const nonSecretFields = fields.filter((f) => !isSecretFieldType(f.type))

  const handleSubmit = async () => {
    if (busy) return
    setNameError(undefined)
    setFieldErrors({})
    setStatusError(undefined)
    setSubmitError(null)

    let hasInvalid = false
    const trimmedName = name.trim()
    if (!trimmedName) {
      setNameError('请填写平台名称（例如：Amazon UK、TikTok、PayPal）')
      hasInvalid = true
    } else if (trimmedName.length > 64) {
      setNameError('平台名称最多不超过 64 个字符')
      hasInvalid = true
    }

    const nextFieldErrors: Record<string, FieldInlineErrors> = {}
    const seenLabels = new Set<string>()
    for (const f of fields) {
      const fErr: FieldInlineErrors = {}
      const cleanLabel = f.label.trim()
      if (!cleanLabel) {
        fErr.label = '请填写字段名称（如：邮箱、密码、2FA 验证码）'
      } else if (seenLabels.has(cleanLabel.toLowerCase())) {
        fErr.label = `字段名称「${cleanLabel}」重复，请区分命名`
      } else {
        seenLabels.add(cleanLabel.toLowerCase())
      }

      if (
        (f.type === 'select' || f.type === 'multi_select') &&
        f.options.length === 0
      ) {
        fErr.options = '下拉/多选字段请至少添加 1 个可选项'
      }

      if (f.pattern && f.pattern.trim()) {
        try {
          new RegExp(f.pattern.trim(), 'u')
        } catch {
          fErr.pattern = '正则表达式语法有误，请检查括号与转义符'
        }
      }

      if (fErr.label || fErr.options || fErr.pattern) {
        nextFieldErrors[f.id] = fErr
        hasInvalid = true
      }
    }
    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors)
    }

    if (nonSecretFields.length === 0) {
      setSubmitError(
        '平台至少需要包含 1 个非密码/非 2FA 字段（如账号、邮箱或手机号），用于列表展示账号标题。',
      )
      hasInvalid = true
    }

    const cleanStatuses = statusOptions.map((s, idx) => ({
      code:
        s.code && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(s.code)
          ? s.code
          : `state_${idx + 1}`,
      label: s.label.trim(),
      tone: s.tone,
    }))
    if (cleanStatuses.some((s) => !s.label)) {
      setStatusError('请为每个账号状态填写显示名称')
      hasInvalid = true
    }
    const statusLabelSet = new Set<string>()
    for (const st of cleanStatuses) {
      if (st.label && statusLabelSet.has(st.label.toLowerCase())) {
        setStatusError(`账号状态名称「${st.label}」存在重复`)
        hasInvalid = true
        break
      }
      statusLabelSet.add(st.label.toLowerCase())
    }

    if (hasInvalid) return

    const usedKeys = new Set<string>()
    const preparedFields: FieldDefinition[] = fields.map((f, idx) => {
      const candidateKey = f.key.trim()
      const validKey =
        candidateKey &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(candidateKey) &&
        !usedKeys.has(candidateKey.toLowerCase())
          ? candidateKey
          : generateFieldKey(idx + 1, usedKeys)
      usedKeys.add(validKey.toLowerCase())
      return {
        ...f,
        key: validKey,
        label: f.label.trim(),
      }
    })

    const effectiveTitleId = nonSecretFields.some((f) => f.id === titleFieldId)
      ? titleFieldId
      : nonSecretFields[0]!.id
    const effectiveSummaryIds = preparedFields
      .filter((f) => !isSecretFieldType(f.type) && f.type !== 'entity_ref')
      .map((f) => f.id)
      .slice(0, 6)
    const effectiveDefaultStatus = cleanStatuses.some(
      (s) => s.code === defaultStatusCode,
    )
      ? defaultStatusCode
      : cleanStatuses[0]!.code

    setBusy(true)
    try {
      await onSave({
        ...(platform ? { id: platform.id, expectedRevision: platform.revision } : {}),
        slug: generatePlatformSlug(trimmedName, platform?.slug),
        name: trimmedName,
        iconKey,
        accentTone,
        fields: preparedFields,
        displayRule: {
          titleFieldId: effectiveTitleId,
          subtitleFieldId:
            subtitleFieldId &&
            subtitleFieldId !== effectiveTitleId &&
            nonSecretFields.some((f) => f.id === subtitleFieldId)
              ? subtitleFieldId
              : null,
          uniqueFieldIds: uniqueFieldIds.filter((id) =>
            preparedFields.some((f) => f.id === id && isUniqueEligibleFieldType(f.type)),
          ),
          summaryFieldIds: effectiveSummaryIds,
        },
        statusOptions: cleanStatuses,
        defaultStatusCode: effectiveDefaultStatus,
        confirmRemovedFieldIds,
      })
      onClose()
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : '保存平台失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      size="lg"
      maxWidthClassName="max-w-[860px]"
      title={platform ? `编辑平台配置 / ${platform.name}` : '创建平台'}
      subtitle="自由组合该平台的字段结构（如账号、密码、2FA 动态验证码、跨插件关联代理或虚拟卡），保存后立即生成专属表格与表单。"
      confirmLabel={platform ? '保存平台修改' : '完成创建平台'}
      cancelLabel="取消"
      isLoading={busy}
      footerNote={
        platform
          ? `该平台当前已有 ${accountCount} 个账号；调整字段名称或顺序不会丢失已有数据`
          : `已配置 ${fields.length} 个字段`
      }
      bodyClassName="flex flex-col gap-5 py-inset"
      onCancel={() => {
        if (!busy) onClose()
      }}
      onClose={() => {
        if (!busy) onClose()
      }}
      onConfirm={() => void handleSubmit()}
    >
      {submitError && (
        <Alert status="error" variant="lighter" onClose={() => setSubmitError(null)}>
          {submitError}
        </Alert>
      )}

      {/* 第 1 步：平台基本信息 */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-section-title text-text-strong-950">
            1. 平台基本信息
          </span>
          {name.trim() && (
            <Badge size="small" color={badgeColorForTone(accentTone)}>
              {`预览：${name.trim()}`}
            </Badge>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            autoFocus={!platform}
            inputSize="xsmall"
            label="平台名称 *"
            placeholder="例如：Amazon UK / TikTok / 独立站"
            value={name}
            error={nameError}
            onChange={(e) => {
              setName(e.target.value)
              if (nameError) setNameError(undefined)
            }}
          />
          <Select
            size="xsmall"
            label="平台图标"
            value={iconKey}
            options={ICON_OPTIONS}
            onChange={(v) => setIconKey(v as PlatformIconKey)}
          />
          <Select
            size="xsmall"
            label="平台标签配色"
            value={accentTone}
            options={TONE_OPTIONS}
            onChange={(v) => setAccentTone(v as SemanticTone)}
          />
        </div>
      </section>

      {/* 第 2 步：字段结构设计 */}
      <section className="row-line flex flex-col gap-3 pt-4">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="text-section-title text-text-strong-950">
                {`2. 平台账号字段 (${fields.length})`}
              </span>
              <span className="text-secondary text-text-sub-600">
                点击下方常用项可快速添加字段，每个字段的名称、类型和校验规则均可自由修改
              </span>
            </div>
            <Button
              size="2xsmall"
              mode="stroke"
              variant="neutral"
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={() =>
                appendTemplateField({
                  buttonLabel: '空白字段',
                  label: `自定义字段 ${fields.length + 1}`,
                  type: 'text',
                  required: false,
                })
              }
            >
              添加空白字段
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 rounded-tile bg-bg-weak-50 p-2.5">
            <span className="mr-1 text-micro text-text-soft-400">快速添加：</span>
            {QUICK_FIELD_TEMPLATES.map((tpl) => (
              <Button
                key={tpl.buttonLabel}
                size="3xsmall"
                mode="stroke"
                variant="neutral"
                leftIcon={<AddIcon className="size-3.5" />}
                onClick={() => appendTemplateField(tpl)}
              >
                {tpl.buttonLabel}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          {fields.map((field, idx) => {
            const existingInOriginal = Boolean(
              platform?.fields.some((orig) => orig.id === field.id),
            )
            const typeLocked = existingInOriginal && accountCount > 0
            const isTitleField = titleFieldId === field.id && !isSecretFieldType(field.type)
            const fErr = fieldErrors[field.id]

            return (
              <div
                key={field.id}
                data-platform-field-row={idx}
                className="flex flex-col gap-3 rounded-tile bg-bg-weak-50 p-3.5"
              >
                {/* 字段卡片顶栏：序号、主列标记、排序与删除 */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge size="small" color="gray">
                      {`字段 #${idx + 1}`}
                    </Badge>
                    {isTitleField ? (
                      <Badge size="small" color="information">
                        列表主账号列
                      </Badge>
                    ) : !isSecretFieldType(field.type) ? (
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        onClick={() => setTitleFieldId(field.id)}
                      >
                        设为主账号列
                      </Button>
                    ) : (
                      <span className="text-micro text-text-soft-400">
                        敏感字段自动隐藏明文
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <IconButton
                      size="3xsmall"
                      label={`上移字段 ${field.label || idx + 1}`}
                      disabled={idx === 0}
                      icon={<SortAscIcon className="size-3.5" />}
                      onClick={() => moveField(idx, -1)}
                    />
                    <IconButton
                      size="3xsmall"
                      label={`下移字段 ${field.label || idx + 1}`}
                      disabled={idx === fields.length - 1}
                      icon={<SortDescIcon className="size-3.5" />}
                      onClick={() => moveField(idx, 1)}
                    />
                    <IconButton
                      size="3xsmall"
                      label={`删除字段 ${field.label || idx + 1}`}
                      disabled={fields.length <= 1}
                      icon={<DeleteIcon className="size-3.5" />}
                      onClick={() => removeField(field.id)}
                    />
                  </div>
                </div>

                {/* 核心配置：字段名称 + 输入类型 */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    inputSize="xsmall"
                    label="字段名称 *"
                    placeholder="例如：账号 / 登录邮箱 / 密码 / 2FA 密钥"
                    value={field.label}
                    error={fErr?.label}
                    onChange={(e) => updateField(field.id, { label: e.target.value })}
                  />
                  <Select
                    size="xsmall"
                    label="输入类型"
                    disabled={typeLocked}
                    hint={typeLocked ? '已有账号数据时锁定类型以保护存档' : undefined}
                    value={field.type}
                    options={FIELD_TYPE_OPTIONS}
                    onChange={(v) =>
                      updateField(field.id, { type: v as AccountFieldType })
                    }
                  />
                </div>

                {/* 规则勾选行 */}
                <div className="flex flex-wrap items-center gap-4">
                  <Checkbox
                    checked={field.required}
                    label="必填项"
                    onChange={(e) =>
                      updateField(field.id, { required: e.target.checked })
                    }
                  />
                  {isUniqueEligibleFieldType(field.type) && (
                    <Checkbox
                      checked={uniqueFieldIds.includes(field.id)}
                      label="禁止重复（防重并作为表格导入匹配列）"
                      onChange={(e) =>
                        setUniqueFieldIds((ids) =>
                          e.target.checked
                            ? [...ids, field.id]
                            : ids.filter((id) => id !== field.id),
                        )
                      }
                    />
                  )}
                  {field.type === 'text' && (
                    <Checkbox
                      checked={field.semanticHint === 'email'}
                      label="校验邮箱格式"
                      onChange={(e) =>
                        updateField(field.id, {
                          semanticHint: e.target.checked ? 'email' : 'none',
                        })
                      }
                    />
                  )}
                  {field.type !== 'entity_ref' && field.type !== 'boolean' && (
                    <Checkbox
                      checked={field.copyable}
                      label="表格内支持复制"
                      onChange={(e) =>
                        updateField(field.id, { copyable: e.target.checked })
                      }
                    />
                  )}
                </div>

                {/* 类型专属扩展区 */}
                {field.type === 'totp' && (
                  <div className="rounded-control bg-bg-white-0 px-3 py-2 text-secondary text-text-sub-600">
                    录入账号时填入 Base32 密钥或粘贴完整 otpauth:// 链接；列表、详情与跨插件卡片将自动展示实时 6 位 OTP 动态码并支持一键复制，不会直接显示密钥原文。
                  </div>
                )}

                {(field.type === 'select' || field.type === 'multi_select') && (
                  <div className="flex flex-col gap-2 rounded-control bg-bg-white-0 p-3">
                    <span className="text-field-label text-text-strong-950">
                      {`可选项列表 (${field.options.length})`}
                    </span>
                    {field.options.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {field.options.map((opt) => (
                          <span
                            key={opt.value}
                            className="inline-flex items-center gap-1 rounded-chip-sm bg-bg-weak-50 px-2 py-0.5 text-secondary text-text-strong-950"
                          >
                            <span>{opt.label}</span>
                            <IconButton
                              size="3xsmall"
                              label={`移除选项 ${opt.label}`}
                              icon={<CloseIcon className="size-3.5" />}
                              onClick={() => removeSelectOption(field, opt.value)}
                            />
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-start gap-2">
                      <Input
                        inputSize="xsmall"
                        placeholder="输入新选项名称后按回车或点击右侧添加（如：个人号）"
                        value={optionDraftByField[field.id] ?? ''}
                        error={fErr?.options}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            addSelectOption(field)
                          }
                        }}
                        onChange={(e) => {
                          clearFieldError(field.id)
                          setOptionDraftByField((prev) => ({
                            ...prev,
                            [field.id]: e.target.value,
                          }))
                        }}
                      />
                      <Button
                        size="xsmall"
                        mode="stroke"
                        variant="neutral"
                        onClick={() => addSelectOption(field)}
                      >
                        添加选项
                      </Button>
                    </div>
                  </div>
                )}

                {field.type === 'text' && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Input
                      inputSize="xsmall"
                      label="输入框提示文字（可选）"
                      placeholder="例如：请输入注册邮箱"
                      value={field.placeholder}
                      onChange={(e) =>
                        updateField(field.id, { placeholder: e.target.value })
                      }
                    />
                    <Input
                      inputSize="xsmall"
                      technical
                      label="自定义正则校验（高级可选）"
                      placeholder="留空不限制，例如：^[0-9]{6,15}$"
                      value={field.pattern ?? ''}
                      error={fErr?.pattern}
                      onChange={(e) =>
                        updateField(field.id, {
                          pattern: e.target.value.trim() || null,
                        })
                      }
                    />
                  </div>
                )}

                {field.type === 'number' && (
                  <div className="sm:w-[240px]">
                    <Input
                      inputSize="xsmall"
                      label="数字单位后缀（可选）"
                      placeholder="例如：USD / EUR / 分"
                      value={field.unit ?? ''}
                      onChange={(e) =>
                        updateField(field.id, { unit: e.target.value.trim() || null })
                      }
                    />
                  </div>
                )}

                {field.type === 'entity_ref' && field.entityRefConfig && (
                  <div className="flex flex-col gap-3 rounded-control bg-bg-white-0 p-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Select
                        size="xsmall"
                        label="每个账号可关联数量"
                        value={field.entityRefConfig.cardinality}
                        options={[
                          { value: 'one', label: '关联 1 个（如绑定单个代理）' },
                          { value: 'many', label: '可关联多个（如绑定多张虚拟卡）' },
                        ]}
                        onChange={(v) =>
                          updateField(field.id, {
                            entityRefConfig: {
                              ...field.entityRefConfig!,
                              cardinality: v as 'one' | 'many',
                            },
                          })
                        }
                      />
                      <Select
                        size="xsmall"
                        label="多账号防共用策略"
                        value={field.entityRefConfig.sharePolicy}
                        options={SHARE_POLICY_OPTIONS}
                        onChange={(v) =>
                          updateField(field.id, {
                            entityRefConfig: {
                              ...field.entityRefConfig!,
                              sharePolicy: v as SharePolicy,
                            },
                          })
                        }
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <span className="text-secondary text-text-sub-600">
                        限定可选择的数据来源（全不勾选代表允许关联任意插件数据）：
                      </span>
                      <div className="flex flex-wrap items-center gap-3">
                        {discoveredEntityTypes.length === 0 ? (
                          <Badge size="small" color="gray">
                            自动发现所有已启用插件实体（如代理池、虚拟卡）
                          </Badge>
                        ) : (
                          discoveredEntityTypes.map(([eType, eLabel]) => {
                            const checked =
                              field.entityRefConfig!.filter.entityTypes.includes(eType)
                            return (
                              <Checkbox
                                key={eType}
                                checked={checked}
                                label={eLabel}
                                onChange={(e) => {
                                  const current =
                                    field.entityRefConfig!.filter.entityTypes
                                  const nextTypes = e.target.checked
                                    ? [...current, eType]
                                    : current.filter((t) => t !== eType)
                                  updateField(field.id, {
                                    entityRefConfig: {
                                      ...field.entityRefConfig!,
                                      filter: {
                                        ...field.entityRefConfig!.filter,
                                        entityTypes: nextTypes,
                                      },
                                    },
                                  })
                                }}
                              />
                            )
                          })
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* 第 3 步：账号状态与副标题 */}
      <section className="row-line flex flex-col gap-3 pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-section-title text-text-strong-950">
              3. 账号状态标签与附加显示
            </span>
            <span className="text-secondary text-text-sub-600">
              已默认配置常用状态，可按业务需要增删或修改配色
            </span>
          </div>
          <Button
            size="2xsmall"
            mode="stroke"
            variant="neutral"
            leftIcon={<AddIcon className="size-3.5" />}
            onClick={() => {
              setStatusError(undefined)
              setStatusOptions((prev) => [
                ...prev,
                {
                  code: `state_${Date.now().toString(36).slice(-4)}_${prev.length + 1}`,
                  label: `自定义状态 ${prev.length + 1}`,
                  tone: 'neutral',
                },
              ])
            }}
          >
            添加状态
          </Button>
        </div>

        {statusError && (
          <Alert status="error" variant="lighter">
            {statusError}
          </Alert>
        )}

        <div className="flex flex-col gap-2">
          {statusOptions.map((opt, idx) => (
            <div
              key={opt.code || idx}
              className="grid grid-cols-[minmax(0,1fr)_172px_auto_auto] items-center gap-2.5 rounded-control bg-bg-weak-50 px-3 py-2"
            >
              <Input
                inputSize="xsmall"
                aria-label={`状态 ${idx + 1} 名称`}
                placeholder="状态名称（如：正常 / 养号中 / 封禁）"
                value={opt.label}
                onChange={(e) => {
                  setStatusError(undefined)
                  setStatusOptions((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, label: e.target.value } : item,
                    ),
                  )
                }}
              />
              <Select
                size="xsmall"
                aria-label={`状态 ${idx + 1} 颜色`}
                value={opt.tone}
                options={TONE_OPTIONS}
                onChange={(v) =>
                  setStatusOptions((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, tone: v as SemanticTone } : item,
                    ),
                  )
                }
              />
              <Checkbox
                checked={defaultStatusCode === opt.code}
                label="默认状态"
                onChange={() => setDefaultStatusCode(opt.code)}
              />
              <IconButton
                size="3xsmall"
                label={`删除状态 ${opt.label}`}
                disabled={statusOptions.length <= 1}
                icon={<DeleteIcon className="size-3.5" />}
                onClick={() => {
                  const next = statusOptions.filter((_, i) => i !== idx)
                  setStatusOptions(next)
                  if (defaultStatusCode === opt.code && next[0]) {
                    setDefaultStatusCode(next[0].code)
                  }
                }}
              />
            </div>
          ))}
        </div>

        {nonSecretFields.length > 1 && (
          <div className="sm:w-[320px]">
            <Select
              size="xsmall"
              label="主账号下方的副标题列（可选）"
              value={subtitleFieldId}
              options={[
                { value: '', label: '不显示副标题' },
                ...nonSecretFields
                  .filter((f) => f.id !== titleFieldId)
                  .map((f) => ({ value: f.id, label: f.label || '未命名字段' })),
              ]}
              onChange={setSubtitleFieldId}
            />
          </div>
        )}

        {platform && onDeletePlatform && (
          <div className="row-line mt-1 flex items-center justify-between gap-3 pt-4">
            <span className="text-secondary text-text-sub-600">
              删除平台将同时清理该平台下的全部账号与窗口绑定关系
            </span>
            <Button
              size="xsmall"
              mode="stroke"
              variant="error"
              leftIcon={<DeleteIcon className="size-3.5" />}
              onClick={() => {
                onClose()
                onDeletePlatform(platform.id)
              }}
            >
              删除此平台
            </Button>
          </div>
        )}
      </section>
    </DialogModal>
  )
}
