// Everything before the vault is unlocked: device setup, login, TOTP,
// first-time vault setup and the lock screen.

import { useState, type FormEvent } from 'react'
import { WrongPassphraseError } from '../core/errors.ts'
import { MAX_DEVICE_LABEL, type DeviceMode } from '../prefs.ts'
import type { RetentionDays } from '../backend/vaultMeta.ts'
import type { TotpEnrollment } from '../backend/auth.ts'
import { Button, ErrorText, Field, Screen, Spinner, cx } from './kit.tsx'
import { useAction } from './useAction.ts'

const submit = (handler: () => void) => (event: FormEvent) => {
  event.preventDefault()
  handler()
}

// ---------------------------------------------------------------------

export function DeviceSetupScreen({ onDone }: { onDone: (mode: DeviceMode, label: string) => void }) {
  const [mode, setMode] = useState<DeviceMode | null>(null)
  const [label, setLabel] = useState('')

  const options: { value: DeviceMode; title: string; body: string }[] = [
    {
      value: 'trusted',
      title: 'Trusted device',
      body: 'My own Mac or phone. Stays signed in, and stays unlocked across reloads until 2 days pass without use.',
    },
    {
      value: 'untrusted',
      title: 'Untrusted device',
      body: 'A machine I don’t control. Closing the tab signs out completely; every reload asks for the passphrase.',
    },
  ]

  return (
    <Screen title="Set up this browser">
      <form className="space-y-4" onSubmit={submit(() => mode && onDone(mode, label.trim()))}>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">What is this device?</legend>
          {options.map((option) => (
            <label
              key={option.value}
              className={cx(
                'block cursor-pointer rounded-xl border p-3 transition-colors',
                mode === option.value
                  ? 'border-sky-500 bg-sky-500/10'
                  : 'border-zinc-200 hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600',
              )}
            >
              <input
                type="radio"
                name="mode"
                className="sr-only"
                checked={mode === option.value}
                onChange={() => setMode(option.value)}
              />
              <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">{option.title}</span>
              <span className="block text-xs text-zinc-500">{option.body}</span>
            </label>
          ))}
        </fieldset>
        <Field
          label="Device label"
          placeholder={mode === 'untrusted' ? 'Dev box' : 'Mac'}
          value={label}
          maxLength={MAX_DEVICE_LABEL}
          onChange={(e) => setLabel(e.target.value)}
          hint="Shown on everything you send from here. Stored in this browser only."
          required
        />
        <Button type="submit" variant="primary" className="w-full" disabled={!mode || !label.trim()}>
          Continue
        </Button>
      </form>
    </Screen>
  )
}

// ---------------------------------------------------------------------

export function LoginScreen({
  untrusted,
  onSignIn,
  onResetDevice,
}: {
  untrusted: boolean
  onSignIn: (email: string, password: string) => Promise<void>
  onResetDevice: () => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()

  return (
    <Screen
      title="Sign in"
      footer={
        <button type="button" className="underline hover:text-zinc-300" onClick={onResetDevice}>
          Change device setup
        </button>
      }
    >
      <form className="space-y-4" onSubmit={submit(() => void run(() => onSignIn(email, password)))}>
        <Field
          label="Email"
          type="email"
          autoComplete={untrusted ? 'off' : 'username'}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <Field
          label="Password"
          type="password"
          autoComplete={untrusted ? 'off' : 'current-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? <Spinner /> : 'Sign in'}
        </Button>
      </form>
    </Screen>
  )
}

// ---------------------------------------------------------------------

function CodeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field
      label="6-digit code"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9 ]{6,7}"
      maxLength={7}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoFocus
      required
    />
  )
}

export function TotpVerifyScreen({
  onVerify,
  onSignOut,
}: {
  onVerify: (code: string) => Promise<void>
  onSignOut: () => void
}) {
  const [code, setCode] = useState('')
  const { busy, error, run } = useAction()
  return (
    <Screen title="Two-step verification" footer={<SignOutLink onSignOut={onSignOut} />}>
      <form className="space-y-4" onSubmit={submit(() => void run(() => onVerify(code)))}>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">Enter the code from your authenticator app.</p>
        <CodeField value={code} onChange={setCode} />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? <Spinner /> : 'Verify'}
        </Button>
      </form>
    </Screen>
  )
}

