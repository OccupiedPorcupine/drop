import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config.ts'
import type { DeviceMode } from '../prefs.ts'
import type { Database } from './database.types.ts'

export type DropSupabase = SupabaseClient<Database>

/** Where the auth session lives: localStorage on trusted devices, sessionStorage otherwise. */
export type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function sessionStorageFor(mode: DeviceMode): Storage {
  return mode === 'trusted' ? window.localStorage : window.sessionStorage
}

const clients = new Map<DeviceMode, DropSupabase>()

/** One client per device mode for the page's lifetime (two would fight over the session). */
export function supabaseFor(mode: DeviceMode): DropSupabase {
  let client = clients.get(mode)
  if (!client) {
    client = createSupabase(sessionStorageFor(mode))
    clients.set(mode, client)
  }
  return client
}

export function createSupabase(sessionStorage: SessionStorage): DropSupabase {
  const client = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      storage: sessionStorage,
      persistSession: true,
      autoRefreshToken: true,
      // No magic links or OAuth redirects: never read tokens from the URL.
      detectSessionInUrl: false,
    },
    realtime: {
      // Send heartbeats from a worker: hidden tabs throttle main-thread
      // timers enough for the server to drop the socket. The worker is our
      // own file, so the CSP needs no blob: (worker-src falls back to
      // script-src 'self').
      worker: true,
      workerUrl: `${import.meta.env.BASE_URL}realtime-worker.js`,
    },
  })
  // supabase-js hands Realtime the token on SIGNED_IN, which is still aal1:
  // the authenticator code comes after. It doesn't pass on the aal2 token
  // from MFA_CHALLENGE_VERIFIED, so Realtime would check every change against
  // RLS (which requires aal2) with the old token and silently drop them all.
  client.auth.onAuthStateChange((event, session) => {
    if (event === 'MFA_CHALLENGE_VERIFIED' && session) void client.realtime.setAuth(session.access_token)
  })
  return client
}

/** supabase-js keys its storage entries "sb-<project ref>-…". */
function isAuthKey(key: string): boolean {
  return key.startsWith('sb-')
}

/**
 * Moves the auth session between storages when the device mode changes,
 * so switching to untrusted never leaves a session behind in localStorage.
 */
export function moveSession(from: Storage, to: Storage): void {
  if (from === to) return
  const keys: string[] = []
  for (let i = 0; i < from.length; i++) {
    const key = from.key(i)
    if (key !== null && isAuthKey(key)) keys.push(key)
  }
  for (const key of keys) {
    const value = from.getItem(key)
    if (value !== null) to.setItem(key, value)
    from.removeItem(key)
  }
}

/** Removes every auth entry from both storages (used when resetting a device). */
export function clearSessions(): void {
  for (const storage of [window.localStorage, window.sessionStorage]) {
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null && isAuthKey(key)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  }
}
