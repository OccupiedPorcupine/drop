// The unlocked app. Everything decrypted lives under this component, so
// unmounting it (lock or sign-out) drops all of it.

import type { DropSupabase } from '../backend/supabase.ts'
import type { VaultMeta } from '../backend/vaultMeta.ts'
import type { DevicePrefs } from '../prefs.ts'
import { useDoubleEscape, useIdleLock } from '../session/locking.ts'
import { Button } from './kit.tsx'

export interface UnlockedSession {
  supabase: DropSupabase
  userId: string
  /** Non-extractable AES-GCM key. Held only here, in memory. */
  key: CryptoKey
  meta: VaultMeta
}

export function Unlocked({
  prefs,
  onLock,
  onSignOut,
}: {
  session: UnlockedSession
  prefs: DevicePrefs
  onPrefsChange: (p: DevicePrefs) => void
  onLock: () => void
  onSignOut: () => void
}) {
  useIdleLock(prefs.idleLockMinutes, onLock)
  useDoubleEscape(onLock)

  return (
    <main className="min-h-dvh bg-zinc-100 p-6 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <div className="flex items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Drop</h1>
        <Button onClick={onLock}>Lock</Button>
        <Button variant="ghost" onClick={onSignOut}>
          Sign out
        </Button>
      </div>
      <p className="mt-4 text-sm text-zinc-500">Unlocked as {prefs.deviceLabel}. The timeline arrives in Phase 4.</p>
    </main>
  )
}
