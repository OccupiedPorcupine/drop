// Live updates: Supabase Realtime postgres_changes when the websocket
// works, polling the sync_state counter every 2 s when it doesn't (and
// every 15 s while Live, as a backstop).
// Events are signals only; the store refetches rows by id.

import { REALTIME_SUBSCRIBE_STATES, type RealtimeChannel, type RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { Health } from './health.ts'
import type { DropSupabase } from './supabase.ts'
import type { ChangeSignal, ConnectionStatus } from './types.ts'

export const POLL_INTERVAL_MS = 2_000
/** While Live, still check the counter this often, in case the socket is up but silent. */
export const LIVE_CHECK_MS = 15_000
const POLL_BACKOFF_MS = 5_000
const TICK_MS = 1_000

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

    const catchUp = () => {
      if (!stopped) onChange({ table: 'all' })
    }

    // --- realtime -------------------------------------------------------
    const channel: RealtimeChannel = this.supabase.channel(`drop-${this.userId}-${crypto.randomUUID()}`, {
      config: { postgres_changes_options: { wait: true } },
    })
    for (const table of ['items', 'threads', 'thread_items']) {
      channel.on<Row>('postgres_changes', { event: '*', schema: 'public', table }, (payload) => {
        const signal = toSignal(table, payload)
        if (signal && !stopped) onChange(signal)
      })
    }
    channel.subscribe((state) => {
      if (stopped) return
      const now = Date.now()
      if (state === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED) {
        health.subscribed(now)
        catchUp() // anything that happened while we weren't listening
      } else {
        health.dropped(now)
      }
      report()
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
          catchUp() // back online: we may have missed anything
        } else if (changed) {
          catchUp()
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

    const ticker = window.setInterval(() => {
      health.tick(Date.now())
      report()
    }, TICK_MS)

    // --- catch up whenever the tab comes back -------------------------------
    const onVisible = () => {
      if (document.visibilityState === 'visible') catchUp()
    }
    const onOnline = () => {
      report()
      void poll()
    }
    const onOffline = () => {
      pollFailing = true
      report()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    report()
    onStatus(this.current)

    return () => {
      stopped = true
      window.clearTimeout(pollTimer)
      window.clearInterval(ticker)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      void this.supabase.removeChannel(channel)
    }
  }
}
