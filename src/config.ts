// Public, by design: the publishable key only grants what RLS allows,
// and every policy requires an aal2 (password + TOTP) session.
const HOSTED_URL = 'https://nrprwwuvkxfnpjmrlnkb.supabase.co'
const HOSTED_KEY = 'sb_publishable_mBdvF9RODW7y817GOmh8YA_4k-ThNeT'

// `vite dev` only: VITE_SUPABASE_URL / VITE_SUPABASE_KEY in .env.local point
// the app at a local stack. Production builds always use the hosted project.
// (This file is also imported by vite.config.ts under Node, where
// import.meta.env doesn't exist.)
const env = (import.meta as { env?: Record<string, unknown> }).env
const devUrl = env?.DEV === true && typeof env.VITE_SUPABASE_URL === 'string' ? env.VITE_SUPABASE_URL : undefined
const devKey = env?.DEV === true && typeof env.VITE_SUPABASE_KEY === 'string' ? env.VITE_SUPABASE_KEY : undefined

export const SUPABASE_URL = devUrl ?? HOSTED_URL
export const SUPABASE_PUBLISHABLE_KEY = devKey ?? HOSTED_KEY

/** Ceiling for the storage meter: the Supabase Free plan's 1 GB. */
export const STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024
