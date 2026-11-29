import { nativeApi } from './api'

export const nativeProfileProtect = (id: string, password: string) =>
  nativeApi.call('browser_profile_protect', { id, password })

export const nativeProfileUnlock = (id: string, password: string) =>
  nativeApi.call('browser_profile_unlock', { id, password })

export const nativeProfileSeal = (id: string) =>
  nativeApi.call('browser_profile_seal', { id })

export const nativeProfileUnprotect = (id: string, password: string) =>
  nativeApi.call('browser_profile_unprotect', { id, password })

export const nativeProfileChangePassword = (
  id: string,
  oldPassword: string,
  newPassword: string,
) =>
  nativeApi.call('browser_profile_change_password', {
    id,
    oldPassword,
    newPassword,
  })
