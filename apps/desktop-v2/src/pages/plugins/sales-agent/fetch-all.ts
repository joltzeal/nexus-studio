import type { ProductPage, ProductSummary } from '@nexus/plugin-contracts/products'
import type {
  AgentAttentionPage,
  AgentBatchDetail,
  AgentBatchPage,
  AgentBatchView,
  AgentItemPage,
  AgentItemView,
  AgentJobView,
  AgentModelRequestPage,
  AgentWorkspacePage,
} from '@nexus/plugin-sdk/agent'
import {
  getAgentBatch,
  listAgentAttention,
  listAgentBatches,
  listAgentItems,
  listAgentModelRequests,
  listAgentRelated,
  listAgentWorkspaces,
} from './api'
import { listProducts } from './dependencies'

export async function fetchAllAgentBatches(
  connectionId?: string | null,
): Promise<AgentBatchPage> {
  const pageSize = 50
  const maxPages = 20
  const first = await listAgentBatches(1, pageSize, connectionId)
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.id))
  const items: AgentBatchView[] = [...first.items]
  let total = first.total
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listAgentBatches(page, pageSize, connectionId)
    total = Math.max(total, next.total)
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1 }
}

export async function fetchFullAgentBatch(id: string): Promise<AgentBatchDetail> {
  const pageSize = 50
  const maxPages = 10
  const first = await getAgentBatch(id, 1, pageSize)
  if (first.jobs.length === 0 || first.jobs.length >= first.total) return first
  const seen = new Set(first.jobs.map((job) => job.id))
  const jobs: AgentJobView[] = [...first.jobs]
  let total = first.total
  for (let page = 2; page <= maxPages && jobs.length < total; page += 1) {
    const next = await getAgentBatch(id, page, pageSize)
    total = Math.max(total, next.total)
    let added = 0
    for (const job of next.jobs) {
      if (!seen.has(job.id)) {
        seen.add(job.id)
        jobs.push(job)
        added += 1
      }
    }
    if (next.jobs.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, jobs, total: Math.max(total, jobs.length), page: 1 }
}

export async function fetchAllAgentAttention(
  connectionId?: string | null,
): Promise<AgentAttentionPage> {
  const pageSize = 50
  const maxPages = 20
  const first = await listAgentAttention(1, pageSize, connectionId)
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.jobId))
  const items = [...first.items]
  let total = first.total
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listAgentAttention(page, pageSize, connectionId)
    total = Math.max(total, next.total)
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.jobId)) {
        seen.add(item.jobId)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1 }
}

export async function fetchAllAgentRelated(
  kind: 'product' | 'window' | 'account',
  id: string,
): Promise<AgentAttentionPage> {
  const pageSize = 50
  const maxPages = 20
  const first = await listAgentRelated(kind, id, 1, pageSize)
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.jobId))
  const items = [...first.items]
  let total = first.total
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listAgentRelated(kind, id, page, pageSize)
    total = Math.max(total, next.total)
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.jobId)) {
        seen.add(item.jobId)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1 }
}

export async function fetchAllAgentItems(
  jobId: string,
  attentionOnly = false,
): Promise<AgentItemPage> {
  const pageSize = 50
  const maxPages = 10
  const first = await listAgentItems(jobId, 1, pageSize, attentionOnly)
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.productId))
  const items: AgentItemView[] = [...first.items]
  let total = first.total
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listAgentItems(jobId, page, pageSize, attentionOnly)
    total = Math.max(total, next.total)
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.productId)) {
        seen.add(item.productId)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1 }
}

export async function fetchAllAgentWorkspaces(
  kind: 'draft' | 'template' | undefined,
  connectionId?: string | null,
): Promise<AgentWorkspacePage> {
  const pageSize = 50
  const maxPages = 20
  const first = await listAgentWorkspaces(kind, 1, pageSize, connectionId)
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.id))
  const items: AgentWorkspacePage['items'] = [...first.items]
  let total = first.total
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listAgentWorkspaces(kind, page, pageSize, connectionId)
    total = Math.max(total, next.total)
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1 }
}

export async function fetchAllAgentModelRequests(
  id: string,
): Promise<AgentModelRequestPage> {
  const pageSize = 20
  const maxPages = 25
  const first = await listAgentModelRequests(id, 1, pageSize)
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.requestId))
  const items = [...first.items]
  let total = first.total
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listAgentModelRequests(id, page, pageSize)
    total = Math.max(total, next.total)
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.requestId)) {
        seen.add(item.requestId)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1 }
}

export async function fetchAllPickerProducts(query: string): Promise<ProductPage> {
  const pageSize = 20
  const maxPages = 25
  const first = await listProducts({ query, page: 1, pageSize })
  if (first.items.length === 0 || first.items.length >= first.total) return first
  const seen = new Set(first.items.map((item) => item.id))
  const items: ProductSummary[] = [...first.items]
  let total = first.total
  let storageDurable = first.storageDurable
  for (let page = 2; page <= maxPages && items.length < total; page += 1) {
    const next = await listProducts({ query, page, pageSize })
    total = Math.max(total, next.total)
    storageDurable = storageDurable && next.storageDurable
    let added = 0
    for (const item of next.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
        added += 1
      }
    }
    if (next.items.length === 0 || added === 0 || page * pageSize >= total) break
  }
  return { ...first, items, total: Math.max(total, items.length), page: 1, storageDurable }
}
