import { create } from 'zustand'
import { nativeApi, nativeError } from './api'
import {
  isLaboratoryLicensed,
  parseLaboratoryLicenseStatus,
  type LaboratoryLicenseState,
  type LaboratoryLicenseStatus,
} from './laboratory-license-contract.ts'
import { normalizeLaboratoryCard } from './laboratory-card.ts'
import { workspace } from './store'

export {
  isLaboratoryLicensed,
  parseLaboratoryLicenseStatus,
  type LaboratoryLicenseState,
  type LaboratoryLicenseStatus,
}

type LaboratoryLicenseStore = {
  status: LaboratoryLicenseStatus | null
  loading: boolean
  activating: boolean
  error: string | null
}

export const useLaboratoryLicense = create<LaboratoryLicenseStore>(() => ({
  status: null,
  loading: false,
  activating: false,
  error: null,
}))

let pendingLoad: Promise<LaboratoryLicenseStatus> | null = null

export async function loadLaboratoryLicense(): Promise<LaboratoryLicenseStatus> {
  if (pendingLoad) return pendingLoad
  useLaboratoryLicense.setState({ loading: true, error: null })
  const request = nativeApi
    .call('laboratory_license_status')
    .then((raw) => {
      const status = parseLaboratoryLicenseStatus(raw)
      useLaboratoryLicense.setState({ status, loading: false, error: null })
      return status
    })
    .catch((cause) => {
      const message = nativeError(cause).message
      useLaboratoryLicense.setState({ loading: false, error: message })
      throw new Error(message)
    })
    .finally(() => {
      if (pendingLoad === request) pendingLoad = null
    })
  pendingLoad = request
  return request
}

export async function activateLaboratoryLicense(
  rawCard: string,
): Promise<LaboratoryLicenseStatus> {
  const card = normalizeLaboratoryCard(rawCard)
  useLaboratoryLicense.setState({ activating: true, error: null })
  try {
    const raw = await nativeApi.call('laboratory_license_activate', { card })
    const status = parseLaboratoryLicenseStatus(raw)
    useLaboratoryLicense.setState({ status, activating: false, error: null })
    await workspace.reloadConnections().catch(() => {})
    await workspace.refresh().catch(() => {})
    return status
  } catch (cause) {
    const message = nativeError(cause).message
    useLaboratoryLicense.setState({ activating: false, error: message })
    throw new Error(message)
  }
}
