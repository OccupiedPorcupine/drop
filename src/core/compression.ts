// Compress first, then encrypt (never the other way round: ciphertext
// doesn't compress). Only keep a compressed form that's >= 10% smaller.

import type { Bytes } from './bytes.ts'
import type { Compression } from './envelope.ts'
import { IntegrityError } from './errors.ts'

export const MIN_SAVING = 0.1
export const IMAGE_SIZE_TRIGGER = 1.5 * 1024 * 1024
export const IMAGE_MAX_EDGE = 2560
export const IMAGE_QUALITY = 0.85

export type FileClass = 'image' | 'text' | 'precompressed' | 'other'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp'])

const TEXT_MIMES = new Set([
  'application/json', 'application/xml', 'image/svg+xml', 'application/javascript', 'application/x-javascript',
  'application/ecmascript', 'application/x-sh', 'application/sql', 'application/x-yaml', 'application/yaml',
  'application/toml', 'application/x-ndjson', 'application/ld+json', 'application/graphql',
])

const TEXT_EXTS = new Set([
  // data and markup
  'txt', 'text', 'md', 'markdown', 'rst', 'json', 'jsonl', 'ndjson', 'csv', 'tsv', 'xml', 'svg', 'html', 'htm',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties', 'log', 'tex', 'srt', 'vtt', 'graphql', 'gql',
  'proto', 'diff', 'patch', 'lock',
  // source code
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'astro',
  'py', 'pyi', 'rb', 'php', 'java', 'kt', 'kts', 'scala', 'groovy', 'gradle', 'go', 'rs', 'c', 'h', 'cc', 'cpp',
  'cxx', 'hpp', 'hh', 'cs', 'fs', 'swift', 'm', 'mm', 'dart', 'lua', 'pl', 'pm', 'r', 'jl', 'ex', 'exs', 'erl',
  'hs', 'ml', 'clj', 'elm', 'zig', 'nim', 'sql', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'tf', 'hcl',
  'nix', 'cmake', 'mk', 'dockerfile', 'ipynb',
])

/** Extension-less files that are text by convention. */
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'gemfile', 'procfile', '.gitignore', '.env'])

const PRECOMPRESSED_EXTS = new Set([
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz', 'lz4', '7z', 'rar', 'br', 'jar', 'apk', 'ipa', 'dmg', 'epub',
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac',
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'pdf', 'gif', 'heic', 'heif', 'avif', 'jpg', 'jpeg', 'png', 'webp',
])

