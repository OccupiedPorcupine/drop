// Passphrase -> PBKDF2-SHA256 (600k) -> non-extractable AES-GCM-256 key.
// Nothing here persists anything. (Trusted devices may keep the key across
// reloads: see session/rememberedKey.ts.)

import { context, seal, unseal } from './aead.ts'
import { bytesEqual, randomBytes, utf8, type Bytes } from './bytes.ts'
import { DropError, WrongPassphraseError } from './errors.ts'

export const KDF_ITERATIONS = 600_000
/** Refuse absurd values from the server (a DoS, not a weakness, but still). */
const KDF_MAX_ITERATIONS = 10_000_000
export const SALT_LENGTH = 16
export const KEY_CHECK_PLAINTEXT = 'drop-v1-key-check'

/** What vault_meta stores. None of it is secret. */
export interface VaultParams {
  kdfSalt: Bytes
  kdfIterations: number
  keyCheck: Bytes
}

/**
 * Derives the vault key. Rejects KDF parameters weaker than ours, so a
 * tampered vault_meta can't make new data easier to brute-force.
 */
export async function deriveVaultKey(passphrase: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  if (!Number.isInteger(iterations) || iterations < KDF_ITERATIONS || iterations > KDF_MAX_ITERATIONS) {
    throw new DropError('Refusing unsafe KDF iteration count')
  }
  if (salt.length !== SALT_LENGTH) throw new DropError('Refusing KDF salt of the wrong length')
  // NFC so the same passphrase typed on different keyboards derives the same key.
  const material = await crypto.subtle.importKey('raw', utf8(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt'],
  )
}

/** First-time setup: new salt, new key, and an encrypted key_check. */
export async function createVault(passphrase: string): Promise<{ params: VaultParams; key: CryptoKey }> {
  if (passphrase.length === 0) throw new DropError('Passphrase is empty')
  const kdfSalt = randomBytes(SALT_LENGTH)
  const key = await deriveVaultKey(passphrase, kdfSalt, KDF_ITERATIONS)
  const keyCheck = await seal(key, utf8(KEY_CHECK_PLAINTEXT), context.keyCheck())
  return { params: { kdfSalt, kdfIterations: KDF_ITERATIONS, keyCheck }, key }
}

/** True when the key decrypts this vault's key_check. */
export async function checkVaultKey(key: CryptoKey, params: VaultParams): Promise<boolean> {
  let plaintext: Bytes
  try {
    plaintext = await unseal(key, params.keyCheck, context.keyCheck())
  } catch {
    return false
  }
  return bytesEqual(plaintext, utf8(KEY_CHECK_PLAINTEXT))
}

/** Unlock: derive, then prove the key by decrypting key_check. Throws WrongPassphraseError. */
export async function unlockVault(passphrase: string, params: VaultParams): Promise<CryptoKey> {
  const key = await deriveVaultKey(passphrase, params.kdfSalt, params.kdfIterations)
  if (!(await checkVaultKey(key, params))) throw new WrongPassphraseError()
  return key
}
