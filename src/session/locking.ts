// Auto-lock on idle, the double-Esc lock hotkey, and blur-on-switch.

import { useEffect, useRef, useState } from 'react'

export type LockReason = 'manual' | 'idle'

export const DOUBLE_TAP_MS = 400
const IDLE_CHECK_MS = 15_000
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const

export function isIdle(lastActivity: number, now: number, idleMinutes: number): boolean {
  return now - lastActivity >= idleMinutes * 60_000
}

/** True when this tap lands within DOUBLE_TAP_MS of the previous one. */
export function createDoubleTapDetector(windowMs = DOUBLE_TAP_MS): (now: number) => boolean {
  let last = -Infinity
  return (now) => {
    if (now - last <= windowMs) {
      last = -Infinity
      return true
    }
    last = now
    return false
  }
}

/**
 * Locks after `idleMinutes` without input. Checks on a timer and when the
 * tab becomes visible, so a machine that slept past the limit locks on wake.
 */
export function useIdleLock(idleMinutes: number, onLock: () => void): void {
  const onLockRef = useRef(onLock)
  useEffect(() => {
    onLockRef.current = onLock
  })

  useEffect(() => {
    let lastActivity = Date.now()
    const touch = () => {
      lastActivity = Date.now()
    }
    const check = () => {
      if (isIdle(lastActivity, Date.now(), idleMinutes)) onLockRef.current()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check()
    }
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, touch, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisibility)
    const timer = window.setInterval(check, IDLE_CHECK_MS)
    return () => {
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, touch, { capture: true })
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(timer)
    }
  }, [idleMinutes])
}

/**
 * Calls `onActivity` on mount and then on input, at most once per `everyMs`.
 * Trusted devices use it to record, across reloads, when the device was last used.
 */
export function useActivityPing(enabled: boolean, everyMs: number, onActivity: (now: number) => void): void {
  const onActivityRef = useRef(onActivity)
  useEffect(() => {
    onActivityRef.current = onActivity
  })

  useEffect(() => {
    if (!enabled) return
    let last = Date.now()
    onActivityRef.current(last)
    const ping = () => {
      const now = Date.now()
      if (now - last < everyMs) return
      last = now
      onActivityRef.current(now)
    }
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, ping, { passive: true, capture: true })
    return () => {
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, ping, { capture: true })
    }
  }, [enabled, everyMs])
}

/** Double-tap Esc locks instantly. */
export function useDoubleEscape(onLock: () => void): void {
  const onLockRef = useRef(onLock)
  useEffect(() => {
    onLockRef.current = onLock
  })

  useEffect(() => {
    const isDoubleTap = createDoubleTapDetector()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat) return
      if (isDoubleTap(event.timeStamp)) onLockRef.current()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [])
}

/** True while the tab is hidden or the window has lost focus. */
export function usePrivacyBlur(enabled: boolean): boolean {
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    if (!enabled) return
    const update = () => setHidden(document.visibilityState === 'hidden' || !document.hasFocus())
    const hide = () => setHidden(true)
    window.addEventListener('blur', hide)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.removeEventListener('blur', hide)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [enabled])

  return enabled && hidden
}
