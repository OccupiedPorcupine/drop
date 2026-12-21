// Files end to end: read -> hash -> compress -> split into 8 MiB chunks ->
// encrypt each (AAD binds item id, index and count) -> upload. And back:
// download -> decrypt each -> reassemble -> decompress -> verify SHA-256.
//
// Storage access is injected (ChunkUploader / ChunkDownloader), so this
// module knows nothing about Supabase.

import { SEAL_OVERHEAD, context, seal, unseal } from './aead.ts'
import { sha256Hex, type Bytes } from './bytes.ts'
import { compress, decompress, deliveredFileName, deliveredMime, type ImageCodec } from './compression.ts'
import type { FileEnvelope } from './envelope.ts'
import { FileTooLargeError, IntegrityError } from './errors.ts'
import { runPool, throwIfAborted, withRetry, type RetryOptions } from './pool.ts'

export const CHUNK_SIZE = 8 * 1024 * 1024
export const MAX_FILE_SIZE = 400 * 1024 * 1024
export const TRANSFER_CONCURRENCY = 3

/** An empty file still gets one (empty) chunk, so every file has >= 1. */
export function chunkCountFor(storedSize: number): number {
  return Math.max(1, Math.ceil(storedSize / CHUNK_SIZE))
}

/** Ciphertext bytes in storage for a given stored size: the items.size_bytes value. */
export function encryptedSizeFor(storedSize: number): number {
  return storedSize + chunkCountFor(storedSize) * SEAL_OVERHEAD
}

// ---------------------------------------------------------------------
// Prepare (compress + hash), no network
// ---------------------------------------------------------------------

export interface FileLike {
  name: string
  type: string
  size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface PreparedFile {
  envelope: FileEnvelope
  /** Compressed plaintext; what gets chunked and encrypted. */
  stored: Bytes
  chunkCount: number
  /** Total ciphertext size, for items.size_bytes and the storage meter. */
  encryptedSize: number
}

export async function prepareFile(
  file: FileLike,
  options: { deviceLabel: string; sendOriginal: boolean; codec?: ImageCodec },
): Promise<PreparedFile> {
  if (file.size > MAX_FILE_SIZE) throw new FileTooLargeError('Files can be at most 400 MB')
  const data: Bytes = new Uint8Array(await file.arrayBuffer())
  const sha256 = await sha256Hex(data)
  const mime = file.type || 'application/octet-stream'
  const { stored, compression } = await compress(
    { data, name: file.name, mime },
    { sendOriginal: options.sendOriginal, ...(options.codec ? { codec: options.codec } : {}) },
  )
  const envelope: FileEnvelope = {
    v: 1,
    kind: 'file',
    deviceLabel: options.deviceLabel,
    fileName: file.name || 'untitled',
    mime,
    originalSize: data.length,
    storedSize: stored.length,
    compression,
    sha256,
  }
  if (compression === 'webp' || compression === 'jpeg') envelope.encodedSha256 = await sha256Hex(stored)
  return { envelope, stored, chunkCount: chunkCountFor(stored.length), encryptedSize: encryptedSizeFor(stored.length) }
}

// ---------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------

export type ChunkUploader = (index: number, ciphertext: Bytes, signal: AbortSignal) => Promise<void>
export type ChunkDownloader = (index: number, signal: AbortSignal) => Promise<Bytes>

export interface TransferOptions {
  signal?: AbortSignal
  /** Plaintext bytes done so far, of `total`. Called after each chunk. */
  onProgress?: (done: number, total: number) => void
  concurrency?: number
  retry?: RetryOptions
}

/** Encrypts lazily, one chunk per worker, so at most `concurrency` chunks are in memory. */
export async function uploadChunks(
  key: CryptoKey,
  itemId: string,
  prepared: PreparedFile,
  upload: ChunkUploader,
  options: TransferOptions = {},
): Promise<void> {
  const { stored, chunkCount } = prepared
  let done = 0
  options.onProgress?.(0, stored.length)
  await runPool(
    chunkCount,
    options.concurrency ?? TRANSFER_CONCURRENCY,
    async (index, signal) => {
      const plain = stored.subarray(index * CHUNK_SIZE, Math.min((index + 1) * CHUNK_SIZE, stored.length))
      const ciphertext = await seal(key, plain, context.chunk(itemId, index, chunkCount))
      await withRetry(() => upload(index, ciphertext, signal), signal, options.retry)
      done += plain.length
      options.onProgress?.(done, stored.length)
    },
    options.signal,
  )
}

// ---------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------

export interface DownloadedFile {
  bytes: Bytes
  fileName: string
  mime: string
}

/**
 * Fetches and decrypts every chunk, reassembles, decompresses and checks
 * the SHA-256. Throws DecryptError (tampered/reordered chunk) or
 * IntegrityError (wrong sizes or hash); never returns unverified bytes.
 */
export async function downloadFile(
  key: CryptoKey,
  itemId: string,
  chunkCount: number,
  envelope: FileEnvelope,
  download: ChunkDownloader,
  options: TransferOptions = {},
): Promise<DownloadedFile> {
  // chunk_count is a plaintext column; the envelope's storedSize is authenticated.
  if (chunkCount !== chunkCountFor(envelope.storedSize)) {
    throw new IntegrityError('Chunk count does not match the envelope')
  }
  const stored: Bytes = new Uint8Array(envelope.storedSize)
  let done = 0
  options.onProgress?.(0, stored.length)
  await runPool(
    chunkCount,
    options.concurrency ?? TRANSFER_CONCURRENCY,
    async (index, signal) => {
      const ciphertext = await withRetry(() => download(index, signal), signal, options.retry)
      throwIfAborted(signal)
      const plain = await unseal(key, ciphertext, context.chunk(itemId, index, chunkCount))
      const expected = Math.min(CHUNK_SIZE, envelope.storedSize - index * CHUNK_SIZE)
      if (plain.length !== expected) throw new IntegrityError(`Chunk ${index} has the wrong size`)
      stored.set(plain, index * CHUNK_SIZE)
      done += plain.length
      options.onProgress?.(done, stored.length)
    },
    options.signal,
  )
  return {
    bytes: await finishDownload(stored, envelope),
    fileName: deliveredFileName(envelope.fileName, envelope.compression),
    mime: deliveredMime(envelope.mime, envelope.compression),
  }
}

/** Decompresses reassembled bytes and verifies them against the envelope's hash. */
export async function finishDownload(stored: Bytes, envelope: FileEnvelope): Promise<Bytes> {
  if (stored.length !== envelope.storedSize) throw new IntegrityError('Reassembled size does not match')
  const delivered = await decompress(stored, envelope.compression)
  const lossy = envelope.compression === 'webp' || envelope.compression === 'jpeg'
  if (!lossy && delivered.length !== envelope.originalSize) throw new IntegrityError('File size does not match')
  const expected = lossy ? envelope.encodedSha256 : envelope.sha256
  if (!expected || (await sha256Hex(delivered)) !== expected) throw new IntegrityError('SHA-256 does not match')
  return delivered
}
