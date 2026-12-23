import { memo, useEffect, useRef, useState } from 'react'
import { timingOn, traceMark } from '../debug/timing.ts'
import { createObjectUrl, revokeObjectUrl } from '../session/objectUrls.ts'
import type { FileItem, Item, Progress, Thread, Upload, Vault } from '../store/vault.ts'
import { CopyButton } from './CopyButton.tsx'
import { compressionSaving, formatBytes, formatExpiry, formatTimestamp, isInlineImage } from './format.ts'
import { Button, cx, Spinner } from './kit.tsx'
import { Markdown } from './Markdown.tsx'

/** Images up to this stored size decrypt automatically when scrolled into view. */
const AUTO_PREVIEW_MAX = 12 * 1024 * 1024

export interface ItemActions {
  onPin: (item: Item) => void
  onUnpinHere: ((item: Item) => void) | null
  onDelete: (item: Item) => void
  onOpenImage: (src: string, alt: string) => void
}

export const ItemView = memo(function ItemView({
  item,
  vault,
  threads,
  pinnedTo,
  download,
  actions,
}: {
  item: Item
  vault: Vault
  threads: ReadonlyMap<string, Thread>
  pinnedTo: ReadonlySet<string> | undefined
  download: Progress | undefined
  actions: ItemActions
}) {
  const pinNames = [...(pinnedTo ?? [])].map((id) => threads.get(id)?.name).filter((n): n is string => !!n)
  useEffect(() => {
    // Developer timing: the frame after mount is when it's on screen.
    if (timingOn()) requestAnimationFrame(() => traceMark(item.id, 'rendered'))
  }, [item.id])
  return (
    <article
      className={cx(
        'group rounded-2xl border border-zinc-200 bg-white px-4 py-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900',
        item.pending && 'opacity-60',
      )}
    >
      <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
        <span className="font-medium text-zinc-700 dark:text-zinc-300">{item.deviceLabel || 'Unknown device'}</span>
        <time dateTime={new Date(item.createdAt).toISOString()} title={new Date(item.createdAt).toLocaleString()}>
          {formatTimestamp(item.createdAt)}
        </time>
        {item.pending && <span>Sending…</span>}
        {pinNames.map((name) => (
          <span key={name} className="rounded-full bg-sky-500/10 px-2 py-0.5 text-sky-700 dark:text-sky-300">
            📌 {name}
          </span>
        ))}
      </header>

      {item.kind === 'text' && <Markdown text={item.text} />}
      {item.kind === 'file' &&
        (!item.receiving && isInlineImage(deliveredType(item)) ? (
          <ImageBody item={item} vault={vault} onOpen={actions.onOpenImage} />
        ) : null)}
      {item.kind === 'file' && <FileBody item={item} vault={vault} download={download} />}
      {item.kind === 'broken' && (
        <p className="text-sm text-red-600 dark:text-red-400">
          This item can’t be decrypted ({item.reason}). It may have been tampered with.
        </p>
      )}

      {!item.pending && (
        <footer className="mt-2 flex flex-wrap items-center gap-1">
          {item.kind === 'text' && <CopyButton text={item.text} label="Copy message" />}
          {item.kind !== 'broken' && (
            <Button variant="ghost" className="px-2 py-0.5 text-xs" onClick={() => actions.onPin(item)}>
              Pin…
            </Button>
          )}
          {actions.onUnpinHere && (
            <Button variant="ghost" className="px-2 py-0.5 text-xs" onClick={() => actions.onUnpinHere?.(item)}>
              Unpin here
            </Button>
          )}
          <Button variant="ghost" className="ml-auto px-2 py-0.5 text-xs text-red-600 dark:text-red-400" onClick={() => actions.onDelete(item)}>
            Delete
          </Button>
        </footer>
      )}
    </article>
  )
})

function deliveredType(item: FileItem): string {
  if (item.file.compression === 'webp') return 'image/webp'
  if (item.file.compression === 'jpeg') return 'image/jpeg'
  return item.file.mime
}

