import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeLaboratoryCard, validateLaboratoryCard } from './laboratory-card.ts'

test('validates RLAB- laboratory codes and distinguishes RAC- plugin cards', () => {
  const valid = `rlab-${'b2'.repeat(12)}`
  assert.equal(validateLaboratoryCard(valid), null)
  assert.equal(normalizeLaboratoryCard(valid), `RLAB-${'B2'.repeat(12)}`)

  assert.equal(validateLaboratoryCard('   '), 'empty')
  assert.equal(validateLaboratoryCard('RAC-1234567890ABCDEF1234'), 'plugin_card')
  assert.equal(validateLaboratoryCard('RLAB-SHORT'), 'invalid_format')
  assert.equal(validateLaboratoryCard(`RLAB-${'A'.repeat(33)}`), 'invalid_format')
})
