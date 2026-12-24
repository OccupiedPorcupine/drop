// Retention cleanup, run from the browser on unlock and every 6 hours.
// There's no server cron and no service key, so whichever device is open
// does it. Chunks go first, through the Storage API (deleting rows from
// storage.objects in SQL would leave the files behind), then the row.

import type { Backend } from '../backend/types.ts'

export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000
/** Chunk folders with no row are only removed once this old: they may be an upload in progress. */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000

export interface CleanupResult {
  expired: string[]
  /** Uploads abandoned mid-way: row and chunks removed. */
  stale: string[]
  orphans: string[]
  failures: number
}

type CleanupBackend = Pick<
  Backend,
  'listExpiredItems' | 'listStaleUploads' | 'removeChunks' | 'deleteItem' | 'listItemIds' | 'listChunkFolders' | 'listChunks'
>

export async function runCleanup(backend: CleanupBackend, now = Date.now()): Promise<CleanupResult> {
  const result: CleanupResult = { expired: [], stale: [], orphans: [], failures: 0 }

  const removeItem = async (item: { id: string; chunkCount: number }, into: string[]) => {
    try {
      await backend.removeChunks(item.id, item.chunkCount)
      await backend.deleteItem(item.id)
      into.push(item.id)
    } catch {
      // Leave it for the next run: the row still points at whatever is left.
      result.failures++
    }
  }

  // 1. Expired files (judged by the server's clock).
  for (const item of await backend.listExpiredItems()) await removeItem(item, result.expired)

  // 2. Uploads whose row was written but never finished: the sender
  //    touches it every 5 minutes, so 30 minutes untouched means gone.
  //    Some chunks may never have been written; removing them is harmless.
  for (const item of await backend.listStaleUploads()) await removeItem(item, result.stale)

  // 3. Orphaned chunk folders with no row at all: an upload from before
  //    rows were written first, or one whose row was deleted while its
  //    chunks were still going up. Only once they're a day old.
  const [ids, folders] = await Promise.all([backend.listItemIds(), backend.listChunkFolders()])
  const known = new Set(ids)
  for (const folder of folders) {
    if (known.has(folder.itemId)) continue
    try {
      const chunks = await backend.listChunks(folder.itemId)
      const newest = Math.max(0, ...chunks.map((c) => (c.createdAt ? Date.parse(c.createdAt) : now)))
      if (chunks.length > 0 && now - newest < ORPHAN_MIN_AGE_MS) continue
      const indexes = chunks.map((c) => Number(c.name)).filter((n) => Number.isInteger(n) && n >= 0)
      const count = indexes.length ? Math.max(...indexes) + 1 : 0
      if (count > 0) await backend.removeChunks(folder.itemId, count)
      result.orphans.push(folder.itemId)
    } catch {
      result.failures++
    }
  }

  return result
}
