// Decides between Live (websocket) and Polling. Pure and clock-injected,
// so the rules are unit-tested:
// - not subscribed within 5 s of (re)connecting -> poll
// - 3 drops within 2 minutes -> poll
// - while polling, switch back once the socket has held for 30 s.

export const CONNECT_TIMEOUT_MS = 5_000
export const DROP_WINDOW_MS = 2 * 60_000
export const MAX_DROPS = 3
export const STABLE_MS = 30_000

export type LinkMode = 'connecting' | 'live' | 'polling'

export class Health {
  mode: LinkMode = 'connecting'
  private connectingSince: number
  private subscribedSince: number | null = null
  private drops: number[] = []

  constructor(now: number) {
    this.connectingSince = now
  }

  subscribed(now: number): void {
    this.subscribedSince = now
    if (this.mode === 'connecting' && !this.flapping(now)) this.mode = 'live'
  }

  dropped(now: number): void {
    this.subscribedSince = null
    this.drops.push(now)
    if (this.flapping(now)) {
      this.mode = 'polling'
    } else if (this.mode === 'live') {
      this.mode = 'connecting'
      this.connectingSince = now
    }
  }

  /** We're replacing the socket on purpose (wake, heartbeat failure): not a drop. */
  reconnecting(now: number): void {
    this.subscribedSince = null
    if (this.mode === 'live') {
      this.mode = 'connecting'
      this.connectingSince = now
    }
  }

  tick(now: number): void {
    if (this.mode === 'connecting' && now - this.connectingSince >= CONNECT_TIMEOUT_MS) this.mode = 'polling'
    if (
      this.mode === 'polling' &&
      this.subscribedSince !== null &&
      now - this.subscribedSince >= STABLE_MS &&
      !this.flapping(now)
    ) {
      this.mode = 'live'
    }
  }

  /** Whether to poll right now: whenever we're not confirmed live. */
  get shouldPoll(): boolean {
    return this.mode !== 'live'
  }

  private flapping(now: number): boolean {
    this.drops = this.drops.filter((t) => now - t < DROP_WINDOW_MS)
    return this.drops.length >= MAX_DROPS
  }
}

/** A gap this much longer than the 1 s ticker means the machine slept (or the tab was frozen). */
export const WAKE_GAP_MS = 10_000

/**
 * Notices waking from sleep: the 1 s ticker suddenly sees a long gap.
 * Only while visible: hidden tabs are throttled to one tick a minute or
 * less, which isn't sleep (the worker heartbeat keeps their socket honest).
 */
export class WakeDetector {
  private last: number

  constructor(now: number) {
    this.last = now
  }

  /** Call on every tick; true when the socket should be assumed stale. */
  tick(now: number, visible: boolean): boolean {
    const gap = now - this.last
    this.last = now
    return visible && gap >= WAKE_GAP_MS
  }
}
