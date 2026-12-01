import { addDays, addMonths, base64, cardHash, signLease, verifyDevice } from './crypto'

interface Env {
  DB: D1Database
  CARD_PEPPER: string
  ADMIN_TOKEN: string
  LEASE_SIGNING_KEY: string
  LEASE_KEY_ID: string
  LEASE_ISSUER_ID?: string
}

type Data = Record<string, unknown>
class InvalidBody extends Error {}

const LAB_SCOPE = 'raccoon.laboratory'
const DEFAULT_ISSUER_ID = 'raccoon-lab'

const json = (data: Data, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
const reject = (status = 403): Response => json({ error: 'request_denied' }, status)
const string = (value: unknown, max = 256): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : null

function generateLabCode(): string {
  while (true) {
    const raw = base64(crypto.getRandomValues(new Uint8Array(24)))
      .replace(/[+/=]/g, '')
      .toUpperCase()
    if (raw.length >= 20) return `RLAB-${raw.slice(0, 24)}`
  }
}

function isAdminAuthorized(request: Request, env: Env): boolean {
  return Boolean(
    env.ADMIN_TOKEN &&
    request.headers.get('authorization') === `Bearer ${env.ADMIN_TOKEN}`,
  )
}

async function readBody(request: Request): Promise<{ raw: string; data: Data }> {
  const raw = await request.text()
  if (raw.length > 8192) throw new InvalidBody()
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw new InvalidBody()
  }
  if (data === null || Array.isArray(data) || typeof data !== 'object')
    throw new InvalidBody()
  return { raw, data: data as Data }
}

async function lease(
  env: Env,
  passId: string,
  publicKey: string,
  expiresAt: number,
  revision: number,
  now: number,
): Promise<Response> {
  const fields = {
    v: 1,
    passId,
    scope: LAB_SCOPE,
    devicePublicKey: publicKey,
    issuedAt: now,
    expiresAt,
    offlineUntil: Math.min(expiresAt, now + 72 * 3600),
    refreshAfter: Math.min(expiresAt, now + 12 * 3600),
    revision,
    keyId: env.LEASE_KEY_ID,
    issuerId: env.LEASE_ISSUER_ID || DEFAULT_ISSUER_ID,
  }
  return json(await signLease(fields, env.LEASE_SIGNING_KEY))
}

async function authenticateDevice(
  request: Request,
  raw: string,
  publicKey: string,
): Promise<{ nonce: string; now: number } | null> {
  try {
    return await verifyDevice(request, raw, publicKey)
  } catch {
    return null
  }
}

async function adminGetSkus(request: Request, env: Env): Promise<Response> {
  if (!isAdminAuthorized(request, env)) return reject()
  const rows = await env.DB.prepare(
    'SELECT sku, label, duration_days AS durationDays, duration_months AS durationMonths, price_cny AS priceCny FROM skus WHERE enabled = 1 ORDER BY price_cny ASC, sku ASC',
  ).all<{
    sku: string
    label: string
    durationDays: number | null
    durationMonths: number | null
    priceCny: number
  }>()
  return json({ skus: rows.results })
}

