import { Button, Modal, Switch } from '@proxyshard/shardx-ui-kit'
import type { PhotoMetadataForm } from '../../../raccoon/plugins/ai-image/photo-metadata'
import { AiInput, AiSelect, Section } from './fields'

const DEVICE_FIELDS = [
  ['make', '制造商'],
  ['model', '相机型号'],
  ['lensModel', '镜头型号'],
  ['software', '软件版本'],
] as const
const TIME_FIELDS = [
  ['dateTimeOriginal', '拍摄时间'],
  ['modifiedAt', '修改时间'],
] as const
const EXPOSURE_FIELDS = [
  ['aperture', '光圈'],
  ['exposureBias', '曝光补偿'],
  ['exposureTime', '曝光时间'],
  ['focalLength', '焦距'],
] as const
const RESOLUTION_FIELDS = [
  ['xResolution', '水平分辨率'],
  ['yResolution', '垂直分辨率'],
] as const
const SELECT_FIELDS = [
  {
    key: 'exposureMode',
    label: '曝光模式',
    options: [
      { value: 'auto', label: '自动' },
      { value: 'manual', label: '手动' },
    ],
  },
  {
    key: 'exposureProgram',
    label: '曝光程序',
    options: [
      { value: 'auto', label: '自动' },
      { value: 'manual', label: '手动' },
    ],
  },
  {
    key: 'meteringMode',
    label: '测光模式',
    options: [
      { value: 'multi-segment', label: '多区' },
      { value: 'center-weighted', label: '中央重点' },
      { value: 'spot', label: '点测光' },
    ],
  },
  {
    key: 'flash',
    label: '闪光灯',
    options: [
      { value: 'no', label: '未闪光' },
      { value: 'no-compulsory', label: '强制关闭' },
      { value: 'yes', label: '已闪光' },
    ],
  },
  {
    key: 'whiteBalance',
    label: '白平衡',
    options: [
      { value: 'auto', label: '自动' },
      { value: 'manual', label: '手动' },
    ],
  },
  {
    key: 'resolutionUnit',
    label: '分辨率单位',
    options: [
      { value: 'inch', label: '英寸' },
      { value: 'cm', label: '厘米' },
    ],
  },
] as const
type TextFieldKey =
  | 'make'
  | 'model'
  | 'lensModel'
  | 'software'
  | 'dateTimeOriginal'
  | 'modifiedAt'
  | 'aperture'
  | 'exposureBias'
  | 'exposureTime'
  | 'focalLength'
  | 'xResolution'
  | 'yResolution'
type ChoiceField = (typeof SELECT_FIELDS)[number]

function TextFields({
  fields,
  form,
  disabled,
  onChange,
}: {
  fields: readonly (readonly [TextFieldKey, string])[]
  form: PhotoMetadataForm
  disabled: boolean
  onChange: (form: PhotoMetadataForm) => void
}) {
  return fields.map(([key, label]) => (
    <AiInput
      key={key}
      label={label}
      value={form[key]}
      disabled={disabled}
      onChange={(event) => onChange({ ...form, [key]: event.target.value })}
    />
  ))
}

function ChoiceFields({
  fields,
  form,
  disabled,
  onChange,
}: {
  fields: readonly ChoiceField[]
  form: PhotoMetadataForm
  disabled: boolean
  onChange: (form: PhotoMetadataForm) => void
}) {
  return fields.map((field) => (
    <AiSelect
      key={field.key}
      label={field.label}
      value={form[field.key]}
      disabled={disabled}
      options={[...field.options]}
      onChange={(value) => {
        if (field.options.some((option) => option.value === value))
          onChange({ ...form, [field.key]: value } as PhotoMetadataForm)
      }}
    />
  ))
}

export function CameraTemplateSetting({
  enabled,
  form,
  disabled,
  supported = true,
  onEnabled,
  onConfigure,
}: {
  enabled: boolean
  form: PhotoMetadataForm
  disabled: boolean
  supported?: boolean
  onEnabled: (enabled: boolean) => void
  onConfigure: () => void
}) {
  return (
    <div className="flex flex-col gap-2 rounded-control border border-stroke-soft-200 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 text-body text-text-strong-950">相机模板</p>
          <p className="m-0 truncate text-help text-text-sub-600">
            {enabled ? `${form.make} / ${form.model}` : '未启用，成片保留原图格式'}
          </p>
        </div>
        <Switch
          aria-label="启用相机模板"
          checked={enabled}
          disabled={disabled || (!supported && !enabled)}
          onChange={onEnabled}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 min-w-0 flex-1 text-help text-text-sub-600">
          {!supported
            ? '当前插件未声明 EXIF 模板支持'
            : enabled
              ? `${form.lensModel} / ${form.software}`
              : '启用后成片和新上传参考图转 JPEG 并写入模板，不写 GPS。'}
        </p>
        <Button
          size="xsmall"
          mode="stroke"
          variant="neutral"
          disabled={disabled || !supported}
          onClick={onConfigure}
        >
          配置模板
        </Button>
      </div>
    </div>
  )
}

export function PhotoMetadataDialog({
  open,
  form,
  disabled,
  onClose,
  onChange,
}: {
  open: boolean
  form: PhotoMetadataForm
  disabled: boolean
  onClose: () => void
  onChange: (form: PhotoMetadataForm) => void
}) {
  return (
    <Modal
      open={open}
      size="lg"
      maxWidthClassName="max-w-[860px]"
      title="相机模板"
      description="配置常用相机、镜头与曝光字段。一般无需逐次修改；任务提交时按当前模板生成快照。"
      onClose={disabled ? undefined : onClose}
      footer={
        <Button size="xsmall" disabled={disabled} onClick={onClose}>
          完成
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 rounded-control bg-bg-weak-50 px-3 py-2 text-secondary text-text-sub-600">
          模板只写入用户提供的元数据，不证明图片由该设备实际拍摄；不写
          GPS，方向固定为左上。修改模板不会重写已上传的参考图。
        </p>
        <Section title="设备与镜头">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextFields
              fields={DEVICE_FIELDS}
              form={form}
              disabled={disabled}
              onChange={onChange}
            />
          </div>
        </Section>
        <Section title="拍摄时间">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextFields
              fields={TIME_FIELDS}
              form={form}
              disabled={disabled}
              onChange={onChange}
            />
          </div>
        </Section>
        <Section title="曝光与颜色">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextFields
              fields={EXPOSURE_FIELDS}
              form={form}
              disabled={disabled}
              onChange={onChange}
            />
            <ChoiceFields
              fields={SELECT_FIELDS.slice(0, 5)}
              form={form}
              disabled={disabled}
              onChange={onChange}
            />
          </div>
        </Section>
        <Section title="分辨率与方向">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextFields
              fields={RESOLUTION_FIELDS}
              form={form}
              disabled={disabled}
              onChange={onChange}
            />
            <ChoiceFields
              fields={SELECT_FIELDS.slice(5)}
              form={form}
              disabled={disabled}
              onChange={onChange}
            />
            <AiInput label="图像方向" value="左上 (1)" disabled readOnly />
          </div>
        </Section>
      </div>
    </Modal>
  )
}
