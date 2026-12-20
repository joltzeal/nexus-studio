import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  Button,
  Card,
  Input,
  SegmentControl,
  Switch,
} from '@proxyshard/shardx-ui-kit'
import type { AssistantAuditLogRecord } from '@nexus/contracts/assistant'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileGlyphIcon,
  GlobeIcon,
  NavBrowsersIcon,
  NavExtensionsIcon,
  NavSettingsIcon,
  RefreshIcon,
  SearchIcon,
} from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { useNav } from '../../shared/model/navigation'
import { toast } from '../../shared/model/toast'
import { assistantApi } from '../../raccoon/assistant/api'
import { useAssistant } from '../../raccoon/assistant/store'
import { AssistantAdvancedSections } from '../../features/assistant/AssistantAdvancedSections'

type KnowledgeSubTab = 'memories' | 'capabilities' | 'audit'
type AuditOutcomeFilter = 'all' | 'ok' | 'denied' | 'error'

function formatTs(ts: number): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

export function AssistantKnowledgeView() {
  const t = useT()
  const nativeAvailable = useAssistant((s) => s.nativeAvailable)
  const settings = useAssistant((s) => s.settings)
  const providers = useAssistant((s) => s.providers)
  const mcpServers = useAssistant((s) => s.mcpServers)
  const toggleMcpServer = useAssistant((s) => s.toggleMcpServer)
  const probeMcpServer = useAssistant((s) => s.probeMcpServer)

  const [subTab, setSubTab] = useState<KnowledgeSubTab>('memories')
  const [probingId, setProbingId] = useState<string | null>(null)
  const [probeCounts, setProbeCounts] = useState<Record<string, number>>({})

  // Audit logs state
  const [auditQuery, setAuditQuery] = useState('')
  const [auditOutcome, setAuditOutcome] = useState<AuditOutcomeFilter>('all')
  const [auditItems, setAuditItems] = useState<AssistantAuditLogRecord[]>([])
  const [auditTotal, setAuditTotal] = useState(0)
  const [auditLoading, setAuditLoading] = useState(false)
  const [expandedAuditIds, setExpandedAuditIds] = useState<Record<string, boolean>>({})

  const loadAudit = useCallback(
    async (offset: number, append: boolean) => {
      if (!nativeAvailable) return
      setAuditLoading(true)
      try {
        const page = await assistantApi.listAuditLogs({
          query: auditQuery.trim() || null,
          outcome: auditOutcome === 'all' ? null : auditOutcome,
          limit: 40,
          offset,
        })
        setAuditTotal(page.total)
        setAuditItems((prev) => (append ? [...prev, ...page.items] : page.items))
      } catch (error) {
        toast.fail({ title: t('assistant.audit.loadFailed'), detail: error })
      } finally {
        setAuditLoading(false)
      }
    },
    [nativeAvailable, auditQuery, auditOutcome, t],
  )

  useEffect(() => {
    if (subTab === 'audit') {
      void loadAudit(0, false)
    }
  }, [subTab, loadAudit])

  const handleProbeMcp = async (serverId: string, name: string) => {
    setProbingId(serverId)
    try {
      const res = await probeMcpServer(serverId)
      if (res.ok) {
        setProbeCounts((prev) => ({ ...prev, [serverId]: res.tools.length }))
        toast.ok(
          t('assistant.knowledge.mcpProbeOk', {
            name,
            count: String(res.tools.length),
            ms: String(res.latencyMs),
          }),
        )
      } else {
        toast.fail({
          title: t('assistant.knowledge.mcpProbeFailed'),
          detail: res.message,
          subject: name,
        })
      }
    } catch (error) {
      toast.fail({ title: t('assistant.knowledge.mcpProbeFailed'), detail: error })
    } finally {
      setProbingId(null)
    }
  }

  const primaryProvider = providers.find((p) => p.id === settings.primaryProviderId)

  const builtinGroups = [
    {
      key: 'workbench',
      icon: <NavBrowsersIcon className="size-3.5 text-primary-text" />,
      title: t('assistant.knowledge.groupWorkbench'),
      desc: t('assistant.knowledge.groupWorkbenchDesc'),
      tools: 'list_profiles, create_profile, start_profile, save_proxy, save_extension, sales_agent_*',
    },
    {
      key: 'browser',
      icon: <GlobeIcon className="size-3.5 text-primary-text" />,
      title: t('assistant.knowledge.groupBrowser'),
      desc: t('assistant.knowledge.groupBrowserDesc'),
      tools: 'browser_snapshot, browser_navigate, browser_click, browser_type, browser_screenshot',
    },
    {
      key: 'web',
      icon: <SearchIcon className="size-3.5 text-primary-text" />,
      title: t('assistant.knowledge.groupWeb'),
      desc: t('assistant.knowledge.groupWebDesc'),
      tools: 'web_search, web_fetch, get_current_time',
    },
    {
      key: 'tabular',
      icon: <FileGlyphIcon className="size-3.5 text-primary-text" />,
      title: t('assistant.knowledge.groupTabular'),
      desc: t('assistant.knowledge.groupTabularDesc'),
      tools: 'parse_attachment, query_table, calculate, export_artifact',
    },
    {
      key: 'autonomy',
      icon: <ClockIcon className="size-3.5 text-primary-text" />,
      title: t('assistant.knowledge.groupAutonomy'),
      desc: t('assistant.knowledge.groupAutonomyDesc'),
      tools: 'plan_steps, memory_*, spawn_subagents, notify_webhook, save_schedule',
    },
  ]

  return (
    <div className="flex flex-col gap-5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentControl
          size="small"
          fit
          semantics="tabs"
          value={subTab}
          onChange={(val) => setSubTab(val as KnowledgeSubTab)}
          items={[
            { value: 'memories', label: t('assistant.knowledge.tabMemories') },
            { value: 'capabilities', label: t('assistant.knowledge.tabCapabilities') },
            { value: 'audit', label: t('assistant.knowledge.tabAudit') },
          ]}
        />
        <Button
          size="small"
          mode="stroke"
          variant="neutral"
          leftIcon={<NavSettingsIcon className="size-3.5" />}
          onClick={() => void useNav.getState().openSettings('assistant')}
        >
          {t('assistant.openSettings')}
        </Button>
      </div>

      {subTab === 'memories' && (
        <AssistantAdvancedSections sections={['memories', 'webhooks']} />
      )}

      {subTab === 'capabilities' && (
        <div className="flex flex-col gap-5">
          {/* Active runtime summary */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Card className="flex flex-col gap-1 p-3.5">
              <span className="text-micro text-text-soft-400">
                {t('assistant.knowledge.activeModelLabel')}
              </span>
              <span className="truncate text-ui font-semibold text-text-strong-950">
                {primaryProvider && settings.primaryModelId
                  ? `${primaryProvider.name} — ${settings.primaryModelId}`
                  : t('assistant.knowledge.unconfigured')}
              </span>
            </Card>
            <Card className="flex flex-col gap-1 p-3.5">
              <span className="text-micro text-text-soft-400">
                {t('assistant.knowledge.webSearchLabel')}
              </span>
              <span className="text-ui font-semibold text-text-strong-950">
                {settings.webSearchProvider.toUpperCase()}
              </span>
            </Card>
            <Card className="flex flex-col gap-1 p-3.5">
              <span className="text-micro text-text-soft-400">
                {t('assistant.knowledge.approvalModeLabel')}
              </span>
              <span className="text-ui font-semibold text-text-strong-950">
                {settings.approvalMode === 'strict'
                  ? t('assistant.modeStrictShort')
                  : t('assistant.modeAutoRoutineShort')}
              </span>
            </Card>
          </div>

          {/* Built-in tool suites */}
          <section className="flex flex-col gap-2.5">
            <h3 className="m-0 text-ui font-semibold text-text-strong-950">
              {t('assistant.knowledge.builtinToolsHeading')}
            </h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {builtinGroups.map((grp) => (
                <Card key={grp.key} className="flex flex-col gap-1.5 p-3.5">
                  <div className="flex items-center gap-2">
                    {grp.icon}
                    <span className="text-ui font-medium text-text-strong-950">
                      {grp.title}
                    </span>
                  </div>
                  <p className="m-0 text-secondary text-text-sub-600">{grp.desc}</p>
                  <div className="mono text-micro text-text-soft-400">{grp.tools}</div>
                </Card>
              ))}
            </div>
          </section>

          {/* External MCP Servers */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <NavExtensionsIcon className="size-3.5 text-primary-text" />
                <h3 className="m-0 text-ui font-semibold text-text-strong-950">
                  {t('assistant.knowledge.mcpHeading')}
                </h3>
                <Badge size="small" color="gray" variant="soft">
                  {mcpServers.length}
                </Badge>
              </div>
              <Button
                size="small"
                mode="stroke"
                variant="neutral"
                onClick={() => void useNav.getState().openSettings('assistant')}
              >
                {t('assistant.knowledge.manageMcp')}
              </Button>
            </div>
            {mcpServers.length === 0 ? (
              <Card className="p-4 text-secondary text-text-sub-600">
                {t('assistant.knowledge.mcpEmpty')}
              </Card>
            ) : (
              <Card padding="none" className="divide-y divide-stroke-soft-200 overflow-hidden">
                {mcpServers.map((srv) => (
                  <div
                    key={srv.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-ui font-medium text-text-strong-950">
                          {srv.name}
                        </span>
                        <Badge size="small" color="gray" variant="soft">
                          {srv.slug}
                        </Badge>
                        <Badge size="small" color="primary" variant="soft">
                          {srv.transport.toUpperCase()}
                        </Badge>
                        {probeCounts[srv.id] !== undefined && (
                          <Badge size="small" color="success" variant="soft">
                            {t('assistant.knowledge.mcpToolCount', {
                              count: String(probeCounts[srv.id]),
                            })}
                          </Badge>
                        )}
                      </div>
                      <div className="mono mt-0.5 truncate text-micro text-text-soft-400">
                        {srv.transport === 'stdio'
                          ? `${srv.command ?? ''} ${srv.args.join(' ')}`.trim()
                          : (srv.url ?? '')}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Switch
                        checked={srv.enabled}
                        aria-label={srv.name}
                        onChange={(checked) => void toggleMcpServer(srv.id, checked)}
                      />
                      <Button
                        size="3xsmall"
                        mode="stroke"
                        variant="neutral"
                        isLoading={probingId === srv.id}
                        disabled={!nativeAvailable}
                        onClick={() => void handleProbeMcp(srv.id, srv.name)}
                      >
                        {t('assistant.knowledge.probeMcp')}
                      </Button>
                    </div>
                  </div>
                ))}
              </Card>
            )}
          </section>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-[240px]">
                <Input
                  inputSize="small"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder={t('assistant.audit.searchPlaceholder')}
                  leftIcon={<SearchIcon className="size-3.5" />}
                />
              </div>
              <SegmentControl
                size="small"
                fit
                value={auditOutcome}
                onChange={(val) => setAuditOutcome(val as AuditOutcomeFilter)}
                items={[
                  { value: 'all', label: t('assistant.page.filterAll') },
                  { value: 'ok', label: t('assistant.audit.outcomeOk') },
                  { value: 'denied', label: t('assistant.audit.outcomeDenied') },
                  { value: 'error', label: t('assistant.audit.outcomeError') },
                ]}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-micro text-text-soft-400">
                {t('assistant.audit.totalCount', { total: String(auditTotal) })}
              </span>
              <Button
                size="small"
                mode="stroke"
                variant="neutral"
                isLoading={auditLoading}
                leftIcon={<RefreshIcon className="size-3.5" />}
                onClick={() => void loadAudit(0, false)}
              >
                {t('assistant.scheduleRefresh')}
              </Button>
            </div>
          </div>

          {auditItems.length === 0 ? (
            <Card className="p-6 text-center text-secondary text-text-soft-400">
              {t('assistant.audit.empty')}
            </Card>
          ) : (
            <Card padding="none" className="divide-y divide-stroke-soft-200 overflow-hidden">
              {auditItems.map((rec) => {
                const expanded = Boolean(expandedAuditIds[rec.id])
                const outcomeColor =
                  rec.outcome === 'ok'
                    ? 'success'
                    : rec.outcome === 'denied' || rec.outcome === 'rejected'
                      ? 'warning'
                      : 'error'
                return (
                  <div key={rec.id} className="flex flex-col gap-1.5 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="3xsmall"
                          mode="ghost"
                          variant="neutral"
                          className="px-1"
                          onClick={() =>
                            setExpandedAuditIds((prev) => ({
                              ...prev,
                              [rec.id]: !prev[rec.id],
                            }))
                          }
                          leftIcon={
                            expanded ? (
                              <ChevronDownIcon className="size-3.5" />
                            ) : (
                              <ChevronRightIcon className="size-3.5" />
                            )
                          }
                        >
                          <span className="mono font-medium text-text-strong-950">
                            {rec.toolName}
                          </span>
                        </Button>
                        <Badge size="small" color={outcomeColor} variant="soft">
                          {rec.outcome}
                        </Badge>
                        <Badge size="small" color="gray" variant="soft">
                          {rec.source}
                        </Badge>
                      </div>
                      <div className="flex shrink-0 items-center gap-3 text-micro text-text-soft-400">
                        <span data-numeric="" className="mono">
                          {rec.durationMs} ms
                        </span>
                        <span className="mono">{formatTs(rec.createdAt)}</span>
                      </div>
                    </div>
                    {expanded && (
                      <pre
                        data-selectable=""
                        className="mono m-0 max-h-[200px] overflow-auto rounded-control border border-stroke-soft-200 bg-bg-weak-50 p-2.5 text-micro whitespace-pre-wrap text-text-sub-600"
                      >
                        {JSON.stringify(rec.redactedArgs, null, 2)}
                      </pre>
                    )}
                  </div>
                )
              })}
            </Card>
          )}

          {auditItems.length < auditTotal && (
            <div className="flex justify-center pt-1">
              <Button
                size="small"
                mode="stroke"
                variant="neutral"
                isLoading={auditLoading}
                onClick={() => void loadAudit(auditItems.length, true)}
              >
                {t('assistant.audit.loadMore')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
