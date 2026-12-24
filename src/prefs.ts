// Per-browser preferences. This is the ONLY thing Drop itself writes to
// localStorage: a device label, the device mode and UI settings. Never
// keys, plaintext or decrypted content. (On trusted devices the vault key
// may be kept in IndexedDB instead: see session/rememberedKey.ts.)

export type DeviceMode = 'trusted' | 'untrusted'
export type ThemePref = 'system' | 'dark' | 'light'

export interface DevicePrefs {
  mode: DeviceMode
  deviceLabel: string
  theme: ThemePref
  blurOnSwitch: boolean
  idleLockMinutes: number
  /** Trusted devices only: keep the vault key across reloads (issue #10). */
  rememberUnlock: boolean
  notifications: boolean
}

const STORAGE_KEY = 'drop:device'
export const DEFAULT_IDLE_LOCK_MINUTES = 120
/** Trusted devices stay unlocked, across reloads too, until 2 days pass without input. */
export const TRUSTED_IDLE_LOCK_MINUTES = 2 * 24 * 60
const UNTRUSTED_MAX_IDLE_MINUTES = 24 * 60
/** Bumped when stored prefs need migrating. 2: the trusted idle default became 2 days. */
const PREFS_VERSION = 2
export const MAX_DEVICE_LABEL = 40

export function defaultPrefs(mode: DeviceMode, deviceLabel: string): DevicePrefs {
  return {
    mode,
    deviceLabel,
    theme: 'system',
    blurOnSwitch: true,
    idleLockMinutes: mode === 'trusted' ? TRUSTED_IDLE_LOCK_MINUTES : DEFAULT_IDLE_LOCK_MINUTES,
    rememberUnlock: mode === 'trusted',
    notifications: false,
  }
}

/** Validates whatever is stored; anything malformed falls back to defaults field by field. */
export function parsePrefs(raw: unknown): DevicePrefs | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (r.mode !== 'trusted' && r.mode !== 'untrusted') return null
  const label = typeof r.deviceLabel === 'string' ? r.deviceLabel.trim().slice(0, MAX_DEVICE_LABEL) : ''
  const prefs = defaultPrefs(r.mode, label || 'This device')
  if (r.theme === 'system' || r.theme === 'dark' || r.theme === 'light') prefs.theme = r.theme
  if (typeof r.blurOnSwitch === 'boolean') prefs.blurOnSwitch = r.blurOnSwitch
  if (typeof r.idleLockMinutes === 'number' && Number.isInteger(r.idleLockMinutes)) {
    // Version 1 saved the old 120-minute default on trusted devices; treat it as the new default.
    const oldDefault = r.mode === 'trusted' && r.v !== PREFS_VERSION && r.idleLockMinutes === DEFAULT_IDLE_LOCK_MINUTES
    prefs.idleLockMinutes = oldDefault ? TRUSTED_IDLE_LOCK_MINUTES : clampIdleMinutes(r.idleLockMinutes, r.mode)
  }
  if (typeof r.rememberUnlock === 'boolean') prefs.rememberUnlock = r.rememberUnlock && r.mode === 'trusted'
  if (typeof r.notifications === 'boolean') prefs.notifications = r.notifications
  return prefs
}

export function maxIdleMinutes(mode: DeviceMode): number {
  return mode === 'trusted' ? TRUSTED_IDLE_LOCK_MINUTES : UNTRUSTED_MAX_IDLE_MINUTES
}

export function clampIdleMinutes(minutes: number, mode: DeviceMode): number {
  return Math.min(maxIdleMinutes(mode), Math.max(1, Math.round(minutes)))
}

/** True when this device keeps the vault key across reloads. */
export function remembersUnlock(prefs: DevicePrefs): boolean {
  return prefs.mode === 'trusted' && prefs.rememberUnlock
}

export function loadPrefs(storage: Pick<Storage, 'getItem'> = localStorage): DevicePrefs | null {
  const raw = storage.getItem(STORAGE_KEY)
  if (raw === null) return null
  try {
    return parsePrefs(JSON.parse(raw))
  } catch {
    return null
  }
}

export function savePrefs(prefs: DevicePrefs, storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...prefs, v: PREFS_VERSION }))
}

export function clearPrefs(storage: Pick<Storage, 'removeItem'> = localStorage): void {
  storage.removeItem(STORAGE_KEY)
}
