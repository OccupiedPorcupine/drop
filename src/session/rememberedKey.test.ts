import { describe, expect, it } from 'vitest'
import { isFresh, isStale } from './rememberedKey.ts'

const DAY = 24 * 60 * 60_000
const LIMIT = 2 * DAY
const NOW = 1_800_000_000_000

async function aesKey(extractable: boolean): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt'])
}

describe('remembered key', () => {
  it('is fresh for the same user until the idle limit has fully passed', async () => {
    const record = { userId: 'u1', key: await aesKey(false), lastActive: NOW }
    expect(isFresh(record, 'u1', NOW + LIMIT - 1, LIMIT)).toBe(true)
    expect(isFresh(record, 'u1', NOW + LIMIT, LIMIT)).toBe(false)
    expect(isStale(record, NOW + LIMIT - 1, LIMIT)).toBe(false)
    expect(isStale(record, NOW + LIMIT, LIMIT)).toBe(true)
  })

  it('is never used for another account', async () => {
    const record = { userId: 'u1', key: await aesKey(false), lastActive: NOW }
    expect(isFresh(record, 'u2', NOW, LIMIT)).toBe(false)
  })

  it('refuses an extractable key, a missing key and junk', async () => {
    expect(isFresh({ userId: 'u1', key: await aesKey(true), lastActive: NOW }, 'u1', NOW, LIMIT)).toBe(false)
    expect(isFresh({ userId: 'u1', lastActive: NOW }, 'u1', NOW, LIMIT)).toBe(false)
    expect(isFresh({ userId: 'u1', key: 'raw bytes', lastActive: NOW }, 'u1', NOW, LIMIT)).toBe(false)
    expect(isFresh(null, 'u1', NOW, LIMIT)).toBe(false)
    expect(isStale('junk', NOW, LIMIT)).toBe(true)
  })

  it('distrusts a last use far in the future (the clock went back)', async () => {
    const record = { userId: 'u1', key: await aesKey(false), lastActive: NOW + DAY }
    expect(isFresh(record, 'u1', NOW, LIMIT)).toBe(false)
    expect(isFresh({ ...record, lastActive: NOW + 60_000 }, 'u1', NOW, LIMIT)).toBe(true)
  })

  it('treats a shorter idle setting as already expired', async () => {
    const record = { userId: 'u1', key: await aesKey(false), lastActive: NOW }
    expect(isFresh(record, 'u1', NOW + 3 * 60 * 60_000, 2 * 60 * 60_000)).toBe(false)
  })
})
