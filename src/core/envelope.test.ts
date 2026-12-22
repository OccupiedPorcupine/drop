import { describe, expect, it } from 'vitest'
import { context, seal } from './aead.ts'
import { utf8 } from './bytes.ts'
import {
  openEnvelope,
  openThreadName,
  parseEnvelope,
  sealEnvelope,
  sealThreadName,
  type FileEnvelope,
  type TextEnvelope,
} from './envelope.ts'
import { DecryptError, InvalidEnvelopeError } from './errors.ts'
import { flipByte, testKey } from './test-helpers.ts'

const ITEM = '0b6f2a52-6f0e-4a8e-9a37-1f3c9a1d2e11'
const SHA = 'a'.repeat(64)

const text: TextEnvelope = { v: 1, kind: 'text', text: '# hi\n```ts\nconst x = 1\n```', deviceLabel: 'Mac' }
const file: FileEnvelope = {
  v: 1,
  kind: 'file',
  deviceLabel: 'Dev box',
  fileName: 'report.pdf',
  mime: 'application/pdf',
  originalSize: 1234,
  storedSize: 1234,
  compression: 'none',
  sha256: SHA,
}

describe('envelopes', () => {
  it('round-trips a text envelope', async () => {
    const key = await testKey()
    expect(await openEnvelope(key, ITEM, await sealEnvelope(key, ITEM, text))).toEqual(text)
  })

  it('round-trips a file envelope, including Unicode names', async () => {
    const key = await testKey()
    const env = { ...file, fileName: 'résumé – 最終版.pdf' }
    expect(await openEnvelope(key, ITEM, await sealEnvelope(key, ITEM, env))).toEqual(env)
  })

  it('fails on any flipped byte', async () => {
    const key = await testKey()
    const sealed = await sealEnvelope(key, ITEM, text)
    for (let i = 0; i < sealed.length; i++) {
      await expect(openEnvelope(key, ITEM, flipByte(sealed, i))).rejects.toBeInstanceOf(DecryptError)
    }
  })

  it('fails when moved to another item (AAD binds the id)', async () => {
    const key = await testKey()
    const sealed = await sealEnvelope(key, ITEM, text)
    await expect(openEnvelope(key, 'another-item', sealed)).rejects.toBeInstanceOf(DecryptError)
  })

  it('rejects authenticated but malformed JSON', async () => {
    const key = await testKey()
    const notJson = await seal(key, utf8('not json'), context.itemEnvelope(ITEM))
    await expect(openEnvelope(key, ITEM, notJson)).rejects.toBeInstanceOf(InvalidEnvelopeError)
  })

  it('validates envelope shape', () => {
    expect(() => parseEnvelope({ ...text, v: 2 })).toThrow(InvalidEnvelopeError)
    expect(() => parseEnvelope({ ...text, kind: 'video' })).toThrow(InvalidEnvelopeError)
    expect(() => parseEnvelope({ ...file, compression: 'brotli' })).toThrow(InvalidEnvelopeError)
    expect(() => parseEnvelope({ ...file, sha256: 'xyz' })).toThrow(InvalidEnvelopeError)
    expect(() => parseEnvelope({ ...file, storedSize: -1 })).toThrow(InvalidEnvelopeError)
    expect(() => parseEnvelope({ ...file, compression: 'webp' })).toThrow(InvalidEnvelopeError)
    expect(() => parseEnvelope({ ...file, encodedSha256: SHA })).toThrow(InvalidEnvelopeError)
    expect(parseEnvelope({ ...file, compression: 'jpeg', encodedSha256: SHA })).toMatchObject({ compression: 'jpeg' })
  })

  it('drops unknown fields', () => {
    expect(parseEnvelope({ ...text, extra: 'x' })).toEqual(text)
  })

  it('round-trips thread names and binds them to the thread id', async () => {
    const key = await testKey()
    const sealed = await sealThreadName(key, 't1', 'Taxes 2026')
    expect(await openThreadName(key, 't1', sealed)).toBe('Taxes 2026')
    await expect(openThreadName(key, 't2', sealed)).rejects.toBeInstanceOf(DecryptError)
  })
})
