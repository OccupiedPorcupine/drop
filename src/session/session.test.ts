import { describe, expect, it } from 'vitest'
import { clampIdleMinutes, defaultPrefs, loadPrefs, parsePrefs, savePrefs } from '../prefs.ts'
import { resolveTheme } from '../ui/theme.ts'
import { createDoubleTapDetector, isIdle } from './locking.ts'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    raw: map,
  }
}

describe('device prefs', () => {
  it('round-trips and stores nothing but the prefs', () => {
    const storage = memoryStorage()
    const prefs = { ...defaultPrefs('untrusted', 'Dev box'), idleLockMinutes: 30, blurOnSwitch: false }
    savePrefs(prefs, storage)
    expect(loadPrefs(storage)).toEqual(prefs)
    expect([...storage.raw.keys()]).toEqual(['drop:device'])
  })

  it('defaults to a 120-minute idle lock and blur on', () => {
    const prefs = defaultPrefs('trusted', 'Mac')
    expect(prefs.idleLockMinutes).toBe(120)
    expect(prefs.blurOnSwitch).toBe(true)
    expect(prefs.theme).toBe('system')
  })

  it('rejects storage without a valid mode, and repairs bad fields', () => {
    expect(parsePrefs({ deviceLabel: 'x' })).toBeNull()
    expect(parsePrefs('nope')).toBeNull()
    const repaired = parsePrefs({ mode: 'trusted', deviceLabel: 42, theme: 'neon', idleLockMinutes: -5 })
    expect(repaired).toMatchObject({ mode: 'trusted', deviceLabel: 'This device', theme: 'system', idleLockMinutes: 1 })
  })

  it('treats corrupt JSON as no prefs', () => {
    const storage = memoryStorage()
    storage.setItem('drop:device', '{not json')
    expect(loadPrefs(storage)).toBeNull()
  })

  it('clamps idle minutes to 1 minute .. 24 hours', () => {
    expect(clampIdleMinutes(0)).toBe(1)
    expect(clampIdleMinutes(90)).toBe(90)
    expect(clampIdleMinutes(100_000)).toBe(1440)
  })
})

describe('locking', () => {
  it('is idle only once the limit has fully passed', () => {
    const start = 1_000_000
    expect(isIdle(start, start + 119 * 60_000, 120)).toBe(false)
    expect(isIdle(start, start + 120 * 60_000, 120)).toBe(true)
  })

  it('detects a double tap within the window, and not a slow one', () => {
    const tap = createDoubleTapDetector(400)
    expect(tap(0)).toBe(false)
    expect(tap(300)).toBe(true)
    // A third tap right after a detected double tap starts over.
    expect(tap(350)).toBe(false)
    expect(tap(1000)).toBe(false)
    expect(tap(1500)).toBe(false)
  })
})

describe('theme', () => {
  it('is dark by default and follows the system when asked', () => {
    expect(resolveTheme('system', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('light')
    expect(resolveTheme('dark', true)).toBe('dark')
    expect(resolveTheme('light', false)).toBe('light')
  })
})
