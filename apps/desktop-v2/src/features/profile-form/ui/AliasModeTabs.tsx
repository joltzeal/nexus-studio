import { useId, useState, type ReactNode, type RefObject } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { Badge, Button, Input, Radio, Switch } from '@proxyshard/shardx-ui-kit'
import { PropertySheet } from '../../../shared/ui/peek'
import { SelectField } from '../../../shared/ui/SelectField'
import { AUTO_LANG, AUTO_TZ, LOCALES, TIMEZONES } from '../../../shared/constants'
import { useT } from '../../../shared/i18n'
import { HOST_OS } from '../../../shared/lib/utils'
import { teamRefusal } from '../../../entities/space'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { useWorkspace } from '../../../raccoon/store'
import { useAliasModeForm } from '../../../raccoon/aliasmode-form-adapter'
import {
  addTagName,
  folderExtensionIds,
  patchAlias,
  patchDraft,
  patchForm,
  problemsOf,
  setProfileFormTab,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'
import type { AliasGpuAnchorOption } from '../model/profile-form-rules'
import { BatchBasicsHeader } from './BatchBasicsHeader'
import { FolderField } from './FolderField'
import { ColorRow, NotesRow } from './fields'
import { TagsField } from './TagsField'

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="m-0 text-section-label text-text-soft-400">
        {title}
      </h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  )
}

const ANCHOR_ITEMS: {
  os: 'windows' | 'macos' | 'linux'
  value: AliasGpuAnchorOption
  display: string
}[] = [
  {
    os: 'windows',
    value: 'windows-d3d11-intel-79dfeb5b4f99',
    display: 'Windows / D3D11 Intel',
  },
  {
    os: 'windows',
    value: 'windows-d3d11-nvidia-0947761dfbe9',
    display: 'Windows / D3D11 NVIDIA',
  },
  {
    os: 'windows',
    value: 'windows-d3d11-qualcomm-6388f9914f3f',
    display: 'Windows / D3D11 Qualcomm',
  },
  {
    os: 'macos',
    value: 'macos-metal-apple-850a91233555',
    display: 'macOS / Metal Apple Silicon',
  },
  {
    os: 'linux',
    value: 'linux-vulkan-nvidia-adf287b8f0ee',
    display: 'Linux / Vulkan NVIDIA',
  },
  {
    os: 'linux',
    value: 'linux-swiftshader-google-6922d61bab83',
    display: 'Linux / SwiftShader Google',
  },
]

function effectivePersonaOs(
  configured: 'host' | 'windows' | 'macos' | 'linux',
): 'windows' | 'macos' | 'linux' {
  if (configured !== 'host') return configured
  if (HOST_OS === 'Windows') return 'windows'
  if (HOST_OS === 'macOS') return 'macos'
  return 'linux'
}

/**
 * Prominent top-of-form radio selector for choosing between AliasMode Chromium
 * (default) and AliasMode Firefox. Locked to read-only in edit mode.
 */
