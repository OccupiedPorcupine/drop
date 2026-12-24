import { describe, expect, it } from 'vitest'
import type { FileEnvelope } from '../core/envelope.ts'
import { compressionSaving, describeMinutes, fenceAsCode, formatBytes, formatExpiry, isInlineImage, looksLikeCode } from './format.ts'

describe('formatBytes', () => {
  it('uses sensible units', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(200 * 1024 * 1024)).toBe('200 MB')
    expect(formatBytes(1024 ** 3)).toBe('1.0 GB')
  })
})

describe('formatExpiry', () => {
  const now = 1_000_000_000_000
  it('counts down in days, then hours, then minutes', () => {
    expect(formatExpiry(now + 29.6 * 86_400_000, now)).toBe('Expires in 30 days')
    expect(formatExpiry(now + 5 * 3_600_000, now)).toBe('Expires in 5 hours')
    expect(formatExpiry(now + 12 * 60_000, now)).toBe('Expires in 12 minutes')
    expect(formatExpiry(now - 1, now)).toBe('Expiring now')
  })
})

describe('compressionSaving', () => {
  const base: FileEnvelope = {
    v: 1,
    kind: 'file',
    deviceLabel: 'Mac',
    fileName: 'a.png',
    mime: 'image/png',
    originalSize: 1000,
    storedSize: 270,
    compression: 'webp',
    sha256: '0'.repeat(64),
    encodedSha256: '1'.repeat(64),
  }
  it('reports the percentage saved, or null when uncompressed', () => {
    expect(compressionSaving(base)).toBe(73)
    expect(compressionSaving({ ...base, compression: 'none', storedSize: 1000 })).toBeNull()
    expect(compressionSaving({ ...base, compression: 'gzip', storedSize: 4 })).toBe(99)
  })
})

describe('isInlineImage', () => {
  it('previews raster images only', () => {
    expect(isInlineImage('image/webp')).toBe(true)
    expect(isInlineImage('image/svg+xml')).toBe(false)
    expect(isInlineImage('application/pdf')).toBe(false)
  })
})

describe('looksLikeCode', () => {
  it('spots pasted code', () => {
    expect(looksLikeCode('function f(a) {\n  if (a) {\n    return 1;\n  }\n}')).toBe(true)
    expect(looksLikeCode('def main():\n    x = 1\n    print(x)\n')).toBe(true)
  })
  it('leaves prose, lists and fenced markdown alone', () => {
    expect(looksLikeCode('Hello there, here is the address of the place we talked about')).toBe(false)
    expect(looksLikeCode('Todo:\n- milk\n- eggs (large)\n- bread')).toBe(false)
    expect(looksLikeCode('```js\nconst a = 1;\n```\nand more\nlines')).toBe(false)
  })
})

describe('fenceAsCode', () => {
  it('uses a fence longer than any backtick run inside', () => {
    expect(fenceAsCode('a ``` b')).toBe('````\na ``` b\n````')
    expect(fenceAsCode('plain')).toBe('```\nplain\n```')
  })
})

describe('describeMinutes', () => {
  it('uses the largest whole unit', () => {
    expect(describeMinutes(2880)).toBe('2 days')
    expect(describeMinutes(1440)).toBe('1 day')
    expect(describeMinutes(120)).toBe('2 hours')
    expect(describeMinutes(90)).toBe('90 minutes')
    expect(describeMinutes(1)).toBe('1 minute')
  })
})
