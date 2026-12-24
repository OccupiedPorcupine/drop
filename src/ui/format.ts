import type { FileEnvelope } from '../core/envelope.ts'

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** "14:05" today, "Mon 14:05" this week, else "3 Dec" / "3 Dec 2025". */
export function formatTimestamp(ms: number, now = Date.now()): string {
  const date = new Date(ms)
  const today = new Date(now)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === today.toDateString()) return time
  const ageDays = (now - ms) / 86_400_000
  if (ageDays < 6) return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  })
}

/** "Expires in 29 days" / "in 5 hours" / "in 12 minutes" / "Expiring now". */
export function formatExpiry(expiresAt: number, now = Date.now()): string {
  const ms = expiresAt - now
  if (ms <= 60_000) return 'Expiring now'
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `Expires in ${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.round(ms / 3_600_000)
  if (hours < 48) return `Expires in ${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.round(ms / 86_400_000)
  return `Expires in ${days} days`
}

/** Percentage saved by compression, or null when nothing was compressed. */
export function compressionSaving(file: FileEnvelope): number | null {
  if (file.compression === 'none' || file.originalSize === 0) return null
  // Floor, so 99.6% reads "99%", never "100% smaller".
  return Math.floor((1 - file.storedSize / file.originalSize) * 100)
}

const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'])

export function isInlineImage(mime: string): boolean {
  return INLINE_IMAGE_TYPES.has(mime.toLowerCase())
}

/**
 * Pasted code without ``` fences would be mangled by markdown (indents
 * lost, `*` turned into emphasis). Heuristic: several lines, and a good
 * share of them indented or ending like code.
 */
export function looksLikeCode(text: string): boolean {
  if (text.includes('```')) return false
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  if (lines.length < 3) return false
  const codeish = lines.filter(
    (l) => /^( {2,}|\t)/.test(l) || /[;{}()[\]]\s*$/.test(l) || /^\s*(\/\/|#include|import |def |fn |func |<\/?\w)/.test(l),
  ).length
  const prose = lines.filter((l) => /^\s*([-*+]|\d+\.)\s/.test(l) || /^#{1,6}\s/.test(l)).length
  return codeish / lines.length >= 0.5 && prose / lines.length < 0.3
}

/** Wraps text in a fence that can't be closed by anything inside it. */
export function fenceAsCode(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

/** "2 days", "3 hours", "90 minutes". */
export function describeMinutes(minutes: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  if (minutes % 1440 === 0) return plural(minutes / 1440, 'day')
  if (minutes % 60 === 0) return plural(minutes / 60, 'hour')
  return plural(minutes, 'minute')
}
