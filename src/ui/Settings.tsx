import { useState } from 'react'
import type { RetentionDays } from '../backend/vaultMeta.ts'
import { clampIdleMinutes, defaultPrefs, MAX_DEVICE_LABEL, maxIdleMinutes, type DevicePrefs } from '../prefs.ts'
import type { Vault } from '../store/vault.ts'
import { ConfirmDialog, Modal } from './dialogs.tsx'
import { describeMinutes } from './format.ts'
import { Button, inputClass } from './kit.tsx'

const RETENTION_OPTIONS: { value: RetentionDays; label: string }[] = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: null, label: 'Forever' },
]

function retentionLabel(days: RetentionDays): string {
  return RETENTION_OPTIONS.find((o) => o.value === days)?.label ?? 'Forever'
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">{label}</div>
        {hint && <div className="text-xs text-zinc-500">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

const selectClass = `${inputClass} w-auto py-1.5`

export function SettingsDialog({
  vault,
  retention,
  prefs,
  onPrefsChange,
  onClose,
}: {
  vault: Vault
  retention: RetentionDays
  prefs: DevicePrefs
  onPrefsChange: (p: DevicePrefs) => void
  onClose: () => void
}) {
  const [label, setLabel] = useState(prefs.deviceLabel)
  const [idle, setIdle] = useState(String(prefs.idleLockMinutes))
  const [pendingRetention, setPendingRetention] = useState<RetentionDays | undefined>(undefined)
  const [pendingMode, setPendingMode] = useState<DevicePrefs['mode'] | null>(null)
  const notificationsSupported = typeof Notification !== 'undefined'

  const update = (patch: Partial<DevicePrefs>) => onPrefsChange({ ...prefs, ...patch })

  const toggleNotifications = async (on: boolean) => {
    if (!on) return update({ notifications: false })
    if (!notificationsSupported) return
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
    update({ notifications: permission === 'granted' })
  }

  return (
    <Modal title="Settings" onClose={onClose} wide>
      <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
        <Row label="Keep unpinned files for" hint="Text and pinned files never expire.">
          <select
            className={selectClass}
            aria-label="Retention"
            value={String(retention)}
            onChange={(e) => {
              const value = e.target.value === 'null' ? null : (Number(e.target.value) as RetentionDays)
              if (value !== retention) setPendingRetention(value)
            }}
          >
            {RETENTION_OPTIONS.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        </Row>

        <Row
          label="Lock after idle"
          hint={`Minutes without input on this device (now ${describeMinutes(prefs.idleLockMinutes)}). Double-tap Esc locks instantly.`}
        >
          <input
            className={`${inputClass} w-24 py-1.5`}
            type="number"
            min={1}
            max={maxIdleMinutes(prefs.mode)}
            aria-label="Idle lock minutes"
            value={idle}
            onChange={(e) => setIdle(e.target.value)}
            onBlur={() => {
              const minutes = clampIdleMinutes(Number(idle) || prefs.idleLockMinutes, prefs.mode)
              setIdle(String(minutes))
              update({ idleLockMinutes: minutes })
            }}
          />
        </Row>

        {prefs.mode === 'trusted' && (
          <Row
            label="Stay unlocked after reload"
            hint="Keeps the key in this browser (it can’t be copied out) until the idle limit passes. Lock or sign out forgets it."
          >
            <input
              type="checkbox"
              aria-label="Stay unlocked after reload"
              checked={prefs.rememberUnlock}
              onChange={(e) => update({ rememberUnlock: e.target.checked })}
            />
          </Row>
        )}

        <Row label="Blur when switching away" hint="Hides content when this window loses focus.">
          <input
            type="checkbox"
            aria-label="Blur when switching away"
            checked={prefs.blurOnSwitch}
            onChange={(e) => update({ blurOnSwitch: e.target.checked })}
          />
        </Row>

        <Row
          label="Notifications"
          hint={
            notificationsSupported
              ? 'Only ever says “New item in Drop”, never what it is.'
              : 'Not supported in this browser.'
          }
        >
          <input
            type="checkbox"
            aria-label="Notifications"
            disabled={!notificationsSupported}
            checked={prefs.notifications}
            onChange={(e) => void toggleNotifications(e.target.checked)}
          />
        </Row>

        <Row label="Theme">
          <select
            className={selectClass}
            aria-label="Theme"
            value={prefs.theme}
            onChange={(e) => update({ theme: e.target.value as DevicePrefs['theme'] })}
          >
            <option value="system">System</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </Row>

        <Row label="Device label" hint="Shown on what you send from here.">
          <input
            className={`${inputClass} w-40 py-1.5`}
            aria-label="Device label"
            value={label}
            maxLength={MAX_DEVICE_LABEL}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => {
              const trimmed = label.trim()
              if (trimmed) update({ deviceLabel: trimmed })
              else setLabel(prefs.deviceLabel)
            }}
          />
        </Row>

        <Row
          label="Device mode"
          hint={prefs.mode === 'trusted' ? 'Stays signed in.' : 'Signed out when the tab closes.'}
        >
          <select
            className={selectClass}
            aria-label="Device mode"
            value={prefs.mode}
            onChange={(e) => setPendingMode(e.target.value as DevicePrefs['mode'])}
          >
            <option value="trusted">Trusted</option>
            <option value="untrusted">Untrusted</option>
          </select>
        </Row>
      </div>

      <div className="mt-4 flex justify-end">
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>

      {pendingRetention !== undefined && (
        <ConfirmDialog
          title={`Keep files for ${retentionLabel(pendingRetention).toLowerCase()}?`}
          body={
            <>
              This recomputes the expiry of <strong>{vault.unpinnedFileCount()}</strong> unpinned file
              {vault.unpinnedFileCount() === 1 ? '' : 's'}
              {pendingRetention === null
                ? ': none of them will expire.'
                : ` to ${pendingRetention} days after they were sent, but never sooner than 24 hours from now.`}
            </>
          }
          confirmLabel="Change"
          onConfirm={() => void vault.setRetention(pendingRetention)}
          onClose={() => setPendingRetention(undefined)}
        />
      )}

      {pendingMode && (
        <ConfirmDialog
          title={pendingMode === 'trusted' ? 'Trust this device?' : 'Make this device untrusted?'}
          body={
            pendingMode === 'trusted'
              ? 'Your sign-in will be kept in this browser until you sign out, and Drop stays unlocked across reloads until 2 days pass without use. The page reloads.'
              : 'Your sign-in moves out of long-term storage and ends when this tab closes, and the passphrase is asked for after every reload. The page reloads.'
          }
          confirmLabel="Switch"
          onConfirm={() => {
            // Take the new mode's defaults for the settings that depend on it.
            const { idleLockMinutes, rememberUnlock } = defaultPrefs(pendingMode, prefs.deviceLabel)
            update({ mode: pendingMode, idleLockMinutes, rememberUnlock })
          }}
          onClose={() => setPendingMode(null)}
        />
      )}
    </Modal>
  )
}
