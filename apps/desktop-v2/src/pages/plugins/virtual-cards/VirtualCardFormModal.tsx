import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  DialogModal,
  Input,
  Textarea,
  cn,
} from '@proxyshard/shardx-ui-kit'
import type { EntityRefRecord } from '@nexus/plugin-contracts/entity-ref'
import {
  extractCardBin,
  normalizeCardNumber,
  parseVirtualCardTextBlocks,
  type VirtualCardBusinessTag,
  type VirtualCardInput,
  type VirtualCardRecord,
} from '@nexus/plugin-contracts/virtual-cards'
import type { LiveEntityResolution } from '../../../raccoon/plugins/entity-ref/client'
import { toast } from '../../../shared/model/toast'
import { EntityFormField } from '../entity-ref'
import { BusinessTagChip } from './BusinessStatusPicker'

interface DraftCard {
  fullName: string
  firstName: string
  lastName: string
  phone: string
  email: string
  country: string
  state: string
  city: string
  address1: string
  postalCode: string
  cardholder: string
  cardNumber: string
  expiry: string
  cvv: string
  note: string
}

const EMPTY_DRAFT: DraftCard = {
  fullName: '',
  firstName: '',
  lastName: '',
  phone: '',
  email: '',
  country: '',
  state: '',
  city: '',
  address1: '',
  postalCode: '',
  cardholder: '',
  cardNumber: '',
  expiry: '',
  cvv: '',
  note: '',
}

const ACCOUNT_POOL_FILTER = {
  capabilities: ['account.pool'],
  entityTypes: [],
}

