// Shared test helpers. Not imported by app code.

import { randomBytes, type Bytes } from './bytes.ts'

/** A random non-extractable AES-GCM key, skipping the slow KDF. */
export function testKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export function flipByte(bytes: Bytes, index: number): Bytes {
  const copy = bytes.slice()
  copy[index] = (copy[index] ?? 0) ^ 0x01
  return copy
}

export function randomData(length: number): Bytes {
  return randomBytes(length)
}