export function AliasEngineHeader({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const mode = useProfileForm((s) => s.mode)
  const saving = useProfileForm((s) => s.status === 'saving')
  const state = useWorkspace()
  const labelId = useId()
  const alias = draft.alias!
  const locked = mode === 'edit' || saving

  const chooseEngine = (nextEngine: 'chromium' | 'firefox') => {
    if (locked || alias.aliasEngine === nextEngine) return
    const installed =
      nextEngine === 'firefox'
        ? state.aliasFirefoxKernels?.installed[0]?.version
        : state.aliasChromiumKernels?.installed[0]?.version
    if (nextEngine === 'firefox') {
      patchAlias({
        aliasEngine: 'firefox',
        kernel: installed || '__latest',
        nativeFingerprint: false,
        gpuMode: 'auto',
        gpuAnchor: '',
        gpuVendor: '',
        gpuRenderer: '',
        deviceMemory: '',
        webrtcIp: '',
        webrtcUdp: '',
        closedLoopbackPorts: '',
        extensionPaths: [],
        extraLaunchArgs: '',
      })
      patchForm({ extensions: [] })
      if (useProfileForm.getState().tab === 'extensions') {
        setProfileFormTab('basics')
      }
    } else {
      patchAlias({
        aliasEngine: 'chromium',
        kernel: installed || '__latest',
        webglVendor: '',
        webglRenderer: '',
        devicePixelRatio: '',
        webrtc: 'auto',
        doNotTrack: false,
        blockMedia: false,
      })
      if (mode === 'create') {
        patchForm({ extensions: folderExtensionIds(draft.folder, true) })
      }
    }
  }

  const options: {
    value: 'chromium' | 'firefox'
    title: string
    badge: string
    badgeColor: 'primary' | 'gray'
    desc: string
  }[] = [
    {
      value: 'chromium',
      title: t('raccoon.aliasForm.engineChromiumTitle'),
      badge: t('raccoon.aliasForm.engineChromiumBadge'),
      badgeColor: 'primary',
      desc: t('raccoon.aliasForm.engineChromiumDesc'),
    },
    {
      value: 'firefox',
      title: t('raccoon.aliasForm.engineFirefoxTitle'),
      badge: t('raccoon.aliasLab.firefoxNoCdpBadge'),
      badgeColor: 'gray',
      desc: t('raccoon.aliasForm.engineFirefoxDesc'),
    },
  ]

  return (
    <div
      data-alias-engine-header
      className="flex flex-col gap-2 border-b border-stroke-soft-200 pb-3.5 pt-1"
    >
      <div className="flex items-center justify-between gap-2">
        <span
          id={labelId}
          className="text-section-label font-medium text-text-strong-950"
        >
          {t('raccoon.aliasForm.engineSelectorTitle')}
        </span>
        {mode === 'edit' && (
          <span className="text-help text-text-soft-400">
            {t('raccoon.aliasForm.engineLockedOnEdit')}
          </span>
        )}
      </div>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="grid grid-cols-2 gap-2.5"
      >
        {options.map((opt) => {
          const selected = alias.aliasEngine === opt.value
          return (
            <Radio
              key={opt.value}
              name={`${labelId}-alias-engine`}
              value={opt.value}
              checked={selected}
              disabled={locked}
              data-alias-engine-option={opt.value}
              onChange={() => chooseEngine(opt.value)}
              wrapperClassName={
                selected
                  ? 'flex w-full items-start gap-2.5 rounded-surface border border-primary-base bg-primary-tint px-3 py-2.5 transition-hover'
                  : 'flex w-full items-start gap-2.5 rounded-surface border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2.5 transition-hover hover:bg-bg-hover'
              }
              label={
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span className="text-ui font-medium text-text-strong-950">
                      {opt.title}
                    </span>
                    <Badge
                      size="small"
                      shape="pill"
                      color={selected ? opt.badgeColor : 'gray'}
                    >
                      {opt.badge}
                    </Badge>
                  </span>
                  <span className="text-help text-text-sub-600">{opt.desc}</span>
                </span>
              }
            />
          )
        })}
      </div>
    </div>
  )
}

export function AliasBasicsTab({
  draft,
  nameRef,
}: {
  draft: ProfileFormDraft
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const batch = useProfileForm((s) => s.batch)
  const keep = useProfileForm((s) => s.saved?.folder)
  const state = useWorkspace()
  const [blurred, setBlurred] = useState(false)
  const problems = problemsOf(draft, { batch })
  const alias = draft.alias!
  const isFirefox = alias.aliasEngine === 'firefox'

  const installed = (
    isFirefox
      ? state.aliasFirefoxKernels?.installed
      : state.aliasChromiumKernels?.installed
  )?.map((item) => item.version) ?? []
  const baseOptions = [
    ...(mode === 'create'
      ? [{ value: '__latest', label: t('raccoon.form.latestStable') }]
      : []),
    ...installed.map((version) => ({ value: version, label: version })),
  ]
  const kernelOptions = baseOptions.some((option) => option.value === alias.kernel)
    ? baseOptions
    : alias.kernel
      ? [...baseOptions, { value: alias.kernel, label: alias.kernel }]
      : baseOptions

  const pickExtensionDirectory = async () => {
    if (!isNativeRaccoon()) return
    const selected = await openDialog({ directory: true, multiple: false }).catch(
      () => null,
    )
    if (typeof selected !== 'string' || !selected.trim()) return
    if (alias.extensionPaths.includes(selected)) return
    patchAlias({ extensionPaths: [...alias.extensionPaths, selected] })
  }

  return (
    <div className="flex flex-col gap-4">
      {batch ? (
        <BatchBasicsHeader countRef={nameRef} />
      ) : (
        <Input
          ref={nameRef}
          label={t('profileForm.name')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          required
          maxLength={40}
          aria-invalid={!!problems.name || undefined}
          value={draft.form.name}
          error={problems.name && (blurred || tried) ? problems.name : undefined}
          onChange={(event) => patchForm({ name: event.target.value })}
          onBlur={() => setBlurred(true)}
        />
      )}
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          <div className="flex flex-col gap-[2px]">
            <FolderField
              value={draft.folder}
              keep={keep}
              onChange={(folder) => patchDraft({ folder })}
            />
            <TagsField
              value={draft.tagIds}
              newNames={draft.newTags}
              onChange={(tagIds) => patchDraft({ tagIds })}
              onNewNamesChange={(newTags) => patchDraft({ newTags })}
              onCreate={teamRefusal('create') ? undefined : addTagName}
            />
          </div>
          <ColorRow value={draft.form.color} onChange={(color) => patchForm({ color })} />
          <NotesRow value={draft.form.notes} onChange={(notes) => patchForm({ notes })} />
        </div>
      </PropertySheet>
      <div className="grid grid-cols-2 gap-[12px]">
        <SelectField
          label={t('raccoon.profileDetails.engineVersion')}
          value={alias.kernel}
          disabled={mode === 'edit'}
          options={kernelOptions}
          onChange={(kernel) => {
            if (mode === 'create') patchAlias({ kernel })
          }}
        />
        <Input
          label={t('raccoon.aliasForm.windowLabel')}
          inputSize="xsmall"
          wrapperClassName="gap-[6px]"
          maxLength={64}
          placeholder={t('raccoon.aliasForm.windowLabelPlaceholder')}
          aria-invalid={!!problems.alias?.windowLabel || undefined}
          value={alias.windowLabel}
          error={tried ? problems.alias?.windowLabel : undefined}
          onChange={(event) => patchAlias({ windowLabel: event.target.value })}
        />
      </div>
      {mode === 'create' && problems.alias?.kernel && (
        <p className="m-0 text-help text-error-text">{problems.alias.kernel}</p>
      )}
      <Input
        label={t('raccoon.form.startUrl')}
        inputSize="xsmall"
        wrapperClassName="gap-[6px]"
        inputMode="url"
        placeholder="https://example.com"
        aria-invalid={!!problems.alias?.startUrl || undefined}
        value={alias.startUrl}
        error={tried ? problems.alias?.startUrl : undefined}
        onChange={(event) => patchAlias({ startUrl: event.target.value })}
      />
      {!isFirefox ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui font-medium text-text-strong-950">
              {t('raccoon.cloakForm.extensionPathsLabel')}
            </span>
            <Button
              type="button"
              size="3xsmall"
              variant="neutral"
              mode="stroke"
              disabled={!isNativeRaccoon() || alias.extensionPaths.length >= 16}
              onClick={() => void pickExtensionDirectory()}
            >
              {t('raccoon.cloakForm.addExtensionDir')}
            </Button>
          </div>
          <p className="m-0 text-help text-text-sub-600">
            {t('raccoon.cloakForm.extensionPathsHelp')}
          </p>
          {alias.extensionPaths.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {alias.extensionPaths.map((dir) => (
                <li
                  key={dir}
                  className="flex items-center justify-between gap-2 rounded-control border border-stroke-soft-200 px-2 py-1 text-help"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-text-sub-600">
                    {dir}
                  </span>
                  <Button
                    type="button"
                    size="3xsmall"
                    variant="error"
                    mode="ghost"
                    onClick={() =>
                      patchAlias({
                        extensionPaths: alias.extensionPaths.filter((item) => item !== dir),
                      })
                    }
                  >
                    {t('raccoon.cloakForm.removeExtension')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {tried && problems.alias?.extensionPaths && (
            <p className="m-0 text-help text-error-text">{problems.alias.extensionPaths}</p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <Switch
            label={t('raccoon.aliasForm.blockMediaLabel')}
            checked={alias.blockMedia}
            onChange={(blockMedia) => patchAlias({ blockMedia })}
          />
          <p className="m-0 text-help text-text-soft-400">
            {t('raccoon.otherForm.firefoxNoCdp')}
          </p>
        </div>
      )}
    </div>
  )
}

export function AliasFingerprintTab({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const mode = useProfileForm((s) => s.mode)
  const batch = useProfileForm((s) => s.batch)
  const fontPackStatus = useAliasModeForm((s) => s.fontPackStatus)
  const problems = problemsOf(draft, { batch }).alias ?? {}
  const alias = draft.alias!
  const isFirefox = alias.aliasEngine === 'firefox'
  const nativePassthrough = !batch && !isFirefox && alias.nativeFingerprint
  const targetOs = effectivePersonaOs(alias.operatingSystem)

  const operatingSystems = [
    { value: 'host' as const, label: t('raccoon.otherForm.followHostOs') },
    { value: 'windows' as const, label: 'Windows' },
    { value: 'macos' as const, label: 'macOS' },
    { value: 'linux' as const, label: 'Linux' },
  ]
  const viewports = [
    { value: 'default' as const, label: t('raccoon.form.viewportDefault') },
    { value: '1440x900' as const, label: '1440 × 900' },
    { value: '1920x1080' as const, label: '1920 × 1080' },
  ]
  const gpuModes = [
    { value: 'auto' as const, label: t('raccoon.aliasForm.gpuModeAuto') },
    { value: 'host' as const, label: t('raccoon.aliasForm.gpuModeHost') },
    { value: 'anchor' as const, label: t('raccoon.aliasForm.gpuModeAnchor') },
  ]
  const matchingAnchors = ANCHOR_ITEMS.filter((item) => item.os === targetOs)
  const anchorOptions = [
    { value: '' as const, label: t('raccoon.aliasForm.gpuAnchorSelect') },
    ...matchingAnchors.map((item) => ({ value: item.value, label: item.display })),
  ]
  const webrtcUdpOptions = [
    { value: '' as const, label: t('raccoon.aliasForm.webrtcUdpAuto') },
    { value: 'direct' as const, label: t('raccoon.aliasForm.webrtcUdpDirect') },
    { value: 'block' as const, label: t('raccoon.aliasForm.webrtcUdpBlock') },
  ]
  const dprOptions = [
    { value: '' as const, label: t('raccoon.camoufoxForm.dprAuto') },
    { value: '1' as const, label: '1x' },
    { value: '1.5' as const, label: '1.5x' },
    { value: '2' as const, label: '2x' },
  ]
  const webrtcOptions = [
    { value: 'auto' as const, label: t('raccoon.camoufoxForm.webrtcAuto') },
    { value: 'block' as const, label: t('raccoon.camoufoxForm.webrtcBlock') },
  ]
  const timezoneOptions = TIMEZONES.map((timezone) =>
    timezone === AUTO_TZ
      ? { value: '', label: t('raccoon.form.autoFromProxy') }
      : { value: timezone, label: timezone },
  )
  const localeOptions = LOCALES.map((locale) =>
    locale.code === AUTO_LANG
      ? { value: '', label: t('raccoon.form.autoFromProxy') }
      : { value: locale.code, label: locale.label },
  )
  const timezones = timezoneOptions.some((option) => option.value === alias.timezone)
    ? timezoneOptions
    : [{ value: alias.timezone, label: alias.timezone }, ...timezoneOptions]
  const locales = localeOptions.some((option) => option.value === alias.locale)
    ? localeOptions
    : [{ value: alias.locale, label: alias.locale }, ...localeOptions]

  const requiredFontPack = isFirefox
    ? fontPackStatus?.packs.find((pack) => pack.os === targetOs && !pack.nativeHost)
    : undefined

  return (
    <div className="flex flex-col gap-6">
      <Group title={t('raccoon.otherForm.groupIdentityHardware')}>
        {batch && (
          <p data-batch-fingerprint-note className="m-0 text-help text-text-sub-600">
            {t('profileForm.batchSeedFingerprintNote')}
          </p>
        )}
        {!isFirefox && (
          <Switch
            label={t('raccoon.aliasForm.nativeFingerprintLabel')}
            disabled={mode === 'edit' || batch}
            checked={nativePassthrough}
            onChange={(nativeFingerprint) => {
              if (mode !== 'create' || batch) return
              patchAlias(
                nativeFingerprint
                  ? {
                      nativeFingerprint: true,
                      gpuMode: 'auto',
                      gpuAnchor: '',
                      gpuVendor: '',
                      gpuRenderer: '',
                      deviceMemory: '',
                    }
                  : { nativeFingerprint: false },
              )
            }}
          />
        )}
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('raccoon.otherForm.osIdentity')}
            value={alias.operatingSystem}
            disabled={mode === 'edit' || nativePassthrough}
            options={operatingSystems}
            onChange={(operatingSystem) => {
              if (mode !== 'create') return
              const nextTarget = effectivePersonaOs(operatingSystem)
              const keepAnchor =
                alias.gpuAnchor && alias.gpuAnchor.startsWith(`${nextTarget}-`)
                  ? alias.gpuAnchor
                  : ''
              patchAlias({ operatingSystem, gpuAnchor: keepAnchor })
            }}
          />
          <Input
            label={t('raccoon.form.fingerprintSeed')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            disabled={mode === 'edit' || batch || nativePassthrough}
            placeholder={
              batch
                ? t('profileForm.batchAutoUniqueField')
                : mode === 'create'
                  ? t('raccoon.form.autoGenerated')
                  : undefined
            }
            aria-invalid={(!batch && !!problems.seed) || undefined}
            value={batch ? '' : alias.seed}
            error={!batch && tried ? problems.seed : undefined}
            onChange={(event) => {
              if (!batch) patchAlias({ seed: event.target.value })
            }}
          />
          <Input
            label={t('inlineEditor.cpuLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            disabled={mode === 'edit' || nativePassthrough}
            placeholder={
              mode === 'create'
                ? t('raccoon.otherForm.cpuCoresCreateHint')
                : t('raccoon.otherForm.unspecified')
            }
            aria-invalid={!!problems.cpuCores || undefined}
            value={alias.cpuCores}
            error={tried ? problems.cpuCores : undefined}
            onChange={(event) => patchAlias({ cpuCores: event.target.value })}
          />
          <SelectField
            label={t('raccoon.form.windowSize')}
            value={alias.viewport}
            disabled={nativePassthrough}
            options={viewports}
            onChange={(viewport) => patchAlias({ viewport })}
          />
        </div>
        {problems.operatingSystem && (
          <p className="m-0 text-help text-error-text">{problems.operatingSystem}</p>
        )}
        {requiredFontPack && (
          <p className="m-0 text-help text-text-sub-600">
            {requiredFontPack.installed
              ? t('raccoon.aliasForm.fontPackReadyHint', { os: targetOs })
              : t('raccoon.aliasForm.fontPackOnDemandHint', {
                  os: targetOs,
                  size: (requiredFontPack.sizeBytes / 1024 / 1024).toFixed(0),
                })}
          </p>
        )}
        {mode === 'edit' && (
          <p className="m-0 text-help text-text-soft-400">
            {t('raccoon.otherForm.immutableOnEdit')}
          </p>
        )}
      </Group>

      {!isFirefox ? (
        <Group title={t('raccoon.aliasForm.groupChromiumEngine')}>
          {!nativePassthrough && (
            <>
              <div className="grid grid-cols-2 gap-[12px]">
                <SelectField
                  label={t('raccoon.aliasForm.gpuModeLabel')}
                  value={alias.gpuMode}
                  disabled={mode === 'edit'}
                  options={gpuModes}
                  onChange={(gpuMode) => {
                    if (mode !== 'create') return
                    patchAlias({
                      gpuMode,
                      gpuAnchor: gpuMode === 'anchor' ? alias.gpuAnchor : '',
                    })
                  }}
                />
                {alias.gpuMode === 'anchor' ? (
                  <SelectField
                    label={t('raccoon.aliasForm.gpuAnchorLabel')}
                    value={alias.gpuAnchor}
                    disabled={mode === 'edit'}
                    options={anchorOptions}
                    onChange={(gpuAnchor) => {
                      if (mode === 'create') patchAlias({ gpuAnchor })
                    }}
                  />
                ) : (
                  <Input
                    label={t('raccoon.aliasForm.deviceMemoryLabel')}
                    inputSize="xsmall"
                    wrapperClassName="gap-[6px]"
                    inputMode="numeric"
                    placeholder="8"
                    aria-invalid={!!problems.deviceMemory || undefined}
                    value={alias.deviceMemory}
                    error={tried ? problems.deviceMemory : undefined}
                    onChange={(event) => patchAlias({ deviceMemory: event.target.value })}
                  />
                )}
              </div>
              {tried && problems.gpuAnchor && (
                <p className="m-0 text-help text-error-text">{problems.gpuAnchor}</p>
              )}
              <div className="grid grid-cols-2 gap-[12px]">
                <Input
                  label={t('raccoon.aliasForm.gpuVendorLabel')}
                  inputSize="xsmall"
                  wrapperClassName="gap-[6px]"
                  disabled={batch}
                  placeholder={
                    batch
                      ? t('profileForm.batchAutoUniqueField')
                      : t('raccoon.camoufoxForm.autoFromOsSeed')
                  }
                  aria-invalid={(!batch && !!problems.gpuVendor) || undefined}
                  value={batch ? '' : alias.gpuVendor}
                  error={!batch && tried ? problems.gpuVendor : undefined}
                  onChange={(event) => {
                    if (!batch) patchAlias({ gpuVendor: event.target.value })
                  }}
                />
                <Input
                  label={t('raccoon.aliasForm.gpuRendererLabel')}
                  inputSize="xsmall"
                  wrapperClassName="gap-[6px]"
                  disabled={batch}
                  placeholder={
                    batch
                      ? t('profileForm.batchAutoUniqueField')
                      : t('raccoon.camoufoxForm.autoFromOsSeed')
                  }
                  aria-invalid={(!batch && !!problems.gpuRenderer) || undefined}
                  value={batch ? '' : alias.gpuRenderer}
                  error={!batch && tried ? problems.gpuRenderer : undefined}
                  onChange={(event) => {
                    if (!batch) patchAlias({ gpuRenderer: event.target.value })
                  }}
                />
              </div>
              <div className="grid grid-cols-2 gap-[12px]">
                <Input
                  label={t('raccoon.camoufoxForm.screenWidth')}
                  inputSize="xsmall"
                  wrapperClassName="gap-[6px]"
                  inputMode="numeric"
                  placeholder="1920"
                  aria-invalid={!!problems.screenWidth || undefined}
                  value={alias.screenWidth}
                  error={tried ? problems.screenWidth : undefined}
                  onChange={(event) => patchAlias({ screenWidth: event.target.value })}
                />
                <Input
                  label={t('raccoon.camoufoxForm.screenHeight')}
                  inputSize="xsmall"
                  wrapperClassName="gap-[6px]"
                  inputMode="numeric"
                  placeholder="1080"
                  aria-invalid={!!problems.screenHeight || undefined}
                  value={alias.screenHeight}
                  error={tried ? problems.screenHeight : undefined}
                  onChange={(event) => patchAlias({ screenHeight: event.target.value })}
                />
              </div>
            </>
          )}
          <div className="grid grid-cols-2 gap-[12px]">
            <Input
              label={t('raccoon.aliasForm.webrtcIpLabel')}
              inputSize="xsmall"
              wrapperClassName="gap-[6px]"
              placeholder="auto"
              aria-invalid={!!problems.webrtcIp || undefined}
              value={alias.webrtcIp}
              error={tried ? problems.webrtcIp : undefined}
              onChange={(event) => patchAlias({ webrtcIp: event.target.value })}
            />
            <SelectField
              label={t('raccoon.aliasForm.webrtcUdpLabel')}
              value={alias.webrtcUdp}
              options={webrtcUdpOptions}
              onChange={(webrtcUdp) => patchAlias({ webrtcUdp })}
            />
          </div>
          <Input
            label={t('raccoon.aliasForm.closedLoopbackPortsLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            placeholder="9222,9333-9340"
            aria-invalid={!!problems.closedLoopbackPorts || undefined}
            value={alias.closedLoopbackPorts}
            error={tried ? problems.closedLoopbackPorts : undefined}
            onChange={(event) =>
              patchAlias({ closedLoopbackPorts: event.target.value })
            }
          />
          <Switch
            label={t('raccoon.aliasForm.noiseLabel')}
            checked={alias.noise}
            onChange={(noise) => patchAlias({ noise })}
          />
        </Group>
      ) : (
        <Group title={t('raccoon.camoufoxForm.groupScreenPrivacy')}>
          <div className="grid grid-cols-2 gap-[12px]">
            <Input
              label={t('raccoon.camoufoxForm.webglVendor')}
              inputSize="xsmall"
              wrapperClassName="gap-[6px]"
              disabled={mode === 'edit' || batch}
              placeholder={
                batch
                  ? t('profileForm.batchAutoUniqueField')
                  : t('raccoon.camoufoxForm.autoFromOsSeed')
              }
              aria-invalid={(!batch && !!problems.webglVendor) || undefined}
              value={batch ? '' : alias.webglVendor}
              error={!batch && tried ? problems.webglVendor : undefined}
              onChange={(event) => {
                if (!batch) patchAlias({ webglVendor: event.target.value })
              }}
            />
            <Input
              label={t('raccoon.camoufoxForm.webglRenderer')}
              inputSize="xsmall"
              wrapperClassName="gap-[6px]"
              disabled={mode === 'edit' || batch}
              placeholder={
                batch
                  ? t('profileForm.batchAutoUniqueField')
                  : t('raccoon.camoufoxForm.autoFromOsSeed')
              }
              aria-invalid={(!batch && !!problems.webglRenderer) || undefined}
              value={batch ? '' : alias.webglRenderer}
              error={!batch && tried ? problems.webglRenderer : undefined}
              onChange={(event) => {
                if (!batch) patchAlias({ webglRenderer: event.target.value })
              }}
            />
          </div>
          <div className="grid grid-cols-3 gap-[12px]">
            <Input
              label={t('raccoon.camoufoxForm.screenWidth')}
              inputSize="xsmall"
              wrapperClassName="gap-[6px]"
              inputMode="numeric"
              placeholder="1920"
              aria-invalid={!!problems.screenWidth || undefined}
              value={alias.screenWidth}
              error={tried ? problems.screenWidth : undefined}
              onChange={(event) => patchAlias({ screenWidth: event.target.value })}
            />
            <Input
              label={t('raccoon.camoufoxForm.screenHeight')}
              inputSize="xsmall"
              wrapperClassName="gap-[6px]"
              inputMode="numeric"
              placeholder="1080"
              aria-invalid={!!problems.screenHeight || undefined}
              value={alias.screenHeight}
              error={tried ? problems.screenHeight : undefined}
              onChange={(event) => patchAlias({ screenHeight: event.target.value })}
            />
            <SelectField
              label={t('raccoon.camoufoxForm.dprLabel')}
              value={alias.devicePixelRatio}
              options={dprOptions}
              onChange={(devicePixelRatio) => patchAlias({ devicePixelRatio })}
            />
          </div>
          <div className="grid grid-cols-2 gap-[12px]">
            <SelectField
              label="WebRTC"
              value={alias.webrtc}
              options={webrtcOptions}
              onChange={(webrtc) => patchAlias({ webrtc })}
            />
            <div className="flex items-end pb-1">
              <Switch
                label="Do Not Track"
                checked={alias.doNotTrack}
                onChange={(doNotTrack) => patchAlias({ doNotTrack })}
              />
            </div>
          </div>
        </Group>
      )}

      <Group title={t('raccoon.form.groupRegion')}>
        <div className="grid grid-cols-2 gap-[12px]">
          <SelectField
            label={t('inlineEditor.timezoneLabel')}
            value={alias.timezone}
            options={timezones}
            onChange={(timezone) => patchAlias({ timezone })}
          />
          <SelectField
            label={t('inlineEditor.languageLabel')}
            value={alias.locale}
            options={locales}
            onChange={(locale) => patchAlias({ locale })}
          />
        </div>
        {tried && (problems.timezone || problems.locale) && (
          <p className="m-0 text-help text-error-text">
            {problems.timezone ?? problems.locale}
          </p>
        )}
        <Switch
          label={t('raccoon.otherForm.matchGeo')}
          checked={alias.geoip}
          onChange={(geoip) => patchAlias({ geoip })}
        />
        <div className="grid grid-cols-3 gap-[12px]">
          <Input
            label={t('raccoon.camoufoxForm.latitudeLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder="40.7128"
            aria-invalid={!!problems.latitude || undefined}
            value={alias.latitude}
            error={tried ? problems.latitude : undefined}
            onChange={(event) => patchAlias({ latitude: event.target.value })}
          />
          <Input
            label={t('raccoon.camoufoxForm.longitudeLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="decimal"
            placeholder="-74.0060"
            aria-invalid={!!problems.longitude || undefined}
            value={alias.longitude}
            error={tried ? problems.longitude : undefined}
            onChange={(event) => patchAlias({ longitude: event.target.value })}
          />
          <Input
            label={t('raccoon.camoufoxForm.accuracyLabel')}
            inputSize="xsmall"
            wrapperClassName="gap-[6px]"
            inputMode="numeric"
            placeholder="50"
            aria-invalid={!!problems.accuracy || undefined}
            value={alias.accuracy}
            error={tried ? problems.accuracy : undefined}
            onChange={(event) => patchAlias({ accuracy: event.target.value })}
          />
        </div>
      </Group>
    </div>
  )
}
