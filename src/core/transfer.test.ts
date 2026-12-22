import { describe, expect, it, vi } from 'vitest'
import { SEAL_OVERHEAD } from './aead.ts'
import { bytesEqual, sha256Hex, utf8, type Bytes } from './bytes.ts'
import type { ImageCodec } from './compression.ts'
import { openEnvelope, sealEnvelope } from './envelope.ts'
import { CancelledError, DecryptError, FileTooLargeError, IntegrityError } from './errors.ts'
import { runPool, withRetry } from './pool.ts'
import { flipByte, randomData, testKey } from './test-helpers.ts'
import {
  CHUNK_SIZE,
  downloadFile,
  finishDownload,
  prepareFile,
  uploadChunks,
  type ChunkDownloader,
  type ChunkUploader,
} from './transfer.ts'

const ITEM = '7d1e4c0a-3b8f-4f8e-b0a1-5c2d9e6f7a81'
const noSleep = { sleep: () => Promise.resolve() }

/** In-memory stand-in for the storage bucket. */
function memoryStore() {
  const objects = new Map<number, Bytes>()
  const upload: ChunkUploader = (index, data) => {
    objects.set(index, data)
    return Promise.resolve()
  }
  const download: ChunkDownloader = (index) => {
    const data = objects.get(index)
    return data ? Promise.resolve(data) : Promise.reject(new Error(`missing chunk ${index}`))
  }
  return { objects, upload, download }
}

function fileOf(data: Bytes, name: string, type: string): File {
  return new File([data], name, { type })
}

async function roundTrip(file: File, opts: { codec?: ImageCodec; sendOriginal?: boolean } = {}) {
  const key = await testKey()
  const store = memoryStore()
  const prepared = await prepareFile(file, { deviceLabel: 'Mac', sendOriginal: opts.sendOriginal ?? false, ...opts })
  await uploadChunks(key, ITEM, prepared, store.upload)
  const result = await downloadFile(key, ITEM, prepared.chunkCount, prepared.envelope, store.download)
  return { key, store, prepared, result }
}

describe('round trips', () => {
  it('a 20 MB random binary file across several chunks', async () => {
    const data = randomData(20 * 1024 * 1024)
    const { prepared, result, store } = await roundTrip(fileOf(data, 'disk.img', 'application/octet-stream'))
    expect(prepared.chunkCount).toBe(3)
    expect(prepared.envelope).toMatchObject({ compression: 'none', originalSize: data.length, storedSize: data.length })
    expect(prepared.envelope.sha256).toBe(await sha256Hex(data))
    // Every stored object is ciphertext of exactly chunk + overhead bytes.
    expect(store.objects.get(0)?.length).toBe(CHUNK_SIZE + SEAL_OVERHEAD)
    expect(store.objects.get(2)?.length).toBe(data.length - 2 * CHUNK_SIZE + SEAL_OVERHEAD)
    expect(prepared.encryptedSize).toBe(data.length + 3 * SEAL_OVERHEAD)
    expect(bytesEqual(result.bytes, data)).toBe(true)
    expect(result).toMatchObject({ fileName: 'disk.img', mime: 'application/octet-stream' })
  })

  it('a gzipped text file', async () => {
    const data = utf8('2026-12-21 INFO request ok\n'.repeat(50_000))
    const { prepared, result } = await roundTrip(fileOf(data, 'server.log', 'text/plain'))
    expect(prepared.envelope.compression).toBe('gzip')
    expect(prepared.envelope.storedSize).toBeLessThan(data.length / 10)
    expect(bytesEqual(result.bytes, data)).toBe(true)
    expect(result.fileName).toBe('server.log')
  })

  it('the WebP path (mock canvas): delivers the re-encoded image as .webp', async () => {
    const webp = randomData(300_000)
    const codec: ImageCodec = {
      dimensions: () => Promise.resolve({ width: 3840, height: 2160 }),
      encode: (_i, _s, type) => Promise.resolve(type === 'image/webp' ? new Blob([webp], { type }) : null),
      hasAlpha: () => Promise.resolve(false),
    }
    const png = randomData(4 * 1024 * 1024)
    const { prepared, result } = await roundTrip(fileOf(png, 'Screenshot.png', 'image/png'), { codec })
    expect(prepared.envelope).toMatchObject({ compression: 'webp', mime: 'image/png', originalSize: png.length })
    expect(prepared.envelope.sha256).toBe(await sha256Hex(png))
    expect(prepared.envelope.encodedSha256).toBe(await sha256Hex(webp))
    expect(bytesEqual(result.bytes, webp)).toBe(true)
    expect(result).toMatchObject({ fileName: 'Screenshot.webp', mime: 'image/webp' })
  })

  it('"Send original" keeps a large image byte-for-byte', async () => {
    const codec: ImageCodec = {
      dimensions: () => Promise.resolve({ width: 3840, height: 2160 }),
      encode: () => Promise.resolve(new Blob([new Uint8Array(10)])),
      hasAlpha: () => Promise.resolve(false),
    }
    const png = randomData(4 * 1024 * 1024)
    const { prepared, result } = await roundTrip(fileOf(png, 'Screenshot.png', 'image/png'), { codec, sendOriginal: true })
    expect(prepared.envelope.compression).toBe('none')
    expect(bytesEqual(result.bytes, png)).toBe(true)
    expect(result.fileName).toBe('Screenshot.png')
  })

  it('an empty file', async () => {
    const { prepared, result } = await roundTrip(fileOf(new Uint8Array(0), 'empty.bin', ''))
    expect(prepared.chunkCount).toBe(1)
    expect(result.bytes.length).toBe(0)
  })

  it('the envelope of an uploaded file survives sealing', async () => {
    const { key, prepared } = await roundTrip(fileOf(randomData(1000), 'a.bin', ''))
    const sealed = await sealEnvelope(key, ITEM, prepared.envelope)
    expect(await openEnvelope(key, ITEM, sealed)).toEqual(prepared.envelope)
  })
})

