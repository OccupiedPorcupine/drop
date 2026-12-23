// Live updates: Supabase Realtime postgres_changes when the websocket
// works, polling the sync_state counter every 2 s when it doesn't (and
// every 15 s while Live, as a backstop). The socket is replaced whenever
// it may be silently dead: after sleep, a bfcache restore, a frozen tab
// or a failed heartbeat.
// Events are signals only; the store refetches rows by id.

import { REALTIME_SUBSCRIBE_STATES, type RealtimeChannel, type RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { traceSignal } from '../debug/timing.ts'
import { Health, WakeDetector } from './health.ts'
import type { DropSupabase } from './supabase.ts'
import type { ChangeSignal, ConnectionStatus } from './types.ts'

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

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Maps a postgres_changes payload to a signal. Only ids are read from it. */
export function toSignal(table: string, payload: RealtimePostgresChangesPayload<Row>): ChangeSignal | null {
  const op = payload.eventType === 'DELETE' ? 'delete' : 'upsert'
  const row: Row = op === 'delete' ? payload.old : payload.new
  if (table === 'items' || table === 'threads') {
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
    let lastVersion: number | null = null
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

    const catchUp = (reason: string) => {
      if (!stopped) onChange({ table: 'all', reason })
    }

    // --- realtime -------------------------------------------------------
    const openChannel = (): RealtimeChannel => {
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
      ch.subscribe((state) => {
        // Ignore a channel we've already replaced.
        if (stopped || ch !== channel) return
        const now = Date.now()
        if (state === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED) {
          health.subscribed(now)
          catchUp('subscribed') // anything that happened while we weren't listening
        } else {
          health.dropped(now)
        }
        report()
      })
      return ch
    }
    let channel: RealtimeChannel | null = null
    channel = openChannel()

    /**
     * Replaces the socket and channel when the old one may be silently dead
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
      const old = channel
      channel = null
      try {
        // Close the socket first (bounded at ~1.5 s even if half-open), so
        // leaving the old channel doesn't wait on a dead connection, and the
        // old socket's teardown can't stop the new one's heartbeat worker.
        await this.supabase.realtime.disconnect()
        if (old) await this.supabase.removeChannel(old)
      } catch {
        // Whatever state it was in, a fresh channel below starts over.
      } finally {
        rejoining = false
      }
      if (!stopped) channel = openChannel()
    }

    // Heartbeats run in a worker (see supabase.ts), so they keep going in
    // throttled background tabs. A failed one means the socket is gone.
    this.supabase.realtime.onHeartbeat((status) => {
      if (status === 'timeout' || status === 'error') void rejoin(`heartbeat-${status}`)
    })

    // --- polling ----------------------------------------------------------
    const readVersion = async (): Promise<number> => {
      const { data, error } = await this.supabase.from('sync_state').select('version').maybeSingle()
      if (error) throw error
      return data?.version ?? 0
    }

    const poll = async () => {
      if (stopped || polling) return
      polling = true
      lastPollAt = Date.now()
      try {
        const version = await readVersion()
        const changed = lastVersion !== null && version !== lastVersion
        lastVersion = version
        if (pollFailing) {
          pollFailing = false
          catchUp('poll-recovered') // back online: we may have missed anything
        } else if (changed) {
          catchUp('poll')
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
        lastVersion ??= v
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
      if (channel) void this.supabase.removeChannel(channel)
    }
  }
}
