import {
  ENTITY_PICKER_LIST_METHOD,
  ENTITY_RESOLVE_METHOD,
  ENTITY_TYPES_METHOD,
  EntityPickerListResultSchema,
  EntityResolveResultSchema,
  EntityTypesResultSchema,
  entityItemKey,
  entityPointerKey,
  supportsEntityProvider,
  type EntityDisplaySnapshot,
  type EntityPickerListInput,
  type EntityPickerListResult,
  type EntityRefRecord,
  type EntitySummary,
  type EntityTypeDescriptor,
} from '@nexus/plugin-contracts/entity-ref'
import type { EntityRefTargetFilter } from '@nexus/plugin-contracts/account-pool'
import { isNativeRaccoon } from '../../runtime'
import { callPlugin } from '../call'
import type { PluginView } from '../types'
import { pluginUiIdentity } from '../ui-session'

export interface DiscoveredEntitySource {
  pluginId: string
  pluginName: string
  pluginIdentity: string
  descriptor: EntityTypeDescriptor
}

export type LiveEntityResolution =
  | {
      status: 'live'
      summary: EntitySummary
      pluginName: string
    }
  | {
      status: 'offline'
      snapshot: EntityDisplaySnapshot
      pluginName: string | null
    }
  | {
      status: 'missing'
      snapshot: EntityDisplaySnapshot
      pluginName: string
    }

function primaryGrantedCapability(plugin: PluginView): string | null {
  for (const cap of plugin.capabilities) {
    if (plugin.granted.includes(cap)) return cap
  }
  return null
}

export function listRunningEntityProviderPlugins(
  plugins: readonly PluginView[],
): PluginView[] {
  return plugins.filter(
    (plugin) =>
      plugin.enabled &&
      plugin.state === 'running' &&
      primaryGrantedCapability(plugin) !== null &&
      supportsEntityProvider(plugin.methods),
  )
}

export function entityProvidersGateKey(plugins: readonly PluginView[]): string {
  return listRunningEntityProviderPlugins(plugins)
    .map(
      (plugin) =>
        `${plugin.id}:${plugin.version}:${plugin.installation}:${plugin.runtimeGeneration ?? ''}`,
    )
    .sort()
    .join('|')
}

export function descriptorMatchesFilter(
  descriptor: EntityTypeDescriptor,
  filter?: EntityRefTargetFilter | null,
): boolean {
  if (!filter) return true
  const capOk =
    filter.capabilities.length === 0 ||
    filter.capabilities.includes(descriptor.capability)
  const typeOk =
    filter.entityTypes.length === 0 ||
    filter.entityTypes.includes(descriptor.entityType)
  return capOk && typeOk
}

export async function discoverEntitySources(
  plugins: readonly PluginView[],
  filter?: EntityRefTargetFilter | null,
): Promise<DiscoveredEntitySource[]> {
  if (!isNativeRaccoon()) return []
  const running = listRunningEntityProviderPlugins(plugins)
  const settled = await Promise.all(
    running.map(async (plugin) => {
      const cap = primaryGrantedCapability(plugin)
      if (!cap) return []
      try {
        const res = await callPlugin(
          plugin.id,
          cap,
          ENTITY_TYPES_METHOD,
          {},
          (raw) => EntityTypesResultSchema.parse(raw),
          15_000,
          pluginUiIdentity(plugin) ?? undefined,
        )
        return res.types
          .filter(
            (desc) =>
              plugin.granted.includes(desc.capability) &&
              descriptorMatchesFilter(desc, filter),
          )
          .map((descriptor) => ({
            pluginId: plugin.id,
            pluginName: plugin.name,
            pluginIdentity: pluginUiIdentity(plugin) ?? '',
            descriptor,
          }))
      } catch {
        return []
      }
    }),
  )
  return settled.flat()
}

export async function queryEntityPickerItems(
  source: DiscoveredEntitySource,
  input: Omit<EntityPickerListInput, 'entityType'>,
): Promise<EntityPickerListResult> {
  if (!isNativeRaccoon()) {
    return {
      groups: [],
      items: [],
      total: 0,
      offset: input.offset ?? 0,
      limit: input.limit ?? 50,
    }
  }
  return callPlugin(
    source.pluginId,
    source.descriptor.capability,
    ENTITY_PICKER_LIST_METHOD,
    {
      ...input,
      entityType: source.descriptor.entityType,
    },
    (raw) => EntityPickerListResultSchema.parse(raw),
    20_000,
    source.pluginIdentity || undefined,
  )
}

export async function resolveEntityReferences(
  plugins: readonly PluginView[],
  refs: readonly EntityRefRecord[],
): Promise<Record<string, LiveEntityResolution>> {
  const out: Record<string, LiveEntityResolution> = {}
  if (refs.length === 0) return out

  const uniqueRefs = new Map<string, EntityRefRecord>()
  for (const ref of refs) {
    uniqueRefs.set(entityPointerKey(ref.pointer), ref)
  }

  if (!isNativeRaccoon()) {
    for (const [key, ref] of uniqueRefs) {
      const matched = plugins.find((p) => p.id === ref.pointer.pluginId)
      out[key] = {
        status: 'offline',
        snapshot: ref.snapshot,
        pluginName: matched?.name ?? null,
      }
    }
    return out
  }

  const byPlugin = new Map<string, EntityRefRecord[]>()
  for (const ref of uniqueRefs.values()) {
    const list = byPlugin.get(ref.pointer.pluginId) ?? []
    list.push(ref)
    byPlugin.set(ref.pointer.pluginId, list)
  }

  await Promise.all(
    [...byPlugin.entries()].map(async ([pluginId, pluginRefs]) => {
      const plugin = plugins.find((p) => p.id === pluginId)
      const cap = plugin ? primaryGrantedCapability(plugin) : null
      const ready =
        Boolean(plugin?.enabled) &&
        plugin?.state === 'running' &&
        cap !== null &&
        supportsEntityProvider(plugin?.methods ?? [])

      if (!plugin || !ready || !cap) {
        for (const ref of pluginRefs) {
          out[entityPointerKey(ref.pointer)] = {
            status: 'offline',
            snapshot: ref.snapshot,
            pluginName: plugin?.name ?? null,
          }
        }
        return
      }

      for (let offset = 0; offset < pluginRefs.length; offset += 100) {
        const chunk = pluginRefs.slice(offset, offset + 100)
        try {
          const response = await callPlugin(
            plugin.id,
            cap,
            ENTITY_RESOLVE_METHOD,
            {
              items: chunk.map((r) => ({
                entityType: r.pointer.entityType,
                entityId: r.pointer.entityId,
              })),
            },
            (raw) => EntityResolveResultSchema.parse(raw),
            15_000,
            pluginUiIdentity(plugin) ?? undefined,
          )
          for (const ref of chunk) {
            const pKey = entityPointerKey(ref.pointer)
            const itemKey = entityItemKey(ref.pointer.entityType, ref.pointer.entityId)
            const resolved = response.results[itemKey]
            if (!resolved || resolved.state === 'missing') {
              out[pKey] = {
                status: 'missing',
                snapshot: ref.snapshot,
                pluginName: plugin.name,
              }
            } else {
              out[pKey] = {
                status: 'live',
                summary: resolved.summary,
                pluginName: plugin.name,
              }
            }
          }
        } catch {
          for (const ref of chunk) {
            out[entityPointerKey(ref.pointer)] = {
              status: 'offline',
              snapshot: ref.snapshot,
              pluginName: plugin.name,
            }
          }
        }
      }
    }),
  )

  return out
}
