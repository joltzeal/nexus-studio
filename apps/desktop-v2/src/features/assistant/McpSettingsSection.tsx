import { useState } from 'react'
import {
  Alert,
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
  AssistantMcpServerSaveInput,
  AssistantMcpServerView,
  AssistantMcpToolOverride,
  AssistantMcpTransport,
} from '@nexus/contracts/assistant'
import { SettingsGroup } from '../../pages/settings/SettingRow'
import { SelectField } from '../../shared/ui/SelectField'
import {
  AddIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DeleteIcon,
  EditIcon,
  NavExtensionsIcon,
  RefreshIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { formatAssistantError } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'

interface McpServerDraft {
  id?: string
  name: string
  slug: string
  transport: AssistantMcpTransport
  command: string
  argsText: string
  cwd: string
  envText: string
  url: string
  headersText: string
  timeoutMs: string
  enabled: boolean
  trustReadonlyAnnotations: boolean
  existingEnvCount: number
  existingHeadersCount: number
  clearEnv: boolean
  clearHeaders: boolean
  toolOverrides: Record<string, AssistantMcpToolOverride>
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/

function parseArgsLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function parseKeyValueLines(
  raw: string,
  sep: '=' | ':',
): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf(sep)
    if (idx <= 0) continue
    const name = trimmed.slice(0, idx).trim()
    const value = trimmed.slice(idx + 1).trim()
    if (name) out.push({ name, value })
  }
  return out
}

