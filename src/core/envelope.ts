// Envelopes: the encrypted JSON on each items row, plus encrypted thread
// names. Everything sensitive lives here, never in plaintext columns.

import { context, seal, unseal } from './aead.ts'
import { fromUtf8, utf8, type Bytes } from './bytes.ts'
import { InvalidEnvelopeError } from './errors.ts'

export type Compression = 'none' | 'gzip' | 'webp' | 'jpeg'

export interface TextEnvelope {
  v: 1
  kind: 'text'
  text: string
  deviceLabel: string
}

export interface FileEnvelope {
  v: 1
  kind: 'file'
  deviceLabel: string
  fileName: string
  /** MIME type of the file as sent. */
  mime: string
  originalSize: number
  /** Size after compression, before encryption: what the chunks hold. */
  storedSize: number
  compression: Compression
  /** SHA-256 (hex) of the original file. */
  sha256: string
  /**
   * SHA-256 (hex) of the re-encoded image, for 'webp' and 'jpeg' only.
   * A lossy re-encode can't reproduce the original, so downloads of
   * those are checked against this instead.
   */
  encodedSha256?: string
}

export type Envelope = TextEnvelope | FileEnvelope

export async function sealEnvelope(key: CryptoKey, itemId: string, envelope: Envelope): Promise<Bytes> {
  return seal(key, utf8(JSON.stringify(envelope)), context.itemEnvelope(itemId))
}

/** Decrypts and validates. Throws DecryptError (tampered/wrong item) or InvalidEnvelopeError. */
export async function openEnvelope(key: CryptoKey, itemId: string, sealed: Bytes): Promise<Envelope> {
  const plaintext = await unseal(key, sealed, context.itemEnvelope(itemId))
  let value: unknown
  try {
    value = JSON.parse(fromUtf8(plaintext))
  } catch {
    throw new InvalidEnvelopeError('Envelope is not valid JSON')
  }
  return parseEnvelope(value)
}

export async function sealThreadName(key: CryptoKey, threadId: string, name: string): Promise<Bytes> {
  return seal(key, utf8(name), context.threadName(threadId))
}

export async function openThreadName(key: CryptoKey, threadId: string, sealed: Bytes): Promise<string> {
  return fromUtf8(await unseal(key, sealed, context.threadName(threadId)))
}

// ---------------------------------------------------------------------
// Validation: authenticated doesn't mean well-formed (e.g. a future
// version, or a bug in an older client).
// ---------------------------------------------------------------------

const COMPRESSIONS: readonly Compression[] = ['none', 'gzip', 'webp', 'jpeg']
const SHA256_HEX = /^[0-9a-f]{64}$/

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

export function parseEnvelope(value: unknown): Envelope {
  const bad = (why: string) => new InvalidEnvelopeError(`Invalid envelope: ${why}`)
  if (!isRecord(value)) throw bad('not an object')
  if (value.v !== 1) throw bad('unsupported version')
  if (!isString(value.deviceLabel)) throw bad('deviceLabel')

  if (value.kind === 'text') {
    if (!isString(value.text)) throw bad('text')
    return { v: 1, kind: 'text', text: value.text, deviceLabel: value.deviceLabel }
  }

  if (value.kind === 'file') {
    const { fileName, mime, originalSize, storedSize, compression, sha256, encodedSha256 } = value
    if (!isString(fileName) || fileName.length === 0) throw bad('fileName')
    if (!isString(mime)) throw bad('mime')
    if (!isSize(originalSize) || !isSize(storedSize)) throw bad('sizes')
    if (!isString(compression) || !COMPRESSIONS.includes(compression as Compression)) throw bad('compression')
    if (!isString(sha256) || !SHA256_HEX.test(sha256)) throw bad('sha256')
    const lossy = compression === 'webp' || compression === 'jpeg'
    if (lossy !== (encodedSha256 !== undefined)) throw bad('encodedSha256 must be present exactly for webp/jpeg')
    if (encodedSha256 !== undefined && (!isString(encodedSha256) || !SHA256_HEX.test(encodedSha256))) {
      throw bad('encodedSha256')
    }
    const env: FileEnvelope = {
      v: 1,
      kind: 'file',
      deviceLabel: value.deviceLabel,
      fileName,
      mime,
      originalSize,
      storedSize,
      compression: compression as Compression,
      sha256,
    }
    if (encodedSha256 !== undefined) env.encodedSha256 = encodedSha256
    return env
  }

  throw bad('kind')
}
