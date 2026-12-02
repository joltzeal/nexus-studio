import { useMemo } from 'react'
import { create } from 'zustand'
import { t } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { refreshPluginCatalog } from '../plugins/catalog'
import { workspace } from '../store'
import { teamSyncApi } from './api'
import { resolvePluginGate } from './rbac'
import type {
  ActiveSpace,
  PluginGateView,
  ProfileSyncBadge,
  SpaceStateView,
  SyncKindsConfig,
  TeamView,
} from './types'

type RaccoonSpaceStore = {
  state: SpaceStateView | null
  badges: Record<string, ProfileSyncBadge>
  /** Personal profile id → joined team ids holding a copy (personal space only). */
  teamMembership: Record<string, string[]>
  loaded: boolean
  loading: boolean
  error: string | null
  joinModalOpen: boolean
  joinPrefillInvite: string
  guideModalOpen: boolean
  publishModalOpen: boolean
  /** Profiles the publish dialog opens with (from a row or a selection). */
  publishPrefillIds: string[]
  load: () => Promise<void>
  refreshBadges: () => Promise<void>
  refreshTeamMembership: () => Promise<void>
  setJoinModal: (open: boolean, prefill?: string) => void
  setGuideModal: (open: boolean) => void
  setPublishModal: (open: boolean, profileIds?: string[]) => void
  switchSpace: (space: ActiveSpace) => Promise<void>
  setKinds: (kinds: SyncKindsConfig) => Promise<void>
  syncNow: () => Promise<void>
}

export const useRaccoonSpace = create<RaccoonSpaceStore>((set, get) => ({
  state: null,
  badges: {},
  teamMembership: {},
  loaded: false,
  loading: false,
  error: null,
  joinModalOpen: false,
  joinPrefillInvite: '',
  guideModalOpen: false,
  publishModalOpen: false,
  publishPrefillIds: [],

  load: async () => {
    set({ loading: true })
    try {
      const [state, badges] = await Promise.all([
        teamSyncApi.spaceState(),
        teamSyncApi.profileSyncStates().catch(() => ({})),
      ])
      set({ state, badges, loaded: true, loading: false, error: null })
      void get().refreshTeamMembership()
    } catch (error) {
      set({
        loaded: true,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },

  refreshBadges: async () => {
    try {
      const badges = await teamSyncApi.profileSyncStates()
      set({ badges })
    } catch {
      // Non-fatal in disconnected mode
    }
  },

  refreshTeamMembership: async () => {
    const state = get().state
    const hasTeam = state?.teams.some((team) => !team.revoked && !team.needsInvite)
    if (!state || state.activeSpace.kind !== 'personal' || !hasTeam) {
      set({ teamMembership: {} })
      return
    }
    try {
      set({ teamMembership: await teamSyncApi.teamProfileMembership() })
    } catch {
      // Unreachable team server: keep the last known answer.
    }
  },

  setJoinModal: (open, prefill = '') =>
    set({ joinModalOpen: open, joinPrefillInvite: prefill }),

  setGuideModal: (open) => set({ guideModalOpen: open }),

  setPublishModal: (open, profileIds = []) =>
    set({ publishModalOpen: open, publishPrefillIds: open ? profileIds : [] }),

  switchSpace: async (space) => {
    const next = await teamSyncApi.switchSpace(space)
    set({ state: next, error: null })
  },

  setKinds: async (kinds) => {
    const prev = get().state
    if (prev) {
      set({ state: { ...prev, kinds } })
    }
    try {
      const next = await teamSyncApi.syncSetKinds(kinds)
      set({ state: next })
      await get().refreshBadges()
    } catch (error) {
      if (prev) set({ state: prev })
      throw error
    }
  },

  syncNow: async () => {
    const next = await teamSyncApi.syncNow()
    set({ state: next })
    await get().refreshBadges()
    await workspace.refresh().catch(() => {})
  },
}))

export function activeJoinedTeam(state: SpaceStateView | null): TeamView | null {
  if (!state || state.activeSpace.kind !== 'team') return null
  const id = state.activeSpace.id
  return state.teams.find((team) => team.id === id) ?? null
}

export function usePluginGate(pluginId: string): PluginGateView {
  const state = useRaccoonSpace((store) => store.state)
  return useMemo(() => {
    const inTeam = state?.activeSpace.kind === 'team'
    return resolvePluginGate(pluginId, state?.pluginGates ?? [], inTeam)
  }, [pluginId, state])
}

/** Once per launch: switching space relaunches the app, so this is once per entry. */
let autoSyncReminded = false

/// Entering the personal workspace with automatic sync of every profile on says so,
/// with a one-click way back to manual sync.
export function remindAutoSync(): void {
  const state = useRaccoonSpace.getState().state
  if (autoSyncReminded || !state) return
  if (state.activeSpace.kind !== 'personal' || !state.personalSync) return
  if (state.kinds.profiles !== 'all') return
  autoSyncReminded = true
  toast.info(t('raccoon.teamSync.autoSyncOnToast'), {
    detail: t('raccoon.teamSync.autoSyncOnToastDetail'),
    action: {
      label: t('raccoon.teamSync.autoSyncTurnOff'),
      run: () => {
        const kinds = useRaccoonSpace.getState().state?.kinds
        if (!kinds) return
        void useRaccoonSpace
          .getState()
          .setKinds({ ...kinds, profiles: 'selected' })
          .then(() => toast.ok(t('raccoon.teamSync.autoSyncTurnedOffToast')))
          .catch((err: unknown) =>
            toast.fail({ title: t('raccoon.teamSync.kindsSaveFailed'), detail: err }),
          )
      },
    },
  })
}

export function watchRaccoonSpace(): () => void {
  let active = true
  const unlisteners: (() => void)[] = []

  void useRaccoonSpace
    .getState()
    .load()
    .then(() => {
      if (active) remindAutoSync()
    })

  void import('@tauri-apps/api/event')
    .then(async ({ listen }) => {
      const stopState = await listen<SpaceStateView>(
        'raccoon://space-state-changed',
        (event) => {
          if (!active) return
          useRaccoonSpace.setState({
            state: event.payload,
            loaded: true,
            error: null,
          })
          void useRaccoonSpace.getState().refreshBadges()
        },
      )
      const stopPlugin = await listen<{ pluginId?: string }>(
        'raccoon://plugin-sync-changed',
        (event) => {
          if (!active) return
          void refreshPluginCatalog()
          window.dispatchEvent(
            new CustomEvent('raccoon:plugin-sync-changed', {
              detail: event.payload,
            }),
          )
        },
      )
      const stopWorkspace = await listen<{ connectionId?: string | null }>(
        'raccoon://workspace-changed',
        (event) => {
          if (!active) return
          if (event.payload?.connectionId === null) {
            void workspace.refresh().catch(() => {})
          }
        },
      )
      if (!active) {
        stopState()
        stopPlugin()
        stopWorkspace()
        return
      }
      unlisteners.push(stopState, stopPlugin, stopWorkspace)
    })
    .catch(() => {})

  return () => {
    active = false
    for (const stop of unlisteners) stop()
  }
}