export function McpSettingsSection() {
  const t = useT()
  const mcpServers = useAssistant((s) => s.mcpServers)
  const mcpToolsByServer = useAssistant((s) => s.mcpToolsByServer)
  const saveMcpServer = useAssistant((s) => s.saveMcpServer)
  const deleteMcpServer = useAssistant((s) => s.deleteMcpServer)
  const toggleMcpServer = useAssistant((s) => s.toggleMcpServer)
  const probeMcpServer = useAssistant((s) => s.probeMcpServer)

  const [draft, setDraft] = useState<McpServerDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [probingId, setProbingId] = useState<string | null>(null)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [deleting, setDeleting] = useState<AssistantMcpServerView | null>(null)

  const openAdd = () => {
    setFormError(null)
    setDraft({
      name: '',
      slug: '',
      transport: 'stdio',
      command: '',
      argsText: '',
      cwd: '',
      envText: '',
      url: '',
      headersText: '',
      timeoutMs: '30000',
      enabled: true,
      trustReadonlyAnnotations: false,
      existingEnvCount: 0,
      existingHeadersCount: 0,
      clearEnv: false,
      clearHeaders: false,
      toolOverrides: {},
    })
  }

  const openEdit = (server: AssistantMcpServerView) => {
    setFormError(null)
    setDraft({
      id: server.id,
      name: server.name,
      slug: server.slug,
      transport: server.transport,
      command: server.command ?? '',
      argsText: server.args.join('\n'),
      cwd: server.cwd ?? '',
      envText: '',
      url: server.url ?? '',
      headersText: '',
      timeoutMs: String(server.timeoutMs),
      enabled: server.enabled,
      trustReadonlyAnnotations: server.trustReadonlyAnnotations,
      existingEnvCount: server.env.length,
      existingHeadersCount: server.headers.length,
      clearEnv: false,
      clearHeaders: false,
      toolOverrides: { ...server.toolOverrides },
    })
  }

  const submitDraft = async () => {
    if (!draft) return
    const cleanName = draft.name.trim()
    const cleanSlug = draft.slug.trim().toLowerCase()
    if (!cleanName) {
      setFormError(t('assistant.mcpNameRequired'))
      return
    }
    if (!SLUG_RE.test(cleanSlug) || cleanSlug.length > 48) {
      setFormError(t('assistant.mcpSlugInvalid'))
      return
    }
    if (draft.transport === 'stdio' && !draft.command.trim()) {
      setFormError(t('assistant.mcpCommandRequired'))
      return
    }
    if (draft.transport === 'http' && !/^https?:\/\//i.test(draft.url.trim())) {
      setFormError(t('assistant.mcpUrlRequired'))
      return
    }
    const timeoutNum = Number(draft.timeoutMs.trim())
    if (!Number.isInteger(timeoutNum) || timeoutNum < 5000 || timeoutNum > 120000) {
      setFormError(t('assistant.mcpTimeoutInvalid'))
      return
    }
    const timeoutMs = timeoutNum

    setSaving(true)
    setFormError(null)
    try {
      const envParsed = parseKeyValueLines(draft.envText, '=')
      const headersParsed = parseKeyValueLines(draft.headersText, ':')
      const payload: AssistantMcpServerSaveInput = {
        ...(draft.id ? { id: draft.id } : {}),
        slug: cleanSlug,
        name: cleanName,
        transport: draft.transport,
        command: draft.transport === 'stdio' ? draft.command.trim() : null,
        args: draft.transport === 'stdio' ? parseArgsLines(draft.argsText) : [],
        cwd: draft.transport === 'stdio' && draft.cwd.trim() ? draft.cwd.trim() : null,
        ...(envParsed.length > 0 || !draft.id ? { env: envParsed } : {}),
        ...(draft.clearEnv ? { clearEnv: true } : {}),
        url: draft.transport === 'http' ? draft.url.trim() : null,
        ...(headersParsed.length > 0 || !draft.id ? { headers: headersParsed } : {}),
        ...(draft.clearHeaders ? { clearHeaders: true } : {}),
        enabled: draft.enabled,
        trustReadonlyAnnotations: draft.trustReadonlyAnnotations,
        toolOverrides: draft.toolOverrides,
        timeoutMs,
      }
      await saveMcpServer(payload)
      setDraft(null)
      toast.ok(t('assistant.mcpSaved'))
    } catch (error) {
      setFormError(formatAssistantError(error))
    } finally {
      setSaving(false)
    }
  }

  const handleProbe = async (server: AssistantMcpServerView) => {
    setProbingId(server.id)
    try {
      const res = await probeMcpServer(server.id)
      if (res.ok) {
        setExpandedIds((prev) => ({ ...prev, [server.id]: true }))
        toast.ok(
          t('assistant.mcpProbeOk', {
            name: server.name,
            count: String(res.tools.length),
            ms: String(res.latencyMs),
          }),
        )
      } else {
        toast.err(
          t('assistant.mcpProbeErr', { name: server.name, message: res.message }),
        )
      }
    } catch (error) {
      toast.fail({ title: t('assistant.mcpProbeFailed'), detail: error })
    } finally {
      setProbingId(null)
    }
  }

  const updateToolOverride = async (
    server: AssistantMcpServerView,
    toolName: string,
    nextOverride: AssistantMcpToolOverride,
  ) => {
    try {
      const nextOverrides: Record<string, AssistantMcpToolOverride> = {
        ...server.toolOverrides,
        [toolName]: nextOverride,
      }
      await saveMcpServer({
        id: server.id,
        slug: server.slug,
        name: server.name,
        transport: server.transport,
        command: server.command,
        args: server.args,
        cwd: server.cwd,
        url: server.url,
        enabled: server.enabled,
        trustReadonlyAnnotations: server.trustReadonlyAnnotations,
        toolOverrides: nextOverrides,
        timeoutMs: server.timeoutMs,
      })
      toast.ok(t('assistant.mcpOverrideSaved'))
    } catch (error) {
      toast.fail({ title: t('assistant.settingsSaveFailed'), detail: error })
    }
  }

  return (
    <SettingsGroup
      title={t('assistant.mcpGroupTitle')}
      help={t('assistant.mcpGroupDesc')}
    >
      <div className="flex flex-col gap-3 py-3">
        <Alert status="warning" variant="lighter" role="none">
          {t('assistant.mcpSecurityNotice')}
        </Alert>

        <div className="flex items-center justify-between gap-2">
          <span className="text-secondary text-text-sub-600">
            {t('assistant.mcpServersCount', { count: String(mcpServers.length) })}
          </span>
          <Button
            size="small"
            leftIcon={<AddIcon className="size-3.5" />}
            onClick={openAdd}
          >
            {t('assistant.addMcpServer')}
          </Button>
        </div>

        {mcpServers.length === 0 ? (
          <EmptyState
            icon={<NavExtensionsIcon className="size-[21px] text-icon-soft-400" />}
            headingLevel={3}
            title={t('assistant.mcpEmptyTitle')}
            hint={t('assistant.mcpEmptyHint')}
          />
        ) : (
          <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-white-0">
            {mcpServers.map((server) => {
              const tools = mcpToolsByServer[server.id] ?? []
              const expanded = Boolean(expandedIds[server.id])
              return (
                <div key={server.id} className="flex flex-col gap-2 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-ui font-medium text-text-strong-950">
                          {server.name}
                        </span>
                        <Badge size="small" color="gray" variant="soft">
                          mcp__{server.slug}__*
                        </Badge>
                        <Badge size="small" color="information" variant="soft">
                          {server.transport === 'stdio'
                            ? t('assistant.mcpTransportStdio')
                            : t('assistant.mcpTransportHttp')}
                        </Badge>
                        {server.trustReadonlyAnnotations && (
                          <Badge size="small" color="warning" variant="soft">
                            {t('assistant.mcpTrustReadonlyBadge')}
                          </Badge>
                        )}
                      </div>
                      <div className="mono mt-0.5 truncate text-help text-text-sub-600">
                        {server.transport === 'stdio'
                          ? `${server.command ?? ''} ${server.args.join(' ')}`.trim()
                          : (server.url ?? '')}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Switch
                        checked={server.enabled}
                        aria-label={t('assistant.mcpToggleServer', { name: server.name })}
                        onChange={(checked) => {
                          void toggleMcpServer(server.id, checked).catch((err) =>
                            toast.fail({
                              title: t('assistant.settingsSaveFailed'),
                              detail: err,
                            }),
                          )
                        }}
                      />
                      <Button
                        size="3xsmall"
                        mode="stroke"
                        variant="neutral"
                        leftIcon={<RefreshIcon className="size-3.5" />}
                        isLoading={probingId === server.id}
                        onClick={() => void handleProbe(server)}
                      >
                        {t('assistant.mcpProbe')}
                      </Button>
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="neutral"
                        leftIcon={<EditIcon className="size-3.5" />}
                        onClick={() => openEdit(server)}
                      >
                        {t('assistant.edit')}
                      </Button>
                      <Button
                        size="3xsmall"
                        mode="ghost"
                        variant="error"
                        leftIcon={<DeleteIcon className="size-3.5" />}
                        onClick={() => setDeleting(server)}
                      >
                        {t('assistant.delete')}
                      </Button>
                    </div>
                  </div>

                  {tools.length > 0 && (
                    <div className="flex flex-col gap-1.5 pt-1">
                      <div>
                        <Button
                          size="3xsmall"
                          mode="ghost"
                          variant="neutral"
                          leftIcon={
                            expanded ? (
                              <ChevronDownIcon className="size-3.5" />
                            ) : (
                              <ChevronRightIcon className="size-3.5" />
                            )
                          }
                          onClick={() =>
                            setExpandedIds((prev) => ({
                              ...prev,
                              [server.id]: !prev[server.id],
                            }))
                          }
                        >
                          {t('assistant.mcpDiscoveredToolsCount', {
                            count: String(tools.length),
                          })}
                        </Button>
                      </div>

                      {expanded && (
                        <div className="flex flex-col divide-y divide-stroke-soft-200 rounded-control border border-stroke-soft-200 bg-bg-weak-50">
                          {tools.map((tool) => {
                            const currentOverride =
                              server.toolOverrides[tool.name] ?? tool.override ?? 'inherit'
                            return (
                              <div
                                key={tool.namespacedName}
                                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="mono text-secondary font-medium text-text-strong-950">
                                      {tool.name}
                                    </span>
                                    {tool.readOnlyHint && (
                                      <Badge size="small" color="success" variant="soft">
                                        {t('assistant.mcpHintReadOnly')}
                                      </Badge>
                                    )}
                                    {tool.destructiveHint && (
                                      <Badge size="small" color="error" variant="soft">
                                        {t('assistant.mcpHintDestructive')}
                                      </Badge>
                                    )}
                                  </div>
                                  {tool.description && (
                                    <div className="mt-0.5 truncate text-micro text-text-sub-600">
                                      {tool.description}
                                    </div>
                                  )}
                                </div>
                                <div className="w-[150px] shrink-0">
                                  <SelectField
                                    aria-label={t('assistant.mcpOverrideLabel', {
                                      tool: tool.name,
                                    })}
                                    value={currentOverride}
                                    onChange={(val) =>
                                      void updateToolOverride(
                                        server,
                                        tool.name,
                                        val as AssistantMcpToolOverride,
                                      )
                                    }
                                    options={[
                                      {
                                        value: 'inherit',
                                        label: t('assistant.mcpOverrideInherit'),
                                      },
                                      {
                                        value: 'ask',
                                        label: t('assistant.mcpOverrideAsk'),
                                      },
                                      {
                                        value: 'disabled',
                                        label: t('assistant.mcpOverrideDisabled'),
                                      },
                                    ]}
                                  />
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <DialogModal
        open={draft !== null}
        onClose={() => !saving && setDraft(null)}
        title={
          draft?.id ? t('assistant.editMcpServerTitle') : t('assistant.addMcpServerTitle')
        }
        confirmLabel={t('assistant.save')}
        cancelLabel={t('confirm.cancel')}
        onCancel={() => setDraft(null)}
        onConfirm={() => void submitDraft()}
        isLoading={saving}
        footerNote={
          formError ? (
            <span role="alert" className="text-error-text">
              {formError}
            </span>
          ) : undefined
        }
      >
        {draft && (
          <div className="flex flex-col gap-3 py-inset">
            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.mcpNameLabel')}
              </span>
              <Input
                inputSize="small"
                value={draft.name}
                placeholder={t('assistant.mcpNamePlaceholder')}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.mcpSlugLabel')}
              </span>
              <Input
                inputSize="small"
                value={draft.slug}
                placeholder={t('assistant.mcpSlugPlaceholder')}
                onChange={(e) => setDraft({ ...draft, slug: e.target.value })}
              />
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.mcpTransportLabel')}
              </span>
              <SegmentControl
                value={draft.transport}
                onChange={(val) =>
                  setDraft({ ...draft, transport: val as AssistantMcpTransport })
                }
                items={[
                  { value: 'stdio', label: t('assistant.mcpTransportStdio') },
                  { value: 'http', label: t('assistant.mcpTransportHttp') },
                ]}
              />
            </div>

            {draft.transport === 'stdio' ? (
              <>
                <div className="flex flex-col gap-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.mcpCommandLabel')}
                  </span>
                  <Input
                    inputSize="small"
                    value={draft.command}
                    placeholder={t('assistant.mcpCommandPlaceholder')}
                    onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.mcpArgsLabel')}
                  </span>
                  <Textarea
                    rows={3}
                    value={draft.argsText}
                    placeholder={t('assistant.mcpArgsPlaceholder')}
                    onChange={(e) => setDraft({ ...draft, argsText: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.mcpCwdLabel')}
                  </span>
                  <Input
                    inputSize="small"
                    value={draft.cwd}
                    placeholder={t('assistant.mcpCwdPlaceholder')}
                    onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.mcpEnvLabel')}
                  </span>
                  <Textarea
                    rows={3}
                    value={draft.envText}
                    placeholder={
                      draft.existingEnvCount > 0
                        ? t('assistant.mcpKeepSecretsPlaceholder')
                        : t('assistant.mcpEnvPlaceholder')
                    }
                    onChange={(e) =>
                      setDraft({ ...draft, envText: e.target.value, clearEnv: false })
                    }
                  />
                  {draft.existingEnvCount > 0 && (
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-secondary text-text-sub-600">
                        {t('assistant.mcpClearEnvLabel')}
                      </span>
                      <Switch
                        checked={draft.clearEnv}
                        onChange={(checked) =>
                          setDraft({ ...draft, clearEnv: checked })
                        }
                      />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-col gap-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.mcpUrlLabel')}
                  </span>
                  <Input
                    inputSize="small"
                    value={draft.url}
                    placeholder={t('assistant.mcpUrlPlaceholder')}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-secondary text-text-sub-600">
                    {t('assistant.mcpHeadersLabel')}
                  </span>
                  <Textarea
                    rows={3}
                    value={draft.headersText}
                    placeholder={
                      draft.existingHeadersCount > 0
                        ? t('assistant.mcpKeepSecretsPlaceholder')
                        : t('assistant.mcpHeadersPlaceholder')
                    }
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        headersText: e.target.value,
                        clearHeaders: false,
                      })
                    }
                  />
                  {draft.existingHeadersCount > 0 && (
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-secondary text-text-sub-600">
                        {t('assistant.mcpClearHeadersLabel')}
                      </span>
                      <Switch
                        checked={draft.clearHeaders}
                        onChange={(checked) =>
                          setDraft({ ...draft, clearHeaders: checked })
                        }
                      />
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="flex flex-col gap-1">
              <span className="text-secondary text-text-sub-600">
                {t('assistant.mcpTimeoutLabel')}
              </span>
              <Input
                inputSize="small"
                type="number"
                value={draft.timeoutMs}
                onChange={(e) => setDraft({ ...draft, timeoutMs: e.target.value })}
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="min-w-0 flex-1">
                <div className="text-ui text-text-strong-950">
                  {t('assistant.mcpTrustReadonlyLabel')}
                </div>
                <div className="text-help text-text-soft-400">
                  {t('assistant.mcpTrustReadonlyHelp')}
                </div>
              </div>
              <Switch
                checked={draft.trustReadonlyAnnotations}
                onChange={(checked) =>
                  setDraft({ ...draft, trustReadonlyAnnotations: checked })
                }
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-ui text-text-strong-950">
                {t('assistant.mcpEnabledLabel')}
              </span>
              <Switch
                checked={draft.enabled}
                onChange={(checked) => setDraft({ ...draft, enabled: checked })}
              />
            </div>
          </div>
        )}
      </DialogModal>

      <AlertModal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        status="error"
        title={t('assistant.deleteMcpServerTitle')}
        description={t('assistant.deleteMcpServerDesc', {
          name: deleting?.name ?? '',
        })}
        confirmLabel={t('assistant.delete')}
        cancelLabel={t('confirm.cancel')}
        onConfirm={() => {
          if (!deleting) return
          const targetId = deleting.id
          setDeleting(null)
          void deleteMcpServer(targetId).then(
            () => toast.ok(t('assistant.mcpDeleted')),
            (err) => toast.fail({ title: t('assistant.deleteFailed'), detail: err }),
          )
        }}
      />
    </SettingsGroup>
  )
}
