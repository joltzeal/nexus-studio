import { useNav } from '../shared/model/navigation'
import { useEffect, useRef, useState } from 'react'
import {
  Badge,
  Button,
  DialogModal,
  Input,
  ProgressBar,
  SegmentControl,
  Switch,
  TabPanel,
  Tabs,
  useTheme,
  type Theme,
} from '@proxyshard/shardx-ui-kit'
import { PageBody, PageHeader } from '../widgets/PageHeader'
import { savedLang, useLang, useT, type T } from '../shared/i18n'
import { SettingRow, SettingsGroup } from '../pages/settings/SettingRow'
import { SaveBar } from '../pages/settings/SaveBar'
import { useUnsaved } from '../shared/model/unsaved'
import { nativeApi, nativeError, type FingerprintLibrarySummary } from './api'
import { workspace, useWorkspace } from './store'
import {
  loadNativeSettings,
  saveNativeSettings,
  useNativeSettings,
} from './settings-store'
import {
  isValidGeoCustomUrl,
  isValidStunServer,
  type WorkbenchSettings,
} from './settings-api'
import {
  NativeGeneral,
  NativeProfileDefaults,
  NativeShardBrowserDefaults,
  NativeProxyProbes,
  NativeTags,
  NativeViews,
  NativeInfo,
} from './SettingsSections'
import { NativeProfileTemplates } from './ProfileTemplates'
import { SelectField } from '../shared/ui/SelectField'
import { ThemePresetPicker } from '../shared/ui/ThemePresetPicker'
import { useInterfaceSize, INTERFACE_SIZES } from '../shared/model/interfaceSize'
import { useMotion } from '../shared/model/motion'
import { useThemePreset } from '../shared/model/themePreset'
import { NativeAutomationApiSettings } from './automation/ApiSettings'
import { NativeSyncSettings } from './team-sync/NativeSyncSettings'
import { CloakBrowserLab } from './CloakBrowserLab'
import { AliasModeLab } from './AliasModeLab'
import { CamoufoxLab } from './CamoufoxLab'
import { LaboratoryGate } from './LaboratoryGate'
import { isLaboratoryLicensed, useLaboratoryLicense } from './laboratory-license'
import {
  BitBrowserGuide,
  useBitBrowserEndpointEditor,
  useBitBrowserLauncher,
} from './BitBrowserGuide'
import { toast } from '../shared/model/toast'
import { useLabUnlock } from './app-meta'
import { kernelUpdates, useKernelUpdate } from './kernel-updates'

type SettingsTab =
  | 'general'
  | 'profiles'
  | 'tags'
  | 'views'
  | 'api'
  | 'helper'
  | 'storage'
  | 'sync'
  | 'other'
  | 'about'
  | 'laboratory'
  | 'appearance'
type KernelAction = 'check' | 'cancel' | 'delete'

function getSettingsTabs(t: T): { value: SettingsTab; label: string }[] {
  return [
    { value: 'general', label: t('settings.tabGeneral') },
    { value: 'appearance', label: t('settings.tabAppearance') },
    { value: 'profiles', label: t('settings.tabProfiles') },
    { value: 'tags', label: t('settings.tabTags') },
    { value: 'views', label: t('settings.tabViews') },
    { value: 'api', label: t('settings.tabApi') },
    { value: 'helper', label: t('settings.tabHelper') },
    { value: 'storage', label: t('settings.tabStorage') },
    { value: 'sync', label: t('settings.tabSync') },
    { value: 'other', label: t('settings.tabOther') },
    { value: 'laboratory', label: t('settings.tabLaboratory') },
    { value: 'about', label: t('settings.tabAbout') },
  ]
}

function getCapabilityNote(
  tab: SettingsTab,
  t: T,
): { title: string; help: string } | null {
  if (tab === 'helper') {
    return {
      title: t('raccoon.settings.helperCapTitle'),
      help: t('raccoon.settings.helperCapHelp'),
    }
  }
  return null
}

async function refreshNativeStatus() {
  const results = await Promise.allSettled([
    workspace.loadKernels('shardbrowser'),
    workspace.refresh(),
  ])
  const errors = results.flatMap((result) =>
    result.status === 'rejected' ? [nativeError(result.reason).message] : [],
  )
  if (errors.length > 0) throw new Error(errors.join('；'))
}

function NativeAppearance() {
  const t = useT()
  const { theme, setTheme } = useTheme()
  const preset = useThemePreset((state) => state.preset)
  const size = useInterfaceSize((state) => state.choice)
  const reduce = useMotion((state) => state.reduce)
  return (
    <SettingsGroup>
      <SettingRow
        id="native-theme"
        title={t('settings.themeTitle')}
        help={t('raccoon.settings.themeHelp')}
        control={({ labelId, helpId }) => (
          <SegmentControl
            fit
            size="xsmall"
            aria-labelledby={labelId}
            aria-describedby={helpId}
            value={theme}
            onChange={(value) => setTheme(value as Theme)}
            items={[
              { value: 'light', label: t('settings.themeLight') },
              { value: 'dark', label: t('settings.themeDark') },
              { value: 'system', label: t('settings.themeSystem') },
            ]}
          />
        )}
      />
      <SettingRow
        id="native-theme-preset"
        title={t('settings.themePresetTitle')}
        help={t('settings.themePresetHelp')}
        below={({ labelId, helpId }) => (
          <ThemePresetPicker
            ariaLabelledBy={labelId}
            ariaDescribedBy={helpId}
            value={preset}
            onChange={(value) => useThemePreset.getState().setPreset(value)}
          />
        )}
      />
      <SettingRow
        id="native-interface-size"
        title={t('settings.interfaceSizeTitle')}
        help={t('settings.interfaceSizeHelp')}
        control={({ labelId }) => (
          <div className="w-[200px]">
            <SelectField
              aria-labelledby={labelId}
              value={size}
              options={[
                {
                  value: 'auto' as const,
                  label: t('settings.interfaceSizeAuto', { n: 100 }),
                },
                ...INTERFACE_SIZES.map((value) => ({ value, label: `${value}%` })),
              ]}
              onChange={(value) => useInterfaceSize.getState().setSize(value)}
            />
          </div>
        )}
      />
      <SettingRow
        id="native-reduce-motion"
        title={t('settings.reduceMotion')}
        help={t('settings.motionHelp')}
        control={({ labelId }) => (
          <Switch
            aria-labelledby={labelId}
            checked={reduce}
            onChange={(value) => useMotion.getState().setReduce(value)}
          />
        )}
      />
    </SettingsGroup>
  )
}

