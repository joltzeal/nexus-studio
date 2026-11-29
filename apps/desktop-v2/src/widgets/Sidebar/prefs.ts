import { create } from 'zustand'
import { onSpaceChange, spaceKey } from '../../entities/space'
import { isNativeRaccoon, nativePreferenceKey } from '../../raccoon/runtime'

export type GroupId = 'pinned' | 'plugins' | 'folders' | 'views'
/** Folders shown before "Show N more" (6.2). */
export const FOLDER_CAP = 8

type Saved = {
  v: 1
  collapsed: Partial<Record<GroupId, boolean>>
  foldersOpen: boolean
  rail: boolean
}
const KEY = 'shardx.sidebar'
const storageKey = () => (isNativeRaccoon() ? nativePreferenceKey(KEY) : spaceKey(KEY))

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
      }
  } catch {
    /* broken value: defaults */
  }
  return { v: 1, collapsed: {}, foldersOpen: false, rail: false }
}

/// How this viewer likes the sidebar: which groups are folded, whether every
/// Folder shows, and the icon rail (Task 8). A per-viewer convenience, so it
/// lives in this window's storage, one per space. `overPeek` is not saved: the
/// user opened the rail that Peek folded below 1280 px, and it holds until Peek closes.
export const useSidebarPrefs = create<
  Saved & {
    overPeek: boolean
    toggleGroup: (id: GroupId) => void
    setFoldersOpen: (open: boolean) => void
    setRail: (rail: boolean) => void
    setOverPeek: (overPeek: boolean) => void
  }
>((set, get) => {
  const save = () => {
    const { v, collapsed, foldersOpen, rail } = get()
    try {
      localStorage.setItem(
        storageKey(),
        JSON.stringify({ v, collapsed, foldersOpen, rail }),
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
    setOverPeek: (overPeek) => set({ overPeek }),
  }
})

export function reloadSidebarPrefs(): void {
  useSidebarPrefs.setState({ ...load(), overPeek: false })
}

// Another space has its own sidebar.
onSpaceChange(() => reloadSidebarPrefs())