export function VirtualCardFormModal({
  open,
  card,
  businessTags,
  resolutions,
  onSave,
  onClose,
}: {
  open: boolean
  card: VirtualCardRecord | null
  businessTags: readonly VirtualCardBusinessTag[]
  resolutions: Readonly<Record<string, LiveEntityResolution>>
  onSave: (input: VirtualCardInput) => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState<DraftCard>(EMPTY_DRAFT)
  const [businessTagIds, setBusinessTagIds] = useState<string[]>([])
  const [accountRefs, setAccountRefs] = useState<EntityRefRecord[]>([])
  const [pasteText, setPasteText] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{
    cardNumber?: string
    expiry?: string
  }>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    setFieldErrors({})
    setPasteText('')
    if (card) {
      setDraft({
        fullName: card.fullName,
        firstName: card.firstName,
        lastName: card.lastName,
        phone: card.phone,
        email: card.email,
        country: card.country,
        state: card.state,
        city: card.city,
        address1: card.address1,
        postalCode: card.postalCode,
        cardholder: card.cardholder,
        cardNumber: card.cardNumber,
        expiry: card.expiry,
        cvv: card.cvv,
        note: card.note,
      })
      setBusinessTagIds([...card.businessTagIds])
      setAccountRefs([...card.accountRefs])
    } else {
      setDraft(EMPTY_DRAFT)
      setBusinessTagIds([])
      setAccountRefs([])
    }
  }, [open, card])

  const setField = (key: keyof DraftCard, val: string) => {
    setDraft((prev) => ({ ...prev, [key]: val }))
    if (key === 'cardNumber' || key === 'expiry') {
      setFieldErrors((prev) => ({ ...prev, [key]: undefined }))
    }
  }

  const toggleTag = (tagId: string) => {
    setBusinessTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    )
  }

  const applySmartParse = () => {
    if (!pasteText.trim()) return
    const parsed = parseVirtualCardTextBlocks(pasteText)
    const first = parsed.cards[0]
    if (!first) {
      setError(parsed.errors[0]?.message ?? '未能从粘贴文本中识别出卡号和有效期')
      return
    }
    setError(null)
    setFieldErrors({})
    setDraft({
      fullName: first.fullName,
      firstName: first.firstName,
      lastName: first.lastName,
      phone: first.phone,
      email: first.email,
      country: first.country,
      state: first.state,
      city: first.city,
      address1: first.address1,
      postalCode: first.postalCode,
      cardholder: first.cardholder,
      cardNumber: first.cardNumber,
      expiry: first.expiry,
      cvv: first.cvv,
      note: first.note,
    })
    toast.ok('已识别并自动填充字段')
  }

  const normalizedDigits = normalizeCardNumber(draft.cardNumber)
  const previewBin = normalizedDigits ? extractCardBin(normalizedDigits) : null

  const submit = async () => {
    if (busy) return
    setError(null)
    const nextFieldErrors: { cardNumber?: string; expiry?: string } = {}
    if (!normalizedDigits || normalizedDigits.length < 12) {
      nextFieldErrors.cardNumber = '请填写有效的 12–19 位数字卡号'
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(draft.expiry.trim())) {
      nextFieldErrors.expiry = '请按 MM/YY 格式填写有效期（例如 01/31）'
    }
    if (nextFieldErrors.cardNumber || nextFieldErrors.expiry) {
      setFieldErrors(nextFieldErrors)
      return
    }

    setBusy(true)
    try {
      await onSave({
        ...(card ? { id: card.id, expectedRevision: card.revision } : {}),
        ...draft,
        businessTagIds,
        accountRefs,
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存虚拟卡失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      size="lg"
      title={card ? `编辑虚拟卡 / ${card.cardNumber}` : '新建虚拟卡'}
      subtitle="全部字段按明文保存在插件私有目录且不脱敏；支持粘贴整段键值文本一键解析填充。"
      confirmLabel={card ? '保存修改' : '保存虚拟卡'}
      cancelLabel="取消"
      isLoading={busy}
      bodyClassName="flex flex-col gap-4 py-inset"
      footerNote={previewBin ? `已识别卡 BIN：${previewBin}` : undefined}
      onCancel={() => {
        if (!busy) onClose()
      }}
      onClose={() => {
        if (!busy) onClose()
      }}
      onConfirm={() => void submit()}
    >
      {error && (
        <Alert status="error" variant="lighter" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!card && (
        <div className="flex flex-col gap-2 rounded-tile bg-bg-weak-50 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-field-label text-text-strong-950">
              粘贴整段卡信息快速识别填充
            </span>
            <Button
              size="3xsmall"
              mode="stroke"
              variant="neutral"
              disabled={!pasteText.trim() || busy}
              onClick={applySmartParse}
            >
              识别并填入表单
            </Button>
          </div>
          <Textarea
            rows={3}
            placeholder="粘贴包含 名字/姓氏/全名 / firstname / 卡号 / 到期/有效期 / CVV 等键值文本后点击右上角识别"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
          />
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-field-label text-text-strong-950">
          业务状态（行首标记，可多选）
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {businessTags.map((tag) => {
            const selected = businessTagIds.includes(tag.id)
            return (
              <div
                key={tag.id}
                role="button"
                tabIndex={busy ? -1 : 0}
                aria-disabled={busy || undefined}
                aria-pressed={selected}
                onClick={() => {
                  if (!busy) toggleTag(tag.id)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    if (!busy) toggleTag(tag.id)
                  }
                }}
                className={cn(
                  'focus-ring inline-flex cursor-pointer items-center rounded-chip p-0.5 transition-hover aria-disabled:opacity-50',
                  selected
                    ? 'ring-2 ring-primary-base'
                    : 'opacity-70 hover:opacity-100',
                )}
              >
                <BusinessTagChip tag={tag} />
              </div>
            )
          })}
        </div>
      </div>

      <div className="row-line flex flex-col gap-3 pt-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            inputSize="xsmall"
            technical
            label="卡号 *"
            placeholder="4242424242424242"
            rightAddon={previewBin ? `BIN ${previewBin}` : undefined}
            value={draft.cardNumber}
            error={fieldErrors.cardNumber}
            onChange={(e) => setField('cardNumber', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            technical
            label="有效期 (MM/YY) *"
            placeholder="01/31"
            value={draft.expiry}
            error={fieldErrors.expiry}
            onChange={(e) => setField('expiry', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            technical
            label="安全码 CVV"
            placeholder="选填，如 123"
            value={draft.cvv}
            onChange={(e) => setField('cvv', e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            inputSize="xsmall"
            label="持卡人"
            placeholder="Ashley pointer"
            value={draft.cardholder}
            onChange={(e) => setField('cardholder', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            label="姓名"
            placeholder="Ashley Pointer"
            value={draft.fullName}
            onChange={(e) => setField('fullName', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            technical
            label="手机"
            placeholder="07808560282"
            value={draft.phone}
            onChange={(e) => setField('phone', e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            inputSize="xsmall"
            label="First Name"
            placeholder="Ashley"
            value={draft.firstName}
            onChange={(e) => setField('firstName', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            label="Last Name"
            placeholder="Pointer"
            value={draft.lastName}
            onChange={(e) => setField('lastName', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            technical
            label="邮箱"
            placeholder="demo.holder@example.com"
            value={draft.email}
            onChange={(e) => setField('email', e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            inputSize="xsmall"
            technical
            label="国家"
            placeholder="GB"
            value={draft.country}
            onChange={(e) => setField('country', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            label="州/省"
            placeholder="WEST MIDLANDS"
            value={draft.state}
            onChange={(e) => setField('state', e.target.value)}
          />
          <Input
            inputSize="xsmall"
            label="城市"
            placeholder="Coventry"
            value={draft.city}
            onChange={(e) => setField('city', e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <Input
              inputSize="xsmall"
              label="地址1"
              placeholder="10 Bakewell Close"
              value={draft.address1}
              onChange={(e) => setField('address1', e.target.value)}
            />
          </div>
          <Input
            inputSize="xsmall"
            technical
            label="邮编"
            placeholder="CV3 2FN"
            value={draft.postalCode}
            onChange={(e) => setField('postalCode', e.target.value)}
          />
        </div>

        <EntityFormField
          label="关联账号池账号（可选）"
          cardinality="many"
          filter={ACCOUNT_POOL_FILTER}
          value={accountRefs}
          resolutions={resolutions}
          disabled={busy}
          onChange={(next) => {
            if (!next) setAccountRefs([])
            else if (Array.isArray(next)) setAccountRefs(next)
            else setAccountRefs([next])
          }}
        />

        <Input
          inputSize="xsmall"
          label="备注"
          placeholder="选填用途备注"
          value={draft.note}
          onChange={(e) => setField('note', e.target.value)}
        />
      </div>
    </DialogModal>
  )
}
