import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { authStage, signIn, signOut, startTotpEnrollment, verifyTotp, type TotpEnrollment } from './backend/auth.ts'
import { clearSessions, moveSession, sessionStorageFor, supabaseFor } from './backend/supabase.ts'
import { createVaultMeta, getVaultMeta, type RetentionDays, type VaultMeta } from './backend/vaultMeta.ts'
import { createVault, unlockVault } from './core/vault.ts'
import { clearPrefs, defaultPrefs, loadPrefs, savePrefs, type DevicePrefs } from './prefs.ts'
import { usePrivacyBlur } from './session/locking.ts'
import { revokeAllObjectUrls } from './session/objectUrls.ts'
import {
  DeviceSetupScreen,
  FatalScreen,
  LoadingScreen,
  LoginScreen,
  TotpEnrollScreen,
  TotpVerifyScreen,
  UnlockScreen,
  VaultSetupScreen,
} from './ui/AuthScreens.tsx'
import { errorMessage } from './ui/kit.tsx'
import type { UnlockedSession } from './ui/Unlocked.tsx'
import { useApplyTheme } from './ui/theme.ts'

// The unlocked UI (markdown, syntax highlighting) is its own chunk: the
// login and lock screens don't need it. Prefetched once we're past login.
const loadUnlocked = () => import('./ui/Unlocked.tsx')
const Unlocked = lazy(() => loadUnlocked().then((m) => ({ default: m.Unlocked })))

export function App() {
  const [prefs, setPrefsState] = useState<DevicePrefs | null>(() => loadPrefs())
  useApplyTheme(prefs?.theme ?? 'system')
  const blurred = usePrivacyBlur(prefs?.blurOnSwitch ?? true)

  const updatePrefs = useCallback((next: DevicePrefs) => {
    const prev = loadPrefs()
    savePrefs(next)
    if (prev && prev.mode !== next.mode) {
      // The session follows the mode (untrusted must never leave it in
      // localStorage), and a reload drops the old mode's client with it.
      moveSession(sessionStorageFor(prev.mode), sessionStorageFor(next.mode))
      window.location.reload()
      return
    }
    setPrefsState(next)
  }, [])

  return (
    <div className={blurred ? 'pointer-events-none blur-2xl select-none' : undefined} aria-hidden={blurred || undefined}>
      {prefs ? (
        <Gate prefs={prefs} onPrefsChange={updatePrefs} />
      ) : (
        <DeviceSetupScreen onDone={(mode, label) => updatePrefs(defaultPrefs(mode, label))} />
      )}
    </div>
  )
}

type GateState =
  | { k: 'loading' }
  | { k: 'error'; message: string }
  | { k: 'signed-out' }
  | { k: 'mfa-verify'; factorId: string }
  | { k: 'mfa-enroll'; enrollment: TotpEnrollment | null }
  | { k: 'vault-setup'; userId: string }
  | { k: 'locked'; userId: string; meta: VaultMeta }
  | { k: 'unlocked'; session: UnlockedSession }

function Gate({ prefs, onPrefsChange }: { prefs: DevicePrefs; onPrefsChange: (p: DevicePrefs) => void }) {
  // Changing the device mode reloads the page, so this never changes under us.
  const supabase = supabaseFor(prefs.mode)
  const [state, setState] = useState<GateState>({ k: 'loading' })

  const refresh = useCallback(async () => {
    try {
      const auth = await authStage(supabase)
      if (auth.stage === 'signed-out') return setState({ k: 'signed-out' })
      if (auth.stage === 'mfa-verify') return setState({ k: 'mfa-verify', factorId: auth.factorId })
      if (auth.stage === 'mfa-enroll') {
        setState({ k: 'mfa-enroll', enrollment: null })
        const enrollment = await startTotpEnrollment(supabase)
        return setState({ k: 'mfa-enroll', enrollment })
      }
      const meta = await getVaultMeta(supabase)
      setState(meta ? { k: 'locked', userId: auth.userId, meta } : { k: 'vault-setup', userId: auth.userId })
    } catch (error) {
      setState({ k: 'error', message: errorMessage(error) })
    }
  }, [supabase])

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      // Don't call supabase from inside this callback (it holds the auth
      // lock): defer the first check until it returns.
      if (event === 'INITIAL_SESSION') setTimeout(() => void refresh(), 0)
      if (event === 'SIGNED_OUT') {
        revokeAllObjectUrls()
        setState({ k: 'signed-out' })
      }
    })
    return () => data.subscription.unsubscribe()
  }, [supabase, refresh])

  const doSignOut = useCallback(() => {
    revokeAllObjectUrls()
    setState({ k: 'loading' })
    void signOut(supabase).finally(() => setState({ k: 'signed-out' }))
  }, [supabase])

  const lock = useCallback(() => {
    // Dropping the session object drops the key and every decrypted value
    // held under it; object URLs need revoking explicitly.
    revokeAllObjectUrls()
    setState((prev) => (prev.k === 'unlocked' ? { k: 'locked', userId: prev.session.userId, meta: prev.session.meta } : prev))
  }, [])

  switch (state.k) {
    case 'loading':
      return <LoadingScreen />
    case 'error':
      return (
        <FatalScreen
          message={state.message}
          onRetry={() => {
            setState({ k: 'loading' })
            void refresh()
          }}
        />
      )
    case 'signed-out':
      return (
        <LoginScreen
          untrusted={prefs.mode === 'untrusted'}
          onSignIn={async (email, password) => {
            await signIn(supabase, email, password)
            await refresh()
          }}
          onResetDevice={() => {
            clearPrefs()
            clearSessions()
            window.location.reload()
          }}
        />
      )
    case 'mfa-verify':
      return (
        <TotpVerifyScreen
          onVerify={async (code) => {
            await verifyTotp(supabase, state.factorId, code)
            await refresh()
          }}
          onSignOut={doSignOut}
        />
      )
    case 'mfa-enroll':
      return state.enrollment ? (
        <TotpEnrollScreen
          enrollment={state.enrollment}
          onVerify={async (code) => {
            if (!state.enrollment) return
            await verifyTotp(supabase, state.enrollment.factorId, code)
            await refresh()
          }}
          onSignOut={doSignOut}
        />
      ) : (
        <LoadingScreen label="Preparing authenticator setup…" />
      )
    case 'vault-setup':
      void loadUnlocked()
      return (
        <VaultSetupScreen
          onCreate={async (passphrase: string, retention: RetentionDays) => {
            const { params, key } = await createVault(passphrase)
            const created = await createVaultMeta(supabase, params, retention)
            if (!created) {
              // Another device set the vault up first: unlock that one instead.
              await refresh()
              return
            }
            setState({
              k: 'unlocked',
              session: { supabase, userId: state.userId, key, meta: { params, retentionDays: retention } },
            })
          }}
          onSignOut={doSignOut}
        />
      )
    case 'locked':
      void loadUnlocked()
      return (
        <UnlockScreen
          onUnlock={async (passphrase) => {
            // Re-read vault_meta so a retention change on another device is picked up.
            const meta = (await getVaultMeta(supabase).catch(() => null)) ?? state.meta
            const key = await unlockVault(passphrase, meta.params)
            setState({ k: 'unlocked', session: { supabase, userId: state.userId, key, meta } })
          }}
          onSignOut={doSignOut}
        />
      )
    case 'unlocked':
      return (
        <Suspense fallback={<LoadingScreen />}>
          <Unlocked session={state.session} prefs={prefs} onPrefsChange={onPrefsChange} onLock={lock} onSignOut={doSignOut} />
        </Suspense>
      )
  }
}
