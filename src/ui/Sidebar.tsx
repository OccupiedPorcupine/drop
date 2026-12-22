import { STORAGE_LIMIT_BYTES } from '../config.ts'
import type { Thread, VaultSnapshot } from '../store/vault.ts'
import { formatBytes } from './format.ts'
import { Button, cx } from './kit.tsx'
import type { View } from './Unlocked.tsx'

export const STORAGE_WARNING_RATIO = 0.8

export function Sidebar({
  snap,
  view,
  open,
  onClose,
  onSelect,
  onNewThread,
  onRenameThread,
  onDeleteThread,
  onSettings,
  onLock,
  onSignOut,
}: {
  snap: VaultSnapshot
  view: View
  open: boolean
  onClose: () => void
  onSelect: (view: View) => void
  onNewThread: () => void
  onRenameThread: (thread: Thread) => void
  onDeleteThread: (thread: Thread) => void
  onSettings: () => void
  onLock: () => void
  onSignOut: () => void
}) {
  const pinCounts = new Map<string, number>()
  for (const set of snap.pins.values()) for (const id of set) pinCounts.set(id, (pinCounts.get(id) ?? 0) + 1)

  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={onClose} aria-hidden />}
      <nav
        aria-label="Threads"
        className={cx(
          'fixed inset-y-0 left-0 z-30 flex w-72 flex-col border-r border-zinc-200 bg-white transition-transform md:static md:translate-x-0',
          'dark:border-zinc-800 dark:bg-zinc-900',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex items-center gap-2 px-4 pt-4 pb-2">
          <span className="text-lg font-semibold tracking-tight">Drop</span>
          <Button variant="ghost" className="ml-auto px-2 py-1 text-xs" onClick={onLock} title="Lock (double-tap Esc)">
            Lock
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-2">
          <NavButton active={view.kind === 'inbox'} onClick={() => onSelect({ kind: 'inbox' })} count={snap.items.length}>
            Inbox
          </NavButton>

          <div className="mt-4 mb-1 flex items-center px-2">
            <span className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">Threads</span>
            <button
              type="button"
              className="ml-auto rounded-md px-1.5 text-lg leading-none text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              onClick={onNewThread}
              aria-label="New thread"
              title="New thread"
            >
              +
            </button>
          </div>
          {snap.threads.length === 0 && (
            <p className="px-2 py-1 text-xs text-zinc-500">Threads are pinboards: pin anything to one or more.</p>
          )}
          {snap.threads.map((thread) => (
            <div key={thread.id} className="group/thread relative">
              <NavButton
                active={view.kind === 'thread' && view.id === thread.id}
                onClick={() => onSelect({ kind: 'thread', id: thread.id })}
                count={pinCounts.get(thread.id) ?? 0}
              >
                {thread.name}
              </NavButton>
              <div className="absolute top-1 right-9 hidden gap-0.5 group-focus-within/thread:flex group-hover/thread:flex">
                <SmallAction label={`Rename ${thread.name}`} onClick={() => onRenameThread(thread)}>
                  ✎
                </SmallAction>
                <SmallAction label={`Delete ${thread.name}`} onClick={() => onDeleteThread(thread)}>
                  🗑
                </SmallAction>
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-3 border-t border-zinc-200 p-4 dark:border-zinc-800">
          <StorageMeter used={snap.usedBytes} />
          <div className="flex gap-2">
            <Button className="flex-1" onClick={onSettings}>
              Settings
            </Button>
            <Button variant="ghost" onClick={onSignOut}>
              Sign out
            </Button>
          </div>
        </div>
      </nav>
    </>
  )
}

function NavButton({
  active,
  onClick,
  count,
  children,
}: {
  active: boolean
  onClick: () => void
  count: number
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm',
        active
          ? 'bg-sky-500/15 font-medium text-sky-800 dark:text-sky-200'
          : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800',
      )}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <span className="text-xs text-zinc-500 tabular-nums">{count}</span>
    </button>
  )
}

function SmallAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="rounded-md bg-white px-1.5 py-0.5 text-xs text-zinc-600 shadow-xs hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
    >
      {children}
    </button>
  )
}

export function StorageMeter({ used }: { used: number }) {
  const ratio = used / STORAGE_LIMIT_BYTES
  const warn = ratio >= STORAGE_WARNING_RATIO
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-zinc-500">
        <span>Storage</span>
        <span className={cx('tabular-nums', warn && 'font-medium text-amber-600 dark:text-amber-400')}>
          {formatBytes(used)} of {formatBytes(STORAGE_LIMIT_BYTES)}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
        role="meter"
        aria-label="Storage used"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={cx('h-full rounded-full', warn ? 'bg-amber-500' : 'bg-sky-500')}
          style={{ width: `${Math.min(100, ratio * 100)}%` }}
        />
      </div>
      {warn && <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">Over 80% full. Delete or unpin old files.</p>}
    </div>
  )
}
