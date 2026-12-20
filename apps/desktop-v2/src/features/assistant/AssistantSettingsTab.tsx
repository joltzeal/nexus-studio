import { useEffect, useMemo, useState } from 'react'
import {
  AlertModal,
  Badge,
  Button,
  DialogModal,
  EmptyState,
  Input,
  SegmentControl,
  Switch,
  Textarea,
} from '@proxyshard/shardx-ui-kit'
import type {
  AssistantApprovalMode,
  AssistantCustomPrompt,
  AssistantModelDescriptor,
  AssistantProviderDriver,
  AssistantProviderSaveInput,
  AssistantProviderView,
  AssistantReasoningEffort,
  AssistantSettingsSaveInput,
  AssistantStorageStats,
  AssistantWebSearchProvider,
} from '@nexus/contracts/assistant'
import { SettingRow, SettingsGroup } from '../../pages/settings/SettingRow'
import { SelectField } from '../../shared/ui/SelectField'
import {
  AddIcon,
  AssistantIcon,
  DeleteIcon,
  EditIcon,
  RefreshIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { assistantApi, formatAssistantError } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'
import { AssistantAdvancedSections } from './AssistantAdvancedSections'
import { McpSettingsSection } from './McpSettingsSection'

interface ProviderDraft {
  id?: string
  name: string
  driver: AssistantProviderDriver
  baseUrl: string
  apiKey: string
  clearApiKey: boolean
  hasExistingKey: boolean
  proxyUrl: string
  hasProxyAuth: boolean
  clearProxyAuth: boolean
  modelsText: string
  enabled: boolean
}

interface CustomPromptDraft {
  id?: string
  command: string
  title: string
  description: string
  template: string
}

const SLASH_COMMAND_RE = /^[a-z0-9][a-z0-9_-]*$/

function modelsToLines(models: readonly AssistantModelDescriptor[]): string {
  return models.map((m) => m.id).join('\n')
}

function parseModelLines(raw: string): AssistantModelDescriptor[] {
  const seen = new Set<string>()
  const out: AssistantModelDescriptor[] = []
  for (const line of raw.split(/\r?\n|,/)) {
    const id = line.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      label: id,
      vision: /vision|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|gemini|vl/i.test(id),
      reasoning: /o1|o3|o4|reason|r1|thinking|claude-3\.7|claude-4|gemini-2\.5|gemini-3/i.test(
        id,
      ),
      contextWindow: 128_000,
    })
  }
  return out
}

