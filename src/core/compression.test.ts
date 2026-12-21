import { describe, expect, it, vi } from 'vitest'
import { bytesEqual, randomBytes, utf8 } from './bytes.ts'
import {
  IMAGE_SIZE_TRIGGER,
  classifyFile,
  compress,
  decompress,
  deliveredFileName,
  deliveredMime,
  fitWithin,
  gunzip,
  gzip,
  type ImageCodec,
  type ImageSize,
} from './compression.ts'
import { IntegrityError } from './errors.ts'

/** A fake codec: reports `dims`, and "encodes" to `encodedSize` bytes unless the type is unsupported. */
function mockCodec(opts: { dims: ImageSize; encodedSize: number; webp: boolean; alpha?: boolean }) {
  const codec = {
    dimensions: vi.fn(() => Promise.resolve(opts.dims)),
    encode: vi.fn((_img: Blob, _size: ImageSize, type: string) =>
      Promise.resolve(type === 'image/webp' && !opts.webp ? null : new Blob([new Uint8Array(opts.encodedSize)], { type })),
    ),
    hasAlpha: vi.fn(() => Promise.resolve(opts.alpha ?? false)),
  } satisfies ImageCodec
  return codec
}

const bigScreenshot = { data: randomBytes(3 * 1024 * 1024), name: 'Screenshot.png', mime: 'image/png' }

describe('classifyFile', () => {
  it.each([
    ['shot.png', 'image/png', 'image'],
    ['photo.JPG', '', 'image'],
    ['pic.webp', 'image/webp', 'image'],
    ['anim.gif', 'image/gif', 'precompressed'],
    ['logo.svg', 'image/svg+xml', 'text'],
    ['notes.md', '', 'text'],
    ['data.json', 'application/json', 'text'],
    ['main.rs', '', 'text'],
    ['Dockerfile', '', 'text'],
    ['server.log', 'text/plain', 'text'],
    ['archive.zip', 'application/zip', 'precompressed'],
    ['deck.pptx', '', 'precompressed'],
    ['clip.mov', 'video/quicktime', 'precompressed'],
    ['paper.pdf', 'application/pdf', 'precompressed'],
    ['blob.bin', 'application/octet-stream', 'other'],
  ])('%s (%s) -> %s', (name, mime, expected) => {
    expect(classifyFile(name, mime)).toBe(expected)
  })
})

describe('gzip', () => {
  it('round-trips', async () => {
    const data = utf8('log line\n'.repeat(10_000))
    const zipped = await gzip(data)
    expect(zipped.length).toBeLessThan(data.length / 10)
    expect(bytesEqual(await gunzip(zipped), data)).toBe(true)
  })

  it('reports corrupt gzip as an IntegrityError', async () => {
    await expect(gunzip(utf8('definitely not gzip'))).rejects.toBeInstanceOf(IntegrityError)
  })
})

