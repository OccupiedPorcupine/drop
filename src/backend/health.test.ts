import { describe, expect, it } from 'vitest'
import { Health } from './health.ts'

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
