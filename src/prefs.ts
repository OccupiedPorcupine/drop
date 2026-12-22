// Per-browser preferences. This is the ONLY thing Drop itself writes to
// localStorage: a device label, the device mode and UI settings. Never
// keys, plaintext or decrypted content.

export type DeviceMode = 'trusted' | 'untrusted'
export type ThemePref = 'system' | 'dark' | 'light'

export interface DevicePrefs {
  mode: DeviceMode
  deviceLabel: string
  theme: ThemePref
  blurOnSwitch: boolean
  idleLockMinutes: number
  notifications: boolean
}

const STORAGE_KEY = 'drop:device'
export const DEFAULT_IDLE_LOCK_MINUTES = 120
export const MAX_DEVICE_LABEL = 40

export function defaultPrefs(mode: DeviceMode, deviceLabel: string): DevicePrefs {
  return {
    mode,
    deviceLabel,
    theme: 'system',
    blurOnSwitch: true,
    idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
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
    prefs.idleLockMinutes = clampIdleMinutes(r.idleLockMinutes)
  }
  if (typeof r.notifications === 'boolean') prefs.notifications = r.notifications
  return prefs
}

export function clampIdleMinutes(minutes: number): number {
  return Math.min(24 * 60, Math.max(1, Math.round(minutes)))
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
  storage.setItem(STORAGE_KEY, JSON.stringify(prefs))
}

export function clearPrefs(storage: Pick<Storage, 'removeItem'> = localStorage): void {
  storage.removeItem(STORAGE_KEY)
}