function FileBody({ item, vault, download }: { item: FileItem; vault: Vault; download: Progress | undefined }) {
  const [error, setError] = useState<string | null>(null)
  const saving = compressionSaving(item.file)

  const save = async () => {
    setError(null)
    try {
      const file = await vault.fetchFile(item)
      const url = createObjectUrl(new Blob([file.bytes], { type: file.mime }))
      const a = document.createElement('a')
      a.href = url
      a.download = file.fileName
      a.rel = 'noopener'
      document.body.append(a)
      a.click()
      a.remove()
      window.setTimeout(() => revokeObjectUrl(url), 60_000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed')
    }
  }

  return (
    <div className="mt-1 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/50">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100" title={item.file.fileName}>
            {item.file.fileName}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-zinc-500">
            <span>{formatBytes(item.file.originalSize)}</span>
            {saving !== null && (
              <span title={`Stored as ${item.file.compression}`}>
                {saving > 0 ? `${saving}% smaller (${item.file.compression})` : item.file.compression}
              </span>
            )}
            {item.expiresAt === null ? (
              <span>Kept</span>
            ) : (
              <span title={new Date(item.expiresAt).toLocaleString()}>{formatExpiry(item.expiresAt)}</span>
            )}
          </div>
        </div>
        {item.receiving ? (
          <span className="shrink-0 text-xs text-zinc-500">
            {item.stalled ? 'Upload didn’t finish' : <Spinner label="Receiving…" />}
          </span>
        ) : (
          <Button variant="primary" className="shrink-0 px-3 py-1.5 text-xs" disabled={!!download} onClick={() => void save()}>
            {download ? `${Math.floor((download.done / Math.max(1, download.total)) * 100)}%` : 'Download'}
          </Button>
        )}
      </div>
      {download && <ProgressBar done={download.done} total={download.total} />}
      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}

function ImageBody({ item, vault, onOpen }: { item: FileItem; vault: Vault; onOpen: (src: string, alt: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(item.file.storedSize <= AUTO_PREVIEW_MAX ? 'auto' : 'manual')

  useEffect(() => {
    const el = ref.current
    if (!el || wanted !== 'auto') return
    let cancelled = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        observer.disconnect()
        vault.imageUrl(item).then(
          (url) => !cancelled && setSrc(url),
          (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : 'Couldn’t load the image'),
        )
      },
      { rootMargin: '400px' },
    )
    observer.observe(el)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [vault, item, wanted])

  return (
    <div ref={ref} className="mb-2">
      {src ? (
        <button type="button" className="block" onClick={() => onOpen(src, item.file.fileName)}>
          <img src={src} alt={item.file.fileName} className="max-h-80 max-w-full rounded-lg object-contain" />
        </button>
      ) : error ? (
        <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
      ) : wanted === 'manual' ? (
        <Button className="text-xs" onClick={() => setWanted('auto')}>
          Show preview ({formatBytes(item.file.storedSize)})
        </Button>
      ) : (
        <div className="h-40 w-full max-w-sm animate-pulse rounded-lg bg-zinc-200 dark:bg-zinc-800" />
      )}
    </div>
  )
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = Math.min(100, Math.floor((done / Math.max(1, total)) * 100))
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-sky-500 transition-[width]" style={{ width: `${pct}%` }} />
    </div>
  )
}

const STAGE_LABEL: Record<Upload['stage'], string> = {
  queued: 'Waiting…',
  preparing: 'Compressing and hashing…',
  uploading: 'Encrypting and uploading…',
  saving: 'Saving…',
}

export function UploadView({ upload, onCancel }: { upload: Upload; onCancel: () => void }) {
  return (
    <article className="rounded-2xl border border-dashed border-zinc-300 bg-white px-4 py-3 dark:border-zinc-700 dark:bg-zinc-900">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">{upload.fileName}</div>
          <div className="text-xs text-zinc-500">
            {STAGE_LABEL[upload.stage]} · {formatBytes(upload.size)}
            {upload.stage === 'uploading' && ` · ${Math.floor((upload.done / Math.max(1, upload.total)) * 100)}%`}
          </div>
        </div>
        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={onCancel} disabled={upload.stage === 'saving'}>
          Cancel
        </Button>
      </div>
      {upload.stage === 'uploading' && <ProgressBar done={upload.done} total={upload.total} />}
    </article>
  )
}
