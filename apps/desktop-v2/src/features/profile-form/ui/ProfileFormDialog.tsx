import { useEffect, useRef, useState } from 'react'
import { Button, DialogModal, Popover, TabPanel, Tabs, Textarea } from '@proxyshard/shardx-ui-kit'
import { InfoIcon, LaunchArgsIcon, TemplateIcon } from '../../../shared/icons'
import { isMod } from '../../../shared/lib/keyboard'
import { commitFocusedField } from '../../../shared/lib/commitField'
import { useUnsaved } from '../../../shared/model/unsaved'
import { LoadError, LoadingRows } from '../../../shared/ui/ListStates'
import { useT } from '../../../shared/i18n'
import { settingsRefusal, useProfile } from '../../../entities/profile'
import { useRightsChange } from '../../../entities/space'
import { walkTheForm } from '../../tour/lib/profileTour'
import {
  batchProblemsOf,
  canSave,
  changedTabs,
  closeProfileForm,
  formTabs,
  formDirty,
  openProfileForm,
  patchAlias,
  patchBit,
  patchCloak,
  passwordProblemOf,
  problemsOf,
  readOnlyWhy,
  reloadProfileForm,
  requestBatchStop,
  rightsProblem,
  saveProfileForm,
  setProfileFormTab,
  useProfileForm,
  type ProfileFormTab,
} from '../model/useProfileForm'
import { parseBatchCount } from '../model/batch-create'
import { BasicsTab } from './BasicsTab'
import { ProxyTab } from './ProxyTab'
import { FingerprintTab } from './FingerprintTab'
import { ExtensionsTab } from './ExtensionsTab'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import { nativeFormProblem } from '../../../raccoon/profile-form-adapter'
import {
  NativeExtraLaunchArgsField,
  NativeFormStatus,
  NativeProfileTemplateControls,
} from '../../../raccoon/ProfileFormFields'
import { launchArgsProblem } from '../../../raccoon/launch-args'
import { useNativeSettings } from '../../../raccoon/settings-store'
import {
  nativeExtraLaunchArgsDirty,
  nativeStartUrlDirty,
  useNativeForm,
} from '../../../raccoon/native-form-state'
import { cloakFormProblem } from '../../../raccoon/cloak-form-adapter'
import { bitFormProblem } from '../../../raccoon/bit-form-adapter'
import { otherFormProblem } from '../../../raccoon/other-provider-form-adapter'
import {
  aliasModeFormProblem,
  useAliasModeForm,
} from '../../../raccoon/aliasmode-form-adapter'
import {
  camoufoxFormProblem,
  useCamoufoxForm,
} from '../../../raccoon/camoufox-form-adapter'
import { CloakBasicsTab } from './CloakBasicsTab'
import { CloakFingerprintTab } from './CloakFingerprintTab'
import { CloakProxyTab } from './CloakProxyTab'
import { BitBasicsTab } from './BitBasicsTab'
import { BitFingerprintTab } from './BitFingerprintTab'
import { AdspowerBasicsTab } from './OtherProviderTabs'
import {
  AliasBasicsTab,
  AliasEngineHeader,
  AliasFingerprintTab,
} from './AliasModeTabs'
import { CamoufoxBasicsTab, CamoufoxFingerprintTab } from './CamoufoxTabs'
import {
  adspowerTabProblems,
  aliasTabProblems,
  bitTabProblems,
  camoufoxTabProblems,
  cloakTabProblems,
} from '../model/profile-form-rules'

/** A tab's state in words, after its label (owner rule: never a dot alone). */
function TabState({ text, error }: { text: string; error?: boolean }) {
  return (
    <span
      data-tab-state={error ? 'error' : 'changed'}
      className={
        error
          ? 'inline-flex items-center gap-1 text-help text-error-text'
          : 'inline-flex items-center gap-1 text-help text-text-soft-400'
      }
    >
      <span
        aria-hidden="true"
        className={
          error
            ? 'size-[5px] rounded-full bg-error-base'
            : 'size-[5px] rounded-full bg-primary-base'
        }
      />
      {text}
    </span>
  )
}

