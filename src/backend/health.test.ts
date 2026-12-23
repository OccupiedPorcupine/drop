import { describe, expect, it } from 'vitest'
import { Health, WAKE_GAP_MS, WakeDetector } from './health.ts'

describe('Health', () => {
  it('goes live when the socket subscribes in time', () => {
    const h = new Health(0)
    h.tick(1000)
    h.subscribed(2000)
    expect(h.mode).toBe('live')
    expect(h.shouldPoll).toBe(false)
  })

  it('falls back to polling if the socket does not connect within 5 s', () => {
    const h = new Health(0)
    h.tick(4999)
    expect(h.mode).toBe('connecting')
    h.tick(5000)
    expect(h.mode).toBe('polling')
    expect(h.shouldPoll).toBe(true)
  })

  it('polls while connecting, so nothing is missed in the meantime', () => {
    expect(new Health(0).shouldPoll).toBe(true)
  })

  it('tolerates one or two drops, reconnecting each time', () => {
    const h = new Health(0)
    h.subscribed(100)
    h.dropped(10_000)
    expect(h.mode).toBe('connecting')
    h.subscribed(11_000)
    expect(h.mode).toBe('live')
    h.dropped(20_000)
    h.subscribed(21_000)
    expect(h.mode).toBe('live')
  })

  it('switches to polling after 3 drops in 2 minutes', () => {
    const h = new Health(0)
    h.subscribed(0)
    h.dropped(10_000)
    h.subscribed(11_000)
    h.dropped(20_000)
    h.subscribed(21_000)
    h.dropped(30_000)
    expect(h.mode).toBe('polling')
    // A quick resubscribe while still flapping doesn't count as holding.
    h.subscribed(31_000)
    h.tick(61_000)
    expect(h.mode).toBe('polling')
  })

  it('does not count drops older than 2 minutes', () => {
    const h = new Health(0)
    h.subscribed(0)
    h.dropped(0)
    h.subscribed(1)
    h.dropped(60_000)
    h.subscribed(60_001)
    h.dropped(130_000) // the first drop has aged out
    expect(h.mode).toBe('connecting')
  })

  it('switches back to live once the socket has held for 30 s', () => {
    const h = new Health(0)
    h.tick(6000)
    expect(h.mode).toBe('polling')
    h.subscribed(10_000)
    h.tick(39_999)
    expect(h.mode).toBe('polling')
    h.tick(40_000)
    expect(h.mode).toBe('live')
  })

  it('a drop while polling resets the stability timer', () => {
    const h = new Health(0)
    h.tick(6000)
    h.subscribed(10_000)
    h.dropped(30_000)
    h.subscribed(31_000)
    h.tick(50_000)
    expect(h.mode).toBe('polling')
    h.tick(61_000)
    expect(h.mode).toBe('live')
  })
})

describe('Health.reconnecting', () => {
  it('goes back to connecting (and polls) without counting a drop', () => {
    const h = new Health(0)
    h.subscribed(0)
    h.reconnecting(1_000)
    expect(h.mode).toBe('connecting')
    expect(h.shouldPoll).toBe(true)
    h.subscribed(2_000)
    expect(h.mode).toBe('live')
    // Three replacements in a row are not flapping.
    h.reconnecting(3_000)
    h.subscribed(3_100)
    h.reconnecting(4_000)
    h.subscribed(4_100)
    expect(h.mode).toBe('live')
  })

  it('leaves polling alone', () => {
    const h = new Health(0)
    h.tick(5_000)
    h.reconnecting(6_000)
    expect(h.mode).toBe('polling')
  })
})

describe('WakeDetector', () => {
  it('stays quiet while the ticker runs normally', () => {
    const w = new WakeDetector(0)
    for (let t = 1_000; t <= 60_000; t += 1_000) expect(w.tick(t, true)).toBe(false)
  })

  it('tolerates a slow tick that is still short of a sleep', () => {
    const w = new WakeDetector(0)
    expect(w.tick(WAKE_GAP_MS - 1, true)).toBe(false)
  })

  it('reports a wake when a visible tick follows a long gap, once', () => {
    const w = new WakeDetector(0)
    w.tick(1_000, true)
    expect(w.tick(1_000 + 5 * 60_000, true)).toBe(true)
    expect(w.tick(2_000 + 5 * 60_000, true)).toBe(false)
  })

  it('ignores gaps while hidden (throttled timers, not sleep)', () => {
    const w = new WakeDetector(0)
    expect(w.tick(60_000, false)).toBe(false)
    expect(w.tick(120_000, false)).toBe(false)
    // Back to visible on a normal tick: nothing to do.
    expect(w.tick(121_000, true)).toBe(false)
  })

  it('reports a wake on the first visible tick after sleeping, even if hidden ticks came before', () => {
    const w = new WakeDetector(0)
    w.tick(60_000, false)
    expect(w.tick(60_000 + 30 * 60_000, true)).toBe(true)
  })
})
