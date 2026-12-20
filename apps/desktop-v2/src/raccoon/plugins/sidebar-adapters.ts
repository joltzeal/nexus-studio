import type { PluginUiSidebarItem, PluginUiSidebarPanel } from '@nexus/plugin-sdk/ui'
import { t } from '../../shared/i18n'
import { registerPluginSidebarPanel } from './sidebar-panel'
import { vintedMonitorApi } from './vinted-monitor/api'
import { VINTED_PLUGIN_ID } from './vinted-monitor/model'
import { emailApi } from './email/api'
import { EMAIL_PLUGIN_ID } from './email/model'
import { proxyPoolApi } from './proxy-pool/api'
import { EMPTY_QUERY, PROXY_PLUGIN_ID } from './proxy-pool/model'

const VINTED_LIMIT = 5

registerPluginSidebarPanel(VINTED_PLUGIN_ID, {
  pollIntervalMs: 10_000,
  maxItems: 6,
  async load(): Promise<PluginUiSidebarPanel> {
    const { items: monitors } = await vintedMonitorApi.monitors()
    const sorted = [...monitors].sort((a, b) => Number(b.enabled) - Number(a.enabled))
    const activeCount = monitors.filter((monitor) => monitor.enabled).length
    const rows: PluginUiSidebarItem[] = sorted.slice(0, VINTED_LIMIT).map((monitor) => ({
      kind: 'toggle',
      id: monitor.id,
      label: monitor.name,
      hint:
        (monitor.consecutiveFailures ?? 0) > 0
          ? t('sidebar.pluginQuickFailures', { n: monitor.consecutiveFailures ?? 0 })
          : t('sidebar.pluginQuickEveryMinutes', { n: monitor.intervalMinutes }),
      checked: monitor.enabled,
      disabled: false,
      method: 'vinted.monitors.toggle',
      payload: { monitorId: monitor.id },
    }))
    return {
      badge:
        monitors.length > 0
          ? {
              text:
                activeCount > 0
                  ? t('sidebar.pluginQuickRunningCount', { n: activeCount })
                  : String(monitors.length),
              tone: activeCount > 0 ? 'success' : 'neutral',
            }
          : undefined,
      items: rows,
      footerLabel:
        monitors.length > VINTED_LIMIT
          ? t('sidebar.pluginQuickViewAllMonitors', { n: monitors.length })
          : undefined,
    }
  },
  async invokeAction(_plugin, method, payload) {
    if (method !== 'vinted.monitors.toggle') return
    const monitorId = typeof payload.monitorId === 'string' ? payload.monitorId : ''
    const enabled = Boolean(payload.enabled)
    const { items } = await vintedMonitorApi.monitors()
    const target = items.find((monitor) => monitor.id === monitorId)
    if (!target) throw new Error(t('sidebar.pluginQuickMonitorMissing'))
    await vintedMonitorApi.saveMonitor({
      id: target.id,
      name: target.name,
      searchUrl: target.searchUrl,
      proxyId: target.proxyId,
      intervalMinutes: target.intervalMinutes,
      maxPages: target.maxPages,
      perPage: target.perPage,
      enabled,
    })
  },
})

