// Live updates: Supabase Realtime postgres_changes when the websocket
// works, polling the sync_state counter every 2 s when it doesn't (and
// every 15 s while Live, as a backstop). The socket is replaced whenever
// it may be silently dead: after sleep, a bfcache restore, a frozen tab
// or a failed heartbeat.
//
// Two streams arrive for each change:
// - a broadcast from a database trigger on the private topic 'user:<uid>'
//   with the changed row itself (envelope still ciphertext), so the
//   receiver skips the refetch;
// - postgres_changes, id-only signals the store refetches by id.
// Whichever arrives first wins; the store skips the other by id + updated_at.

import { REALTIME_SUBSCRIBE_STATES, type RealtimeChannel, type RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { traceSignal } from '../debug/timing.ts'
import { Health, WakeDetector } from './health.ts'
import { fromBytea } from '../core/bytes.ts'
import type { DropSupabase } from './supabase.ts'
import { toItem, type ItemsRow } from './supabaseBackend.ts'
import { ALL_AREAS, type ChangeSignal, type ConnectionStatus, type ItemRow, type SyncAreas, type ThreadRow } from './types.ts'

export const POLL_INTERVAL_MS = 2_000
/** While Live, still check the counter this often, in case the socket is up but silent. */
export const LIVE_CHECK_MS = 15_000
const POLL_BACKOFF_MS = 5_000
const TICK_MS = 1_000
/** Focus and visibility often fire together; one catch-up per this window is plenty. */
const NUDGE_MIN_MS = 1_000

type Row = Record<string, unknown>

/** Whether the counter should be read now: every tick while polling, every LIVE_CHECK_MS while Live. */
export function pollDue(shouldPoll: boolean, lastPollAt: number, now: number): boolean {
  return shouldPoll || now - lastPollAt >= LIVE_CHECK_MS
}

/** sync_state as polled. The per-area counters are missing before the sync_areas migration. */
export interface Counters {
  version: number
  items?: number
  threads?: number
  meta?: number
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

export function readCounters(row: Record<string, unknown> | null): Counters {
  if (!row) return { version: 0 }
  return { version: num(row.version) ?? 0, items: num(row.items_version), threads: num(row.threads_version), meta: num(row.meta_version) }
}

/** Which areas moved between two polls; null when nothing did. Without per-area counters, everything. */
export function changedAreas(prev: Counters, next: Counters): SyncAreas | null {
  if (prev.version === next.version) return null
  const known = [prev.items, prev.threads, prev.meta, next.items, next.threads, next.meta].every((v) => v !== undefined)
  if (!known) return ALL_AREAS
  const areas = { items: prev.items !== next.items, threads: prev.threads !== next.threads, meta: prev.meta !== next.meta }
  return areas.items || areas.threads || areas.meta ? areas : ALL_AREAS
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Maps a postgres_changes payload to a signal. Only ids (and updated_at, to skip what we have) are read. */
export function toSignal(table: string, payload: RealtimePostgresChangesPayload<Row>): ChangeSignal | null {
  const op = payload.eventType === 'DELETE' ? 'delete' : 'upsert'
  const row: Row = op === 'delete' ? payload.old : payload.new
  if (table === 'items') {
    const id = str(row.id)
    const updatedAt = op === 'upsert' ? str(row.updated_at) : null
    if (!id) return { table: 'all' }
    return updatedAt ? { table, op, id, updatedAt } : { table, op, id }
  }
  if (table === 'threads') {
    const id = str(row.id)
    return id ? { table, op, id } : { table: 'all' }
  }
  if (table === 'thread_items') {
    const threadId = str(row.thread_id)
    const itemId = str(row.item_id)
    return threadId && itemId ? { table: 'pins', op, threadId, itemId } : { table: 'all' }
  }
  return null
}

function parseItemRow(value: unknown, id: string): ItemRow | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  try {
    const row = toItem(value as ItemsRow)
    const ok =
      row.id === id &&
      typeof row.createdAt === 'string' &&
      typeof row.updatedAt === 'string' &&
      Number.isInteger(row.chunkCount) &&
      Number.isFinite(row.sizeBytes) &&
      (row.expiresAt === null || typeof row.expiresAt === 'string')
    return ok ? row : undefined
  } catch {
    return undefined
  }
}

function parseThreadRow(value: unknown, id: string): ThreadRow | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Row
  const createdAt = str(raw.created_at)
  const nameEnvelope = str(raw.name_envelope)
  if (raw.id !== id || !createdAt || !nameEnvelope) return undefined
  try {
    return { id, createdAt, nameEnvelope: fromBytea(nameEnvelope) }
  } catch {
    return undefined
  }
}

/**
 * Maps a broadcast from the database trigger (see the broadcast_rows
 * migration) to a signal. A missing or malformed row degrades to an
 * id-only signal, which the store refetches.
 */
export function fromBroadcast(payload: unknown): ChangeSignal | null {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as Row
  const op = p.op === 'delete' ? 'delete' : p.op === 'upsert' ? 'upsert' : null
  if (!op) return null
  if (p.t === 'items' || p.t === 'threads') {
    const id = str(p.id)
    if (!id) return { table: 'all' }
    if (op === 'delete') return { table: p.t, op, id }
    if (p.t === 'items') {
      const row = parseItemRow(p.row, id)
      return row ? { table: 'items', op, id, row } : { table: 'items', op, id }
    }
    const row = parseThreadRow(p.row, id)
    return row ? { table: 'threads', op, id, row } : { table: 'threads', op, id }
  }
  if (p.t === 'thread_items') {
    const threadId = str(p.thread_id)
    const itemId = str(p.item_id)
    return threadId && itemId ? { table: 'pins', op, threadId, itemId } : { table: 'all' }
  }
  return null
}

export class LiveSync {
  private readonly supabase: DropSupabase
  private readonly userId: string
  private current: ConnectionStatus = 'polling'

  constructor(supabase: DropSupabase, userId: string) {
    this.supabase = supabase
    this.userId = userId
  }

  status(): ConnectionStatus {
    return this.current
  }

  subscribe(onChange: (signal: ChangeSignal) => void, onStatus: (status: ConnectionStatus) => void): () => void {
    let stopped = false
    const health = new Health(Date.now())
    let pollFailing = !navigator.onLine
    let lastCounters: Counters | null = null
    let pollTimer: number | undefined
    let polling = false
    let lastPollAt = Date.now()

    const report = () => {
      const offline = !navigator.onLine || (pollFailing && health.shouldPoll)
      const next: ConnectionStatus = offline ? 'offline' : health.mode === 'live' ? 'live' : 'polling'
      if (next !== this.current) {
        this.current = next
        onStatus(next)
      }
    }

    const catchUp = (reason: string, areas?: SyncAreas) => {
      if (!stopped) onChange(areas ? { table: 'all', reason, areas } : { table: 'all', reason })
    }

    // --- realtime -------------------------------------------------------
    // Two channels on one socket:
    // - `changes` (public, random topic): postgres_changes. It decides Live
    //   vs Polling, exactly as before the fast path existed.
    // - `fast` (private, 'user:<uid>'): the broadcast rows. A bonus only:
    //   if it can't join (e.g. the migration isn't applied yet), nothing
    //   else is affected and it's retried at the next rejoin. It joins only
    //   once `changes` has: Phoenix handles joins on a socket one at a time,
    //   and a refused private join takes seconds to come back.
    const fastTopic = `user:${this.userId}`
    let changes: RealtimeChannel | null = null
    let fast: RealtimeChannel | null = null
    let fastRefused = false

    const openChanges = () => {
      const ch = this.supabase.channel(`drop-${this.userId}-${crypto.randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      for (const table of ['items', 'threads', 'thread_items']) {
        ch.on<Row>('postgres_changes', { event: '*', schema: 'public', table }, (payload) => {
          if (table === 'items' && payload.eventType === 'INSERT') {
            traceSignal(str(payload.new.id) ?? '', 'live', str(payload.new.created_at))
          }
          const signal = toSignal(table, payload)
          if (signal && !stopped) onChange(signal)
        })
      }
      changes = ch
      ch.subscribe((state) => {
        // Ignore a channel we've already replaced.
        if (stopped || ch !== changes) return
        const now = Date.now()
        if (state === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED) {
          health.subscribed(now)
          catchUp('subscribed') // anything that happened while we weren't listening
          if (!fast && !fastRefused) void openFast()
        } else {
          health.dropped(now)
        }
        report()
      })
    }

    const openFast = async () => {
      // realtime-js hands back an existing channel for a repeated topic, so
      // make sure an old one (React StrictMode, a rejoin) is fully gone.
      const stale = this.supabase.getChannels().find((c) => c.topic === `realtime:${fastTopic}`)
      if (stale) await this.supabase.removeChannel(stale)
      if (stopped) return
      // Private: Realtime checks the realtime.messages policy (own topic, aal2) on join.
      const ch = this.supabase.channel(fastTopic, { config: { private: true } })
      ch.on('broadcast', { event: 'change' }, ({ payload }) => {
        const signal = fromBroadcast(payload)
        if (!signal || stopped) return
        if (signal.table === 'items' && signal.row && signal.op === 'upsert') {
          traceSignal(signal.id, 'broadcast', signal.row.createdAt)
        }
        onChange(signal)
      })
      fast = ch
      ch.subscribe((state, err) => {
        if (stopped || ch !== fast) return
        // Not allowed to join: stop retrying until the next rejoin.
        if (state === REALTIME_SUBSCRIBE_STATES.CHANNEL_ERROR && /unauthori[sz]ed/i.test(err?.message ?? '')) {
          fast = null
          fastRefused = true
          void this.supabase.removeChannel(ch)
        }
      })
    }

    openChanges()

    /**
     * Replaces the socket and channels when the old ones may be silently dead
     * (after sleep, a bfcache restore, a frozen tab or a failed heartbeat).
     * Catches up straight away and polls until the new channel joins.
     */
    let rejoining = false
    const rejoin = async (reason: string) => {
      if (stopped || rejoining) return
      rejoining = true
      health.reconnecting(Date.now())
      report()
      catchUp(reason)
      const old = [changes, fast]
      changes = null
      fast = null
      try {
        // Close the socket first (bounded at ~1.5 s even if half-open), so
        // leaving the old channels doesn't wait on a dead connection, and the
        // old socket's teardown can't stop the new one's heartbeat worker.
        await this.supabase.realtime.disconnect()
        for (const ch of old) if (ch) await this.supabase.removeChannel(ch)
      } catch {
        // Whatever state they were in, fresh channels below start over.
      } finally {
        rejoining = false
      }
      if (stopped) return
      fastRefused = false
      openChanges()
    }

    // Heartbeats run in a worker (see supabase.ts), so they keep going in
    // throttled background tabs. A failed one means the socket is gone.
    this.supabase.realtime.onHeartbeat((status) => {
      if (status === 'timeout' || status === 'error') void rejoin(`heartbeat-${status}`)
    })

    // --- polling ----------------------------------------------------------
    // select('*'), so it works whether or not the per-area counters exist yet.
    const readVersion = async (): Promise<Counters> => {
      const { data, error } = await this.supabase.from('sync_state').select('*').maybeSingle()
      if (error) throw error
      return readCounters(data)
    }

    const poll = async () => {
      if (stopped || polling) return
      polling = true
      lastPollAt = Date.now()
      try {
        const counters = await readVersion()
        const areas = lastCounters ? changedAreas(lastCounters, counters) : null
        lastCounters = counters
        if (pollFailing) {
          pollFailing = false
          catchUp('poll-recovered') // back online: we may have missed anything
        } else if (areas) {
          catchUp('poll', areas) // only what moved
        }
      } catch {
        pollFailing = true
      } finally {
        polling = false
        report()
      }
    }

    const schedulePoll = () => {
      window.clearTimeout(pollTimer)
      if (stopped) return
      pollTimer = window.setTimeout(
        () => {
          const run = pollDue(health.shouldPoll, lastPollAt, Date.now()) ? poll() : Promise.resolve()
          void run.finally(schedulePoll)
        },
        pollFailing ? POLL_BACKOFF_MS : POLL_INTERVAL_MS,
      )
    }

    // Know the starting version, so the first poll doesn't trigger a pointless catch-up.
    void readVersion().then(
      (v) => {
        lastCounters ??= v
      },
      () => {
        pollFailing = true
        report()
      },
    )
    schedulePoll()

    const wake = new WakeDetector(Date.now())
    const ticker = window.setInterval(() => {
      const now = Date.now()
      // Woke from sleep: don't wait for the socket to time out on its own.
      if (wake.tick(now, document.visibilityState === 'visible')) void rejoin('wake')
      health.tick(now)
      report()
    }, TICK_MS)

    // --- catch up whenever the tab comes back -------------------------------
    let lastNudge = 0
    const nudge = (reason: string) => {
      const now = Date.now()
      if (now - lastNudge < NUDGE_MIN_MS) return
      lastNudge = now
      catchUp(reason)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') nudge('visible')
    }
    const onFocus = () => nudge('focus')
    // Restored from the back/forward cache, or unfrozen: the socket is likely dead.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) void rejoin('pageshow')
    }
    const onResume = () => void rejoin('resume')
    const onOnline = () => {
      report()
      void poll()
    }
    const onOffline = () => {
      pollFailing = true
      report()
    }
    document.addEventListener('visibilitychange', onVisible)
    document.addEventListener('resume', onResume)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    report()
    onStatus(this.current)

    return () => {
      stopped = true
      window.clearTimeout(pollTimer)
      window.clearInterval(ticker)
      document.removeEventListener('visibilitychange', onVisible)
      document.removeEventListener('resume', onResume)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      this.supabase.realtime.onHeartbeat(() => {})
      for (const ch of [changes, fast]) if (ch) void this.supabase.removeChannel(ch)
    }
  }
}