describe('compress', () => {
  it('gzips text-like files and reverses it', async () => {
    const data = utf8(JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({ i, ok: true }))))
    const result = await compress({ data, name: 'rows.json', mime: 'application/json' }, { sendOriginal: false })
    expect(result.compression).toBe('gzip')
    expect(bytesEqual(await decompress(result.stored, 'gzip'), data)).toBe(true)
  })

  it('keeps the original when gzip saves less than 10%', async () => {
    const data = randomBytes(50_000) // incompressible
    const result = await compress({ data, name: 'noise.txt', mime: 'text/plain' }, { sendOriginal: false })
    expect(result.compression).toBe('none')
    expect(result.stored).toBe(data)
  })

  it('never compresses already-compressed or unknown binary formats', async () => {
    const data = new Uint8Array(100_000) // would compress superbly, but must be left alone
    for (const [name, mime] of [['a.zip', 'application/zip'], ['b.mp4', 'video/mp4'], ['c.bin', '']] as const) {
      expect((await compress({ data, name, mime }, { sendOriginal: false })).compression).toBe('none')
    }
  })

  it('re-encodes a large image to WebP, capping the long edge at 2560 px', async () => {
    const codec = mockCodec({ dims: { width: 5120, height: 2880 }, encodedSize: 400_000, webp: true })
    const result = await compress(bigScreenshot, { sendOriginal: false, codec })
    expect(result.compression).toBe('webp')
    expect(result.stored.length).toBe(400_000)
    expect(codec.encode).toHaveBeenCalledWith(expect.any(Blob), { width: 2560, height: 1440 }, 'image/webp', 0.85)
    expect(codec.hasAlpha).not.toHaveBeenCalled()
  })

  it('re-encodes a small file that is wider than 2560 px', async () => {
    const codec = mockCodec({ dims: { width: 4000, height: 1000 }, encodedSize: 10_000, webp: true })
    const data = randomBytes(200_000)
    const result = await compress({ data, name: 'wide.png', mime: 'image/png' }, { sendOriginal: false, codec })
    expect(result.compression).toBe('webp')
  })

  it('leaves small images alone', async () => {
    const codec = mockCodec({ dims: { width: 1296, height: 742 }, encodedSize: 10, webp: true })
    const data = randomBytes(90_000)
    const result = await compress({ data, name: 'shot.png', mime: 'image/png' }, { sendOriginal: false, codec })
    expect(result.compression).toBe('none')
    expect(codec.encode).not.toHaveBeenCalled()
  })

  it('"Send original" skips image re-encoding entirely', async () => {
    const codec = mockCodec({ dims: { width: 5000, height: 5000 }, encodedSize: 10, webp: true })
    const result = await compress(bigScreenshot, { sendOriginal: true, codec })
    expect(result.compression).toBe('none')
    expect(result.stored).toBe(bigScreenshot.data) // the very same bytes, untouched
    expect(codec.dimensions).not.toHaveBeenCalled()
  })

  it('falls back to JPEG when the browser cannot encode WebP (Safari)', async () => {
    const codec = mockCodec({ dims: { width: 3000, height: 2000 }, encodedSize: 500_000, webp: false })
    const result = await compress(bigScreenshot, { sendOriginal: false, codec })
    expect(result.compression).toBe('jpeg')
    expect(codec.hasAlpha).toHaveBeenCalled()
    expect(codec.encode).toHaveBeenLastCalledWith(expect.any(Blob), { width: 2560, height: 1707 }, 'image/jpeg', 0.85)
  })

  it('keeps the original instead of JPEG when the image has transparency', async () => {
    const codec = mockCodec({ dims: { width: 3000, height: 2000 }, encodedSize: 500_000, webp: false, alpha: true })
    const result = await compress(bigScreenshot, { sendOriginal: false, codec })
    expect(result.compression).toBe('none')
  })

  it('skips the alpha check for JPEG sources', async () => {
    const codec = mockCodec({ dims: { width: 4000, height: 3000 }, encodedSize: 500_000, webp: false })
    const photo = { data: randomBytes(IMAGE_SIZE_TRIGGER + 1), name: 'IMG_1.jpg', mime: 'image/jpeg' }
    expect((await compress(photo, { sendOriginal: false, codec })).compression).toBe('jpeg')
    expect(codec.hasAlpha).not.toHaveBeenCalled()
  })

  it('keeps the original when the re-encode saves less than 10%', async () => {
    const codec = mockCodec({ dims: { width: 3000, height: 2000 }, encodedSize: bigScreenshot.data.length, webp: true })
    expect((await compress(bigScreenshot, { sendOriginal: false, codec })).compression).toBe('none')
  })

  it('keeps the original when the image cannot be decoded', async () => {
    const codec = mockCodec({ dims: { width: 1, height: 1 }, encodedSize: 1, webp: true })
    codec.dimensions.mockRejectedValueOnce(new Error('decode failed'))
    expect((await compress(bigScreenshot, { sendOriginal: false, codec })).compression).toBe('none')
  })
})

describe('delivery', () => {
  it('names and types re-encoded images by their new format', () => {
    expect(deliveredFileName('Screenshot 2026.png', 'webp')).toBe('Screenshot 2026.webp')
    expect(deliveredFileName('photo.jpeg', 'jpeg')).toBe('photo.jpg')
    expect(deliveredFileName('noext', 'webp')).toBe('noext.webp')
    expect(deliveredFileName('notes.txt', 'gzip')).toBe('notes.txt')
    expect(deliveredMime('image/png', 'webp')).toBe('image/webp')
    expect(deliveredMime('', 'none')).toBe('application/octet-stream')
  })

  it('fits sizes within the max edge, keeping aspect ratio', () => {
    expect(fitWithin({ width: 1000, height: 500 }, 2560)).toEqual({ width: 1000, height: 500 })
    expect(fitWithin({ width: 1000, height: 8000 }, 2560)).toEqual({ width: 320, height: 2560 })
  })
})
