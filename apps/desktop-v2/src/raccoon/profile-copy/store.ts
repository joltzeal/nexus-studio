import { create } from 'zustand'

type ProfileCopyState = {
  sourceId: string | null
  open: (sourceId: string) => void
  close: () => void
}

export const useProfileCopy = create<ProfileCopyState>((set) => ({
  sourceId: null,
  open: (sourceId) => set({ sourceId }),
  close: () => set({ sourceId: null }),
}))

export const openNativeProfileCopy = (sourceId: string) =>
  useProfileCopy.getState().open(sourceId)