describe('tampering', () => {
  async function uploaded() {
    const key = await testKey()
    const store = memoryStore()
    const prepared = await prepareFile(fileOf(randomData(20 * 1024 * 1024), 'x.bin', ''), {
      deviceLabel: 'Mac',
      sendOriginal: false,
    })
    await uploadChunks(key, ITEM, prepared, store.upload)
    const fetch = () => downloadFile(key, ITEM, prepared.chunkCount, prepared.envelope, store.download, { retry: { attempts: 1 } })
    return { key, store, prepared, fetch }
  }

  it('a flipped byte in any chunk fails decryption', async () => {
    const { store, fetch } = await uploaded()
    for (const index of [0, 1, 2]) {
      const original = store.objects.get(index)!
      for (const position of [0, 5, 20, original.length - 1]) {
        store.objects.set(index, flipByte(original, position))
        await expect(fetch()).rejects.toBeInstanceOf(DecryptError)
      }
      store.objects.set(index, original)
    }
    await expect(fetch()).resolves.toBeDefined() // and the untouched file still downloads
  })

  it('swapping two chunks fails the AAD check', async () => {
    const { store, fetch } = await uploaded()
    const [a, b] = [store.objects.get(0)!, store.objects.get(1)!]
    store.objects.set(0, b)
    store.objects.set(1, a)
    await expect(fetch()).rejects.toBeInstanceOf(DecryptError)
  })

  it('a chunk from another item fails the AAD check', async () => {
    const { key, store, prepared } = await uploaded()
    await expect(
      downloadFile(key, 'another-item', prepared.chunkCount, prepared.envelope, store.download),
    ).rejects.toBeInstanceOf(DecryptError)
  })

  it('a tampered chunk_count is caught before downloading', async () => {
    const { key, store, prepared } = await uploaded()
    await expect(downloadFile(key, ITEM, 2, prepared.envelope, store.download)).rejects.toBeInstanceOf(IntegrityError)
  })

  it('the SHA-256 check catches a corrupted reassembly', async () => {
    const data = randomData(3 * 1024)
    const { prepared } = await roundTrip(fileOf(data, 'a.bin', ''))
    // Same bytes, wrong order: as if reassembly put chunks in the wrong place.
    const misassembled = new Uint8Array(data.length)
    misassembled.set(data.subarray(1024), 0)
    misassembled.set(data.subarray(0, 1024), data.length - 1024)
    await expect(finishDownload(misassembled, prepared.envelope)).rejects.toThrow(/SHA-256/)
    await expect(finishDownload(data, prepared.envelope)).resolves.toBeDefined()
  })

  it('a corrupted gzip reassembly is reported, never returned', async () => {
    const data = utf8('line\n'.repeat(10_000))
    const { prepared } = await roundTrip(fileOf(data, 'a.txt', 'text/plain'))
    const garbage = new Uint8Array(prepared.envelope.storedSize).fill(7)
    await expect(finishDownload(garbage, prepared.envelope)).rejects.toBeInstanceOf(IntegrityError)
  })
})

