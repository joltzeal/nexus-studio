import { create } from 'zustand'

type ProfileClearDataState = {
  profileId: string | null
  open: (profileId: string) => void
  close: () => void
}

export const useProfileClearData = create<ProfileClearDataState>((set) => ({
  profileId: null,
  open: (profileId) => set({ profileId }),
  close: () => set({ profileId: null }),
}))

export const openNativeProfileClearData = (profileId: string) =>
  useProfileClearData.getState().open(profileId)