export function NativeSettingsPage() {
  const state = useWorkspace()
  const shardUpdate = useKernelUpdate('shardbrowser')
  const settings = useNativeSettings((state) => state.value)
  const settingsError = useNativeSettings((state) => state.error)
  const [draftSettings, setDraftSettings] = useState<WorkbenchSettings | null>(null)
  const connection = state.connections.find((row) => row.providerId === 'shardbrowser')
  const activeProvider = state.connections.find(
    (row) => row.id === state.connectionId,
  )?.providerId
  const shardBrowserWorkspace =
    activeProvider === 'shardbrowser' && state.connectionId === connection?.id
  const cloakConnection = state.connections.find(
    (row) => row.providerId === 'cloakbrowser',
  )
  const aliasConnection = state.connections.find((row) => row.providerId === 'aliasmode')
  const camoufoxConnection = state.connections.find(
    (row) => row.providerId === 'camoufox',
  )
  const bitConnection = state.connections.find((row) => row.providerId === 'bitbrowser')
  const workspaceBitProbe =
    bitConnection && state.connectionId === bitConnection.id ? state.probe : null
  const savedCloakEnabled = cloakConnection?.enabled ?? false
  const savedEnabled = connection?.enabled ?? false
  const [labTab, setLabTab] = useState<
    'cloakbrowser' | 'aliasmode' | 'shardbrowser' | 'camoufox'
  >('cloakbrowser')
  const tab = useNav((state) => state.settingsTab) as SettingsTab
  const t = useT()
  const settingsTabs = getSettingsTabs(t)
  const labUnlocked = useLabUnlock((state) => state.unlocked)
  const labStatus = useLaboratoryLicense((state) => state.status)
  const labLicensed = isLaboratoryLicensed(labStatus)
  const tabs = labUnlocked
    ? settingsTabs
    : settingsTabs.filter((row) => row.value !== 'laboratory')
  const setTab = (value: SettingsTab) => {
    void useNav.getState().openSettings(value)
  }
  useEffect(() => {
    if (tab === 'laboratory' && !labUnlocked) {
      void useNav.getState().openSettings('general')
    }
  }, [tab, labUnlocked])
  const [draftEnabled, setDraftEnabled] = useState<boolean | null>(null)
  const [draftCloakEnabled, setDraftCloakEnabled] = useState<boolean | null>(null)
  const [draftAliasEnabled, setDraftAliasEnabled] = useState<boolean | null>(null)
  const [draftCamoufoxEnabled, setDraftCamoufoxEnabled] = useState<boolean | null>(null)
  useEffect(() => {
    if (labLicensed) return
    if (draftEnabled === true) setDraftEnabled(null)
    if (draftCloakEnabled === true) setDraftCloakEnabled(null)
    if (draftAliasEnabled === true) setDraftAliasEnabled(null)
    if (draftCamoufoxEnabled === true) setDraftCamoufoxEnabled(null)
    setDeleteBlocked(false)
    setAliasBlocked(false)
    setCamoufoxBlocked(false)
  }, [
    labLicensed,
    draftEnabled,
    draftCloakEnabled,
    draftAliasEnabled,
    draftCamoufoxEnabled,
  ])
  const [deleteBlocked, setDeleteBlocked] = useState(false)
  const [aliasBlocked, setAliasBlocked] = useState(false)
  const [camoufoxBlocked, setCamoufoxBlocked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [kernelAction, setKernelAction] = useState<KernelAction | null>(null)
  const [kernelError, setKernelError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [loadingKernels, setLoadingKernels] = useState(true)
  const [deleteVersion, setDeleteVersion] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [fingerprintLibrary, setFingerprintLibrary] =
    useState<FingerprintLibrarySummary | null>(null)
  const [fingerprintError, setFingerprintError] = useState<string | null>(null)
  const [bitGroups, setBitGroups] = useState<{ id: string; name: string }[]>([])
  const [bitError, setBitError] = useState<string | null>(null)
  const [bitProbe, setBitProbe] = useState<typeof workspaceBitProbe>(workspaceBitProbe)
  const [syncingBit, setSyncingBit] = useState(false)
  const bitLauncher = useBitBrowserLauncher()
  const bitEndpoint = useBitBrowserEndpointEditor()
  const actionLock = useRef(false)
  const savingLock = useRef(false)
  const enabled = draftEnabled ?? savedEnabled
  const cloakEnabled = draftCloakEnabled ?? savedCloakEnabled
  const savedAliasEnabled = aliasConnection?.enabled ?? false
  const aliasEnabled = draftAliasEnabled ?? savedAliasEnabled
  const savedCamoufoxEnabled = camoufoxConnection?.enabled ?? false
  const camoufoxEnabled = draftCamoufoxEnabled ?? savedCamoufoxEnabled
  // A failed save can already have persisted the switch before its readback
  // fails. Keep the draft and Save bar until a complete save succeeds.
  const settingsDirty =
    draftSettings !== null && JSON.stringify(draftSettings) !== JSON.stringify(settings)
  const cloakDirty =
    draftCloakEnabled !== null &&
    (cloakEnabled !== savedCloakEnabled || saveError !== null || saving)
  const camoufoxDirty =
    draftCamoufoxEnabled !== null &&
    (camoufoxEnabled !== savedCamoufoxEnabled || saveError !== null || saving)
  const dirty =
    settingsDirty ||
    (draftEnabled !== null &&
      (enabled !== savedEnabled || saveError !== null || saving)) ||
    (draftAliasEnabled !== null &&
      (aliasEnabled !== savedAliasEnabled || saveError !== null || saving)) ||
    cloakDirty ||
    camoufoxDirty
  const currentSettings = draftSettings ?? settings
  const probeProblem = currentSettings
    ? !isValidGeoCustomUrl(currentSettings.geoCustomUrl ?? '')
      ? t('settings.probeBadUrl')
      : !isValidStunServer(currentSettings.stunServer ?? '')
        ? t('settings.probeBadHost')
        : null
    : null
  const kernelBusy =
    loadingKernels || kernelAction !== null || state.kernels?.downloading === true
  const download = state.kernels?.download
  const downloading = state.kernels?.downloading === true
  const updateDownloading = shardUpdate.phase === 'downloading'
  const cancelling = kernelAction === 'cancel' || download?.phase === 'cancelling'
  const phaseLabels = {
    idle: t('raccoon.settings.phaseIdle'),
    preparing: t('raccoon.settings.phasePreparing'),
    downloading: t('raccoon.settings.phaseDownloading'),
    extracting: t('raccoon.settings.phaseExtracting'),
    verifying: t('raccoon.settings.phaseVerifying'),
    cancelling: t('raccoon.settings.phaseCancelling'),
    cancelled: t('raccoon.settings.phaseCanceled'),
    ready: t('raccoon.settings.phaseReady'),
    failed: t('raccoon.settings.phaseFailed'),
  }
  const upToDateVersion = shardUpdate.installedVersion ?? shardUpdate.latestVersion ?? ''
  const shardUpdateStatus = loadingKernels
    ? t('raccoon.lab.readingManifest')
    : shardUpdate.phase === 'checking'
      ? t('raccoon.settings.updateCheckingBg')
      : shardUpdate.phase === 'update_available'
        ? shardUpdate.latestVersion
          ? t('raccoon.settings.updateAvailableVersion', {
              version: shardUpdate.latestVersion,
            })
          : t('raccoon.settings.updateAvailable')
        : shardUpdate.phase === 'downloading'
          ? shardUpdate.latestVersion
            ? t('raccoon.settings.downloadingBgVersion', {
                version: shardUpdate.latestVersion,
              })
            : t('raccoon.settings.downloadingBg')
          : shardUpdate.phase === 'up_to_date'
            ? upToDateVersion
              ? t('raccoon.settings.upToDateVersion', { version: upToDateVersion })
              : t('raccoon.settings.upToDate')
            : shardUpdate.phase === 'cancelled'
              ? t('raccoon.settings.bgDownloadCanceled')
              : shardUpdate.phase === 'failed'
                ? t('raccoon.settings.autoUpdateFailed')
                : state.kernels
                  ? t('raccoon.lab.platformLabel', { platform: state.kernels.platform })
                  : t('raccoon.settings.waitingBgCheck')

  useEffect(() => {
    setBitProbe(workspaceBitProbe)
  }, [workspaceBitProbe])

  useEffect(() => {
    if (!bitConnection?.enabled) {
      setBitProbe(null)
      return
    }
    if (tab !== 'general') return
    let active = true
    const read = async () => {
      try {
        const value = await nativeApi.call('browser_connection_probe', {
          id: bitConnection.id,
        })
        if (active) {
          setBitProbe(value as NonNullable<typeof workspaceBitProbe>)
          setBitError(null)
        }
      } catch (error) {
        if (active) setBitError(nativeError(error).message)
      }
    }
    void read()
    const timer = setInterval(() => void read(), 3000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [bitConnection?.enabled, bitConnection?.id, tab])

  useEffect(() => {
    if (!bitConnection?.enabled || !bitProbe?.connected) {
      setBitGroups([])
      return
    }
    let active = true
    void nativeApi.call('browser_group_list', { connectionId: bitConnection.id }).then(
      (value) => {
        if (!active || !Array.isArray(value)) return
        setBitGroups(
          value.flatMap((row) => {
            if (!row || typeof row !== 'object') return []
            const item = row as Record<string, unknown>
            return typeof item.id === 'string' && typeof item.name === 'string'
              ? [{ id: item.id, name: item.name }]
              : []
          }),
        )
        setBitError(null)
      },
      (error) => {
        if (active) setBitError(nativeError(error).message)
      },
    )
    return () => {
      active = false
    }
  }, [bitConnection?.enabled, bitConnection?.id, bitProbe?.connected])

  const saveBitGroup = async (defaultGroupId: string) => {
    if (!bitConnection || saving) return
    setBitError(null)
    try {
      await nativeApi.call('browser_connection_save', {
        input: {
          id: bitConnection.id,
          providerId: 'bitbrowser',
          name: bitConnection.name,
          endpoint: bitConnection.endpoint,
          apiKey: bitConnection.apiKey,
          defaultGroupId,
          scopeLabel: bitConnection.scopeLabel,
        },
      })
      await workspace.reloadConnections()
    } catch (error) {
      setBitError(nativeError(error).message)
    }
  }

  const syncAllBitProfiles = async () => {
    if (!bitConnection || syncingBit || saving) return
    setSyncingBit(true)
    setBitError(null)
    try {
      const created = await workspace.syncAllVendorProfiles(bitConnection.id)
      toast.saved(
        created.length === 0
          ? t('raccoon.attach.syncAllUpToDate')
          : created.length === 1
            ? t('raccoon.attach.attachedOne')
            : t('raccoon.attach.attachedMany', { n: created.length }),
      )
    } catch (error) {
      const parsed = nativeError(error)
      setBitError(parsed.message)
      toast.fail({ title: t('raccoon.attach.failed'), detail: parsed })
    } finally {
      setSyncingBit(false)
    }
  }

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        await workspace.loadKernels('shardbrowser')
        if (active) setStatusError(null)
      } catch (error) {
        if (active) setStatusError(nativeError(error).message)
      } finally {
        if (active) {
          setLoadingKernels(false)
          // A silent background download must remain observable while this
          // page is open, including the short interval before native status
          // reports its first active phase.
          if (workspace.state.kernels?.downloading || updateDownloading)
            timer = setTimeout(read, 1000)
        }
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [state.kernels?.downloading, updateDownloading])

  useEffect(() => {
    if (
      !labLicensed ||
      tab !== 'laboratory' ||
      labTab !== 'shardbrowser' ||
      !connection?.enabled
    )
      return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const value = (await nativeApi.call('shardbrowser_fingerprint_library', {
          connectionId: connection.id,
        })) as FingerprintLibrarySummary
        if (!active) return
        setFingerprintLibrary(value)
        setFingerprintError(null)
        const busy = [
          'checking',
          'preparing',
          'downloading',
          'extracting',
          'verifying',
        ].includes(value.phase)
        if (busy) {
          timer = setTimeout(() => void read(), 1500)
        } else if (value.phase === 'idle' && value.officialCount === 0) {
          await nativeApi.call('shardbrowser_fingerprint_sync')
          timer = setTimeout(() => void read(), 30000)
        }
      } catch (error) {
        if (active) setFingerprintError(nativeError(error).message)
        if (active) timer = setTimeout(() => void read(), 5000)
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [labLicensed, tab, labTab, connection?.enabled, connection?.id])

  const save = async () => {
    if (savingLock.current || actionLock.current || probeProblem !== null) return false
    savingLock.current = true
    setSaving(true)
    setSaveError(null)
    try {
      // Confirm each completed write so a later failure keeps only the
      // remaining edits in the Save bar.
      if (settingsDirty && draftSettings) {
        await saveNativeSettings(draftSettings)
        setDraftSettings(null)
      }
      if (draftCloakEnabled !== null) {
        await workspace.enable('cloakbrowser', cloakEnabled)
        setDraftCloakEnabled(null)
      }
      if (draftAliasEnabled !== null) {
        await workspace.enable('aliasmode', aliasEnabled)
        setDraftAliasEnabled(null)
      }
      if (draftEnabled !== null) {
        await workspace.enable('shardbrowser', enabled)
        setDraftEnabled(null)
      }
      if (draftCamoufoxEnabled !== null) {
        await workspace.enable('camoufox', camoufoxEnabled)
        setDraftCamoufoxEnabled(null)
      }
      return true
    } catch (error) {
      setSaveError(nativeError(error).message)
      return false
    } finally {
      savingLock.current = false
      setSaving(false)
    }
  }

  const discard = () => {
    if (savingLock.current) return
    setDraftEnabled(null)
    setDraftCloakEnabled(null)
    setDraftAliasEnabled(null)
    setDraftCamoufoxEnabled(null)
    setDraftSettings(null)
    setSaveError(null)
    useLang.getState().previewLang(savedLang())
  }
  useUnsaved(
    dirty ? { id: 'native-settings', label: t('settings.title'), save, discard } : null,
  )

  const runKernelAction = async (action: KernelAction) => {
    if (actionLock.current || savingLock.current || loadingKernels) return
    if (action === 'delete' && workspace.state.kernels?.downloading) return
    if (action === 'cancel' && !workspace.state.kernels?.downloading) return
    if (action === 'delete' && !deleteVersion) return
    actionLock.current = true
    setKernelAction(action)
    setKernelError(null)
    setDeleteError(null)
    try {
      if (action === 'check') await kernelUpdates.checkNow('shardbrowser')
      if (action === 'cancel') await nativeApi.call('shardbrowser_kernel_cancel')
      if (action === 'delete') {
        await nativeApi.call('shardbrowser_kernel_delete', { version: deleteVersion })
        setDeleteVersion(null)
      }
    } catch (error) {
      const message = nativeError(error).message
      if (action === 'delete') setDeleteError(message)
      else setKernelError(message)
    } finally {
      try {
        await refreshNativeStatus()
        setStatusError(null)
      } catch (error) {
        setStatusError(
          t('raccoon.settings.statusRefreshFailed', {
            detail: nativeError(error).message,
          }),
        )
      }
      actionLock.current = false
      setKernelAction(null)
    }
  }

  const closeDelete = () => {
    if (actionLock.current) return
    setDeleteVersion(null)
    setDeleteError(null)
  }

  const labTabMeta = {
    cloakbrowser: {
      name: 'CloakBrowser',
      savedEnabled: savedCloakEnabled,
      draftEnabled: cloakEnabled,
      setDraft: (value: boolean) => {
        setDraftCloakEnabled(value ? null : false)
        setSaveError(null)
      },
    },
    aliasmode: {
      name: 'AliasMode',
      savedEnabled: savedAliasEnabled,
      draftEnabled: aliasEnabled,
      setDraft: (value: boolean) => {
        setDraftAliasEnabled(value ? null : false)
        setSaveError(null)
      },
    },
    shardbrowser: {
      name: 'ShardBrowser',
      savedEnabled,
      draftEnabled: enabled,
      setDraft: (value: boolean) => {
        setDraftEnabled(value ? null : false)
        setSaveError(null)
      },
    },
    camoufox: {
      name: 'Camoufox',
      savedEnabled: savedCamoufoxEnabled,
      draftEnabled: camoufoxEnabled,
      setDraft: (value: boolean) => {
        setDraftCamoufoxEnabled(value ? null : false)
        setSaveError(null)
      },
    },
  }[labTab]

  return (
    <>
      <PageHeader title={t('settings.title')} />
      <PageBody scrollKey={`native-settings:${tab}`}>
        <div className="grid grid-cols-[180px_minmax(0,1fr)] items-start gap-6">
          <Tabs
            idBase="native-settings"
            aria-label={t('settings.sectionsLabel')}
            orientation="vertical"
            className="sticky top-0"
            value={tab}
            onChange={(value) => setTab(value as SettingsTab)}
            items={tabs}
          />
          <TabPanel
            tabsId="native-settings"
            value={tab}
            className="flex min-w-0 flex-col gap-3.5"
          >
            <h2 className="m-0 text-panel-title text-text-strong-950">
              {tabs.find((row) => row.value === tab)?.label}
            </h2>
            {settingsError && (
              <div
                role="alert"
                className="flex items-center gap-2 text-help text-error-text"
              >
                <span>{settingsError}</span>
                <Button
                  size="3xsmall"
                  variant="neutral"
                  mode="stroke"
                  onClick={() => void loadNativeSettings().catch(() => {})}
                >
                  {t('raccoon.settings.reloadSettings')}
                </Button>
              </div>
            )}
            {tab === 'general' && (
              <>
                <SettingsGroup title={t('raccoon.settings.defaultBrowserGroup')}>
                  {bitProbe && !bitProbe.connected ? (
                    <BitBrowserGuide variant="settings" />
                  ) : (
                    <SettingRow
                      id="native-bitbrowser-status"
                      title={t('raccoon.settings.bitBrowserTitle')}
                      help={
                        bitConnection?.endpoint
                          ? t('raccoon.settings.bitLocalApi', {
                              endpoint: bitConnection.endpoint,
                            })
                          : t('raccoon.settings.bitAlwaysOnHelp')
                      }
                      control={() => (
                        <Button
                          size="xsmall"
                          isLoading={bitLauncher.launching}
                          onClick={() => void bitLauncher.launch()}
                        >
                          {t('raccoon.bitGuide.openBitBrowser')}
                        </Button>
                      )}
                      below={
                        bitError ? (
                          <p role="alert" className="m-0 text-help text-error-text">
                            {bitError}
                          </p>
                        ) : undefined
                      }
                    />
                  )}
                  <SettingRow
                    id="native-bitbrowser-endpoint"
                    title={t('raccoon.settings.bitEndpointTitle')}
                    help={t('raccoon.settings.bitEndpointHelp')}
                    control={({ labelId }) => (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="w-[200px]">
                          <Input
                            aria-labelledby={labelId}
                            value={bitEndpoint.draft}
                            placeholder={t('raccoon.settings.bitEndpointPlaceholder')}
                            disabled={bitEndpoint.busy || saving}
                            onChange={(event) => bitEndpoint.setDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') void bitEndpoint.save()
                            }}
                          />
                        </div>
                        <Button
                          size="xsmall"
                          mode="stroke"
                          variant="neutral"
                          isLoading={bitEndpoint.saving}
                          disabled={!bitEndpoint.dirty || bitEndpoint.detecting || saving}
                          onClick={() => void bitEndpoint.save()}
                        >
                          {t('profileForm.save')}
                        </Button>
                        <Button
                          size="xsmall"
                          mode="stroke"
                          variant="neutral"
                          isLoading={bitEndpoint.detecting}
                          disabled={bitEndpoint.saving || saving}
                          onClick={() => void bitEndpoint.detect()}
                        >
                          {t('raccoon.bitGuide.autoDetect')}
                        </Button>
                      </div>
                    )}
                  />
                  {(!bitProbe || bitProbe.connected) && (
                    <>
                      <SettingRow
                        id="native-bitbrowser-group"
                        title={t('raccoon.settings.bitDefaultGroupTitle')}
                        help={t('raccoon.settings.bitDefaultGroupHelp')}
                        control={({ labelId }) => (
                          <div className="w-[220px]">
                            <SelectField
                              aria-labelledby={labelId}
                              value={bitConnection?.defaultGroupId ?? ''}
                              disabled={bitGroups.length === 0 || saving}
                              options={[
                                {
                                  value: '',
                                  label: bitGroups.length
                                    ? t('raccoon.settings.bitSelectGroup')
                                    : t('raccoon.settings.bitNoGroups'),
                                },
                                ...bitGroups.map((group) => ({
                                  value: group.id,
                                  label: group.name,
                                })),
                              ]}
                              onChange={(value) => {
                                if (value) void saveBitGroup(value)
                              }}
                            />
                          </div>
                        )}
                      />
                      <SettingRow
                        id="native-bitbrowser-sync"
                        title={t('raccoon.settings.bitSyncAllTitle')}
                        help={t('raccoon.settings.bitSyncAllHelp')}
                        control={() => (
                          <Button
                            size="xsmall"
                            mode="stroke"
                            variant="neutral"
                            isLoading={syncingBit}
                            disabled={!bitProbe?.connected || saving}
                            onClick={() => void syncAllBitProfiles()}
                          >
                            {t('raccoon.settings.bitSyncAllButton')}
                          </Button>
                        )}
                      />
                    </>
                  )}
                </SettingsGroup>
                {currentSettings ? (
                  <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
                    <NativeGeneral value={currentSettings} change={setDraftSettings} />
                  </fieldset>
                ) : (
                  <p role="status">{t('raccoon.settings.readingSettings')}</p>
                )}
              </>
            )}
            {tab === 'profiles' && (
              <>
                {currentSettings ? (
                  <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
                    <NativeProfileDefaults
                      value={currentSettings}
                      change={setDraftSettings}
                    />
                  </fieldset>
                ) : (
                  <p role="status">{t('raccoon.settings.readingSettings')}</p>
                )}
                {shardBrowserWorkspace && currentSettings ? (
                  <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
                    <NativeShardBrowserDefaults
                      value={currentSettings}
                      change={setDraftSettings}
                    />
                  </fieldset>
                ) : null}
                {shardBrowserWorkspace && connection ? (
                  <NativeProfileTemplates connectionId={connection.id} />
                ) : (
                  <SettingsGroup title={t('raccoon.settings.shardEngineSettingsTitle')}>
                    <SettingRow
                      id="native-shardbrowser-settings-unavailable"
                      title={t('raccoon.settings.shardEngineNotUsedTitle')}
                      help={t('raccoon.settings.shardEngineNotUsedHelp')}
                    />
                  </SettingsGroup>
                )}
              </>
            )}
            {tab === 'tags' && <NativeTags key={state.connectionId} />}
            {tab === 'views' && <NativeViews key={state.connectionId} />}
            {tab === 'storage' && <NativeInfo storage />}
            {tab === 'about' && <NativeInfo storage={false} />}
            {tab === 'api' && <NativeAutomationApiSettings />}
            {tab === 'sync' && <NativeSyncSettings />}
            {(() => {
              const note = getCapabilityNote(tab, t)
              return note ? (
                <SettingsGroup>
                  <SettingRow
                    id={`native-capability-${tab}`}
                    title={note.title}
                    help={note.help}
                  />
                </SettingsGroup>
              ) : null
            })()}
            {tab === 'other' && currentSettings && (
              <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
                <NativeProxyProbes
                  value={currentSettings}
                  change={setDraftSettings}
                />
              </fieldset>
            )}
            {tab === 'appearance' && <NativeAppearance />}
            {tab === 'laboratory' && (
              <>
                <LaboratoryGate disabled={saving} />
                <section className="flex flex-col gap-2.5 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="m-0 text-section-title text-text-strong-950">
                      {t('raccoon.settings.labBrowsersLabel')}
                    </h3>
                    <Badge
                      size="small"
                      shape="pill"
                      color={
                        [
                          savedCloakEnabled,
                          savedAliasEnabled,
                          savedEnabled,
                          savedCamoufoxEnabled,
                        ].some(Boolean)
                          ? 'primary'
                          : 'gray'
                      }
                    >
                      {t('raccoon.lab.enabledPlatformsCount', {
                        count: [
                          savedCloakEnabled,
                          savedAliasEnabled,
                          savedEnabled,
                          savedCamoufoxEnabled,
                        ].filter(Boolean).length,
                        total: 4,
                      })}
                    </Badge>
                  </div>
                  <Tabs
                    idBase="native-laboratory"
                    variant="pill"
                    className="w-fit max-w-full overflow-x-auto"
                    aria-label={t('raccoon.settings.labBrowsersLabel')}
                    value={labTab}
                    onChange={(value) => setLabTab(value as typeof labTab)}
                    items={[
                      {
                        value: 'cloakbrowser',
                        label: 'CloakBrowser',
                        badge:
                          cloakEnabled !== savedCloakEnabled ? (
                            <Badge size="small" shape="pill" color="warning">
                              {t('raccoon.lab.pendingSave')}
                            </Badge>
                          ) : savedCloakEnabled ? (
                            <Badge size="small" shape="pill" color="success" dot>
                              {t('raccoon.lab.enabled')}
                            </Badge>
                          ) : undefined,
                      },
                      {
                        value: 'aliasmode',
                        label: 'AliasMode',
                        badge:
                          aliasEnabled !== savedAliasEnabled ? (
                            <Badge size="small" shape="pill" color="warning">
                              {t('raccoon.lab.pendingSave')}
                            </Badge>
                          ) : savedAliasEnabled ? (
                            <Badge size="small" shape="pill" color="success" dot>
                              {t('raccoon.lab.enabled')}
                            </Badge>
                          ) : undefined,
                      },
                      {
                        value: 'shardbrowser',
                        label: 'ShardBrowser',
                        badge:
                          enabled !== savedEnabled ? (
                            <Badge size="small" shape="pill" color="warning">
                              {t('raccoon.lab.pendingSave')}
                            </Badge>
                          ) : savedEnabled ? (
                            <Badge size="small" shape="pill" color="success" dot>
                              {t('raccoon.lab.enabled')}
                            </Badge>
                          ) : undefined,
                      },
                      {
                        value: 'camoufox',
                        label: 'Camoufox',
                        badge:
                          camoufoxEnabled !== savedCamoufoxEnabled ? (
                            <Badge size="small" shape="pill" color="warning">
                              {t('raccoon.lab.pendingSave')}
                            </Badge>
                          ) : savedCamoufoxEnabled ? (
                            <Badge size="small" shape="pill" color="success" dot>
                              {t('raccoon.lab.enabled')}
                            </Badge>
                          ) : undefined,
                      },
                    ]}
                  />
                </section>
                {!labLicensed ? (
                  <TabPanel
                    tabsId="native-laboratory"
                    value={labTab}
                    className="flex min-w-0 flex-col gap-3.5"
                  >
                    <SettingsGroup>
                      <SettingRow
                        id={`native-lab-locked-${labTab}`}
                        title={
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <span>{labTabMeta.name}</span>
                            <Badge size="small" shape="pill" color="warning">
                              {t('raccoon.labGate.stateInactive')}
                            </Badge>
                          </span>
                        }
                        help={t('raccoon.labGate.lockedBrowserHelp', {
                          name: labTabMeta.name,
                        })}
                        control={
                          labTabMeta.savedEnabled
                            ? ({ labelId, helpId }) => (
                                <Switch
                                  aria-labelledby={labelId}
                                  aria-describedby={helpId}
                                  checked={labTabMeta.draftEnabled}
                                  disabled={saving || state.loading}
                                  onChange={(value) => labTabMeta.setDraft(value)}
                                />
                              )
                            : undefined
                        }
                      />
                    </SettingsGroup>
                  </TabPanel>
                ) : (
                  <>
                    {labTab === 'cloakbrowser' && (
                      <TabPanel
                        tabsId="native-laboratory"
                        value="cloakbrowser"
                        className="flex min-w-0 flex-col gap-3.5"
                      >
                        <CloakBrowserLab
                          connection={cloakConnection}
                          savedEnabled={savedCloakEnabled}
                          enabled={cloakEnabled}
                          saving={saving}
                          probe={
                            state.connectionId === cloakConnection?.id ? state.probe : null
                          }
                          onToggle={(value) => {
                            setDraftCloakEnabled(value)
                            setSaveError(null)
                          }}
                          onBlockChange={setDeleteBlocked}
                        />
                      </TabPanel>
                    )}
                    {labTab === 'aliasmode' && (
                      <TabPanel
                        tabsId="native-laboratory"
                        value="aliasmode"
                        className="flex min-w-0 flex-col gap-3.5"
                      >
                        <AliasModeLab
                          connectionEnabled={savedAliasEnabled}
                          enabled={aliasEnabled}
                          saving={saving}
                          probe={
                            state.connectionId === aliasConnection?.id ? state.probe : null
                          }
                          onToggle={(value) => {
                            setDraftAliasEnabled(value)
                            setSaveError(null)
                          }}
                          onBlockChange={setAliasBlocked}
                        />
                      </TabPanel>
                    )}
                    {labTab === 'camoufox' && (
                      <TabPanel
                        tabsId="native-laboratory"
                        value="camoufox"
                        className="flex min-w-0 flex-col gap-3.5"
                      >
                        <CamoufoxLab
                          connection={camoufoxConnection}
                          savedEnabled={savedCamoufoxEnabled}
                          enabled={camoufoxEnabled}
                          saving={saving}
                          probe={
                            state.connectionId === camoufoxConnection?.id
                              ? state.probe
                              : null
                          }
                          onToggle={(value) => {
                            setDraftCamoufoxEnabled(value)
                            setSaveError(null)
                          }}
                          onBlockChange={setCamoufoxBlocked}
                        />
                      </TabPanel>
                    )}
                    {labTab === 'shardbrowser' && (
                      <TabPanel
                        tabsId="native-laboratory"
                        value="shardbrowser"
                        className="flex min-w-0 flex-col gap-3.5"
                      >
                        <SettingsGroup>
                          <SettingRow
                            id="native-shardbrowser-enable"
                            title={
                              <span className="inline-flex flex-wrap items-center gap-2">
                                <span>ShardBrowser</span>
                                <Badge size="small" color="gray">
                                  Chromium
                                </Badge>
                                <Badge
                                  size="small"
                                  shape="pill"
                                  color={savedEnabled ? 'success' : 'gray'}
                                  dot={savedEnabled}
                                >
                                  {savedEnabled
                                    ? t('raccoon.lab.enabled')
                                    : t('raccoon.lab.disabled')}
                                </Badge>
                                {enabled !== savedEnabled && (
                                  <Badge size="small" shape="pill" color="warning">
                                    {t('raccoon.lab.pendingSave')}
                                  </Badge>
                                )}
                                {savedEnabled &&
                                  state.probe &&
                                  state.connectionId === connection?.id && (
                                    <Badge
                                      size="small"
                                      shape="pill"
                                      color={
                                        state.probe.connected ? 'information' : 'error'
                                      }
                                    >
                                      {state.probe.connected
                                        ? t('raccoon.lab.probeReachable')
                                        : t('raccoon.lab.probeUnreachable')}
                                    </Badge>
                                  )}
                              </span>
                            }
                            help={t('raccoon.settings.enableShardBrowserHelp')}
                            control={({ labelId, helpId }) => (
                              <Switch
                                aria-labelledby={labelId}
                                aria-describedby={helpId}
                                checked={enabled}
                                disabled={saving || kernelAction !== null || state.loading}
                                onChange={(value) => {
                                  setDraftEnabled(value)
                                  setSaveError(null)
                                }}
                              />
                            )}
                            below={
                              state.error ||
                              (savedEnabled &&
                                state.probe &&
                                state.connectionId === connection?.id &&
                                !state.probe.connected &&
                                state.probe.message) ? (
                                <p role="status" className="m-0 text-help text-error-text">
                                  {state.error ?? state.probe?.message}
                                </p>
                              ) : undefined
                            }
                          />
                        </SettingsGroup>
                        <SettingsGroup title={t('raccoon.lab.localEngineTitle')}>
                          <SettingRow
                            id="native-shardbrowser-kernel-status"
                            title={t('raccoon.lab.autoUpdateTitle')}
                            help={shardUpdateStatus}
                            control={() =>
                              downloading || updateDownloading ? (
                                <Button
                                  size="xsmall"
                                  variant="error"
                                  mode="stroke"
                                  disabled={saving || statusError !== null || cancelling}
                                  isLoading={kernelAction === 'cancel'}
                                  onClick={() => void runKernelAction('cancel')}
                                >
                                  {cancelling
                                    ? t('raccoon.settings.phaseCancelling')
                                    : t('raccoon.settings.cancelDownload')}
                                </Button>
                              ) : (
                                <Button
                                  size="xsmall"
                                  variant="neutral"
                                  mode="stroke"
                                  disabled={saving || kernelBusy}
                                  isLoading={
                                    kernelAction === 'check' ||
                                    shardUpdate.phase === 'checking'
                                  }
                                  onClick={() => void runKernelAction('check')}
                                >
                                  {t('raccoon.camoufoxLab.checkLatest')}
                                </Button>
                              )
                            }
                            below={
                              downloading ||
                              updateDownloading ||
                              download?.phase === 'cancelled' ||
                              statusError ||
                              kernelError ||
                              shardUpdate.error ||
                              download?.error ? (
                                <div className="flex flex-col gap-1.5" aria-live="polite">
                                  {downloading || updateDownloading ? (
                                    <>
                                      <p
                                        role="status"
                                        className="m-0 text-help text-text-sub-600"
                                      >
                                        {download && downloading
                                          ? download.queued
                                            ? t('raccoon.settings.foregroundQueueSwitch')
                                            : phaseLabels[download.phase]
                                          : t('raccoon.lab.preparingBgDownload')}
                                        {download?.label && downloading
                                          ? ` / ${download.label}`
                                          : ''}
                                      </p>
                                      {download?.phase === 'downloading' &&
                                      download.percent !== null ? (
                                        <ProgressBar
                                          aria-label={t(
                                            'raccoon.settings.engineDownloadProgressLabel',
                                          )}
                                          value={download.percent}
                                          showValue
                                        />
                                      ) : (
                                        <progress
                                          aria-label={t(
                                            'raccoon.settings.enginePrepareProgressLabel',
                                          )}
                                          className="h-[6px] w-full accent-primary-base"
                                        />
                                      )}
                                      {download?.phase === 'downloading' && (
                                        <p className="m-0 text-help tabular-nums text-text-sub-600">
                                          {(download.receivedBytes / 1024 / 1024).toFixed(
                                            1,
                                          )}{' '}
                                          MiB
                                          {download.totalBytes !== null
                                            ? ` / ${(download.totalBytes / 1024 / 1024).toFixed(1)} MiB`
                                            : ` / ${t('raccoon.lab.unknownTotalSize')}`}
                                        </p>
                                      )}
                                    </>
                                  ) : download?.phase === 'cancelled' ? (
                                    <p
                                      role="status"
                                      className="m-0 text-help text-text-sub-600"
                                    >
                                      {t('raccoon.settings.downloadCanceledNote')}
                                    </p>
                                  ) : null}
                                  {(statusError ??
                                    kernelError ??
                                    shardUpdate.error ??
                                    download?.error) && (
                                    <p
                                      role="alert"
                                      className="m-0 text-help text-error-text"
                                    >
                                      {statusError ??
                                        kernelError ??
                                        shardUpdate.error ??
                                        download?.error}
                                    </p>
                                  )}
                                </div>
                              ) : undefined
                            }
                          />
                          {state.kernels?.installed.map((kernel) => (
                            <SettingRow
                              key={kernel.version}
                              id={`native-kernel-${kernel.version}`}
                              title={
                                <span className="inline-flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-ui text-text-strong-950">
                                    {kernel.version}
                                  </span>
                                  <Badge size="small" shape="pill" color="success">
                                    {t('raccoon.lab.installed')}
                                  </Badge>
                                  <Badge size="small" color="gray">
                                    {state.kernels?.platform}
                                  </Badge>
                                </span>
                              }
                              control={() => (
                                <Button
                                  size="xsmall"
                                  variant="error"
                                  mode="ghost"
                                  aria-label={t('raccoon.settings.deleteEngineAria', {
                                    version: kernel.version,
                                  })}
                                  disabled={kernelBusy || saving || statusError !== null}
                                  onClick={() => {
                                    setDeleteError(null)
                                    setDeleteVersion(kernel.version)
                                  }}
                                >
                                  {t('commands.delete')}
                                </Button>
                              )}
                            />
                          ))}
                          {state.kernels?.installed.length === 0 && (
                            <SettingRow
                              id="native-kernels-empty"
                              title={t('raccoon.lab.noEngineInstalledTitle')}
                              help={t('raccoon.settings.shardNoEngineHelp')}
                            />
                          )}
                        </SettingsGroup>
                        <SettingsGroup title={t('raccoon.settings.officialFpLibTitle')}>
                          <SettingRow
                            id="native-shardbrowser-fingerprints"
                            title={
                              <span className="inline-flex flex-wrap items-center gap-2">
                                <span>
                                  {t('raccoon.settings.deviceFingerprintsTitle')}
                                </span>
                                {fingerprintLibrary && (
                                  <Badge size="small" shape="pill" color="gray">
                                    {t('raccoon.settings.fpTotalBadge', {
                                      total: fingerprintLibrary.totalCount,
                                    })}
                                  </Badge>
                                )}
                              </span>
                            }
                            help={
                              fingerprintError
                                ? t('raccoon.settings.fpSyncFailedRetry')
                                : !fingerprintLibrary
                                  ? t('raccoon.settings.readingLocalFpLib')
                                  : [
                                        'checking',
                                        'preparing',
                                        'downloading',
                                        'extracting',
                                        'verifying',
                                      ].includes(fingerprintLibrary.phase)
                                    ? t('raccoon.settings.syncingOfficialFpLib')
                                    : fingerprintLibrary.officialCount > 0
                                      ? t('raccoon.settings.fpCountsWithOfficial', {
                                          official: fingerprintLibrary.officialCount,
                                          engine: fingerprintLibrary.kernelCount,
                                          custom: fingerprintLibrary.customCount,
                                          total: fingerprintLibrary.totalCount,
                                        })
                                      : t('raccoon.settings.fpCountsPendingOfficial', {
                                          engine: fingerprintLibrary.kernelCount,
                                          custom: fingerprintLibrary.customCount,
                                          total: fingerprintLibrary.totalCount,
                                        })
                            }
                            below={
                              fingerprintError || fingerprintLibrary?.error ? (
                                <p role="alert" className="m-0 text-help text-error-text">
                                  {fingerprintError ?? fingerprintLibrary?.error}
                                </p>
                              ) : undefined
                            }
                          />
                        </SettingsGroup>
                      </TabPanel>
                    )}
                  </>
                )}
              </>
            )}
          </TabPanel>
        </div>
      </PageBody>
      <SaveBar
        dirty={dirty}
        saving={saving}
        error={saveError}
        held={
          probeProblem ??
          (kernelAction !== null || deleteBlocked || aliasBlocked || camoufoxBlocked
            ? t('raccoon.settings.waitForEngineOp')
            : null)
        }
        onSave={() => void save()}
        onDiscard={discard}
      />
      <DialogModal
        open={deleteVersion !== null}
        onClose={closeDelete}
        title={t('raccoon.settings.deleteEngineTitle')}
        subtitle={t('raccoon.cloakLab.deleteEngineSubtitle', {
          version: deleteVersion ?? '',
        })}
        confirmLabel={t('raccoon.cloakLab.deleteEngineConfirm')}
        confirmVariant="error"
        cancelLabel={t('confirm.cancel')}
        onCancel={closeDelete}
        isLoading={kernelAction === 'delete'}
        isDisabled={
          kernelAction !== null || saving || state.kernels?.downloading === true
        }
        onConfirm={() => void runKernelAction('delete')}
        footerNote={
          deleteError ? (
            <span role="alert" className="text-error-text">
              {deleteError}
            </span>
          ) : undefined
        }
      />
    </>
  )
}
