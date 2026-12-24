import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { changedAreas, fromBroadcast, LIVE_CHECK_MS, pollDue, readCounters, toSignal } from './liveSync.ts'

type Row = Record<string, unknown>

function payload(eventType: 'INSERT' | 'UPDATE' | 'DELETE', row: Row): RealtimePostgresChangesPayload<Row> {
  return {
    eventType,
    schema: 'public',
    table: 'x',
    commit_timestamp: '',
    errors: [],
    new: eventType === 'DELETE' ? {} : row,
    old: eventType === 'DELETE' ? row : {},
  }
}

describe('toSignal', () => {
  it('reads only ids from item and thread events', () => {
    expect(toSignal('items', payload('INSERT', { id: 'a', envelope: '\\x01' }))).toEqual({ table: 'items', op: 'upsert', id: 'a' })
    expect(toSignal('items', payload('UPDATE', { id: 'a', updated_at: '2026-12-23T01:00:00+00:00' }))).toEqual({
      table: 'items',
      op: 'upsert',
      id: 'a',
      updatedAt: '2026-12-23T01:00:00+00:00',
    })
    expect(toSignal('threads', payload('DELETE', { id: 't' }))).toEqual({ table: 'threads', op: 'delete', id: 't' })
  })

  it('maps pins by their composite key', () => {
    expect(toSignal('thread_items', payload('DELETE', { thread_id: 't', item_id: 'i' }))).toEqual({
      table: 'pins',
      op: 'delete',
      threadId: 't',
      itemId: 'i',
    })
  })

  it('falls back to a full catch-up when an event carries no usable id', () => {
    expect(toSignal('items', payload('DELETE', {}))).toEqual({ table: 'all' })
    expect(toSignal('thread_items', payload('INSERT', { thread_id: 't' }))).toEqual({ table: 'all' })
  })

  it('ignores other tables', () => {
    expect(toSignal('vault_meta', payload('UPDATE', { user_id: 'u' }))).toBeNull()
  })
})

describe('pollDue', () => {
  it('polls every tick when not live', () => {
    expect(pollDue(true, 1_000, 1_000)).toBe(true)
  })

  it('still checks the counter now and then while live', () => {
    expect(pollDue(false, 0, LIVE_CHECK_MS - 1)).toBe(false)
    expect(pollDue(false, 0, LIVE_CHECK_MS)).toBe(true)
  })
})

