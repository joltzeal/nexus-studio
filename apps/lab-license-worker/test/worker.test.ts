import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniflare } from 'miniflare'
import worker from '../src/index'
import { base64, sha256 } from '../src/crypto'

const encoder = new TextEncoder()
const adminToken = 'test-lab-admin-token'
const pepper = 'test-lab-card-pepper'
const origin = 'https://lab-license.example'
type TestEnv = Parameters<typeof worker.fetch>[1]

let runtime: Miniflare
let env: TestEnv
let signingKey: string
let device: CryptoKeyPair

async function call(
  path: string,
  data: Record<string, unknown>,
  key?: CryptoKeyPair,
  nonce = crypto.randomUUID().replaceAll('-', ''),
): Promise<Response> {
  const body = JSON.stringify(data)
  const headers = new Headers({ 'content-type': 'application/json' })
  if (path.startsWith('/v1/admin/')) {
    headers.set('authorization', `Bearer ${adminToken}`)
  } else if (key) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const message = `v1\nPOST\n${path}\n${timestamp}\n${nonce}\n${await sha256(body)}`
    headers.set('x-device-time', timestamp)
    headers.set('x-device-nonce', nonce)
    headers.set(
      'x-device-signature',
      base64(
        new Uint8Array(
          await crypto.subtle.sign('Ed25519', key.privateKey, encoder.encode(message)),
        ),
      ),
    )
  }
  return worker.fetch(
    new Request(`${origin}${path}`, { method: 'POST', headers, body }),
    env,
  )
}

async function publicKey(key: CryptoKeyPair): Promise<string> {
  return base64(new Uint8Array(await crypto.subtle.exportKey('raw', key.publicKey)))
}

async function issueCode(
  options: { sku?: string; durationDays?: number; note?: string } = { sku: 'lab-month' },
): Promise<string> {
  const response = await call('/v1/admin/cards', { ...options, count: 1 })
  expect(response.status).toBe(201)
  const { codes } = (await response.json()) as { codes: string[] }
  expect(codes[0]).toMatch(/^RLAB-[A-Z0-9]{24}$/)
  return codes[0]
}

async function redeem(code: string, key = device, nonce?: string): Promise<Response> {
  return call(
    '/v1/pass/redeem',
    { code, devicePublicKey: await publicKey(key) },
    key,
    nonce,
  )
}

beforeEach(async () => {
  runtime = new Miniflare({
    workers: [
      {
        config: {
          name: 'lab-license-test',
          compatibilityDate: '2026-11-15',
          manifest: {
            mainModule: 'worker.mjs',
            modules: {
              'worker.mjs': {
                type: 'esm',
                contents: 'export default { fetch() { return new Response("ok") } }',
              },
            },
          },
          env: { DB: { type: 'd1', name: 'lab-license-test' } },
        },
      },
    ],
  })
  const db = await runtime.getD1Database('DB')
  const migration = await readFile(
    fileURLToPath(new URL('../migrations/0001_init.sql', import.meta.url)),
    'utf8',
  )
  await db.batch(
    migration
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean)
      .map((statement) => db.prepare(statement)),
  )
  const signingPair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  signingKey = base64(
    new Uint8Array(await crypto.subtle.exportKey('pkcs8', signingPair.privateKey)),
  )
  device = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  env = {
    DB: db as TestEnv['DB'],
    CARD_PEPPER: pepper,
    ADMIN_TOKEN: adminToken,
    LEASE_SIGNING_KEY: signingKey,
    LEASE_KEY_ID: 'lab-key-2026-12',
  }
})

afterEach(async () => {
  await runtime.dispose()
})

describe('laboratory gate Worker with D1', () => {
  it('lists preset SKUs and issues both preset and custom-day RLAB codes', async () => {
    const skusRes = await worker.fetch(
      new Request(`${origin}/v1/admin/skus`, {
        method: 'GET',
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env,
    )
    expect(skusRes.status).toBe(200)
    const { skus } = (await skusRes.json()) as { skus: Array<{ sku: string }> }
    expect(skus.map((row) => row.sku)).toEqual([
      'lab-trial-7d',
      'lab-month',
      'lab-quarter',
      'lab-year',
    ])

    const customCode = await issueCode({ durationDays: 14, note: 'partner trial' })
    const redeemed = await redeem(customCode)
    expect(redeemed.status).toBe(200)
    const { payload } = (await redeemed.json()) as {
      payload: {
        passId: string
        scope: string
        issuerId: string
        issuedAt: number
        expiresAt: number
      }
    }
    expect(payload.scope).toBe('raccoon.laboratory')
    expect(payload.issuerId).toBe('raccoon-lab')
    expect(payload.expiresAt - payload.issuedAt).toBe(14 * 86400)
  })

  it('rejects plugin RAC- cards and enforces single-device binding with recovery', async () => {
    expect((await redeem('RAC-1234567890ABCDEF12345678')).status).toBe(400)

    const code = await issueCode({ sku: 'lab-quarter' })
    const other = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
    const race = await Promise.all([redeem(code, device), redeem(code, other)])
    expect(race.map((r) => r.status).sort()).toEqual([200, 403])

    const winner = race[0].status === 200 ? device : other
    const loser = winner === device ? other : device
    expect((await redeem(code, winner)).status).toBe(200)
    expect((await redeem(code, loser)).status).toBe(403)
  })

  it('refreshes active passes and revokes by code or passId', async () => {
    const unredeemed = await issueCode({ sku: 'lab-trial-7d' })
    const revUnused = await call('/v1/admin/revoke', { code: unredeemed })
    expect(revUnused.status).toBe(200)
    expect(await revUnused.json()).toEqual({ revoked: true, passRevoked: false })
    expect((await redeem(unredeemed)).status).toBe(403)

    const activeCode = await issueCode({ sku: 'lab-year' })
    const res = await redeem(activeCode)
    const { payload } = (await res.json()) as { payload: { passId: string } }

    const refreshed = await call(
      '/v1/pass/refresh',
      { passId: payload.passId, devicePublicKey: await publicKey(device) },
      device,
    )
    expect(refreshed.status).toBe(200)

    const revoked = await call('/v1/admin/revoke', { passId: payload.passId })
    expect(revoked.status).toBe(200)
    expect(await revoked.json()).toEqual({ revoked: true, passRevoked: true })

    const afterRevoke = await call(
      '/v1/pass/refresh',
      { passId: payload.passId, devicePublicKey: await publicKey(device) },
      device,
    )
    expect(afterRevoke.status).toBe(403)
  })

  it('does not burn a code if LEASE_SIGNING_KEY is invalid', async () => {
    const code = await issueCode({ sku: 'lab-month' })
    env.LEASE_SIGNING_KEY = 'corrupted'
    expect((await redeem(code)).status).toBe(503)
    env.LEASE_SIGNING_KEY = signingKey
    expect((await redeem(code)).status).toBe(200)
  })
})
