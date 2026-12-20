import { create } from 'zustand'
import { onSpaceChange, spaceKey } from '../../entities/space'
import { isNativeRaccoon, nativePreferenceKey } from '../../raccoon/runtime'

export type GroupId = 'pinned' | 'plugins' | 'folders' | 'views' | 'pinnedPlugins'
export type SidebarDomain = 'profiles' | 'resources' | 'plugins' | 'automation'
export type PluginGroupPref = { id: string; name: string; open: boolean }
/** Folders shown before "Show N more" (6.2). */
export const FOLDER_CAP = 8

type Saved = {
  v: 1
  collapsed: Partial<Record<GroupId, boolean>>
  foldersOpen: boolean
  rail: boolean
  domain: SidebarDomain
  pinnedPlugins: string[]
  expandedPlugins: string[]
  pluginGroups: PluginGroupPref[]
  pluginGroupById: Record<string, string>
}
const KEY = 'shardx.sidebar'
const storageKey = () => (isNativeRaccoon() ? nativePreferenceKey(KEY) : spaceKey(KEY))

const isDomain = (value: unknown): value is SidebarDomain =>
  value === 'profiles' ||
  value === 'resources' ||
  value === 'plugins' ||
  value === 'automation'

function loadPluginGroups(value: unknown): PluginGroupPref[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (item): item is PluginGroupPref =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as PluginGroupPref).id === 'string' &&
      typeof (item as PluginGroupPref).name === 'string' &&
      typeof (item as PluginGroupPref).open === 'boolean',
  )
}

function loadPluginGroupMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function load(): Saved {
  try {
    const raw = JSON.parse(
      localStorage.getItem(storageKey()) ?? 'null',
    ) as Partial<Saved> | null
    if (raw?.v === 1)
      return {
        v: 1,
        collapsed: raw.collapsed ?? {},
        foldersOpen: raw.foldersOpen === true,
        rail: raw.rail === true,
        domain: isDomain(raw.domain) ? raw.domain : 'profiles',
        pinnedPlugins: Array.isArray(raw.pinnedPlugins)
          ? raw.pinnedPlugins.filter((id): id is string => typeof id === 'string')
          : [],
        expandedPlugins: Array.isArray(raw.expandedPlugins)
          ? raw.expandedPlugins.filter((id): id is string => typeof id === 'string')
          : [],
        pluginGroups: loadPluginGroups(raw.pluginGroups),
        pluginGroupById: loadPluginGroupMap(raw.pluginGroupById),
      }
  } catch {
    /* broken value: defaults */
  }
  return {
    v: 1,
    collapsed: {},
    foldersOpen: false,
    rail: false,
    domain: 'profiles',
    pinnedPlugins: [],
    expandedPlugins: [],
    pluginGroups: [],
    pluginGroupById: {},
  }
}

/// How this viewer likes the sidebar: which groups are folded, whether every
/// Folder shows, the active domain, pinned/recent plugin order, custom plugin
/// groups, and whether the context panel is collapsed to the slim domain rail
/// (Task 8). A per-viewer convenience, so it lives in this window's storage,
/// one per space. `overPeek` is not saved: the user opened the panel that Peek
/// folded below 1280 px, and it holds until Peek closes.
export const useSidebarPrefs = create<
  Saved & {
    overPeek: boolean
    toggleGroup: (id: GroupId) => void
    setFoldersOpen: (open: boolean) => void
    setRail: (rail: boolean) => void
    setDomain: (domain: SidebarDomain) => void
    togglePinnedPlugin: (id: string) => void
    movePinnedPlugin: (id: string, dir: 'up' | 'down' | 'top') => void
    toggleExpandedPlugin: (id: string) => void
    createPluginGroup: (name: string) => string
    renamePluginGroup: (id: string, name: string) => void
    deletePluginGroup: (id: string) => void
    togglePluginGroup: (id: string) => void
    setAllPluginGroupsOpen: (open: boolean) => void
    setPluginGroup: (pluginId: string, groupId: string | null) => void
    forgetPlugin: (id: string) => void
    setOverPeek: (overPeek: boolean) => void
  }
