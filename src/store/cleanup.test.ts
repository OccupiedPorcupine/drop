import { describe, expect, it } from 'vitest'
import { ORPHAN_MIN_AGE_MS, runCleanup } from './cleanup.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')

function fakeBackend(options: {
  rows: string[]
  expired?: { id: string; chunkCount: number }[]
  stale?: { id: string; chunkCount: number }[]
  chunks: Record<string, { name: string; createdAt: string | null }[]>
  failRemoveFor?: string
}) {
  const rows = new Set(options.rows)
  const chunks = new Map(Object.entries(options.chunks))
  const calls: string[] = []
  return {
    calls,
    rows,
    chunks,
    listExpiredItems: () => Promise.resolve(options.expired ?? []),
    listStaleUploads: () => Promise.resolve(options.stale ?? []),
    removeChunks: (id: string, count: number) => {
      calls.push(`removeChunks ${id} ${count}`)
      if (id === options.failRemoveFor) return Promise.reject(new Error('storage down'))
      chunks.delete(id)
      return Promise.resolve()
    },
    deleteItem: (id: string) => {
      calls.push(`deleteItem ${id}`)
      rows.delete(id)
      return Promise.resolve()
    },
    listItemIds: () => Promise.resolve([...rows]),
    listChunkFolders: () => Promise.resolve([...chunks.keys()].map((itemId) => ({ itemId, createdAt: null }))),
    listChunks: (id: string) => Promise.resolve(chunks.get(id) ?? []),
  }
}

const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()

describe('runCleanup', () => {
  it('removes an expired file’s chunks before its row', async () => {
    const backend = fakeBackend({
      rows: ['old', 'pinned'],
      expired: [{ id: 'old', chunkCount: 2 }],
      chunks: { old: [{ name: '0', createdAt: at(0) }, { name: '1', createdAt: at(0) }], pinned: [{ name: '0', createdAt: at(0) }] },
    })
    const result = await runCleanup(backend, NOW)
    expect(result.expired).toEqual(['old'])
    expect(backend.calls).toEqual(['removeChunks old 2', 'deleteItem old'])
    expect([...backend.rows]).toEqual(['pinned'])
    expect(backend.chunks.has('pinned')).toBe(true)
  })

  it('keeps the row if its chunks could not be removed, to retry next time', async () => {
    const backend = fakeBackend({
      rows: ['old'],
      expired: [{ id: 'old', chunkCount: 1 }],
      chunks: { old: [{ name: '0', createdAt: at(0) }] },
      failRemoveFor: 'old',
    })
    const result = await runCleanup(backend, NOW)
    expect(result.failures).toBe(1)
    expect(backend.rows.has('old')).toBe(true)
  })

  it('removes chunk folders with no row once they are a day old', async () => {
    const backend = fakeBackend({
      rows: ['kept'],
      chunks: {
        kept: [{ name: '0', createdAt: at(ORPHAN_MIN_AGE_MS * 3) }],
        abandoned: [
          { name: '0', createdAt: at(ORPHAN_MIN_AGE_MS + 1000) },
          { name: '2', createdAt: at(ORPHAN_MIN_AGE_MS + 1000) },
        ],
        uploading: [{ name: '0', createdAt: at(60_000) }],
      },
    })
    const result = await runCleanup(backend, NOW)
    expect(result.orphans).toEqual(['abandoned'])
    expect(backend.calls).toEqual(['removeChunks abandoned 3'])
    expect(backend.chunks.has('uploading')).toBe(true)
    expect(backend.chunks.has('kept')).toBe(true)
  })

  it('removes an abandoned upload: its chunks, then its row', async () => {
    const backend = fakeBackend({
      rows: ['half', 'done'],
      stale: [{ id: 'half', chunkCount: 3 }],
      chunks: { half: [{ name: '0', createdAt: at(0) }], done: [{ name: '0', createdAt: at(0) }] },
    })
    const result = await runCleanup(backend, NOW)
    expect(result.stale).toEqual(['half'])
    expect(backend.calls).toEqual(['removeChunks half 3', 'deleteItem half'])
    expect([...backend.rows]).toEqual(['done'])
  })
})
