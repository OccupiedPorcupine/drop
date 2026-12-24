// The unlocked app. Everything decrypted lives in the Vault created here,
// so unmounting this (lock or sign-out) drops all of it.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { LiveSync } from '../backend/liveSync.ts'
import { SupabaseBackend } from '../backend/supabaseBackend.ts'
import type { DropSupabase } from '../backend/supabase.ts'
import type { VaultMeta } from '../backend/vaultMeta.ts'
import { remembersUnlock, type DevicePrefs } from '../prefs.ts'
import { useActivityPing, useDoubleEscape, useIdleLock, type LockReason } from '../session/locking.ts'
import { touchKey, TOUCH_EVERY_MS } from '../session/rememberedKey.ts'
import { Vault, type Item, type Thread } from '../store/vault.ts'
import { Composer, type ComposerHandle } from './Composer.tsx'
import { ConfirmDialog, Lightbox, PinDialog, ThreadNameDialog } from './dialogs.tsx'
import { droppedFiles, useWindowFileDrop } from './fileDrop.ts'
import { ItemView, UploadView, type ItemActions } from './ItemView.tsx'
import { Button, Spinner, cx, inputClass } from './kit.tsx'
import { SettingsDialog } from './Settings.tsx'
import { Sidebar } from './Sidebar.tsx'

export interface UnlockedSession {
  supabase: DropSupabase
  userId: string
  /** Non-extractable AES-GCM key. Held only here, in memory. */
  key: CryptoKey
  meta: VaultMeta
}

export type View = { kind: 'inbox' } | { kind: 'thread'; id: string }

const PAGE_SIZE = 200

type DialogState =
  | { kind: 'pin'; item: Item }
  | { kind: 'delete-item'; item: Item }
  | { kind: 'new-thread' }
  | { kind: 'rename-thread'; thread: Thread }
  | { kind: 'delete-thread'; thread: Thread }
  | { kind: 'settings' }
  | { kind: 'image'; src: string; alt: string }
  | null

function notifyGeneric(): void {
  // Generic on purpose: the OS may log notification text.
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  new Notification('Drop', { body: 'New item in Drop', tag: 'drop-new-item' })
}

