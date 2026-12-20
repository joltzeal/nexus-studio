import {
  AGENT_METHODS,
  AgentBatchCreateSchema,
  AgentBatchDetailSchema,
  AgentBatchPageSchema,
  AgentBatchViewSchema,
  AgentEventPageSchema,
  SALES_AGENT_CAPABILITY,
  SALES_AGENT_PLUGIN_ID,
  type AgentBatchCreate,
  type AgentBatchDetail,
  type AgentBatchPage,
  type AgentBatchView,
  type AgentEventPage,
} from '@nexus/plugin-sdk/agent'
import { listBindings, getProduct, listBrowserWindows } from './dependencies'
import type { BindingView } from './dependencies'
import type { Product } from '@nexus/plugin-contracts/products'
import type { PluginView } from '../../../raccoon/plugins/types'
import {
  activeWorkspaceConnectionId,
  agentNative as native,
  agentReply as valid,
  agentId as inputId,
  agentPagination as pagination,
  checkAgentPage as checkPage,
  requireAgentHost as requireHost,
  agentConnectionId,
} from './native-boundary'

export type AgentControl = 'pause' | 'resume' | 'cancel' | 'reconcile' | 'takeover'

export interface AgentTarget {
  id: string
  name: string
  provider: string
  state: string
  direct: boolean
  account: BindingView['account']
  unavailable: string | null
}

export function agentUnavailable(plugin: PluginView | null): string | null {
  if (!plugin || plugin.state === 'available') return 'Ecom Agent 插件尚未安装。'
  if (!plugin.enabled) return 'Ecom Agent 插件未启用，请在插件中心检查。'
  if (plugin.state !== 'running') return 'Ecom Agent 插件尚未运行。'
  if (
    plugin.id !== SALES_AGENT_PLUGIN_ID ||
    !plugin.capabilities.includes(SALES_AGENT_CAPABILITY) ||
    !plugin.granted.includes(SALES_AGENT_CAPABILITY)
  )
    return 'Ecom Agent 插件缺少 sales.agent 授权。'
  if (!AGENT_METHODS.every((method) => plugin.methods.includes(method)))
    return 'Ecom Agent 插件需要更新，当前方法不完整。'
  return null
}

export async function createAgentBatch(
  input: AgentBatchCreate,
  connectionId: string,
): Promise<AgentBatchView> {
  requireHost()
  agentConnectionId(connectionId)
  const parsed = AgentBatchCreateSchema.parse(input)
  const batch = valid(
    AgentBatchViewSchema,
    await native('sales_agent_batch_create', { input: parsed, connectionId }),
  )
  if (
    batch.preset !== parsed.preset ||
    batch.concurrency !== parsed.concurrency ||
    batch.total !== parsed.assignments.length ||
    batch.instruction !== parsed.instruction
  )
    throw new Error('批次创建结果未确认，请刷新运行记录核对，不要重复创建。')
  return batch
}

export async function listAgentBatches(
  page = 1,
  pageSize = 20,
  connectionId: string | null | undefined = activeWorkspaceConnectionId(),
): Promise<AgentBatchPage> {
  const scope = connectionId ? agentConnectionId(connectionId) : null
  const query = pagination(page, pageSize)
  const result = valid(
    AgentBatchPageSchema,
    await native(
      'sales_agent_batch_list',
      scope ? { ...query, connectionId: scope } : query,
    ),
  )
  checkPage(result, query, result.items.length)
  if (new Set(result.items.map((batch) => batch.id)).size !== result.items.length)
    throw new Error('Ecom Agent 批次重复，请刷新。')
  const lastPage = Math.max(1, Math.ceil(result.total / query.pageSize))
  if (result.page > lastPage) return listAgentBatches(lastPage, pageSize, connectionId)
  if (!scope) return result
  const items = result.items.filter(
    (batch) => !batch.connectionId || batch.connectionId === scope,
  )
  return items.length === result.items.length
    ? result
    : {
        ...result,
        items,
        total: Math.max(items.length, result.total - (result.items.length - items.length)),
      }
}

export async function getAgentBatch(
  id: string,
  page = 1,
  pageSize = 20,
): Promise<AgentBatchDetail> {
  const query = { id: inputId(id), ...pagination(page, pageSize) }
  const result = valid(
    AgentBatchDetailSchema,
    await native('sales_agent_batch_get', query),
  )
  checkPage(result, query, result.jobs.length)
  if (
    result.batch.id !== id ||
    result.total !== result.batch.total ||
    new Set(result.jobs.map((job) => job.id)).size !== result.jobs.length ||
    new Set(result.jobs.map((job) => job.windowId)).size !== result.jobs.length
  )
    throw new Error('Ecom Agent 作业与批次不一致，请刷新。')
  const lastPage = Math.max(1, Math.ceil(result.total / query.pageSize))
  if (result.page > lastPage) return getAgentBatch(id, lastPage, pageSize)
  return result
}

