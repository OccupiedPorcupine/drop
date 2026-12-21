import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config.ts'
import type { Database } from './database.types.ts'

export type DropSupabase = SupabaseClient<Database>

/** Where the auth session lives: localStorage on trusted devices, sessionStorage otherwise (Phase 3). */
export type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function createSupabase(sessionStorage: SessionStorage): DropSupabase {
  return createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      storage: sessionStorage,
      persistSession: true,
      autoRefreshToken: true,
      // No magic links or OAuth redirects: never read tokens from the URL.
      detectSessionInUrl: false,
    },
  })
}
