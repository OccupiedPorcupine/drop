// AES-GCM-256 with a fresh 96-bit IV per encryption and a context string
// bound as AAD, so a ciphertext only decrypts in the place it was made for.
//
// Sealed format (v1):  [0x01][12-byte IV][ciphertext || 16-byte tag]

import { randomBytes, utf8, type Bytes } from './bytes.ts'
import { DecryptError } from './errors.ts'

const FORMAT_V1 = 0x01
const IV_LENGTH = 12
const TAG_LENGTH = 16

/** Bytes added to every plaintext by sealing. */
export const SEAL_OVERHEAD = 1 + IV_LENGTH + TAG_LENGTH

/** AAD context strings. Every encryption names exactly where its output belongs. */
export const context = {
  keyCheck: () => 'vault:key-check',
  itemEnvelope: (itemId: string) => `item:${itemId}:envelope`,
  chunk: (itemId: string, index: number, count: number) => `item:${itemId}:chunk:${index}:${count}`,
  threadName: (threadId: string) => `thread:${threadId}:name`,
}

export async function seal(key: CryptoKey, plaintext: Bytes, aad: string): Promise<Bytes> {
  const iv = randomBytes(IV_LENGTH)
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad), tagLength: TAG_LENGTH * 8 }, key, plaintext),
  )
  const out = new Uint8Array(1 + IV_LENGTH + ciphertext.length)
  out[0] = FORMAT_V1
  out.set(iv, 1)
  out.set(ciphertext, 1 + IV_LENGTH)
  return out
}

/** Throws DecryptError for any failure; never returns unauthenticated bytes. */
export async function unseal(key: CryptoKey, sealed: Bytes, aad: string): Promise<Bytes> {
  if (sealed.length < SEAL_OVERHEAD) throw new DecryptError('Ciphertext is truncated')
  if (sealed[0] !== FORMAT_V1) throw new DecryptError('Unsupported ciphertext format')
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: sealed.subarray(1, 1 + IV_LENGTH), additionalData: utf8(aad), tagLength: TAG_LENGTH * 8 },
      key,
      sealed.subarray(1 + IV_LENGTH),
    )
    return new Uint8Array(plaintext)
  } catch {
    throw new DecryptError('Ciphertext failed authentication')
  }
}