export function Unlocked({
  session,
  prefs,
  onPrefsChange,
  onLock,
  onSignOut,
}: {
  session: UnlockedSession
  prefs: DevicePrefs
  onPrefsChange: (p: DevicePrefs) => void
  onLock: (reason?: LockReason) => void
  onSignOut: () => void
}) {
  useIdleLock(prefs.idleLockMinutes, () => onLock('idle'))
  useDoubleEscape(() => onLock('manual'))
  useActivityPing(remembersUnlock(prefs), TOUCH_EVERY_MS, (now) => void touchKey(now))

  const prefsRef = useRef(prefs)
  useEffect(() => {
    prefsRef.current = prefs
  })

  const [vault] = useState(() => {
    const backend = new SupabaseBackend(session.supabase, session.userId)
    backend.attachLive(new LiveSync(session.supabase, session.userId))
    return new Vault(backend, session.key, session.meta, { prefs: prefsRef, notify: notifyGeneric })
  })
  useEffect(() => {
    void vault.start()
    return () => vault.stop()
  }, [vault])

  const snap = useSyncExternalStore(vault.subscribe, vault.getSnapshot)

  const [view, setView] = useState<View>({ kind: 'inbox' })
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [searchThread, setSearchThread] = useState<string>('all')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [dialog, setDialog] = useState<DialogState>(null)
  const composerRef = useRef<ComposerHandle | null>(null)
  // Files dropped while the composer is hidden (searching), handed over when it mounts.
  const pendingFiles = useRef<File[]>([])
  const registerComposer = useCallback((h: ComposerHandle) => {
    composerRef.current = h
    if (pendingFiles.current.length > 0) {
      h.addFiles(pendingFiles.current)
      pendingFiles.current = []
    }
  }, [])

  const threadsById = useMemo(() => new Map(snap.threads.map((t) => [t.id, t])), [snap.threads])
  const currentThread = view.kind === 'thread' ? threadsById.get(view.id) : undefined
  // A thread deleted elsewhere: fall back to the inbox.
  const activeView: View = view.kind === 'thread' && !currentThread && snap.loaded ? { kind: 'inbox' } : view
  const threadId = activeView.kind === 'thread' ? activeView.id : null

  const searching = query.trim().length > 0
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filterThread = searching ? (searchThread === 'all' ? null : searchThread) : threadId
    // Our own uploads in progress show as their upload card, not as the row.
    const uploading = new Set(snap.uploads.map((u) => u.id))
    return snap.items.filter((item) => {
      if (uploading.has(item.id)) return false
      if (filterThread && !snap.pins.get(item.id)?.has(filterThread)) return false
      if (!needle) return true
      if (item.kind === 'text') return item.text.toLowerCase().includes(needle)
      if (item.kind === 'file') return item.file.fileName.toLowerCase().includes(needle)
      return false
    })
  }, [snap.items, snap.pins, snap.uploads, query, searching, searchThread, threadId])

  const shown = visible.slice(0, limit)
  const uploadsHere = searching ? [] : snap.uploads.filter((u) => (threadId ? u.threadId === threadId : true))

  // Load older items when the top sentinel scrolls into view.
  const sentinelRef = useRef<HTMLDivElement>(null)
  const hasMore = visible.length > shown.length
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !hasMore) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setLimit((l) => l + PAGE_SIZE)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore])

  const goTo = (next: View) => {
    setView(next)
    setLimit(PAGE_SIZE)
    setDrawerOpen(false)
    setQuery('')
  }

  const actions: ItemActions = useMemo(
    () => ({
      onPin: (item) => setDialog({ kind: 'pin', item }),
      onUnpinHere: threadId ? (item) => void vault.unpin(threadId, item.id) : null,
      onDelete: (item) => setDialog({ kind: 'delete-item', item }),
      onOpenImage: (src, alt) => setDialog({ kind: 'image', src, alt }),
    }),
    [vault, threadId],
  )

  const dragging = useWindowFileDrop((dt) => {
    const { files, folders } = droppedFiles(dt)
    if (folders > 0) vault.toast(folders === 1 ? 'Folders can’t be sent. Zip it first.' : 'Folders can’t be sent. Zip them first.')
    if (files.length === 0) return
    if (searching) {
      // The composer isn't shown while searching: leave search, attach once it's back.
      pendingFiles.current.push(...files)
      setQuery('')
    } else {
      composerRef.current?.addFiles(files)
    }
  })

  const title = searching ? 'Search' : currentThread ? currentThread.name : 'Inbox'

  return (
    <div className="flex h-dvh bg-zinc-100 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <Sidebar
        snap={snap}
        view={activeView}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onSelect={goTo}
        onNewThread={() => setDialog({ kind: 'new-thread' })}
        onRenameThread={(thread) => setDialog({ kind: 'rename-thread', thread })}
        onDeleteThread={(thread) => setDialog({ kind: 'delete-thread', thread })}
        onSettings={() => setDialog({ kind: 'settings' })}
        onLock={() => onLock('manual')}
        onSignOut={onSignOut}
      />

      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-zinc-200 bg-white/80 px-3 py-2 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/80">
          <Button variant="ghost" className="px-2 md:hidden" aria-label="Open menu" onClick={() => setDrawerOpen(true)}>
            <svg viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <path d="M3 5h14M3 10h14M3 15h14" />
            </svg>
          </Button>
          <h1 className="min-w-0 truncate text-base font-semibold">{title}</h1>
          <StatusPill status={snap.status} />
          {currentThread && !searching && (
            <div className="flex shrink-0">
              <Button
                variant="ghost"
                className="px-2 py-1 text-xs"
                onClick={() => setDialog({ kind: 'rename-thread', thread: currentThread })}
              >
                Rename
              </Button>
              <Button
                variant="ghost"
                className="px-2 py-1 text-xs text-red-600 dark:text-red-400"
                onClick={() => setDialog({ kind: 'delete-thread', thread: currentThread })}
              >
                Delete
              </Button>
            </div>
          )}
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <input
              type="search"
              className={cx(inputClass, 'w-36 py-1.5 sm:w-56')}
              placeholder="Search"
              aria-label="Search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setLimit(PAGE_SIZE)
              }}
            />
            {searching && snap.threads.length > 0 && (
              <select
                className={cx(inputClass, 'hidden w-auto py-1.5 sm:block')}
                aria-label="Search in"
                value={searchThread}
                onChange={(e) => setSearchThread(e.target.value)}
              >
                <option value="all">Everywhere</option>
                {snap.threads.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </header>

        {/* column-reverse keeps the newest item at the bottom and the scroll anchored there. */}
        <div className="flex flex-1 flex-col-reverse overflow-y-auto px-3 py-4 sm:px-6">
          <div className="mx-auto flex w-full max-w-3xl flex-col-reverse gap-3">
            {uploadsHere.map((u) => (
              <UploadView key={u.id} upload={u} onCancel={() => vault.cancelUpload(u.id)} />
            ))}
            {shown.map((item) => (
              <ItemView
                key={item.id}
                item={item}
                vault={vault}
                threads={threadsById}
                pinnedTo={snap.pins.get(item.id)}
                download={snap.downloads.get(item.id)}
                actions={actions}
              />
            ))}
            {hasMore && <div ref={sentinelRef} className="h-8" />}
            {!snap.loaded && !snap.loadError && (
              <div className="py-10 text-center">
                <Spinner label="Decrypting…" />
              </div>
            )}
            {snap.loadError && (
              <div className="py-10 text-center text-sm text-red-600 dark:text-red-400">
                Couldn’t load: {snap.loadError}{' '}
                <button type="button" className="underline" onClick={() => void vault.start()}>
                  Retry
                </button>
              </div>
            )}
            {snap.loaded && shown.length === 0 && uploadsHere.length === 0 && (
              <EmptyState searching={searching} inThread={!!currentThread} />
            )}
          </div>
        </div>

        {!searching && (
          <Composer
            placeholder={currentThread ? `Send to ${currentThread.name} (pinned)` : 'Send text, paste a screenshot or drop files'}
            registerHandle={registerComposer}
            onSendText={(text) => vault.sendText(text, threadId)}
            onSendFiles={(files, sendOriginal) => vault.sendFiles(files, { sendOriginal, threadId })}
          />
        )}

        <Toasts toasts={snap.toasts} onDismiss={(id) => vault.dismissToast(id)} />
      </main>

      {dragging && <DropOverlay target={currentThread ? currentThread.name : 'Inbox'} />}

      {dialog?.kind === 'pin' && (
        <PinDialog
          threads={snap.threads}
          pinned={snap.pins.get(dialog.item.id) ?? new Set()}
          onCreateThread={(name) => vault.createThread(name)}
          onSave={(ids) => void vault.setItemThreads(dialog.item.id, ids)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete-item' && (
        <ConfirmDialog
          title="Delete this item?"
          body={
            dialog.item.kind === 'file'
              ? `“${dialog.item.file.fileName}” will be deleted from every device and from storage. This can’t be undone.`
              : 'It will be deleted from every device. This can’t be undone.'
          }
          confirmLabel="Delete"
          danger
          onConfirm={() => void vault.deleteItem(dialog.item.id)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'new-thread' && (
        <ThreadNameDialog
          title="New thread"
          onSave={(name) =>
            void vault.createThread(name).then((id) => {
              if (id) goTo({ kind: 'thread', id })
            })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename-thread' && (
        <ThreadNameDialog
          title="Rename thread"
          initial={dialog.thread.name}
          onSave={(name) => void vault.renameThread(dialog.thread.id, name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete-thread' && (
        <ConfirmDialog
          title={`Delete “${dialog.thread.name}”?`}
          body="Its items stay in the Inbox; they’re only unpinned. Files that were pinned only here start expiring again."
          confirmLabel="Delete thread"
          danger
          onConfirm={() => {
            if (view.kind === 'thread' && view.id === dialog.thread.id) goTo({ kind: 'inbox' })
            void vault.deleteThread(dialog.thread.id)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'settings' && (
        <SettingsDialog
          vault={vault}
          retention={snap.retention}
          prefs={prefs}
          onPrefsChange={onPrefsChange}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'image' && <Lightbox src={dialog.src} alt={dialog.alt} onClose={() => setDialog(null)} />}
    </div>
  )
}

function EmptyState({ searching, inThread }: { searching: boolean; inThread: boolean }) {
  return (
    <div className="py-16 text-center text-sm text-zinc-500">
      {searching
        ? 'Nothing matches.'
        : inThread
          ? 'Nothing pinned here yet. Anything you send while viewing this thread is pinned to it.'
          : 'Nothing here yet. Send some text, paste a screenshot or drop a file.'}
    </div>
  )
}

export function StatusPill({ status }: { status: 'live' | 'polling' | 'offline' }) {
  const styles = {
    live: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
    polling: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
    offline: 'bg-red-500/15 text-red-700 dark:text-red-400',
  }
  const labels = { live: 'Live', polling: 'Polling', offline: 'Offline' }
  return (
    <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', styles[status])} role="status">
      {labels[status]}
    </span>
  )
}

function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: readonly { id: number; message: string; tone: 'error' | 'info' }[]
  onDismiss: (id: number) => void
}) {
  if (toasts.length === 0) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex flex-col items-center gap-2 px-3">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="alert"
          className={cx(
            'pointer-events-auto flex max-w-lg items-start gap-3 rounded-xl px-4 py-2.5 text-sm shadow-lg',
            t.tone === 'error' ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-100',
          )}
        >
          <span className="min-w-0 break-words">{t.message}</span>
          <button type="button" className="shrink-0 opacity-80 hover:opacity-100" onClick={() => onDismiss(t.id)} aria-label="Dismiss">
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

/** Covers the whole window while files are dragged over it. */
function DropOverlay({ target }: { target: string }) {
  return (
    <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-white/70 p-4 backdrop-blur-sm dark:bg-zinc-950/70">
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-sky-500 bg-sky-500/5 text-center">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-12 w-12 text-sky-500" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
        <p className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Drop files to send to {target}</p>
        <p className="text-sm text-zinc-500">They’re attached to your message. Press Enter to send.</p>
      </div>
    </div>
  )
}