describe('fromBroadcast', () => {
  const itemRow = {
    id: 'i1',
    created_at: '2026-12-23T01:00:00.1+00:00',
    updated_at: '2026-12-23T01:00:00.2+00:00',
    kind: 'text',
    envelope: '\\x01ff',
    chunk_count: 0,
    size_bytes: 0,
    expires_at: null,
    status: 'ready',
  }

  it('carries an item row, envelope still ciphertext', () => {
    const signal = fromBroadcast({ t: 'items', op: 'upsert', id: 'i1', row: itemRow })
    expect(signal).toMatchObject({ table: 'items', op: 'upsert', id: 'i1', row: { id: 'i1', kind: 'text', chunkCount: 0 } })
    expect(signal?.table === 'items' && [...(signal.row?.envelope ?? [])]).toEqual([1, 255])
  })

  it('carries a thread row', () => {
    const signal = fromBroadcast({
      t: 'threads',
      op: 'upsert',
      id: 't1',
      row: { id: 't1', created_at: '2026-12-23T01:00:00+00:00', name_envelope: '\\x02' },
    })
    expect(signal).toMatchObject({ table: 'threads', id: 't1', row: { id: 't1' } })
  })

  it('falls back to id only (refetch) when the row is missing or malformed', () => {
    expect(fromBroadcast({ t: 'items', op: 'upsert', id: 'i1' })).toEqual({ table: 'items', op: 'upsert', id: 'i1' })
    expect(fromBroadcast({ t: 'items', op: 'upsert', id: 'i1', row: { ...itemRow, envelope: 'nothex' } })).toEqual({
      table: 'items',
      op: 'upsert',
      id: 'i1',
    })
    expect(fromBroadcast({ t: 'items', op: 'upsert', id: 'i1', row: { ...itemRow, kind: 'virus' } })).toEqual({
      table: 'items',
      op: 'upsert',
      id: 'i1',
    })
    expect(fromBroadcast({ t: 'items', op: 'upsert', id: 'i1', row: { ...itemRow, status: 'maybe' } })).toEqual({
      table: 'items',
      op: 'upsert',
      id: 'i1',
    })
    // A row for a different id than the signal's is not used.
    expect(fromBroadcast({ t: 'items', op: 'upsert', id: 'other', row: itemRow })).toEqual({
      table: 'items',
      op: 'upsert',
      id: 'other',
    })
    expect(fromBroadcast({ t: 'threads', op: 'upsert', id: 't1', row: { id: 't1' } })).toEqual({
      table: 'threads',
      op: 'upsert',
      id: 't1',
    })
  })

  it('sends deletes and pins by id', () => {
    expect(fromBroadcast({ t: 'items', op: 'delete', id: 'i1' })).toEqual({ table: 'items', op: 'delete', id: 'i1' })
    expect(fromBroadcast({ t: 'thread_items', op: 'delete', thread_id: 't', item_id: 'i' })).toEqual({
      table: 'pins',
      op: 'delete',
      threadId: 't',
      itemId: 'i',
    })
  })

  it('catches up on anything it cannot place, and ignores junk', () => {
    expect(fromBroadcast({ t: 'items', op: 'upsert' })).toEqual({ table: 'all' })
    expect(fromBroadcast({ t: 'thread_items', op: 'upsert', thread_id: 't' })).toEqual({ table: 'all' })
    expect(fromBroadcast({ t: 'vault_meta', op: 'upsert' })).toBeNull()
    expect(fromBroadcast({ t: 'items', op: 'explode', id: 'i1' })).toBeNull()
    expect(fromBroadcast('nope')).toBeNull()
    expect(fromBroadcast(null)).toBeNull()
  })
})

describe('changedAreas', () => {
  const at = (version: number, items: number, threads: number, meta: number) => ({ version, items, threads, meta })

  it('is null when nothing moved', () => {
    expect(changedAreas(at(5, 3, 1, 1), at(5, 3, 1, 1))).toBeNull()
  })

  it('names only the areas that moved', () => {
    expect(changedAreas(at(5, 3, 1, 1), at(6, 4, 1, 1))).toEqual({ items: true, threads: false, meta: false })
    expect(changedAreas(at(5, 3, 1, 1), at(7, 3, 2, 2))).toEqual({ items: false, threads: true, meta: true })
  })

  it('falls back to everything without per-area counters (before the migration)', () => {
    expect(changedAreas({ version: 5 }, { version: 6 })).toEqual({ items: true, threads: true, meta: true })
    expect(changedAreas({ version: 5 }, at(6, 1, 0, 0))).toEqual({ items: true, threads: true, meta: true })
  })

  it('falls back to everything if the total moved but no area did', () => {
    expect(changedAreas(at(5, 3, 1, 1), at(6, 3, 1, 1))).toEqual({ items: true, threads: true, meta: true })
  })
})

describe('readCounters', () => {
  it('reads the counters, with or without the per-area columns', () => {
    expect(readCounters({ version: 9, items_version: 4, threads_version: 3, meta_version: 2 })).toEqual(at(9, 4, 3, 2))
    expect(readCounters({ version: 9 })).toEqual({ version: 9, items: undefined, threads: undefined, meta: undefined })
    expect(readCounters(null)).toEqual({ version: 0 })
  })
  const at = (version: number, items: number, threads: number, meta: number) => ({ version, items, threads, meta })
})