async function admin(
  request: Request,
  env: Env,
  path: string,
  data: Data,
): Promise<Response> {
  if (!isAdminAuthorized(request, env)) return reject()

  if (path === '/v1/admin/cards') {
    const count = data.count
    const note = data.note === undefined ? null : string(data.note, 200)
    if (
      !Number.isInteger(count) ||
      (count as number) < 1 ||
      (count as number) > 100 ||
      (data.note !== undefined && note === null)
    ) {
      return reject(400)
    }

    const requestedSku = data.sku !== undefined ? string(data.sku, 64) : null
    const customDays = data.durationDays
    let resolvedSku: string
    let durationDays: number | null = null
    let durationMonths: number | null = null

    if (requestedSku && customDays !== undefined) return reject(400)

    if (requestedSku) {
      const preset = await env.DB.prepare(
        'SELECT sku, duration_days, duration_months FROM skus WHERE sku = ? AND enabled = 1',
      )
        .bind(requestedSku)
        .first<{
          sku: string
          duration_days: number | null
          duration_months: number | null
        }>()
      if (!preset) return reject(404)
      resolvedSku = preset.sku
      durationDays = preset.duration_days
      durationMonths = preset.duration_months
    } else if (
      Number.isInteger(customDays) &&
      (customDays as number) >= 1 &&
      (customDays as number) <= 3650
    ) {
      durationDays = customDays as number
      resolvedSku = `custom-${durationDays}d`
    } else {
      return reject(400)
    }

    const now = Math.floor(Date.now() / 1000)
    const codes = Array.from({ length: count as number }, () => generateLabCode())
    await env.DB.batch(
      await Promise.all(
        codes.map(async (code) =>
          env.DB.prepare(
            'INSERT INTO cards (card_hash, sku, duration_days, duration_months, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          ).bind(
            await cardHash(code, env.CARD_PEPPER),
            resolvedSku,
            durationDays,
            durationMonths,
            note,
            now,
          ),
        ),
      ),
    )
    return json({ sku: resolvedSku, codes }, 201)
  }

  if (path === '/v1/admin/revoke') {
    const code = data.code !== undefined ? string(data.code, 128) : null
    const passId = data.passId !== undefined ? string(data.passId, 128) : null
    if ((!code && !passId) || (code && passId)) return reject(400)

    if (code) {
      const hash = await cardHash(code, env.CARD_PEPPER)
      const record = await env.DB.prepare(
        'SELECT status, pass_id FROM cards WHERE card_hash = ?',
      )
        .bind(hash)
        .first<{ status: string; pass_id: string | null }>()
      if (!record) return reject(404)
      const statements = [
        env.DB.prepare("UPDATE cards SET status = 'revoked' WHERE card_hash = ?").bind(
          hash,
        ),
      ]
      if (record.pass_id) {
        statements.push(
          env.DB.prepare(
            "UPDATE passes SET status = 'revoked', revision = revision + 1 WHERE id = ? AND status = 'active'",
          ).bind(record.pass_id),
        )
      }
      const results = await env.DB.batch(statements)
      const passRevoked = Boolean(record.pass_id && results[1]?.meta.changes)
      return json({ revoked: true, passRevoked })
    }

    const result = await env.DB.prepare(
      "UPDATE passes SET status = 'revoked', revision = revision + 1 WHERE id = ? AND status = 'active'",
    )
      .bind(passId!)
      .run()
    return result.meta.changes ? json({ revoked: true, passRevoked: true }) : reject(404)
  }

  return reject(404)
}