/// The profile form, mounted once (App): "New profile" and "Edit Profile 7"
/// in one large dialog, four tabs, Cancel and Save (or Create profile). A new
/// profile's form has a quiet "Show me around" beside the tabs: the walk
/// through the form (the tour), on the form as it is.
/// Save is pressable only when something changed and every field is valid,
/// and the reason it is not shows as words beside it. While it saves the
/// fields are read-only. Cmd/Ctrl+S saves: an app command cannot run while a
/// dialog has the keyboard, so the form listens for it itself.
export function ProfileFormDialog() {
  const t = useT()
  const s = useProfileForm()
  const nativeContext = useNativeForm()
  const nativeAllowlist = useNativeSettings(
    (state) => state.value?.shardbrowserLaunchArgAllowlist ?? '',
  )
  useAliasModeForm()
  useCamoufoxForm()
  const { open, mode, tab, draft, status, error, session } = s
  const [argsOpen, setArgsOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const argsAnchorRef = useRef<HTMLButtonElement>(null)
  const templateAnchorRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setArgsOpen(false)
    setTemplateOpen(false)
  }, [open, session])
  const isCloak = s.provider === 'cloakbrowser'
  const isBit = s.provider === 'bitbrowser'
  const isAdspower = s.provider === 'adspower'
  const isAlias = s.provider === 'aliasmode'
  const isCamoufox = s.provider === 'camoufox'
  const isProvider = isCloak || isBit || isAdspower || isAlias || isCamoufox
  const nameRef = useRef<HTMLInputElement>(null)
  const dirty = formDirty(s)
  const changed = changedTabs(s)
  if (
    isNativeRaccoon() &&
    !isProvider &&
    (nativeStartUrlDirty() || nativeExtraLaunchArgsDirty())
  )
    changed.add('basics')
  const problems = problemsOf(draft, { batch: s.batch })
  const batchProblems = batchProblemsOf(s)
  const batchCountParsed = s.batch ? parseBatchCount(s.batchCount) : null
  // A new profile's password, while one is typed: too short, or the repeat differs.
  const passwordProblem = passwordProblemOf(s)
  const saving = status === 'saving'
  // The list's name until the form has loaded, so the title never reads "Edit ".
  const listed = useProfile((st) => st.profiles.find((p) => p.id === s.id))
  const name = s.saved?.form.name ?? listed?.name ?? ''
  // A team's profile without Edit opens to read: every field shows, nothing changes.
  useRightsChange()
  const readOnly = listed && !isProvider ? readOnlyWhy(s) : null
  const refused = readOnly || isProvider ? null : rightsProblem(s)
  const hidden = !isProvider && mode === 'edit' && listed ? settingsRefusal(listed) : null

  // Every exit the dialog cannot see (a page change, quitting) asks first.
  useUnsaved(
    open && dirty
      ? {
          id: 'profile-form',
          label:
            mode === 'create'
              ? s.batch
                ? t('profileForm.batchNewTitle')
                : t('profileForm.newTitle')
              : name,
          save: saveProfileForm,
          discard: closeProfileForm,
        }
      : null,
  )

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (!isMod(e) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return
      // Never the browser's own Save page; with nothing to save, nothing happens.
      e.preventDefault()
      // The field that has the keyboard commits first: the save reads what the screen shows.
      commitFocusedField()
      if (!e.repeat && canSave()) void saveProfileForm()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  // A new profile's name is selected as it shows, so typing replaces it.
  const ready = !!draft
  useEffect(() => {
    if (!open || !ready || mode !== 'create') return
    const id = requestAnimationFrame(() => {
      nameRef.current?.focus()
      nameRef.current?.select()
    })
    return () => cancelAnimationFrame(id)
  }, [open, ready, mode, session])

  const labels: Record<ProfileFormTab, string> = {
    basics: t('profileForm.tabBasics'),
    proxy: t('profileForm.tabProxy'),
    fingerprint: t('profileForm.tabFingerprint'),
    extensions: t('profileForm.tabExtensions'),
  }
  const visibleTabs = formTabs(s.provider, draft?.alias?.aliasEngine)
  const activeTab: ProfileFormTab = visibleTabs.includes(tab) ? tab : 'basics'
  const items = visibleTabs.map((value) => {
    const cloakError =
      !!problems.cloak &&
      (value === 'basics' || value === 'proxy' || value === 'fingerprint') &&
      cloakTabProblems(problems.cloak, value)
    const bitError =
      !!problems.bit &&
      (value === 'basics' || value === 'proxy' || value === 'fingerprint') &&
      bitTabProblems(problems.bit, value)
    const adspowerError =
      !!problems.adspower &&
      (value === 'basics' || value === 'proxy') &&
      adspowerTabProblems(problems.adspower, value)
    const aliasError =
      !!problems.alias &&
      (value === 'basics' || value === 'proxy' || value === 'fingerprint') &&
      aliasTabProblems(problems.alias, value)
    const camoufoxError =
      !!problems.camoufox &&
      (value === 'basics' || value === 'proxy' || value === 'fingerprint') &&
      camoufoxTabProblems(problems.camoufox, value)
    const error =
      cloakError ||
      bitError ||
      adspowerError ||
      aliasError ||
      camoufoxError ||
      (value === 'basics' &&
        (!!batchProblems.count ||
          !!batchProblems.prefix ||
          !!problems.name ||
          !!problems.notes ||
          (!!passwordProblem && s.tried)))
    return {
      value,
      label: labels[value],
      badge: error ? (
        <TabState error text={t('profileForm.tabError')} />
      ) : changed.has(value) ? (
        <TabState text={t('profileForm.tabChanged')} />
      ) : undefined,
    }
  })

  const note =
    status === 'conflict' ? (
      <span role="alert">
        {t('profileForm.conflict')}{' '}
        {s.theirs && (
          <Button mode="link" size="3xsmall" onClick={reloadProfileForm}>
            {t('profileForm.reload')}
          </Button>
        )}
      </span>
    ) : status === 'error' && draft ? (
      <span role="alert" className="flex flex-col">
        <span className="text-error-text">{error}</span>
        {s.errorDetail && <span data-error-detail>{s.errorDetail}</span>}
      </span>
    ) : readOnly && draft ? (
      <span data-read-only>{t('profileForm.readOnly', { why: readOnly })}</span>
    ) : saving || !draft ? null : batchProblems.count ? (
      batchProblems.count
    ) : batchProblems.prefix ? (
      batchProblems.prefix
    ) : problems.name ? (
      problems.name
    ) : problems.notes ? (
      problems.notes
    ) : passwordProblem ? (
      <span data-password-problem>{passwordProblem}</span>
    ) : refused ? (
      <span data-rights-problem>{refused}</span>
    ) : s.badFields.length > 0 ? (
      t('profileForm.numberInvalid')
    ) : isCloak && cloakFormProblem() ? (
      <span data-cloak-problem>{cloakFormProblem()}</span>
    ) : isBit && bitFormProblem() ? (
      <span>{bitFormProblem()}</span>
    ) : isAdspower && otherFormProblem() ? (
      <span>{otherFormProblem()}</span>
    ) : isAlias && aliasModeFormProblem() ? (
      <span>{aliasModeFormProblem()}</span>
    ) : isCamoufox && camoufoxFormProblem() ? (
      <span>{camoufoxFormProblem()}</span>
    ) : isNativeRaccoon() && !isProvider && nativeFormProblem() ? (
      <NativeFormStatus />
    ) : mode === 'edit' && !dirty ? (
      t('profileForm.noChanges')
    ) : isNativeRaccoon() ? (
      isProvider ? null : (
        <NativeFormStatus />
      )
    ) : null

  return (
    <DialogModal
      open={open}
      showClose={!saving}
      onOpenChange={(o) => {
        if (!o && !saving) closeProfileForm()
      }}
      title={
        mode === 'create'
          ? s.batch
            ? t('profileForm.batchNewTitle')
            : t('profileForm.newTitle')
          : readOnly
            ? t('profileForm.viewTitle', { name })
            : t('profileForm.editTitle', { name })
      }
      size="lg"
      // At most 85% of the window; the body scrolls, the footer stays.
      className="max-h-[calc(var(--viewport-h)*0.85)]!"
      dirty={dirty && !saving}
      initialFocusRef={nameRef}
      footer={
        saving && s.batch && s.batchProgress ? (
          <>
            <span className="mr-auto text-help text-text-sub-600" role="status">
              {s.batchProgress.stopRequested
                ? t('profileForm.batchStopping', {
                    done: s.batchProgress.completed,
                    total: s.batchProgress.total,
                  })
                : t('profileForm.batchProgress', {
                    current: Math.min(
                      s.batchProgress.completed + 1,
                      s.batchProgress.total,
                    ),
                    total: s.batchProgress.total,
                  })}
            </span>
            <Button
              size="xsmall"
              mode="stroke"
              variant="neutral"
              disabled={s.batchProgress.stopRequested}
              onClick={requestBatchStop}
            >
              {t('profileForm.batchStopAfterCurrent')}
            </Button>
          </>
        ) : undefined
      }
      {...(readOnly
        ? { cancelLabel: t('profileForm.close') }
        : {
            onConfirm: () => {
              commitFocusedField()
              void saveProfileForm()
            },
            confirmLabel: saving
              ? t('profileForm.saving')
              : mode === 'create'
                ? s.batch
                  ? batchCountParsed === 1
                    ? t('profileForm.create')
                    : batchCountParsed !== null
                      ? t('profileForm.batchCreateCount', { n: batchCountParsed })
                      : t('profileForm.batchCreate')
                  : t('profileForm.create')
                : t('profileForm.save'),
          })}
      isLoading={saving}
      isDisabled={!canSave(s)}
      footerNote={note}
    >
      {draft ? (
        <div data-profile-form className="flex flex-col">
          {isAlias && draft.alias && <AliasEngineHeader draft={draft} />}
          {/* The tabs stay in view while a long tab scrolls under them. */}
          <div className="sticky top-0 z-[1] flex items-center gap-3 bg-bg-raised">
            <div className="min-w-0 flex-1">
              <Tabs
                aria-label={t('profileForm.tabsLabel')}
                idBase="profile-form"
                variant="line"
                items={items}
                value={activeTab}
                onChange={(v) => setProfileFormTab(v as ProfileFormTab)}
              />
            </div>
            {(() => {
              const showShardArgs = isNativeRaccoon() && !isProvider
              const isAliasChromium = isAlias && draft?.alias?.aliasEngine === 'chromium'
              const showExtraArgs =
                !readOnly &&
                !hidden &&
                !!draft &&
                (showShardArgs || isCloak || isBit || isAliasChromium)
              const extraArgsError = showShardArgs
                ? launchArgsProblem(nativeContext.extraLaunchArgs, nativeAllowlist)
                : isCloak
                  ? problems.cloak?.extraLaunchArgs ?? null
                  : isBit
                    ? problems.bit?.launchArgs ?? null
                    : isAliasChromium
                      ? problems.alias?.extraLaunchArgs ?? null
                      : null
              const extraArgsFilled = showShardArgs
                ? nativeContext.extraLaunchArgs.trim().length > 0
                : isCloak
                  ? Boolean(draft?.cloak?.extraLaunchArgs.trim())
                  : isBit
                    ? Boolean(draft?.bit?.launchArgs.trim())
                    : isAliasChromium
                      ? Boolean(draft?.alias?.extraLaunchArgs.trim())
                      : false
              return showExtraArgs ? (
                <>
                  <Button
                    ref={argsAnchorRef}
                    type="button"
                    variant="neutral"
                    mode="link"
                    size="3xsmall"
                    className={
                      extraArgsError ? 'shrink-0 text-error-text!' : 'shrink-0'
                    }
                    data-extra-launch-args
                    disabled={saving}
                    leftIcon={<LaunchArgsIcon className="size-3.5" />}
                    onClick={() => setArgsOpen((prev) => !prev)}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span>{t('settings.extraArgsTitle')}</span>
                      {(extraArgsError || extraArgsFilled) && (
                        <span
                          aria-hidden="true"
                          className={
                            extraArgsError
                              ? 'size-[5px] rounded-full bg-error-base'
                              : 'size-[5px] rounded-full bg-primary-base'
                          }
                        />
                      )}
                    </span>
                  </Button>
                  <Popover
                    open={argsOpen}
                    onOpenChange={setArgsOpen}
                    anchorRef={argsAnchorRef}
                    side="bottom"
                    align="end"
                    className="w-[360px] p-3.5"
                    aria-label={t('settings.extraArgsTitle')}
                  >
                    {showShardArgs ? (
                      <NativeExtraLaunchArgsField />
                    ) : isCloak && draft?.cloak ? (
                      <Textarea
                        aria-label={t('raccoon.cloakForm.extraArgsLabel')}
                        label={t('raccoon.cloakForm.extraArgsLabel')}
                        rows={3}
                        className="mono"
                        spellCheck={false}
                        maxLength={8192}
                        placeholder={t('raccoon.cloakForm.extraArgsHint')}
                        value={draft.cloak.extraLaunchArgs}
                        error={problems.cloak?.extraLaunchArgs}
                        onChange={(event) =>
                          patchCloak({ extraLaunchArgs: event.target.value })
                        }
                      />
                    ) : isBit && draft?.bit ? (
                      <Textarea
                        aria-label={t('raccoon.bitForm.startArgs')}
                        label={t('raccoon.bitForm.startArgs')}
                        rows={3}
                        className="mono"
                        spellCheck={false}
                        maxLength={1024}
                        placeholder={t('raccoon.bitForm.startArgsHint')}
                        value={draft.bit.launchArgs}
                        error={problems.bit?.launchArgs}
                        onChange={(event) =>
                          patchBit({ launchArgs: event.target.value })
                        }
                      />
                    ) : isAliasChromium && draft?.alias ? (
                      <Textarea
                        aria-label={t('raccoon.cloakForm.extraArgsLabel')}
                        label={t('raccoon.cloakForm.extraArgsLabel')}
                        rows={3}
                        className="mono"
                        spellCheck={false}
                        maxLength={8192}
                        placeholder={t('raccoon.cloakForm.extraArgsHint')}
                        value={draft.alias.extraLaunchArgs}
                        error={problems.alias?.extraLaunchArgs}
                        onChange={(event) =>
                          patchAlias({ extraLaunchArgs: event.target.value })
                        }
                      />
                    ) : null}
                  </Popover>
                </>
              ) : null
            })()}
            {isNativeRaccoon() && !isProvider && !readOnly && !hidden && draft && (
              <>
                <Button
                  ref={templateAnchorRef}
                  type="button"
                  variant="neutral"
                  mode="link"
                  size="3xsmall"
                  className="shrink-0"
                  data-save-as-template
                  disabled={saving}
                  leftIcon={<TemplateIcon className="size-3.5" />}
                  onClick={() => setTemplateOpen((prev) => !prev)}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span>{t('raccoon.presets.sectionLabel')}</span>
                    {mode === 'create' && Boolean(nativeContext.selectedTemplateId) && (
                      <span
                        aria-hidden="true"
                        className="size-[5px] rounded-full bg-primary-base"
                      />
                    )}
                  </span>
                </Button>
                <Popover
                  open={templateOpen}
                  onOpenChange={setTemplateOpen}
                  anchorRef={templateAnchorRef}
                  side="bottom"
                  align="end"
                  className="w-[360px] p-3.5"
                  aria-label={t('raccoon.presets.sectionLabel')}
                >
                  <NativeProfileTemplateControls
                    onSaved={() => setTemplateOpen(false)}
                  />
                </Popover>
              </>
            )}
            {mode === 'create' && !s.batch && !isProvider && !isNativeRaccoon() && (
              // The walk is about making a profile, so only its form has it. A
              // quiet link, as the (i) on a page: the form's own buttons stay Cancel and Create.
              <Button
                variant="neutral"
                mode="link"
                size="3xsmall"
                className="shrink-0"
                disabled={saving}
                leftIcon={<InfoIcon className="size-3.5" />}
                onClick={walkTheForm}
              >
                {t('profileForm.showMe')}
              </Button>
            )}
          </div>
          <fieldset
            disabled={saving || !!readOnly}
            data-read-only={readOnly ? '' : undefined}
            className="m-0 min-w-0 border-0 p-0"
          >
            <TabPanel tabsId="profile-form" value={activeTab} className="py-4">
              {/* A team row's settings the server did not send: only its row's own fields are known. */}
              {activeTab !== 'basics' && hidden ? (
                <p data-settings-hidden className="m-0 text-secondary text-text-sub-600">
                  {hidden}
                </p>
              ) : activeTab === 'basics' ? (
                isCloak ? (
                  <CloakBasicsTab draft={draft} nameRef={nameRef} />
                ) : isBit ? (
                  <BitBasicsTab draft={draft} nameRef={nameRef} />
                ) : isAdspower ? (
                  <AdspowerBasicsTab draft={draft} nameRef={nameRef} />
                ) : isAlias ? (
                  <AliasBasicsTab draft={draft} nameRef={nameRef} />
                ) : isCamoufox ? (
                  <CamoufoxBasicsTab draft={draft} nameRef={nameRef} />
                ) : (
                  <BasicsTab draft={draft} nameRef={nameRef} />
                )
              ) : activeTab === 'proxy' ? (
                isCloak ? (
                  <CloakProxyTab draft={draft} />
                ) : (
                  <ProxyTab draft={draft} />
                )
              ) : activeTab === 'fingerprint' ? (
                isCloak ? (
                  <CloakFingerprintTab draft={draft} />
                ) : isBit ? (
                  <BitFingerprintTab draft={draft} />
                ) : isAlias ? (
                  <AliasFingerprintTab draft={draft} />
                ) : isCamoufox ? (
                  <CamoufoxFingerprintTab draft={draft} />
                ) : (
                  <FingerprintTab key={session} draft={draft} />
                )
              ) : (
                <ExtensionsTab draft={draft} />
              )}
            </TabPanel>
          </fieldset>
        </div>
      ) : status === 'error' ? (
        <LoadError
          headingLevel={3}
          className="py-4"
          what={t('otherStates.profile')}
          error={error}
          onRetry={() =>
            openProfileForm(
              s.mode === 'edit' && s.id
                ? { mode: 'edit', id: s.id, tab }
                : { mode: 'create', batch: s.batch, tab },
            )
          }
        />
      ) : (
        <div className="py-4">
          <LoadingRows rows={5} rowHeight={44} />
        </div>
      )}
    </DialogModal>
  )
}
