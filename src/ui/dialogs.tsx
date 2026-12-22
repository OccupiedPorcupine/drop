import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { Thread } from '../store/vault.ts'
import { Button, ErrorText, cx, inputClass } from './kit.tsx'

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx(
          'max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl dark:bg-zinc-900',
          wide ? 'sm:max-w-lg' : 'sm:max-w-sm',
        )}
      >
        <h2 className="mb-4 text-base font-semibold text-zinc-900 dark:text-zinc-100">{title}</h2>
        {children}
      </div>
    </div>
  )
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string
  body: ReactNode
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-sm text-zinc-600 dark:text-zinc-400">{body}</div>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            autoFocus
            onClick={() => {
              onConfirm()
              onClose()
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export const MAX_THREAD_NAME = 80

export function ThreadNameDialog({
  title,
  initial = '',
  onSave,
  onClose,
}: {
  title: string
  initial?: string
  onSave: (name: string) => void
  onClose: () => void
}) {
  const [name, setName] = useState(initial)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    onSave(trimmed)
    onClose()
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <input
          className={inputClass}
          value={name}
          maxLength={MAX_THREAD_NAME}
          placeholder="Thread name"
          aria-label="Thread name"
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <p className="text-xs text-zinc-500">Thread names are encrypted like everything else.</p>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function PinDialog({
  threads,
  pinned,
  onSave,
  onCreateThread,
  onClose,
}: {
  threads: readonly Thread[]
  pinned: ReadonlySet<string>
  onSave: (threadIds: string[]) => void
  onCreateThread: (name: string) => Promise<string | null>
  onClose: () => void
}) {
  const [selected, setSelected] = useState(() => new Set(pinned))
  const [newName, setNewName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const create = async (e: FormEvent) => {
    e.preventDefault()
    const name = newName.trim()
    if (!name) return
    const id = await onCreateThread(name)
    if (!id) return setError('Couldn’t create the thread')
    setNewName('')
    setSelected((prev) => new Set(prev).add(id))
  }

  return (
    <Modal title="Pin to threads" onClose={onClose}>
      <div className="space-y-4">
        {threads.length === 0 ? (
          <p className="text-sm text-zinc-500">No threads yet. Create one below.</p>
        ) : (
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {threads.map((thread) => (
              <li key={thread.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <input type="checkbox" checked={selected.has(thread.id)} onChange={() => toggle(thread.id)} />
                  <span className="truncate text-zinc-800 dark:text-zinc-200">{thread.name}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <form className="flex gap-2" onSubmit={(e) => void create(e)}>
          <input
            className={inputClass}
            placeholder="New thread"
            aria-label="New thread name"
            value={newName}
            maxLength={MAX_THREAD_NAME}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button type="submit" disabled={!newName.trim()}>
            Add
          </Button>
        </form>
        <ErrorText>{error}</ErrorText>
        <p className="text-xs text-zinc-500">Pinned files never expire. Unpinning from every thread starts the clock again.</p>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              onSave([...selected])
              onClose()
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function Lightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-2 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
      <button
        type="button"
        className="absolute top-3 right-3 rounded-full bg-black/60 px-3 py-1 text-sm text-white"
        onClick={onClose}
      >
        Close
      </button>
    </div>
  )
}
