import { describe, expect, it } from 'vitest'
import { context, seal, unseal } from './aead.ts'
import { fromUtf8, randomBytes, utf8 } from './bytes.ts'
import { DropError, WrongPassphraseError } from './errors.ts'
import { KDF_ITERATIONS, KEY_CHECK_PLAINTEXT, checkVaultKey, createVault, deriveVaultKey, unlockVault } from './vault.ts'

// Each derivation runs the real 600k-iteration PBKDF2, so allow some time.
describe('vault', { timeout: 30_000 }, () => {
  it('creates a vault with spec parameters and a non-extractable key', async () => {
    const { params, key } = await createVault('correct horse battery staple')
    expect(params.kdfSalt.length).toBe(16)
    expect(params.kdfIterations).toBe(600_000)
    expect(key.extractable).toBe(false)
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    expect(fromUtf8(await unseal(key, params.keyCheck, context.keyCheck()))).toBe(KEY_CHECK_PLAINTEXT)
  })

  it('unlocks with the right passphrase, and the key decrypts what the setup key encrypted', async () => {
    const { params, key } = await createVault('pass phrase')
    const unlocked = await unlockVault('pass phrase', params)
    const sealed = await seal(key, utf8('data'), 'ctx')
    expect(fromUtf8(await unseal(unlocked, sealed, 'ctx'))).toBe('data')
  })

  it('rejects the wrong passphrase with WrongPassphraseError', async () => {
    const { params } = await createVault('right one')
    await expect(unlockVault('wrong one', params)).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('treats differently composed Unicode as the same passphrase (NFC)', async () => {
    const { params } = await createVault('café') // precomposed é
    await expect(unlockVault('café', params)).resolves.toBeDefined() // e + combining accent
  })

  it('refuses weakened or bogus KDF parameters', async () => {
    const salt = randomBytes(16)
    await expect(deriveVaultKey('p', salt, 1000)).rejects.toBeInstanceOf(DropError)
    await expect(deriveVaultKey('p', salt, KDF_ITERATIONS + 0.5)).rejects.toBeInstanceOf(DropError)
    await expect(deriveVaultKey('p', randomBytes(8), KDF_ITERATIONS)).rejects.toBeInstanceOf(DropError)
  })

  it('checks a kept key against the vault it should open', async () => {
    const a = await createVault('one')
    const b = await createVault('two')
    expect(await checkVaultKey(a.key, a.params)).toBe(true)
    expect(await checkVaultKey(b.key, a.params)).toBe(false)
  })

  it('refuses an empty passphrase at setup', async () => {
    await expect(createVault('')).rejects.toBeInstanceOf(DropError)
  })
})