registerPluginSidebarPanel(EMAIL_PLUGIN_ID, {
  pollIntervalMs: 15_000,
  maxItems: 5,
  async load(): Promise<PluginUiSidebarPanel> {
    const [settings, page] = await Promise.all([
      emailApi.settings(),
      emailApi.listMailboxes({ page: 1, pageSize: 20, query: '' }),
    ])
    let unread = 0
    let failed = 0
    const activeIds: string[] = []
    for (const mailbox of page.items) {
      if (mailbox.status === 'active' && mailbox.enabled) activeIds.push(mailbox.id)
      if (mailbox.status === 'error' || mailbox.status === 'reauth-required') failed += 1
      unread +=
        (mailbox.reception.inbox?.unread ?? 0) +
        (mailbox.reception.junkemail?.unread ?? 0)
    }
    const items: PluginUiSidebarItem[] = [
      {
        kind: 'toggle',
        id: 'auto-receive',
        label: t('sidebar.pluginQuickAutoReceive'),
        hint: t('sidebar.pluginQuickEveryMinutes', { n: settings.receiveIntervalMinutes }),
        checked: settings.autoReceive,
        disabled: false,
        method: 'email.settings.toggleAutoReceive',
        payload: {},
      },
      {
        kind: 'toggle',
        id: 'auto-refresh',
        label: t('sidebar.pluginQuickAutoRefresh'),
        hint: t('sidebar.pluginQuickEveryMinutes', { n: settings.intervalMinutes }),
        checked: settings.autoRefresh,
        disabled: false,
        method: 'email.settings.toggleAutoRefresh',
        payload: {},
      },
      {
        kind: 'action',
        id: 'receive-now',
        label: t('sidebar.pluginQuickReceiveNow'),
        actionLabel: t('sidebar.pluginQuickRunNow'),
        disabled: activeIds.length === 0,
        method: 'email.receive.now',
        payload: { ids: activeIds },
      },
    ]
    if (failed > 0) {
      items.push({
        kind: 'metric',
        id: 'mail-failed',
        label: t('sidebar.pluginQuickEmailFailed'),
        value: String(failed),
        tone: 'warning',
      })
    }
    return {
      badge:
        unread > 0
          ? { text: String(unread), tone: 'information' }
          : failed > 0
            ? {
                text: t('sidebar.pluginQuickFailedBadge', { n: failed }),
                tone: 'warning',
              }
            : undefined,
      items,
    }
  },
  async invokeAction(_plugin, method, payload) {
    if (method === 'email.settings.toggleAutoReceive') {
      const current = await emailApi.settings()
      await emailApi.saveSettings({
        ...current,
        autoReceive: Boolean(payload.enabled),
      })
      return
    }
    if (method === 'email.settings.toggleAutoRefresh') {
      const current = await emailApi.settings()
      await emailApi.saveSettings({
        ...current,
        autoRefresh: Boolean(payload.enabled),
      })
      return
    }
    if (method === 'email.receive.now') {
      const ids = Array.isArray(payload.ids)
        ? payload.ids.filter((id): id is string => typeof id === 'string')
        : []
      if (ids.length > 0) await emailApi.queueReceive(ids)
    }
  },
})

registerPluginSidebarPanel(PROXY_PLUGIN_ID, {
  pollIntervalMs: 20_000,
  maxItems: 4,
  async load(): Promise<PluginUiSidebarPanel> {
    const [list, groups, facets] = await Promise.all([
      proxyPoolApi.list({ ...EMPTY_QUERY, limit: 20, offset: 0 }),
      proxyPoolApi.groups(),
      proxyPoolApi.facets(),
    ])
    const items: PluginUiSidebarItem[] = [
      {
        kind: 'metric',
        id: 'proxy-total',
        label: t('sidebar.pluginQuickProxyTotal'),
        value: String(list.total),
        tone: 'neutral',
      },
    ]
    if (groups.length > 0) {
      items.push({
        kind: 'metric',
        id: 'proxy-groups',
        label: t('sidebar.pluginQuickProxyGroups'),
        value: String(groups.length),
        tone: 'neutral',
      })
    }
    if (facets.countries.length > 0) {
      items.push({
        kind: 'metric',
        id: 'proxy-countries',
        label: t('sidebar.pluginQuickProxyCountries'),
        value: String(facets.countries.length),
        tone: 'neutral',
      })
    }
    return {
      badge: list.total > 0 ? { text: String(list.total), tone: 'neutral' } : undefined,
      items,
    }
  },
  async invokeAction() {
    // Proxy pool quick summary is read-only in fallback mode.
  },
})
