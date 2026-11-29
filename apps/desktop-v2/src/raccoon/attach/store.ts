import { create } from 'zustand'

type AttachProfilesState = {
  open: boolean
  show: () => void
  close: () => void
}

export const useAttachProfiles = create<AttachProfilesState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
}))

export const openNativeAttachProfiles = () => useAttachProfiles.getState().show()
