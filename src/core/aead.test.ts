import { describe, expect, it } from 'vitest'
import { SEAL_OVERHEAD, context, seal, unseal } from './aead.ts'
import { bytesEqual, fromBytea, fromHex, fromUtf8, randomBytes, toBytea, toHex, utf8 } from './bytes.ts'
import { DecryptError } from './errors.ts'
import { flipByte, testKey } from './test-helpers.ts'

describe('bytes', () => {
  it('round-trips hex and PostgREST bytea', () => {
    const data = randomBytes(300)
    expect(bytesEqual(fromHex(toHex(data)), data)).toBe(true)
    expect(toBytea(new Uint8Array([0, 255, 16]))).toBe('\\x00ff10')
    expect(bytesEqual(fromBytea('\\x00ff10'), new Uint8Array([0, 255, 16]))).toBe(true)
    expect(() => fromBytea('00ff')).toThrow()
    expect(() => fromHex('abc')).toThrow()
  })

  it('fills more than 64 KiB of randomness', () => {
    const data = randomBytes(200_000)
    expect(data.subarray(150_000).some((b) => b !== 0)).toBe(true)
  })

  it('rejects invalid UTF-8 instead of mangling it', () => {
    expect(() => fromUtf8(new Uint8Array([0xff, 0xfe]))).toThrow()
  })
})

describe('seal / unseal', () => {
  it('round-trips and adds a fixed overhead', async () => {
    const key = await testKey()
    const plaintext = utf8('hello from the dev box')
    const sealed = await seal(key, plaintext, context.itemEnvelope('a'))
    expect(sealed.length).toBe(plaintext.length + SEAL_OVERHEAD)
    expect(fromUtf8(await unseal(key, sealed, context.itemEnvelope('a')))).toBe('hello from the dev box')
  })

  it('uses a fresh IV every time', async () => {
    const key = await testKey()
    const a = await seal(key, utf8('same'), 'ctx')
    const b = await seal(key, utf8('same'), 'ctx')
    expect(bytesEqual(a.subarray(1, 13), b.subarray(1, 13))).toBe(false)
    expect(bytesEqual(a, b)).toBe(false)
  })

  it('fails on a flipped byte anywhere: version, IV, ciphertext or tag', async () => {
    const key = await testKey()
    const sealed = await seal(key, utf8('tamper me'), 'ctx')
    for (let i = 0; i < sealed.length; i++) {
      await expect(unseal(key, flipByte(sealed, i), 'ctx')).rejects.toBeInstanceOf(DecryptError)
    }
  })

  it('fails in the wrong context (AAD)', async () => {
    const key = await testKey()
    const sealed = await seal(key, utf8('x'), context.itemEnvelope('item-1'))
    await expect(unseal(key, sealed, context.itemEnvelope('item-2'))).rejects.toBeInstanceOf(DecryptError)
    await expect(unseal(key, sealed, context.threadName('item-1'))).rejects.toBeInstanceOf(DecryptError)
  })

  it('fails with the wrong key, and on truncated input', async () => {
    const sealed = await seal(await testKey(), utf8('x'), 'ctx')
    await expect(unseal(await testKey(), sealed, 'ctx')).rejects.toBeInstanceOf(DecryptError)
    await expect(unseal(await testKey(), sealed.subarray(0, 10), 'ctx')).rejects.toBeInstanceOf(DecryptError)
  })

  it('builds the spec AAD strings', () => {
    expect(context.itemEnvelope('id')).toBe('item:id:envelope')
    expect(context.chunk('id', 2, 5)).toBe('item:id:chunk:2:5')
    expect(context.threadName('t')).toBe('thread:t:name')
  })
})