>((set, get) => {
  const save = () => {
    const {
      v,
      collapsed,
      foldersOpen,
      rail,
      domain,
      pinnedPlugins,
      expandedPlugins,
      pluginGroups,
      pluginGroupById,
    } = get()
    try {
      localStorage.setItem(
        storageKey(),
        JSON.stringify({
          v,
          collapsed,
          foldersOpen,
          rail,
          domain,
          pinnedPlugins,
          expandedPlugins,
          pluginGroups,
          pluginGroupById,
        }),
      )
    } catch {
      /* private mode */
    }
  }
  return {
    ...load(),
    overPeek: false,
    toggleGroup: (id) => {
      set({ collapsed: { ...get().collapsed, [id]: !get().collapsed[id] } })
      save()
    },
    setFoldersOpen: (foldersOpen) => {
      set({ foldersOpen })
      save()
    },
    setRail: (rail) => {
      set({ rail })
      save()
    },
    setDomain: (domain) => {
      if (get().domain === domain) return
      set({ domain })
      save()
    },
    togglePinnedPlugin: (id) => {
      const current = get().pinnedPlugins
      const next = current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id]
      set({ pinnedPlugins: next })
      save()
    },
    movePinnedPlugin: (id, dir) => {
      const current = get().pinnedPlugins
      const idx = current.indexOf(id)
      if (idx === -1) return
      const next = [...current]
      if (dir === 'top') {
        next.splice(idx, 1)
        next.unshift(id)
      } else if (dir === 'up' && idx > 0) {
        ;[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
      } else if (dir === 'down' && idx < next.length - 1) {
        ;[next[idx], next[idx + 1]] = [next[idx + 1], next[idx]]
      } else {
        return
      }
      set({ pinnedPlugins: next })
      save()
    },
    toggleExpandedPlugin: (id) => {
      const current = get().expandedPlugins
      const next = current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id]
      set({ expandedPlugins: next })
      save()
    },
    createPluginGroup: (name) => {
      const trimmed = name.trim()
      const id = `pg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      if (!trimmed) return id
      set({
        pluginGroups: [...get().pluginGroups, { id, name: trimmed, open: true }],
      })
      save()
      return id
    },
    renamePluginGroup: (id, name) => {
      const trimmed = name.trim()
      if (!trimmed) return
      set({
        pluginGroups: get().pluginGroups.map((g) =>
          g.id === id ? { ...g, name: trimmed } : g,
        ),
      })
      save()
    },
    deletePluginGroup: (id) => {
      const nextMap: Record<string, string> = {}
      for (const [pluginId, groupId] of Object.entries(get().pluginGroupById)) {
        if (groupId !== id) nextMap[pluginId] = groupId
      }
      set({
        pluginGroups: get().pluginGroups.filter((g) => g.id !== id),
        pluginGroupById: nextMap,
      })
      save()
    },
    togglePluginGroup: (id) => {
      set({
        pluginGroups: get().pluginGroups.map((g) =>
          g.id === id ? { ...g, open: !g.open } : g,
        ),
      })
      save()
    },
    setAllPluginGroupsOpen: (open) => {
      set({
        pluginGroups: get().pluginGroups.map((g) => ({ ...g, open })),
      })
      save()
    },
    setPluginGroup: (pluginId, groupId) => {
      const nextMap = { ...get().pluginGroupById }
      if (groupId === null) delete nextMap[pluginId]
      else nextMap[pluginId] = groupId
      set({ pluginGroupById: nextMap })
      save()
    },
    forgetPlugin: (id) => {
      const nextMap = { ...get().pluginGroupById }
      delete nextMap[id]
      set({
        pinnedPlugins: get().pinnedPlugins.filter((item) => item !== id),
        expandedPlugins: get().expandedPlugins.filter((item) => item !== id),
        pluginGroupById: nextMap,
      })
      save()
    },
    setOverPeek: (overPeek) => set({ overPeek }),
  }
})

export function reloadSidebarPrefs(): void {
  useSidebarPrefs.setState({ ...load(), overPeek: false })
}

// Another space has its own sidebar.
onSpaceChange(() => reloadSidebarPrefs())
