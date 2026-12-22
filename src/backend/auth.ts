// Login: email + password (aal1), then TOTP (aal2). The app never goes
// past this without aal2, and every RLS policy requires it anyway.

import type { DropSupabase } from './supabase.ts'

export type AuthStage =
  | { stage: 'signed-out' }
  | { stage: 'mfa-verify'; factorId: string }
  | { stage: 'mfa-enroll' }
  | { stage: 'aal2'; userId: string }

export class AuthError extends Error {
  override name = 'AuthError'
}

function fail(error: { message: string } | null, fallback: string): never {
  throw new AuthError(error?.message || fallback)
}

/** Where the current session stands. */
export async function authStage(supabase: DropSupabase): Promise<AuthStage> {
  const { data: sessionData } = await supabase.auth.getSession()
  const session = sessionData.session
  if (!session) return { stage: 'signed-out' }

  const { data: aal, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  if (error) fail(error, 'Could not read the session')
  if (aal.currentLevel === 'aal2') return { stage: 'aal2', userId: session.user.id }

  const { data: factors, error: factorsError } = await supabase.auth.mfa.listFactors()
  if (factorsError) fail(factorsError, 'Could not list authenticator factors')
  const verified = factors.totp[0]
  return verified ? { stage: 'mfa-verify', factorId: verified.id } : { stage: 'mfa-enroll' }
}

export async function signIn(supabase: DropSupabase, email: string, password: string): Promise<void> {
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
  if (error) fail(error, 'Sign-in failed')
}

export async function signOut(supabase: DropSupabase): Promise<void> {
  // 'local': end this device's session only.
  await supabase.auth.signOut({ scope: 'local' })
}

export interface TotpEnrollment {
  factorId: string
  /** SVG data URL from Supabase; img-src allows data:. */
  qrCode: string
  secret: string
}

/** Starts TOTP enrollment, clearing any half-finished earlier attempt first. */
export async function startTotpEnrollment(supabase: DropSupabase): Promise<TotpEnrollment> {
  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors()
  if (listError) fail(listError, 'Could not list authenticator factors')
  for (const factor of factors.all) {
    if (factor.factor_type === 'totp' && factor.status === 'unverified') {
      await supabase.auth.mfa.unenroll({ factorId: factor.id })
    }
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Drop' })
  if (error) fail(error, 'Could not start authenticator setup')
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret }
}

/** Works for both first-time enrollment and every later login. */
export async function verifyTotp(supabase: DropSupabase, factorId: string, code: string): Promise<void> {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.replace(/\s+/g, '') })
  if (error) fail(error, 'That code did not work')
}
