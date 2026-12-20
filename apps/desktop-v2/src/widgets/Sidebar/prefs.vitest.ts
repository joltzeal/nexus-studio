import { beforeEach, describe, expect, it } from 'vitest'
import { reloadSidebarPrefs, useSidebarPrefs } from './prefs'

const memory = new Map<string, string>()

beforeEach(() => {
  memory.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    },
  })
  reloadSidebarPrefs()
})

describe('useSidebarPrefs (dual rail & plugin organization)', () => {
  it('loads legacy v1 records cleanly with defaults', () => {
    memory.set(
      'shardx.sidebar',
      JSON.stringify({ v: 1, collapsed: { folders: true }, foldersOpen: true, rail: true }),
    )
    reloadSidebarPrefs()
    const state = useSidebarPrefs.getState()
    expect(state.rail).toBe(true)
    expect(state.foldersOpen).toBe(true)
    expect(state.collapsed.folders).toBe(true)
    expect(state.domain).toBe('profiles')
    expect(state.pinnedPlugins).toEqual([])
    expect(state.expandedPlugins).toEqual([])
    expect(state.pluginGroups).toEqual([])
    expect(state.pluginGroupById).toEqual({})
  })

  it('reorders pinned plugins', () => {
    const s = useSidebarPrefs.getState()
    s.togglePinnedPlugin('a')
    s.togglePinnedPlugin('b')
    s.togglePinnedPlugin('c')
    s.movePinnedPlugin('c', 'top')
    expect(useSidebarPrefs.getState().pinnedPlugins).toEqual(['c', 'a', 'b'])

    s.movePinnedPlugin('c', 'down')
    expect(useSidebarPrefs.getState().pinnedPlugins).toEqual(['a', 'c', 'b'])

    s.movePinnedPlugin('b', 'up')
    expect(useSidebarPrefs.getState().pinnedPlugins).toEqual(['a', 'b', 'c'])
  })

  it('manages custom plugin groups and cleans references on delete or forget', () => {
    const s = useSidebarPrefs.getState()
    const gid = s.createPluginGroup('Vinted')
    s.renamePluginGroup(gid, 'Vinted EU')
    s.setPluginGroup('studio.vinted-monitor', gid)
    s.togglePinnedPlugin('studio.vinted-monitor')
    s.toggleExpandedPlugin('studio.vinted-monitor')
    s.togglePluginGroup(gid)

    expect(useSidebarPrefs.getState().pluginGroups).toEqual([
      { id: gid, name: 'Vinted EU', open: false },
    ])
    expect(useSidebarPrefs.getState().pluginGroupById['studio.vinted-monitor']).toBe(gid)
    expect(useSidebarPrefs.getState().expandedPlugins).toEqual(['studio.vinted-monitor'])

    s.setAllPluginGroupsOpen(true)
    expect(useSidebarPrefs.getState().pluginGroups[0].open).toBe(true)

    s.forgetPlugin('studio.vinted-monitor')
    expect(useSidebarPrefs.getState().pinnedPlugins).toEqual([])
    expect(useSidebarPrefs.getState().expandedPlugins).toEqual([])
    expect(useSidebarPrefs.getState().pluginGroupById['studio.vinted-monitor']).toBeUndefined()

    s.setPluginGroup('studio.email', gid)
    s.deletePluginGroup(gid)
    expect(useSidebarPrefs.getState().pluginGroups).toEqual([])
    expect(useSidebarPrefs.getState().pluginGroupById['studio.email']).toBeUndefined()
  })
})