describe('upload behaviour', () => {
  it('refuses files over 400 MB before reading them', async () => {
    const arrayBuffer = vi.fn()
    const huge = { name: 'big.iso', type: '', size: 400 * 1024 * 1024 + 1, arrayBuffer }
    await expect(prepareFile(huge, { deviceLabel: 'Mac', sendOriginal: false })).rejects.toBeInstanceOf(FileTooLargeError)
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('reports monotonic progress up to the total', async () => {
    const key = await testKey()
    const prepared = await prepareFile(fileOf(randomData(20 * 1024 * 1024), 'x.bin', ''), {
      deviceLabel: 'Mac',
      sendOriginal: false,
    })
    const seen: number[] = []
    await uploadChunks(key, ITEM, prepared, memoryStore().upload, { onProgress: (done) => seen.push(done) })
    expect(seen[0]).toBe(0)
    expect(seen.at(-1)).toBe(20 * 1024 * 1024)
    expect([...seen].sort((a, b) => a - b)).toEqual(seen)
  })

  it('retries a flaky upload and succeeds', async () => {
    const key = await testKey()
    const store = memoryStore()
    const prepared = await prepareFile(fileOf(randomData(10_000), 'x.bin', ''), { deviceLabel: 'Mac', sendOriginal: false })
    let failures = 2
    const flaky: ChunkUploader = (i, d, s) => (failures-- > 0 ? Promise.reject(new Error('503')) : store.upload(i, d, s))
    await uploadChunks(key, ITEM, prepared, flaky, { retry: noSleep })
    const result = await downloadFile(key, ITEM, prepared.chunkCount, prepared.envelope, store.download)
    expect(result.bytes.length).toBe(10_000)
  })

  it('cancel stops the transfer with CancelledError', async () => {
    const key = await testKey()
    const prepared = await prepareFile(fileOf(randomData(40 * 1024 * 1024), 'x.bin', ''), {
      deviceLabel: 'Mac',
      sendOriginal: false,
    })
    const controller = new AbortController()
    let started = 0
    const slow: ChunkUploader = (_i, _d, signal) => {
      started++
      if (started === 2) controller.abort()
      return new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 50)
        signal.addEventListener('abort', () => {
          clearTimeout(t)
          reject(new Error('aborted'))
        })
      })
    }
    await expect(uploadChunks(key, ITEM, prepared, slow, { signal: controller.signal })).rejects.toBeInstanceOf(
      CancelledError,
    )
    expect(started).toBeLessThan(prepared.chunkCount)
  })
})

describe('pool and retry', () => {
  it('never runs more than the concurrency limit at once', async () => {
    let inFlight = 0
    let peak = 0
    const done: number[] = []
    await runPool(10, 3, async (i) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      done.push(i)
    })
    expect(peak).toBe(3)
    expect(done.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('stops after the first failure and rethrows it', async () => {
    const started: number[] = []
    await expect(
      runPool(10, 2, (i) => {
        started.push(i)
        return i === 1 ? Promise.reject(new Error('boom')) : new Promise((r) => setTimeout(r, 5))
      }),
    ).rejects.toThrow('boom')
    expect(started.length).toBeLessThan(10)
  })

  it('backs off exponentially, and gives up after the last attempt', async () => {
    const delays: number[] = []
    const sleep = (ms: number) => {
      delays.push(ms)
      return Promise.resolve()
    }
    const fn = vi.fn(() => Promise.reject(new Error('down')))
    await expect(withRetry(fn, undefined, { attempts: 4, baseDelayMs: 100, sleep })).rejects.toThrow('down')
    expect(fn).toHaveBeenCalledTimes(4)
    expect(delays).toHaveLength(3)
    delays.forEach((d, i) => {
      expect(d).toBeGreaterThanOrEqual(50 * 2 ** i)
      expect(d).toBeLessThanOrEqual(100 * 2 ** i)
    })
  })

  it('does not retry errors marked non-retryable', async () => {
    const fn = vi.fn(() => Promise.reject(new Error('403')))
    await expect(withRetry(fn, undefined, { isRetryable: () => false, ...noSleep })).rejects.toThrow('403')
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