function extension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function classifyFile(name: string, mime: string): FileClass {
  const ext = extension(name)
  const type = mime.toLowerCase().split(';')[0]?.trim() ?? ''
  if (IMAGE_MIMES.has(type) || IMAGE_EXTS.has(ext)) return 'image'
  if (type.startsWith('text/') || TEXT_MIMES.has(type) || type.endsWith('+json') || type.endsWith('+xml')) return 'text'
  if (TEXT_EXTS.has(ext) || TEXT_NAMES.has(name.toLowerCase())) return 'text'
  if (PRECOMPRESSED_EXTS.has(ext)) return 'precompressed'
  if (/^(video|audio)\//.test(type) || type === 'application/zip' || type === 'application/pdf') return 'precompressed'
  return 'other'
}

export function worthKeeping(compressedSize: number, originalSize: number): boolean {
  return compressedSize <= originalSize * (1 - MIN_SAVING)
}

// ---------------------------------------------------------------------
// gzip via Compression Streams (built into browsers and Node 18+)
// ---------------------------------------------------------------------

async function pipe(data: Bytes, stream: CompressionStream | DecompressionStream): Promise<Bytes> {
  const out = new Response(new Blob([data]).stream().pipeThrough(stream))
  return new Uint8Array(await out.arrayBuffer())
}

export function gzip(data: Bytes): Promise<Bytes> {
  return pipe(data, new CompressionStream('gzip'))
}

export async function gunzip(data: Bytes): Promise<Bytes> {
  try {
    return await pipe(data, new DecompressionStream('gzip'))
  } catch {
    throw new IntegrityError('Stored gzip data is corrupt')
  }
}

// ---------------------------------------------------------------------
// Images. The codec is injected: the browser one uses canvas, tests mock it.
// ---------------------------------------------------------------------

export type EncodedImageType = 'image/webp' | 'image/jpeg'

export interface ImageSize {
  width: number
  height: number
}

export interface ImageCodec {
  dimensions(image: Blob): Promise<ImageSize>
  /** Resizes and encodes. Returns null if the browser can't produce `type` (it silently falls back to PNG). */
  encode(image: Blob, size: ImageSize, type: EncodedImageType, quality: number): Promise<Blob | null>
  /** Whether any pixel is not fully opaque, checked at `size`. */
  hasAlpha(image: Blob, size: ImageSize): Promise<boolean>
}

export function fitWithin(size: ImageSize, maxEdge: number): ImageSize {
  const long = Math.max(size.width, size.height)
  if (long <= maxEdge) return size
  const scale = maxEdge / long
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
}

export interface CompressInput {
  data: Bytes
  name: string
  mime: string
}

export interface CompressOptions {
  /** Skip image re-encoding ("Send original"). */
  sendOriginal: boolean
  codec?: ImageCodec
}

export interface CompressResult {
  stored: Bytes
  compression: Compression
}

export async function compress(input: CompressInput, options: CompressOptions): Promise<CompressResult> {
  const original: CompressResult = { stored: input.data, compression: 'none' }
  switch (classifyFile(input.name, input.mime)) {
    case 'text': {
      const zipped = await gzip(input.data)
      return worthKeeping(zipped.length, input.data.length) ? { stored: zipped, compression: 'gzip' } : original
    }
    case 'image':
      if (options.sendOriginal || !options.codec) return original
      return (await reencodeImage(input, options.codec)) ?? original
    default:
      return original
  }
}

/**
 * Re-encode only images over 1.5 MB or wider than 2560 px. Prefer WebP;
 * where the browser can't encode WebP (Safari), use JPEG unless the image
 * has transparency. Returns null to keep the original.
 */
async function reencodeImage(input: CompressInput, codec: ImageCodec): Promise<CompressResult | null> {
  const blob = new Blob([input.data], { type: input.mime })
  let size: ImageSize
  try {
    size = await codec.dimensions(blob)
  } catch {
    return null // not decodable here: send as-is
  }
  if (input.data.length <= IMAGE_SIZE_TRIGGER && Math.max(size.width, size.height) <= IMAGE_MAX_EDGE) return null

  const target = fitWithin(size, IMAGE_MAX_EDGE)
  let encoded = await codec.encode(blob, target, 'image/webp', IMAGE_QUALITY)
  let compression: Compression = 'webp'
  if (!encoded) {
    const isJpeg = input.mime === 'image/jpeg' || /\.jpe?g$/i.test(input.name)
    if (!isJpeg && (await codec.hasAlpha(blob, target))) return null
    encoded = await codec.encode(blob, target, 'image/jpeg', IMAGE_QUALITY)
    compression = 'jpeg'
  }
  if (!encoded) return null
  const stored = new Uint8Array(await encoded.arrayBuffer())
  return worthKeeping(stored.length, input.data.length) ? { stored, compression } : null
}

// ---------------------------------------------------------------------
// What the receiving device gets back
// ---------------------------------------------------------------------

/** Reverses compression. For webp/jpeg the re-encoded image is the deliverable. */
export async function decompress(stored: Bytes, compression: Compression): Promise<Bytes> {
  return compression === 'gzip' ? gunzip(stored) : stored
}

export function deliveredMime(mime: string, compression: Compression): string {
  if (compression === 'webp') return 'image/webp'
  if (compression === 'jpeg') return 'image/jpeg'
  return mime || 'application/octet-stream'
}

export function deliveredFileName(fileName: string, compression: Compression): string {
  const newExt = compression === 'webp' ? 'webp' : compression === 'jpeg' ? 'jpg' : null
  if (!newExt) return fileName
  const dot = fileName.lastIndexOf('.')
  return `${dot > 0 ? fileName.slice(0, dot) : fileName}.${newExt}`
}
