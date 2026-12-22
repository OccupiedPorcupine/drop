// vault_meta: the KDF salt, iteration count and key_check for the one
// user, plus the retention setting. None of it is secret.

import { fromBytea, toBytea } from '../core/bytes.ts'
import type { VaultParams } from '../core/vault.ts'
import type { DropSupabase } from './supabase.ts'

/** null = keep forever. */
export type RetentionDays = 7 | 30 | 90 | null

export interface VaultMeta {
  params: VaultParams
  retentionDays: RetentionDays
}

export class BackendError extends Error {
  override name = 'BackendError'
  readonly code: string | undefined
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

export function toRetention(value: number | null): RetentionDays {
  return value === 7 || value === 30 || value === 90 ? value : null
}

export async function getVaultMeta(supabase: DropSupabase): Promise<VaultMeta | null> {
  const { data, error } = await supabase
    .from('vault_meta')
    .select('kdf_salt, kdf_iterations, key_check, retention_days')
    .maybeSingle()
  if (error) throw new BackendError(error.message, error.code)
  if (!data) return null
  return {
    params: {
      kdfSalt: fromBytea(data.kdf_salt),
      kdfIterations: data.kdf_iterations,
      keyCheck: fromBytea(data.key_check),
    },
    retentionDays: toRetention(data.retention_days),
  }
}

/** Returns false if another device created the vault first (unique violation). */
export async function createVaultMeta(supabase: DropSupabase, params: VaultParams, retentionDays: RetentionDays): Promise<boolean> {
  const { error } = await supabase.from('vault_meta').insert({
    kdf_salt: toBytea(params.kdfSalt),
    kdf_iterations: params.kdfIterations,
    key_check: toBytea(params.keyCheck),
    retention_days: retentionDays,
  })
  if (error?.code === '23505') return false
  if (error) throw new BackendError(error.message, error.code)
  return true
}
