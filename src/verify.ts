/**
 * Verify a citation receipt issued by /api/cite/:grant_id.
 *
 * The receipt is a JSON envelope with a payload + signature. The payload
 * is canonicalized (sorted keys, no whitespace) and signed Ed25519 with
 * LocalGov.jp's signing key. Public key is fetched from
 * /.well-known/citation-pubkey (or trusted out-of-band).
 */
import { webcrypto } from 'node:crypto'

function base64Decode (s: string): Uint8Array {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function canonicalize (v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(canonicalize).join(',') + ']'
  const keys = Object.keys(v as Record<string, unknown>).sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize((v as Record<string, unknown>)[k])).join(',') + '}'
}

export type CitationReceipt = {
  issuer: string
  canonical: string
  issued_at: string
  expires_at: string
  snapshot: Record<string, unknown>
  signature: { alg: string; pubkey: string; pubkey_url?: string; value: string }
}

export type VerifyResult = {
  valid: boolean
  reason?: string
  expired?: boolean
  pubkey_match?: boolean
}

export async function verifyReceipt (receipt: CitationReceipt, expectedPubkey?: string): Promise<VerifyResult> {
  if (receipt.signature.alg !== 'Ed25519') {
    return { valid: false, reason: `unsupported_alg:${receipt.signature.alg}` }
  }
  const expired = new Date(receipt.expires_at).getTime() < Date.now()
  const pubkey_match = expectedPubkey ? receipt.signature.pubkey === expectedPubkey : true
  if (!pubkey_match) return { valid: false, reason: 'pubkey_mismatch', pubkey_match: false }

  const payload = {
    issuer: receipt.issuer,
    canonical: receipt.canonical,
    issued_at: receipt.issued_at,
    expires_at: receipt.expires_at,
    snapshot: receipt.snapshot
  }
  const message = new TextEncoder().encode(canonicalize(payload))
  const pubBytes = base64Decode(receipt.signature.pubkey)
  const sigBytes = base64Decode(receipt.signature.value)

  // SPKI-wrap the raw 32-byte Ed25519 public key for WebCrypto import.
  const spkiPrefix = new Uint8Array([
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
  ])
  const spki = new Uint8Array(spkiPrefix.length + pubBytes.length)
  spki.set(spkiPrefix, 0)
  spki.set(pubBytes, spkiPrefix.length)

  const key = await webcrypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify'])
  const ok = await webcrypto.subtle.verify({ name: 'Ed25519' }, key, sigBytes, message)
  return { valid: ok && !expired, reason: ok ? (expired ? 'expired' : undefined) : 'signature_invalid', expired, pubkey_match: true }
}
