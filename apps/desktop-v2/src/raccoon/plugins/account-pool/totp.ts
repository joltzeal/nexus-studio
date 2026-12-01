import { normalizeTotpSecret } from '@nexus/plugin-contracts/account-pool'

export const TOTP_EXPIRING_THRESHOLD_SECONDS = 5

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function rotl(n: number, s: number): number {
  return ((n << s) | (n >>> (32 - s))) >>> 0
}

function sha1(message: Uint8Array): Uint8Array {
  const ml = message.length * 8
  const padLen = (64 - ((message.length + 9) % 64)) % 64
  const padded = new Uint8Array(message.length + 1 + padLen + 8)
  padded.set(message)
  padded[message.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(ml / 0x100000000), false)
  view.setUint32(padded.length - 4, ml >>> 0, false)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const w = new Uint32Array(80)

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 80; i += 1) {
      w[i] = rotl(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1)
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4

    for (let i = 0; i < 80; i += 1) {
      let f = 0
      let k = 0
      if (i < 20) {
        f = ((b & c) | (~b & d)) >>> 0
        k = 0x5a827999
      } else if (i < 40) {
        f = (b ^ c ^ d) >>> 0
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = ((b & c) | (b & d) | (c & d)) >>> 0
        k = 0x8f1bbcdc
      } else {
        f = (b ^ c ^ d) >>> 0
        k = 0xca62c1d6
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]!) >>> 0
      e = d
      d = c
      c = rotl(b, 30)
      b = a
      a = temp
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  const out = new Uint8Array(20)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, h0, false)
  outView.setUint32(4, h1, false)
  outView.setUint32(8, h2, false)
  outView.setUint32(12, h3, false)
  outView.setUint32(16, h4, false)
  return out
}

function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockKey = new Uint8Array(64)
  if (key.length > 64) {
    blockKey.set(sha1(key))
  } else {
    blockKey.set(key)
  }

  const oKeyPad = new Uint8Array(64)
  const iKeyPad = new Uint8Array(64)
  for (let i = 0; i < 64; i += 1) {
    oKeyPad[i] = blockKey[i]! ^ 0x5c
    iKeyPad[i] = blockKey[i]! ^ 0x36
  }

  const inner = new Uint8Array(64 + message.length)
  inner.set(iKeyPad, 0)
  inner.set(message, 64)
  const innerHash = sha1(inner)

  const outer = new Uint8Array(64 + 20)
  outer.set(oKeyPad, 0)
  outer.set(innerHash, 64)
  return sha1(outer)
}

function decodeBase32Bytes(raw: string): Uint8Array | null {
  const cleaned = normalizeTotpSecret(raw)
  if (!cleaned) return null
  const stripped = cleaned.replace(/=+$/g, '')
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of stripped) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx === -1) return null
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(bytes)
}

export function formatOtpDisplay(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
}

export function computeTotpCodeSync(
  rawSecret: string,
  nowMs: number,
  periodSeconds = 30,
): { code: string; formatted: string; periodSeconds: number; remainingSeconds: number } | null {
  const key = decodeBase32Bytes(rawSecret)
  if (!key || key.length === 0) return null

  const epochSeconds = Math.floor(nowMs / 1000)
  const counter = Math.floor(epochSeconds / periodSeconds)
  const remainingSeconds = periodSeconds - (epochSeconds % periodSeconds)

  const counterBytes = new Uint8Array(8)
  const counterView = new DataView(counterBytes.buffer)
  counterView.setUint32(0, Math.floor(counter / 0x100000000), false)
  counterView.setUint32(4, counter >>> 0, false)

  const digest = hmacSha1(key, counterBytes)
  const offset = (digest[19] ?? 0) & 0x0f
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff)
  const code = String(binary % 1_000_000).padStart(6, '0')

  return {
    code,
    formatted: formatOtpDisplay(code),
    periodSeconds,
    remainingSeconds,
  }
}