async function redeem(
  request: Request,
  env: Env,
  raw: string,
  data: Data,
): Promise<Response> {
  const code = string(data.code, 128)
  const publicKey = string(data.devicePublicKey)
  if (!code || !publicKey || !/^RLAB-[A-Z0-9]{16,32}$/i.test(code.trim())) {
    return reject(400)
  }
  const verified = await authenticateDevice(request, raw, publicKey)
  if (!verified) return reject()
  const { nonce, now } = verified
  // Validate signing key before atomic D1 writes so misconfigured secrets never burn a card.
  await signLease({ v: 1 }, env.LEASE_SIGNING_KEY)

  const hash = await cardHash(code, env.CARD_PEPPER)
  const available = await env.DB.prepare(
    "SELECT duration_days, duration_months FROM cards WHERE card_hash = ? AND status = 'available'",
  )
    .bind(hash)
    .first<{ duration_days: number | null; duration_months: number | null }>()

  if (!available) {
    const existing = await env.DB.prepare(
      "SELECT p.id, p.expires_at, p.revision FROM cards c JOIN passes p ON c.pass_id = p.id JOIN devices d ON d.pass_id = p.id WHERE c.card_hash = ? AND c.status = 'redeemed' AND p.status = 'active' AND d.status = 'active' AND d.public_key = ? AND p.expires_at > ?",
    )
      .bind(hash, publicKey, now)
      .first<{ id: string; expires_at: number; revision: number }>()
    if (!existing) return reject()
    const used = await env.DB.prepare(
      'INSERT OR IGNORE INTO nonces (public_key, nonce, used_at) VALUES (?, ?, ?)',
    )
      .bind(publicKey, nonce, now)
      .run()
    if (used.meta.changes !== 1) return reject()
    return lease(env, existing.id, publicKey, existing.expires_at, existing.revision, now)
  }

  const passId = crypto.randomUUID()
  const expiresAt =
    available.duration_days !== null
      ? addDays(now, available.duration_days)
      : addMonths(now, available.duration_months!)

  const results = await env.DB.batch([
    env.DB.prepare(
      'INSERT OR IGNORE INTO nonces (public_key, nonce, used_at) VALUES (?, ?, ?)',
    ).bind(publicKey, nonce, now),
    env.DB.prepare(
      "UPDATE cards SET status = 'redeemed', pass_id = ?, redeemed_at = ? WHERE card_hash = ? AND status = 'available'",
    ).bind(passId, now, hash),
    env.DB.prepare(
      "INSERT INTO passes (id, scope, expires_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM cards WHERE card_hash = ? AND pass_id = ? AND status = 'redeemed')",
    ).bind(passId, LAB_SCOPE, expiresAt, hash, passId),
    env.DB.prepare(
      'INSERT INTO devices (pass_id, public_key, activated_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM passes WHERE id = ?)',
    ).bind(passId, publicKey, now, passId),
  ])
  if (results.some((row) => row.meta.changes !== 1)) return reject()
  return lease(env, passId, publicKey, expiresAt, 1, now)
}

async function refresh(
  request: Request,
  env: Env,
  raw: string,
  data: Data,
): Promise<Response> {
  const passId = string(data.passId)
  const publicKey = string(data.devicePublicKey)
  if (!passId || !publicKey) return reject(400)
  const verified = await authenticateDevice(request, raw, publicKey)
  if (!verified) return reject()
  const { nonce, now } = verified
  await signLease({ v: 1 }, env.LEASE_SIGNING_KEY)

  const record = await env.DB.prepare(
    "SELECT p.expires_at, p.revision FROM passes p JOIN devices d ON p.id = d.pass_id WHERE p.id = ? AND d.public_key = ? AND p.status = 'active' AND d.status = 'active' AND p.expires_at > ?",
  )
    .bind(passId, publicKey, now)
    .first<{ expires_at: number; revision: number }>()
  if (!record) return reject()

  const used = await env.DB.prepare(
    'INSERT OR IGNORE INTO nonces (public_key, nonce, used_at) VALUES (?, ?, ?)',
  )
    .bind(publicKey, nonce, now)
    .run()
  if (used.meta.changes !== 1) return reject()
  return lease(env, passId, publicKey, record.expires_at, record.revision, now)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    if (request.method === 'GET' && path === '/health')
      return json({ ok: true, gate: 'laboratory' })
    if (!env.DB || !env.CARD_PEPPER || !env.LEASE_SIGNING_KEY || !env.LEASE_KEY_ID)
      return json({ error: 'not_configured' }, 503)
    if (request.method === 'GET' && path === '/v1/admin/skus') {
      try {
        return await adminGetSkus(request, env)
      } catch {
        return json({ error: 'service_unavailable' }, 503)
      }
    }
    if (request.method !== 'POST') return reject(404)
    if (
      ![
        '/v1/pass/redeem',
        '/v1/pass/refresh',
        '/v1/admin/cards',
        '/v1/admin/revoke',
      ].includes(path)
    ) {
      return reject(404)
    }
    try {
      const { raw, data } = await readBody(request)
      if (path.startsWith('/v1/admin/')) return await admin(request, env, path, data)
      if (path === '/v1/pass/redeem') return await redeem(request, env, raw, data)
      return await refresh(request, env, raw, data)
    } catch (error) {
      if (error instanceof InvalidBody) return reject(400)
      return json({ error: 'service_unavailable' }, 503)
    }
  },
} satisfies ExportedHandler<Env>
