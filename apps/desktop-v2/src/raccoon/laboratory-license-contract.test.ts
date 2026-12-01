import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isLaboratoryLicensed,
  parseLaboratoryLicenseStatus,
} from './laboratory-license-contract.ts'

test('parses valid laboratory license statuses and only treats active as licensed', () => {
  const active = parseLaboratoryLicenseStatus({
    state: 'active',
    expiresAt: 1893456000,
    deviceCode: 'device-public-key',
  })
  assert.equal(isLaboratoryLicensed(active), true)
  assert.equal(active.expiresAt, 1893456000)

  for (const state of ['inactive', 'expired', 'invalid', 'needsConnection'] as const) {
    const row = parseLaboratoryLicenseStatus({
      state,
      expiresAt: null,
      deviceCode: 'device-public-key',
    })
    assert.equal(isLaboratoryLicensed(row), false)
  }
  assert.equal(isLaboratoryLicensed(null), false)
  assert.equal(isLaboratoryLicensed(undefined), false)
})

test('rejects malformed laboratory license status payloads', () => {
  for (const invalid of [
    null,
    [],
    { state: 'unknown', expiresAt: null, deviceCode: 'abc' },
    { state: 'active', expiresAt: 1.5, deviceCode: 'abc' },
    { state: 'active', expiresAt: null, deviceCode: '' },
  ]) {
    assert.throws(() => parseLaboratoryLicenseStatus(invalid), /实验室授权返回格式无效/)
  }
})