export async function controlAgentBatch(
  id: string,
  action: AgentControl,
): Promise<AgentBatchView> {
  if (!['pause', 'resume', 'cancel', 'reconcile', 'takeover'].includes(action))
    throw new Error('不支持的批次操作。')
  const batch = valid(
    AgentBatchViewSchema,
    await native('sales_agent_batch_control', { id: inputId(id), action }),
  )
  if (batch.id !== id) throw new Error('批次操作结果未确认，请刷新核对。')
  return batch
}

export async function getAgentEvents(id: string, cursor = 0): Promise<AgentEventPage> {
  const query = {
    id: inputId(id),
    cursor: AgentEventPageSchema.shape.cursor.parse(cursor),
    limit: 100,
  }
  const result = valid(AgentEventPageSchema, await native('sales_agent_events', query))
  let previous = cursor
  for (const event of result.items) {
    if (event.batchId !== id || event.sequence <= previous)
      throw new Error('事件批次或游标顺序不一致，请重新载入。')
    previous = event.sequence
  }
  if (
    result.cursor !== previous ||
    !Number.isSafeInteger(result.cursor) ||
    (result.hasMore && result.cursor <= cursor) ||
    (result.items.length === 0 && result.hasMore)
  )
    throw new Error('事件游标未向前推进，请刷新。')
  return result
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read the credential-free account bindings, never the full account/password list. */
export async function listAgentTargets(connectionId: string): Promise<AgentTarget[]> {
  requireHost()
  agentConnectionId(connectionId)
  const [windows, bindings] = await Promise.all([
    listBrowserWindows(connectionId),
    listBindings(connectionId),
  ])
  const byWindow = new Map<string, BindingView>()
  if (!record(bindings) || !Array.isArray(bindings.items))
    throw new Error('账号绑定列表无效，请刷新。')
  for (const item of bindings.items) {
    if (
      !record(item) ||
      typeof item.windowId !== 'string' ||
      typeof item.accountId !== 'string' ||
      byWindow.has(item.windowId) ||
      (item.account !== null &&
        (!record(item.account) ||
          item.account.id !== item.accountId ||
          typeof item.account.account !== 'string' ||
          typeof item.account.note !== 'string' ||
          !['email', 'google', 'apple', 'facebook'].includes(
            String(item.account.loginMethod),
          ) ||
          !['unknown', 'active', 'pending', 'limited', 'blocked'].includes(
            String(item.account.status),
          )))
    )
      throw new Error('账号绑定资料不一致，未将读取失败视为未关联。')
    byWindow.set(item.windowId, item as unknown as BindingView)
  }
  if (new Set(windows.map((window) => window.id)).size !== windows.length)
    throw new Error('原生Profile列表重复，请刷新。')
  return windows.map((window) => {
    const binding = byWindow.get(window.id)
    const account = binding?.account ?? null
    const unavailable =
      account?.status === 'blocked'
        ? '账号已封禁（blocked），禁止创建任务。'
        : !binding
          ? '未关联账号，请先绑定浏览器环境。'
          : !account
            ? '账号资料不可见，请核对绑定关系。'
            : window.state === 'unknown' || window.state === 'missing'
              ? 'Profile状态未知或环境不可见，请先在Profile管理核对。'
              : window.state === 'starting' || window.state === 'stopping'
                ? 'Profile正在启停，请等待状态确认。'
                : null
    return {
      id: window.id,
      name: window.name,
      provider: window.providerId,
      state: window.state,
      direct: window.proxyMode === 'direct',
      account,
      unavailable,
    }
  })
}

export function agentError(cause: unknown): string {
  // Backend messages may include endpoint details. Keep credentials out of UI notices.
  if (cause instanceof Error && !('issues' in cause)) {
    return cause.message
      .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
      .replace(/([?&](?:api_?key|token|secret|password)=)[^&\s]+/gi, '$1[redacted]')
      .replace(/https?:\/\/[^/@\s]+:[^/@\s]+@/gi, '[redacted]@')
      .slice(0, 600)
  }
  return 'Ecom Agent 请求失败，请检查配置或刷新后重试。'
}

export async function readPickedProducts(ids: readonly string[]): Promise<Product[]> {
  requireHost()
  const products: Product[] = []
  // Bound cross-plugin reads instead of opening 100 concurrent detail calls.
  for (let offset = 0; offset < ids.length; offset += 4)
    products.push(...(await Promise.all(ids.slice(offset, offset + 4).map(getProduct))))
  return products
}

export {
  checkAgentPreflight,
  cleanAgentRetention,
  controlAgentItem,
  controlAgentJob,
  deleteAgentSchedule,
  deleteAgentWorkspace,
  getAgentUsage,
  getAgentWorkspace,
  listAgentAttention,
  listAgentItems,
  listAgentModelRequests,
  listAgentRelated,
  listAgentSchedules,
  listAgentWorkspaces,
  previewAgentArtifact,
  previewAgentRetention,
  retryAgentAttentionBatch,
  runAgentScheduleNow,
  saveAgentSchedule,
  saveAgentWorkspace,
  type AgentJobControl,
} from './completion-api'
