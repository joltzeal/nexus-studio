export type LaboratoryLicenseState =
  | 'inactive'
  | 'active'
  | 'expired'
  | 'invalid'
  | 'needsConnection'

export type LaboratoryLicenseStatus = {
  state: LaboratoryLicenseState
  expiresAt: number | null
  deviceCode: string
}

const VALID_STATES = new Set<LaboratoryLicenseState>([
  'inactive',
  'active',
  'expired',
  'invalid',
  'needsConnection',
])

export function parseLaboratoryLicenseStatus(value: unknown): LaboratoryLicenseStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('实验室授权返回格式无效')
  }
  const row = value as Record<string, unknown>
  if (
    typeof row.state !== 'string' ||
    !VALID_STATES.has(row.state as LaboratoryLicenseState) ||
    (row.expiresAt !== null &&
      (typeof row.expiresAt !== 'number' || !Number.isSafeInteger(row.expiresAt))) ||
    typeof row.deviceCode !== 'string' ||
    !row.deviceCode
  ) {
    throw new Error('实验室授权返回格式无效')
  }
  return {
    state: row.state as LaboratoryLicenseState,
    expiresAt: row.expiresAt,
    deviceCode: row.deviceCode,
  }
}

export function isLaboratoryLicensed(
  status: LaboratoryLicenseStatus | null | undefined,
): boolean {
  return status?.state === 'active'
}