export function TotpEnrollScreen({
  enrollment,
  onVerify,
  onSignOut,
}: {
  enrollment: TotpEnrollment
  onVerify: (code: string) => Promise<void>
  onSignOut: () => void
}) {
  const [code, setCode] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const { busy, error, run } = useAction()
  return (
    <Screen title="Set up two-step verification" footer={<SignOutLink onSignOut={onSignOut} />}>
      <form className="space-y-4" onSubmit={submit(() => void run(() => onVerify(code)))}>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Scan this with an authenticator app, then enter the code it shows. You’ll need it every time you sign in.
        </p>
        <div className="flex justify-center rounded-xl bg-white p-3">
          <img src={enrollment.qrCode} alt="Authenticator QR code" className="size-44" />
        </div>
        {showSecret ? (
          <p className="break-all rounded-lg bg-zinc-100 p-2 text-center font-mono text-xs dark:bg-zinc-800">
            {enrollment.secret}
          </p>
        ) : (
          <button type="button" className="w-full text-xs text-sky-600 underline" onClick={() => setShowSecret(true)}>
            Can’t scan? Show the setup key
          </button>
        )}
        <CodeField value={code} onChange={setCode} />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? <Spinner /> : 'Turn on'}
        </Button>
      </form>
    </Screen>
  )
}

// ---------------------------------------------------------------------

export const MIN_PASSPHRASE_LENGTH = 12

export function VaultSetupScreen({
  onCreate,
  onSignOut,
}: {
  onCreate: (passphrase: string, retention: RetentionDays) => Promise<void>
  onSignOut: () => void
}) {
  const [passphrase, setPassphrase] = useState('')
  const [confirm, setConfirm] = useState('')
  const [understood, setUnderstood] = useState(false)
  const { busy, error, setError, run } = useAction()

  const onSubmit = () => {
    if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
      setError(`Use at least ${MIN_PASSPHRASE_LENGTH} characters. A few random words works well.`)
      return
    }
    if (passphrase !== confirm) {
      setError('The two passphrases don’t match')
      return
    }
    void run(() => onCreate(passphrase, 30))
  }

  return (
    <Screen title="Create your passphrase" footer={<SignOutLink onSignOut={onSignOut} />}>
      <form className="space-y-4" onSubmit={submit(onSubmit)}>
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
          <strong className="block">A lost passphrase means all your data is gone.</strong>
          Everything is encrypted with it before it leaves this browser. There is no reset and no recovery, by
          anyone.
        </div>
        <Field
          label="Passphrase"
          type="password"
          autoComplete="new-password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          hint={`At least ${MIN_PASSPHRASE_LENGTH} characters. Different from your password.`}
          required
        />
        <Field
          label="Type it again"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          required
        />
        <label className="flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
          />
          I’ve stored this passphrase somewhere safe.
        </label>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy || !understood}>
          {busy ? <Spinner label="Deriving key…" /> : 'Create vault'}
        </Button>
      </form>
    </Screen>
  )
}

export function UnlockScreen({
  onUnlock,
  onSignOut,
}: {
  onUnlock: (passphrase: string) => Promise<void>
  onSignOut: () => void
}) {
  const [passphrase, setPassphrase] = useState('')
  const { busy, error, run } = useAction()

  const onSubmit = () =>
    void run(async () => {
      try {
        await onUnlock(passphrase)
      } catch (e) {
        setPassphrase('')
        if (e instanceof WrongPassphraseError) throw new Error('Wrong passphrase', { cause: e })
        throw e
      }
    })

  return (
    <Screen title="Locked" footer={<SignOutLink onSignOut={onSignOut} />}>
      <form className="space-y-4" onSubmit={submit(onSubmit)}>
        <Field
          label="Passphrase"
          type="password"
          autoComplete="off"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          autoFocus
          required
        />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? <Spinner label="Unlocking…" /> : 'Unlock'}
        </Button>
      </form>
    </Screen>
  )
}

function SignOutLink({ onSignOut }: { onSignOut: () => void }) {
  return (
    <button type="button" className="underline hover:text-zinc-300" onClick={onSignOut}>
      Sign out
    </button>
  )
}

export function LoadingScreen({ label = 'Loading…' }: { label?: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-zinc-100 dark:bg-zinc-950">
      <Spinner label={label} />
    </main>
  )
}

export function FatalScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Screen title="Can’t reach the server">
      <ErrorText>{message}</ErrorText>
      <Button variant="primary" className="w-full" onClick={onRetry}>
        Try again
      </Button>
    </Screen>
  )
}
