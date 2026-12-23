import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { LIVE_CHECK_MS, pollDue, toSignal } from './liveSync.ts'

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
    expect(toSignal('items', payload('UPDATE', { id: 'a' }))).toEqual({ table: 'items', op: 'upsert', id: 'a' })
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
