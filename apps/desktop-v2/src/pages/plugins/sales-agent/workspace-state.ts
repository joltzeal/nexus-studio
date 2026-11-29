import {
  AgentSavedPlanSchema,
  type AgentSavedPlan,
  type AgentWorkspaceEntry,
  type AgentWorkspaceSave,
} from '@nexus/plugin-sdk/agent'
import type { Product } from '@nexus/plugin-contracts/products'
import type { AgentDraft } from './assignment'

export function planFromDraft(
  draft: AgentDraft,
  connectionId?: string | null,
): AgentSavedPlan {
  return AgentSavedPlanSchema.parse({
    ...(connectionId ? { connectionId } : {}),
    preset: draft.preset,
    instruction: draft.instruction,
    concurrency: draft.concurrency,
    productIds: draft.products.map((product) => product.id),
    windowIds: draft.windowIds,
    assignments: draft.windowIds.map((windowId) => {
      const productIds = draft.products
        .filter((product) => draft.assignments[product.id] === windowId)
        .map((product) => product.id)
      return {
        windowId,
        productIds,
        overrides: productIds.flatMap((id) =>
          draft.overrides[id] ? [draft.overrides[id]] : [],
        ),
        messages: draft.messages[windowId] ? [draft.messages[windowId]] : [],
      }
    }),
    unassignedOverrides: draft.products.flatMap((product) =>
      !draft.assignments[product.id] && draft.overrides[product.id]
        ? [draft.overrides[product.id]]
        : [],
    ),
  })
}

export function draftFromPlan(data: AgentSavedPlan, fresh: Product[]): AgentDraft {
  const plan = AgentSavedPlanSchema.parse(data)
  const products = new Map(fresh.map((product) => [product.id, product]))
  if (plan.productIds.some((id) => !products.has(id)))
    throw new Error('部分商品已不可见，未载入不完整草稿；请先在商品库核对。')
  if (plan.assignments.some((assignment) => assignment.messages.length > 1))
    throw new Error('此模板含单Profile多条消息，当前表单无法完整载入，请核对模板。')
  return {
    preset: plan.preset,
    instruction: plan.instruction,
    concurrency: plan.concurrency,
    products: plan.productIds.map((id) => products.get(id)!),
    windowIds: [...plan.windowIds],
    assignments: Object.fromEntries(
      plan.assignments.flatMap((assignment) =>
        assignment.productIds.map((id) => [id, assignment.windowId]),
      ),
    ),
    overrides: Object.fromEntries(
      [
        ...plan.assignments.flatMap((assignment) => assignment.overrides),
        ...plan.unassignedOverrides,
      ].map((override) => [override.productId, override]),
    ),
    messages: Object.fromEntries(
      plan.assignments.flatMap((assignment) =>
        assignment.messages[0] ? [[assignment.windowId, assignment.messages[0]]] : [],
      ),
    ),
  }
}

function normalizedPlanBody(plan: AgentSavedPlan) {
  return JSON.stringify({
    preset: plan.preset,
    instruction: plan.instruction,
    concurrency: plan.concurrency,
    productIds: plan.productIds,
    windowIds: plan.windowIds,
    assignments: plan.assignments,
    unassignedOverrides: plan.unassignedOverrides,
  })
}

export function plansMatch(
  expected: AgentSavedPlan,
  actual: AgentSavedPlan,
  scope?: string | null,
): boolean {
  const expectedScope = expected.connectionId ?? scope ?? null
  const actualScope = actual.connectionId ?? null
  if (expectedScope && actualScope && expectedScope !== actualScope) return false
  if (!expectedScope && actualScope && expected.connectionId === null) return false
  return normalizedPlanBody(expected) === normalizedPlanBody(actual)
}

export function workspaceSaveOutcome(
  input: AgentWorkspaceSave,
  entry: AgentWorkspaceEntry,
): 'saved' | 'not_saved' | 'conflict' {
  if (entry.id !== input.id || entry.kind !== input.kind) return 'conflict'
  const expectedScope = input.data.connectionId ?? input.connectionId ?? null
  if (
    expectedScope &&
    ((entry.connectionId && entry.connectionId !== expectedScope) ||
      (entry.data.connectionId && entry.data.connectionId !== expectedScope))
  )
    return 'conflict'
  if (entry.revision === input.expectedRevision) return 'not_saved'
  return entry.revision === input.expectedRevision + 1 &&
    entry.name === input.name &&
    plansMatch(input.data, entry.data, expectedScope)
    ? 'saved'
    : 'conflict'
}