function reasoningLabel(t: ReturnType<typeof useT>, effort: AssistantReasoningEffort): string {
  switch (effort) {
    case 'none':
      return t('assistant.reasoning.none')
    case 'low':
      return t('assistant.reasoning.low')
    case 'medium':
      return t('assistant.reasoning.medium')
    case 'high':
      return t('assistant.reasoning.high')
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function AssistantSettingsTab() {
  const t = useT()
  const initialized = useAssistant((s) => s.initialized)
  const bootstrap = useAssistant((s) => s.bootstrap)
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const settings = useAssistant((s) => s.settings)
  const providers = useAssistant((s) => s.providers)
  const saveProvider = useAssistant((s) => s.saveProvider)
  const deleteProvider = useAssistant((s) => s.deleteProvider)
  const saveSettings = useAssistant((s) => s.saveSettings)
  const clearHistory = useAssistant((s) => s.clearHistory)

  const [storageStats, setStorageStats] = useState<AssistantStorageStats | null>(null)
  const [providerModal, setProviderModal] = useState<ProviderDraft | null>(null)
  const [providerSaving, setProviderSaving] = useState(false)
  const [providerError, setProviderError] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [fetchingId, setFetchingId] = useState<string | null>(null)
  const [deletingProvider, setDeletingProvider] = useState<AssistantProviderView | null>(
    null,
  )
  const [promptModal, setPromptModal] = useState<CustomPromptDraft | null>(null)
  const [promptError, setPromptError] = useState<string | null>(null)
  const [promptSaving, setPromptSaving] = useState(false)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [maxStepsDraft, setMaxStepsDraft] = useState(String(settings.maxStepsPerRun))
  const [voiceModelDraft, setVoiceModelDraft] = useState(settings.voiceModelId ?? '')
  const [webApiKeyDraft, setWebApiKeyDraft] = useState('')
  const [webBaseUrlDraft, setWebBaseUrlDraft] = useState(settings.webSearchBaseUrl ?? '')
  const [webProxyDraft, setWebProxyDraft] = useState(settings.webSearchProxyUrl ?? '')

  useEffect(() => {
    setMaxStepsDraft(String(settings.maxStepsPerRun))
  }, [settings.maxStepsPerRun])

  useEffect(() => {
    setVoiceModelDraft(settings.voiceModelId ?? '')
  }, [settings.voiceModelId])

  useEffect(() => {
    setWebBaseUrlDraft(settings.webSearchBaseUrl ?? '')
  }, [settings.webSearchBaseUrl])

  useEffect(() => {
    setWebProxyDraft(settings.webSearchProxyUrl ?? '')
  }, [settings.webSearchProxyUrl])

  useEffect(() => {
    if (!initialized) void bootstrap()
  }, [initialized, bootstrap])

  useEffect(() => {
    if (!nativeAvailable) return
    void assistantApi
      .getStorageStats()
      .then(setStorageStats)
      .catch(() => {})
  }, [nativeAvailable, providers.length])

  const patchSettings = async (patch: Partial<AssistantSettingsSaveInput>) => {
    try {
      await saveSettings({
        primaryProviderId: settings.primaryProviderId,
        primaryModelId: settings.primaryModelId,
        auxProviderId: settings.auxProviderId,
        auxModelId: settings.auxModelId,
        voiceProviderId: settings.voiceProviderId,
        voiceModelId: settings.voiceModelId,
        voiceLanguage: settings.voiceLanguage,
        voiceAutoSend: settings.voiceAutoSend,
        webSearchProvider: settings.webSearchProvider,
        webFetchEnabled: settings.webFetchEnabled,
        approvalMode: settings.approvalMode,
        showFloatingButton: settings.showFloatingButton,
        shortcut: settings.shortcut,
        maxStepsPerRun: settings.maxStepsPerRun,
        compactionThresholdRatio: settings.compactionThresholdRatio,
        reasoningEffort: settings.reasoningEffort,
        customPrompts: settings.customPrompts,
        ...patch,
      })
    } catch (error) {
      toast.fail({ title: t('assistant.settingsSaveFailed'), detail: error })
    }
  }

  const enabledProviders = useMemo(
    () => providers.filter((p) => p.enabled),
    [providers],
  )
  const voiceCompatibleProviders = useMemo(
    () =>
      enabledProviders.filter(
        (p) => p.driver === 'openai' || p.driver === 'openai_compatible',
      ),
    [enabledProviders],
  )
  const primaryProvider = enabledProviders.find(
    (p) => p.id === settings.primaryProviderId,
  )
  const auxProvider = enabledProviders.find((p) => p.id === settings.auxProviderId)

  const openNewProvider = () => {
    setProviderError(null)
    setProviderModal({
      name: '',
      driver: 'openai_compatible',
      baseUrl: '',
      apiKey: '',
      clearApiKey: false,
      hasExistingKey: false,
      proxyUrl: '',
      hasProxyAuth: false,
      clearProxyAuth: false,
      modelsText: '',
      enabled: true,
    })
  }

  const openEditProvider = (item: AssistantProviderView) => {
    setProviderError(null)
    setProviderModal({
      id: item.id,
      name: item.name,
      driver: item.driver,
      baseUrl: item.baseUrl ?? '',
      apiKey: '',
      clearApiKey: false,
      hasExistingKey: item.hasApiKey,
      proxyUrl: item.proxyUrl ?? '',
      hasProxyAuth: item.hasProxyAuth,
      clearProxyAuth: false,
      modelsText: modelsToLines(item.models),
      enabled: item.enabled,
    })
  }

  const submitProvider = async () => {
    if (!providerModal) return
    if (!providerModal.name.trim()) {
      setProviderError(t('assistant.providerNameRequired'))
      return
    }
    setProviderSaving(true)
    setProviderError(null)
    try {
      const payload: AssistantProviderSaveInput = {
        ...(providerModal.id ? { id: providerModal.id } : {}),
        name: providerModal.name.trim(),
        driver: providerModal.driver,
        baseUrl: providerModal.baseUrl.trim() || null,
        ...(providerModal.apiKey.trim()
          ? { apiKey: providerModal.apiKey.trim() }
          : {}),
        clearApiKey: providerModal.clearApiKey,
        proxyUrl: providerModal.proxyUrl.trim() || null,
        clearProxyAuth: providerModal.clearProxyAuth,
        models: parseModelLines(providerModal.modelsText),
        enabled: providerModal.enabled,
      }
      const saved = await saveProvider(payload)
      if (!settings.primaryProviderId && saved.enabled) {
        await patchSettings({
          primaryProviderId: saved.id,
          primaryModelId: saved.models[0]?.id ?? null,
        })
      }
      setProviderModal(null)
      toast.ok(t('assistant.providerSaved'))
    } catch (error) {
      setProviderError(formatAssistantError(error))
    } finally {
      setProviderSaving(false)
    }
  }

  const handleTestProvider = async (item: AssistantProviderView) => {
    setTestingId(item.id)
    try {
      const res = await assistantApi.testProvider(item.id)
      if (res.ok) {
        toast.ok(
          t('assistant.providerTestOk', {
            name: item.name,
            message: res.message,
            ms: String(res.latencyMs),
          }),
        )
      } else {
        toast.err(
          t('assistant.providerTestErr', {
            name: item.name,
            message: res.message,
          }),
        )
      }
    } catch (error) {
      toast.fail({ title: t('assistant.providerTestFailed'), detail: error })
    } finally {
      setTestingId(null)
    }
  }

  const handleFetchModels = async (item: AssistantProviderView) => {
    setFetchingId(item.id)
    try {
      const models = await assistantApi.fetchProviderModels(item.id)
      if (models.length === 0) {
        toast.info(t('assistant.noRemoteModelsFound'))
        return
      }
      await saveProvider({
        id: item.id,
        name: item.name,
        driver: item.driver,
        baseUrl: item.baseUrl,
        proxyUrl: item.proxyUrl,
        models,
        enabled: item.enabled,
      })
      toast.ok(
        t('assistant.fetchedModelsCount', { count: String(models.length) }),
      )
    } catch (error) {
      toast.fail({ title: t('assistant.fetchModelsFailed'), detail: error })
    } finally {
      setFetchingId(null)
    }
  }

  const openNewPrompt = () => {
    setPromptError(null)
    setPromptModal({ command: '', title: '', description: '', template: '' })
  }

  const openEditPrompt = (item: AssistantCustomPrompt) => {
    setPromptError(null)
    setPromptModal({
      id: item.id,
      command: item.command,
      title: item.title,
      description: item.description,
      template: item.template,
    })
  }

  const submitPrompt = async () => {
    if (!promptModal) return
    const cleanCommand = promptModal.command.trim().replace(/^\/+/, '').toLowerCase()
    const cleanTitle = promptModal.title.trim()
    const cleanTemplate = promptModal.template.trim()
    if (!SLASH_COMMAND_RE.test(cleanCommand)) {
      setPromptError(t('assistant.customPromptCommandInvalid'))
      return
    }
    if (!cleanTitle) {
      setPromptError(t('assistant.customPromptTitleRequired'))
      return
    }
    if (!cleanTemplate) {
      setPromptError(t('assistant.customPromptTemplateRequired'))
      return
    }
    const duplicate = settings.customPrompts.some(
      (item) => item.command === cleanCommand && item.id !== promptModal.id,
    )
    if (duplicate) {
      setPromptError(t('assistant.customPromptDuplicate'))
      return
    }
    setPromptSaving(true)
    setPromptError(null)
    try {
      const entry: AssistantCustomPrompt = {
        id:
          promptModal.id ??
          (typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `prompt-${Date.now()}`),
        command: cleanCommand,
        title: cleanTitle,
        description: promptModal.description.trim(),
        template: cleanTemplate,
      }
      const next = promptModal.id
        ? settings.customPrompts.map((item) => (item.id === promptModal.id ? entry : item))
        : [...settings.customPrompts, entry]
      await patchSettings({ customPrompts: next })
      setPromptModal(null)
      toast.ok(t('assistant.customPromptSaved'))
    } catch (error) {
      setPromptError(formatAssistantError(error))
    } finally {
      setPromptSaving(false)
    }
  }

  const deleteCustomPrompt = async (id: string) => {
    const next = settings.customPrompts.filter((item) => item.id !== id)
    await patchSettings({ customPrompts: next })
    toast.ok(t('assistant.customPromptDeleted'))
  }

  if (!nativeAvailable) {
    return (
      <SettingsGroup title={t('assistant.settingsTitle')}>
        <div className="py-4 text-secondary text-text-sub-600">
          {t('assistant.previewNotice')}
        </div>
      </SettingsGroup>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <SettingsGroup
        title={t('assistant.providersGroupTitle')}
        help={t('assistant.providersGroupDesc')}
      >
        <div className="py-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-secondary text-text-sub-600">
              {t('assistant.providersCount', { count: String(providers.length) })}
            </span>
            <Button
              size="small"
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={openNewProvider}
            >
              {t('assistant.addProvider')}
            </Button>
          </div>

          {providers.length === 0 ? (
            <EmptyState
              icon={<AssistantIcon className="size-[21px] text-icon-soft-400" />}
              headingLevel={3}
              title={t('assistant.noProvidersTitle')}
              hint={t('assistant.noProvidersDesc')}
            />
          ) : (
            <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-weak-50">
              {providers.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 truncate text-ui font-medium text-text-strong-950">
                        {item.name}
                      </span>
                      <Badge size="small" color="gray" variant="soft" className="shrink-0">
                        {item.driver}
                      </Badge>
                      {!item.enabled && (
                        <Badge
                          size="small"
                          color="warning"
                          variant="soft"
                          className="shrink-0"
                        >
                          {t('assistant.disabledBadge')}
                        </Badge>
                      )}
                      {item.proxyUrl && (
                        <Badge
                          size="small"
                          color="primary"
                          variant="soft"
                          className="shrink-0"
                        >
                          {t('assistant.proxyConfiguredBadge')}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-help text-text-sub-600">
                      {item.baseUrl && <span className="mono truncate">{item.baseUrl}</span>}
                      <span>
                        {item.hasApiKey
                          ? `Key: ${item.apiKeyMask ?? '••••'}`
                          : t('assistant.noApiKeyLabel')}
                      </span>
                      <span>
                        {t('assistant.modelsCountLabel', {
                          count: String(item.models.length),
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="3xsmall"
                      mode="stroke"
                      variant="neutral"
                      isLoading={testingId === item.id}
                      onClick={() => void handleTestProvider(item)}
                    >
                      {t('assistant.testConnection')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="stroke"
                      variant="neutral"
                      leftIcon={<RefreshIcon className="size-3.5" />}
                      isLoading={fetchingId === item.id}
                      onClick={() => void handleFetchModels(item)}
                    >
                      {t('assistant.fetchModels')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      leftIcon={<EditIcon className="size-3.5" />}
                      onClick={() => openEditProvider(item)}
                    >
                      {t('assistant.edit')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="error"
                      leftIcon={<DeleteIcon className="size-3.5" />}
                      onClick={() => setDeletingProvider(item)}
                    >
                      {t('assistant.delete')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t('assistant.rolesGroupTitle')}
        help={t('assistant.rolesGroupDesc')}
      >
        <SettingRow
          id="assistant-primary-provider"
          title={t('assistant.primaryProviderTitle')}
          help={t('assistant.primaryProviderHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <SelectField
                aria-labelledby={labelId}
                aria-describedby={helpId}
                value={settings.primaryProviderId ?? ''}
                onChange={(val) => {
                  const chosen = enabledProviders.find((p) => p.id === val)
                  void patchSettings({
                    primaryProviderId: val || null,
                    primaryModelId: chosen?.models[0]?.id ?? null,
                  })
                }}
                options={[
                  { value: '', label: t('assistant.unsetOption') },
                  ...enabledProviders.map((p) => ({ value: p.id, label: p.name })),
                ]}
              />
            </div>
          )}
        />
        <SettingRow
          id="assistant-primary-model"
          title={t('assistant.primaryModelTitle')}
          help={t('assistant.primaryModelHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <SelectField
                aria-labelledby={labelId}
                aria-describedby={helpId}
                disabled={!primaryProvider || primaryProvider.models.length === 0}
                value={settings.primaryModelId ?? ''}
                onChange={(val) => void patchSettings({ primaryModelId: val || null })}
                options={[
                  { value: '', label: t('assistant.unsetOption') },
                  ...(primaryProvider?.models ?? []).map((m) => ({
                    value: m.id,
                    label: m.label,
                  })),
                ]}
              />
            </div>
          )}
        />
        <SettingRow
          id="assistant-aux-provider"
          title={t('assistant.auxProviderTitle')}
          help={t('assistant.auxProviderHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <SelectField
                aria-labelledby={labelId}
                aria-describedby={helpId}
                value={settings.auxProviderId ?? ''}
                onChange={(val) => {
                  const chosen = enabledProviders.find((p) => p.id === val)
                  void patchSettings({
                    auxProviderId: val || null,
                    auxModelId: chosen?.models[0]?.id ?? null,
                  })
                }}
                options={[
                  { value: '', label: t('assistant.followPrimaryOption') },
                  ...enabledProviders.map((p) => ({ value: p.id, label: p.name })),
                ]}
              />
            </div>
          )}
        />
        {auxProvider && auxProvider.models.length > 0 && (
          <SettingRow
            id="assistant-aux-model"
            title={t('assistant.auxModelTitle')}
            control={({ labelId }) => (
              <div className="w-[220px]">
                <SelectField
                  aria-labelledby={labelId}
                  value={settings.auxModelId ?? ''}
                  onChange={(val) => void patchSettings({ auxModelId: val || null })}
                  options={auxProvider.models.map((m) => ({
                    value: m.id,
                    label: m.label,
                  }))}
                />
              </div>
            )}
          />
        )}
        <SettingRow
          id="assistant-reasoning-effort"
          title={t('assistant.reasoningDefaultTitle')}
          help={t('assistant.reasoningDefaultHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <SelectField
                aria-labelledby={labelId}
                aria-describedby={helpId}
                value={settings.reasoningEffort}
                onChange={(val) =>
                  void patchSettings({
                    reasoningEffort: val as AssistantReasoningEffort,
                  })
                }
                options={(
                  ['none', 'low', 'medium', 'high'] as AssistantReasoningEffort[]
                ).map((effort) => ({
                  value: effort,
                  label: reasoningLabel(t, effort),
                }))}
              />
            </div>
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('assistant.voiceGroupTitle')}
        help={t('assistant.voiceGroupDesc')}
      >
        <SettingRow
          id="assistant-voice-provider"
          title={t('assistant.voiceProviderTitle')}
          help={t('assistant.voiceProviderHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <SelectField
                aria-labelledby={labelId}
                aria-describedby={helpId}
                value={settings.voiceProviderId ?? ''}
                onChange={(val) =>
                  void patchSettings({
                    voiceProviderId: val || null,
                  })
                }
                options={[
                  { value: '', label: t('assistant.voiceFollowPrimaryOption') },
                  ...voiceCompatibleProviders.map((p) => ({
                    value: p.id,
                    label: p.name,
                  })),
                ]}
              />
            </div>
          )}
        />
        <SettingRow
          id="assistant-voice-model"
          title={t('assistant.voiceModelTitle')}
          help={t('assistant.voiceModelHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <Input
                inputSize="small"
                aria-labelledby={labelId}
                aria-describedby={helpId}
                placeholder="whisper-1"
                value={voiceModelDraft}
                onChange={(e) => setVoiceModelDraft(e.target.value)}
                onBlur={() => {
                  const clean = voiceModelDraft.trim() || null
                  if (clean !== settings.voiceModelId) {
                    void patchSettings({ voiceModelId: clean })
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  }
                }}
              />
            </div>
          )}
        />
        <SettingRow
          id="assistant-voice-language"
          title={t('assistant.voiceLanguageTitle')}
          help={t('assistant.voiceLanguageHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[220px]">
              <SelectField
                aria-labelledby={labelId}
                aria-describedby={helpId}
                value={settings.voiceLanguage ?? ''}
                onChange={(val) =>
                  void patchSettings({
                    voiceLanguage: val || null,
                  })
                }
                options={[
                  { value: '', label: t('assistant.voiceLangAuto') },
                  { value: 'zh', label: t('assistant.voiceLangZh') },
                  { value: 'en', label: t('assistant.voiceLangEn') },
                  { value: 'ru', label: t('assistant.voiceLangRu') },
                  { value: 'ja', label: t('assistant.voiceLangJa') },
                  { value: 'ko', label: t('assistant.voiceLangKo') },
                  { value: 'fr', label: t('assistant.voiceLangFr') },
                  { value: 'de', label: t('assistant.voiceLangDe') },
                  { value: 'es', label: t('assistant.voiceLangEs') },
                ]}
              />
            </div>
          )}
        />
        <SettingRow
          id="assistant-voice-auto-send"
          title={t('assistant.voiceAutoSendTitle')}
          help={t('assistant.voiceAutoSendHelp')}
          control={({ labelId, helpId }) => (
            <Switch
              checked={settings.voiceAutoSend}
              aria-labelledby={labelId}
              aria-describedby={helpId}
              onChange={(checked) =>
                void patchSettings({ voiceAutoSend: checked })
              }
            />
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('assistant.webSearchGroupTitle')}
        help={t('assistant.webSearchGroupDesc')}
      >
        <SettingRow
          id="assistant-web-search-provider"
          title={t('assistant.webSearchProviderTitle')}
          help={t('assistant.webSearchProviderHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[240px]">
              <SelectField
                value={settings.webSearchProvider}
                aria-labelledby={labelId}
                aria-describedby={helpId}
                onChange={(val) =>
                  void patchSettings({
                    webSearchProvider: val as AssistantWebSearchProvider,
                  })
                }
                options={[
                  { value: 'builtin', label: t('assistant.webSearchProvider.builtin') },
                  { value: 'tavily', label: t('assistant.webSearchProvider.tavily') },
                  { value: 'bocha', label: t('assistant.webSearchProvider.bocha') },
                  { value: 'brave', label: t('assistant.webSearchProvider.brave') },
                  { value: 'exa', label: t('assistant.webSearchProvider.exa') },
                  { value: 'custom', label: t('assistant.webSearchProvider.custom') },
                ]}
              />
            </div>
          )}
        />
        {settings.webSearchProvider !== 'builtin' && (
          <SettingRow
            id="assistant-web-search-key"
            title={t('assistant.webSearchApiKeyTitle')}
            help={
              settings.hasWebSearchApiKey && settings.webSearchApiKeyMask
                ? t('assistant.webSearchApiKeySaved', {
                    mask: settings.webSearchApiKeyMask,
                  })
                : t('assistant.webSearchApiKeyHelp')
            }
            control={({ labelId, helpId }) => (
              <div className="flex w-[260px] items-center gap-1.5">
                <Input
                  inputSize="small"
                  type="password"
                  aria-labelledby={labelId}
                  aria-describedby={helpId}
                  placeholder={t('assistant.webSearchApiKeyPlaceholder')}
                  value={webApiKeyDraft}
                  onChange={(e) => setWebApiKeyDraft(e.target.value)}
                  onBlur={() => {
                    const trimmed = webApiKeyDraft.trim()
                    if (!trimmed) return
                    setWebApiKeyDraft('')
                    void patchSettings({ webSearchApiKey: trimmed })
                  }}
                />
                {settings.hasWebSearchApiKey && (
                  <Button
                    size="small"
                    mode="ghost"
                    variant="error"
                    onClick={() => void patchSettings({ clearWebSearchApiKey: true })}
                  >
                    {t('assistant.clearKey')}
                  </Button>
                )}
              </div>
            )}
          />
        )}
        {settings.webSearchProvider !== 'builtin' && (
          <SettingRow
            id="assistant-web-search-base-url"
            title={t('assistant.webSearchBaseUrlTitle')}
            help={t('assistant.webSearchBaseUrlHelp')}
            control={({ labelId, helpId }) => (
              <div className="w-[260px]">
                <Input
                  inputSize="small"
                  aria-labelledby={labelId}
                  aria-describedby={helpId}
                  placeholder="https://..."
                  value={webBaseUrlDraft}
                  onChange={(e) => setWebBaseUrlDraft(e.target.value)}
                  onBlur={() => {
                    const next = webBaseUrlDraft.trim() || null
                    if (next !== (settings.webSearchBaseUrl ?? null)) {
                      void patchSettings({ webSearchBaseUrl: next })
                    }
                  }}
                />
              </div>
            )}
          />
        )}
        <SettingRow
          id="assistant-web-search-proxy"
          title={t('assistant.webSearchProxyTitle')}
          help={t('assistant.webSearchProxyHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[260px]">
              <Input
                inputSize="small"
                aria-labelledby={labelId}
                aria-describedby={helpId}
                placeholder="socks5://127.0.0.1:7890"
                value={webProxyDraft}
                onChange={(e) => setWebProxyDraft(e.target.value)}
                onBlur={() => {
                  const next = webProxyDraft.trim() || null
                  if (next !== (settings.webSearchProxyUrl ?? null)) {
                    void patchSettings({ webSearchProxyUrl: next })
                  }
                }}
              />
            </div>
          )}
        />
        <SettingRow
          id="assistant-web-fetch-enabled"
          title={t('assistant.webFetchEnabledTitle')}
          help={t('assistant.webFetchEnabledHelp')}
          control={({ labelId, helpId }) => (
            <Switch
              checked={settings.webFetchEnabled}
              aria-labelledby={labelId}
              aria-describedby={helpId}
              onChange={(checked) =>
                void patchSettings({ webFetchEnabled: checked })
              }
            />
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('assistant.policyGroupTitle')}
        help={t('assistant.policyGroupDesc')}
      >
        <SettingRow
          id="assistant-approval-mode"
          title={t('assistant.approvalModeTitle')}
          help={
            settings.approvalMode === 'strict'
              ? t('assistant.approvalStrictDesc')
              : t('assistant.approvalAutoRoutineDesc')
          }
          control={({ labelId, helpId }) => (
            <SegmentControl
              aria-labelledby={labelId}
              aria-describedby={helpId}
              value={settings.approvalMode}
              onChange={(val) =>
                void patchSettings({ approvalMode: val as AssistantApprovalMode })
              }
              items={[
                { value: 'strict', label: t('assistant.modeStrict') },
                { value: 'auto_routine', label: t('assistant.modeAutoRoutine') },
              ]}
            />
          )}
        />
        <SettingRow
          id="assistant-floating-button"
          title={t('assistant.showFloatingButtonTitle')}
          help={t('assistant.showFloatingButtonHelp')}
          control={({ labelId, helpId }) => (
            <Switch
              checked={settings.showFloatingButton}
              aria-labelledby={labelId}
              aria-describedby={helpId}
              onChange={(checked) =>
                void patchSettings({ showFloatingButton: checked })
              }
            />
          )}
        />
        <SettingRow
          id="assistant-max-steps"
          title={t('assistant.maxStepsTitle')}
          help={t('assistant.maxStepsHelp')}
          control={({ labelId, helpId }) => (
            <div className="w-[110px]">
              <Input
                inputSize="small"
                type="number"
                aria-labelledby={labelId}
                aria-describedby={helpId}
                value={maxStepsDraft}
                onChange={(e) => setMaxStepsDraft(e.target.value)}
                onBlur={() => {
                  const parsed = Number(maxStepsDraft.trim())
                  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100) {
                    if (parsed !== settings.maxStepsPerRun) {
                      void patchSettings({ maxStepsPerRun: parsed })
                    }
                  } else {
                    setMaxStepsDraft(String(settings.maxStepsPerRun))
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  }
                }}
              />
            </div>
          )}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t('assistant.customPromptsGroupTitle')}
        help={t('assistant.customPromptsGroupDesc')}
      >
        <div className="py-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-secondary text-text-sub-600">
              {t('assistant.customPromptsCount', {
                count: String(settings.customPrompts.length),
              })}
            </span>
            <Button
              size="small"
              leftIcon={<AddIcon className="size-3.5" />}
              onClick={openNewPrompt}
            >
              {t('assistant.addCustomPrompt')}
            </Button>
          </div>
          {settings.customPrompts.length === 0 ? (
            <div className="rounded-control border border-stroke-soft-200 bg-bg-weak-50 px-3 py-3 text-secondary text-text-sub-600">
              {t('assistant.customPromptsEmpty')}
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-weak-50">
              {settings.customPrompts.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Badge
                        size="small"
                        color="primary"
                        variant="soft"
                        className="shrink-0"
                      >
                        /{item.command}
                      </Badge>
                      <span className="min-w-0 truncate text-ui font-medium text-text-strong-950">
                        {item.title}
                      </span>
                    </div>
                    {item.description && (
                      <div className="mt-0.5 truncate text-help text-text-sub-600">
                        {item.description}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="neutral"
                      leftIcon={<EditIcon className="size-3.5" />}
                      onClick={() => openEditPrompt(item)}
                    >
                      {t('assistant.edit')}
                    </Button>
                    <Button
                      size="3xsmall"
                      mode="ghost"
                      variant="error"
                      leftIcon={<DeleteIcon className="size-3.5" />}
                      onClick={() => void deleteCustomPrompt(item.id)}
                    >
                      {t('assistant.delete')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>

      <AssistantAdvancedSections />

      <McpSettingsSection />

      <SettingsGroup title={t('assistant.storageGroupTitle')}>
        <SettingRow
          id="assistant-storage-stats"
          title={t('assistant.storageSummaryTitle')}
          help={
            storageStats
              ? t('assistant.storageSummaryHelp', {
                  sessions: String(storageStats.sessionCount),
                  messages: String(storageStats.messageCount),
                  size: formatBytes(
                    storageStats.dbBytes + storageStats.attachmentsBytes,
                  ),
                })
              : t('assistant.storageLoading')
          }
          control={() => (
            <Button
              size="small"
              mode="stroke"
              variant="error"
              onClick={() => setClearConfirmOpen(true)}
            >
              {t('assistant.clearHistory')}
            </Button>
          )}
        />
      </SettingsGroup>

      <DialogModal
        open={providerModal !== null}
        onClose={() => !providerSaving && setProviderModal(null)}
        title={
          providerModal?.id
            ? t('assistant.editProviderTitle')
            : t('assistant.addProviderTitle')
        }
        confirmLabel={t('assistant.save')}
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setProviderModal(null)}
        onConfirm={() => void submitProvider()}
        isLoading={providerSaving}
        footerNote={
          providerError ? (
            <span role="alert" className="text-error-text">
              {providerError}
            </span>
          ) : undefined
        }
      >
        {providerModal && (
          <div className="flex flex-col gap-3 py-inset">
            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.providerNameLabel')}
              </span>
              <Input
                inputSize="small"
                value={providerModal.name}
                placeholder={t('assistant.providerNamePlaceholder')}
                onChange={(e) =>
                  setProviderModal({ ...providerModal, name: e.target.value })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.providerDriverLabel')}
              </span>
              <SelectField
                value={providerModal.driver}
                onChange={(val) =>
                  setProviderModal({
                    ...providerModal,
                    driver: val as AssistantProviderDriver,
                  })
                }
                options={[
                  { value: 'openai', label: t('assistant.driverOpenai') },
                  { value: 'anthropic', label: t('assistant.driverAnthropic') },
                  { value: 'google', label: t('assistant.driverGoogle') },
                  {
                    value: 'openai_compatible',
                    label: t('assistant.driverCompatible'),
                  },
                ]}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.baseUrlLabel')}
              </span>
              <Input
                inputSize="small"
                value={providerModal.baseUrl}
                placeholder="https://api.openai.com/v1"
                onChange={(e) =>
                  setProviderModal({ ...providerModal, baseUrl: e.target.value })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.apiKeyLabel')}
              </span>
              <Input
                inputSize="small"
                type="password"
                value={providerModal.apiKey}
                placeholder={
                  providerModal.hasExistingKey
                    ? t('assistant.apiKeyKeepPlaceholder')
                    : 'sk-...'
                }
                onChange={(e) =>
                  setProviderModal({
                    ...providerModal,
                    apiKey: e.target.value,
                    clearApiKey: false,
                  })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.proxyUrlLabel')}
              </span>
              <Input
                inputSize="small"
                value={providerModal.proxyUrl}
                placeholder="http://127.0.0.1:7890 / socks5://127.0.0.1:1080"
                onChange={(e) =>
                  setProviderModal({
                    ...providerModal,
                    proxyUrl: e.target.value,
                    clearProxyAuth: false,
                  })
                }
              />
              <span className="text-help text-text-soft-400">
                {providerModal.hasProxyAuth && providerModal.proxyUrl.trim()
                  ? t('assistant.proxyAuthSavedHint')
                  : t('assistant.proxyUrlHelp')}
              </span>
              {providerModal.hasProxyAuth && providerModal.proxyUrl.trim() && (
                <div className="flex items-center justify-between pt-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.clearProxyAuthLabel')}
                  </span>
                  <Switch
                    checked={providerModal.clearProxyAuth}
                    onChange={(checked) =>
                      setProviderModal({ ...providerModal, clearProxyAuth: checked })
                    }
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.modelsListLabel')}
              </span>
              <Textarea
                rows={4}
                value={providerModal.modelsText}
                placeholder={'gpt-4.1\ndeepseek-chat\nclaude-sonnet-4-20250514'}
                onChange={(e) =>
                  setProviderModal({ ...providerModal, modelsText: e.target.value })
                }
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-ui text-text-strong-950">
                {t('assistant.providerEnabledLabel')}
              </span>
              <Switch
                checked={providerModal.enabled}
                onChange={(checked) =>
                  setProviderModal({ ...providerModal, enabled: checked })
                }
              />
            </div>
          </div>
        )}
      </DialogModal>

      <DialogModal
        open={promptModal !== null}
        onClose={() => !promptSaving && setPromptModal(null)}
        title={
          promptModal?.id
            ? t('assistant.editCustomPromptTitle')
            : t('assistant.addCustomPromptTitle')
        }
        confirmLabel={t('assistant.save')}
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setPromptModal(null)}
        onConfirm={() => void submitPrompt()}
        isLoading={promptSaving}
        footerNote={
          promptError ? (
            <span role="alert" className="text-error-text">
              {promptError}
            </span>
          ) : undefined
        }
      >
        {promptModal && (
          <div className="flex flex-col gap-3 py-inset">
            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.customPromptCommandLabel')}
              </span>
              <Input
                inputSize="small"
                value={promptModal.command}
                placeholder={t('assistant.customPromptCommandPlaceholder')}
                onChange={(e) =>
                  setPromptModal({ ...promptModal, command: e.target.value })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.customPromptTitleLabel')}
              </span>
              <Input
                inputSize="small"
                value={promptModal.title}
                placeholder={t('assistant.customPromptTitlePlaceholder')}
                onChange={(e) =>
                  setPromptModal({ ...promptModal, title: e.target.value })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.customPromptDescLabel')}
              </span>
              <Input
                inputSize="small"
                value={promptModal.description}
                placeholder={t('assistant.customPromptDescPlaceholder')}
                onChange={(e) =>
                  setPromptModal({ ...promptModal, description: e.target.value })
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.customPromptTemplateLabel')}
              </span>
              <Textarea
                rows={4}
                value={promptModal.template}
                placeholder={t('assistant.customPromptTemplatePlaceholder')}
                onChange={(e) =>
                  setPromptModal({ ...promptModal, template: e.target.value })
                }
              />
            </div>
          </div>
        )}
      </DialogModal>

      <AlertModal
        open={deletingProvider !== null}
        onClose={() => setDeletingProvider(null)}
        status="error"
        title={t('assistant.deleteProviderTitle')}
        description={t('assistant.deleteProviderDesc', {
          name: deletingProvider?.name ?? '',
        })}
        confirmLabel={t('assistant.delete')}
        cancelLabel={t('confirm.cancel')}
        onConfirm={() => {
          if (!deletingProvider) return
          const targetId = deletingProvider.id
          setDeletingProvider(null)
          void deleteProvider(targetId).then(
            () => toast.ok(t('assistant.providerDeleted')),
            (err) => toast.fail({ title: t('assistant.deleteFailed'), detail: err }),
          )
        }}
      />

      <AlertModal
        open={clearConfirmOpen}
        onClose={() => !clearing && setClearConfirmOpen(false)}
        status="error"
        title={t('assistant.clearHistoryTitle')}
        description={t('assistant.clearHistoryDesc')}
        confirmLabel={t('assistant.clearHistory')}
        cancelLabel={t('confirm.cancel')}
        isLoading={clearing}
        onConfirm={() => {
          setClearing(true)
          void clearHistory()
            .then(async () => {
              setClearConfirmOpen(false)
              toast.ok(t('assistant.historyCleared'))
              const stats = await assistantApi.getStorageStats().catch(() => null)
              if (stats) setStorageStats(stats)
            })
            .catch((err) =>
              toast.fail({ title: t('assistant.clearHistoryFailed'), detail: err }),
            )
            .finally(() => setClearing(false))
        }}
      />
    </div>
  )
}
