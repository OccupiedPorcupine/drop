// The unlocked vault: decrypted items, threads and pins, uploads and
// downloads, and every action on them. Lives only in memory, under the
// unlocked UI; locking discards the whole object (and the key with it).

import {
  ALL_AREAS,
  NO_AREAS,
  type Backend,
  type ChangeSignal,
  type ConnectionStatus,
  type ItemRow,
  type SyncAreas,
  type ThreadRow,
} from '../backend/types.ts'
import type { RetentionDays, VaultMeta } from '../backend/vaultMeta.ts'
import { STORAGE_LIMIT_BYTES } from '../config.ts'
import { createBrowserImageCodec } from '../core/imageCodec.ts'
import { openEnvelope, openThreadName, sealEnvelope, sealThreadName, type FileEnvelope } from '../core/envelope.ts'
import { CancelledError, DropError } from '../core/errors.ts'
import { utf8 } from '../core/bytes.ts'
import { downloadFile, MAX_FILE_SIZE, prepareFile, uploadChunks, type DownloadedFile } from '../core/transfer.ts'
import { isRetryable } from '../backend/supabaseBackend.ts'
import { createObjectUrl, revokeObjectUrl } from '../session/objectUrls.ts'
import { formatBytes } from '../ui/format.ts'
import { traceForget, traceMark, traceSignal } from '../debug/timing.ts'
import { CLEANUP_INTERVAL_MS, runCleanup } from './cleanup.ts'

export const MAX_TEXT_BYTES = 512 * 1024
/** How often a long upload touches its row, so it's never taken for abandoned (30 min, server side). */
const UPLOAD_TOUCH_MS = 5 * 60 * 1000
/** Matches stale_uploads(): an 'uploading' row untouched this long was abandoned. */
const STALL_MS = 30 * 60 * 1000
const RETRY = { isRetryable }

interface ItemBase {
  id: string
  createdAt: number
  updatedAt: string
  /** ms epoch; null = never expires. */
  expiresAt: number | null
  sizeBytes: number
  chunkCount: number
  deviceLabel: string
  /** Shown before the server has confirmed it. */
  pending?: boolean
}

export interface TextItem extends ItemBase {
  kind: 'text'
  text: string
}

export interface FileItem extends ItemBase {
  kind: 'file'
  file: FileEnvelope
  /** Its chunks are still uploading from another device: show it, but no download yet. */
  receiving: boolean
  /** Receiving, but untouched for 30 minutes when we read it: the upload was abandoned. */
  stalled: boolean
}

/** A row that failed to decrypt or validate. Shown, never silently dropped. */
export interface BrokenItem extends ItemBase {
  kind: 'broken'
  reason: string
}

export type Item = TextItem | FileItem | BrokenItem

export interface Thread {
  id: string
  name: string
  createdAt: number
}

export interface Upload {
  id: string
  fileName: string
  size: number
  threadId: string | null
  createdAt: number
  stage: 'queued' | 'preparing' | 'uploading' | 'saving'
  done: number
  total: number
}

export interface Progress {
  done: number
  total: number
}

export interface Toast {
  id: number
  message: string
  tone: 'error' | 'info'
}

export interface VaultSnapshot {
  loaded: boolean
  loadError: string | null
  /** Newest first. */
  items: readonly Item[]
  threads: readonly Thread[]
  /** itemId -> thread ids it's pinned to. */
  pins: ReadonlyMap<string, ReadonlySet<string>>
  uploads: readonly Upload[]
  downloads: ReadonlyMap<string, Progress>
  status: ConnectionStatus
  usedBytes: number
  retention: RetentionDays
  toasts: readonly Toast[]
}

export interface VaultOptions {
  /** Live view of this device's prefs (a React ref). */
  prefs: { readonly current: { deviceLabel: string; notifications: boolean } }
  /** Shows a generic notification; called for remote items while the tab is hidden. */
  notify?: () => void
}

const EMPTY_SET: ReadonlySet<string> = new Set()

export class Vault {
  private readonly backend: Backend
  private readonly key: CryptoKey
  private readonly options: VaultOptions
  private readonly codec = createBrowserImageCodec()

  private items = new Map<string, Item>()
  private threads = new Map<string, Thread>()
  private pins = new Map<string, Set<string>>()
  private uploads = new Map<string, Upload>()
  private uploadControllers = new Map<string, AbortController>()
  private downloads = new Map<string, Progress>()
  private imageUrls = new Map<string, Promise<string>>()
  /** Ids deleted this session: a late upsert event must not bring one back. */
  private deletedIds = new Set<string>()
  private toasts: Toast[] = []
  private nextToastId = 1
  private uploadQueue: Promise<void> = Promise.resolve()
  private retention: RetentionDays
  private status: ConnectionStatus
  private loaded = false
  /** Newest updated_at seen from the server: where incremental catch-ups start. */
  private lastSeen: string | null = null
  private catchUpRunning: Promise<void> | null = null
  private catchUpAgain = false
  /** Why the next catch-up runs (timing logs only). */
  private catchUpReason = 'catch-up'
  /** What the next catch-up refreshes: the union of everything asked for since the last one started. */
  private catchUpAreas: SyncAreas = NO_AREAS
  private cleanupTimer: number | undefined
  private loadError: string | null = null
  private disposed = false
  private unsubscribe: (() => void) | null = null

  private snapshot: VaultSnapshot
  private listeners = new Set<() => void>()

  constructor(backend: Backend, key: CryptoKey, meta: VaultMeta, options: VaultOptions) {
    this.backend = backend
    this.key = key
    this.options = options
    this.retention = meta.retentionDays
    this.status = backend.status()
    this.snapshot = this.buildSnapshot()
  }

  // --- external store plumbing --------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): VaultSnapshot => this.snapshot

  private emit(): void {
    this.snapshot = this.buildSnapshot()
    for (const listener of this.listeners) listener()
  }

  private buildSnapshot(): VaultSnapshot {
    const items = [...this.items.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
    const threads = [...this.threads.values()].sort((a, b) => a.name.localeCompare(b.name))
    let usedBytes = 0
    // Our own uploads in progress are counted once, as reserved space (reservedBytes).
    for (const item of items) if (!this.uploads.has(item.id)) usedBytes += item.sizeBytes
    return {
      loaded: this.loaded,
      loadError: this.loadError,
      items,
      threads,
      pins: new Map(this.pins),
      uploads: [...this.uploads.values()],
      downloads: new Map(this.downloads),
      status: this.status,
      usedBytes,
      retention: this.retention,
      toasts: this.toasts,
    }
  }

  // --- lifecycle ----------------------------------------------------

  async start(): Promise<void> {
    this.disposed = false
    this.unsubscribe = this.backend.subscribe(
      (signal) => void this.applySignal(signal).catch((e: unknown) => this.toastError(e)),
      (status) => {
        this.status = status
        this.emit()
      },
    )
    try {
      await this.resync()
      this.loaded = true
      this.loadError = null
    } catch (e) {
      this.loadError = describe(e)
    }
    this.emit()
    if (this.loaded && !this.disposed) {
      void this.cleanup()
      window.clearInterval(this.cleanupTimer)
      this.cleanupTimer = window.setInterval(() => void this.cleanup(), CLEANUP_INTERVAL_MS)
    }
  }

  /** Retention cleanup: expired files and abandoned uploads. Quiet unless something fails. */
  async cleanup(): Promise<void> {
    if (this.disposed) return
    try {
      const result = await runCleanup(this.backend)
      if (this.disposed) return
      for (const id of [...result.expired, ...result.stale]) {
        this.items.delete(id)
        this.deletedIds.add(id)
        this.pins.delete(id)
        this.forgetImage(id)
      }
      if (result.expired.length + result.stale.length > 0) this.emit()
    } catch {
      // Offline or similar: the next run (or the next unlock) tries again.
    }
  }

  /** Stops updates and forgets everything decrypted. start() can load it all again. */
  stop(): void {
    this.disposed = true
    window.clearInterval(this.cleanupTimer)
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const controller of this.uploadControllers.values()) controller.abort()
    for (const url of this.imageUrls.values()) void url.then(revokeObjectUrl, () => {})
    this.items.clear()
    this.threads.clear()
    this.pins.clear()
    this.imageUrls.clear()
    this.deletedIds.clear()
    this.loaded = false
  }

  /** Full refresh of rows, threads and pins. Decrypts only what changed. */
  async resync(): Promise<void> {
    const [rows, threadRows, pinRows] = await Promise.all([
      this.backend.listItems(),
      this.backend.listThreads(),
      this.backend.listPins(),
    ])
    if (this.disposed) return
    const fresh = new Map<string, Item>()
    await Promise.all(
      rows.map(async (row) => {
        const known = this.items.get(row.id)
        fresh.set(row.id, known && !known.pending && known.updatedAt === row.updatedAt ? known : await this.decryptItem(row))
      }),
    )
    // Keep our own sends that the server hasn't confirmed yet.
    for (const item of this.items.values()) if (item.pending && !fresh.has(item.id)) fresh.set(item.id, item)
    for (const id of this.items.keys()) if (!fresh.has(id)) this.forgetImage(id)
    this.items = fresh
    for (const row of rows) this.noteSeen(row.updatedAt)
    this.threads = new Map(await Promise.all(threadRows.map(async (t) => [t.id, await this.decryptThread(t)] as const)))
    this.pins = new Map()
    for (const pin of pinRows) this.addPinLocal(pin.threadId, pin.itemId)
    const meta = await this.backend.getVaultMeta().catch(() => null)
    if (meta) this.retention = meta.retentionDays
    this.emit()
  }

  private noteSeen(updatedAt: string): void {
    // PostgREST always returns the same ISO format (UTC offset), so strings compare in order.
    if (updatedAt && (this.lastSeen === null || updatedAt > this.lastSeen)) this.lastSeen = updatedAt
  }

  /**
   * Incremental refresh: rows changed since lastSeen (with a minute of
   * overlap for transactions that committed late), a count to notice
   * deletes (ids are only listed when it disagrees), threads and pins.
   * Concurrent calls coalesce into one follow-up run.
   */
  catchUp(reason = 'catch-up', areas: SyncAreas = ALL_AREAS): Promise<void> {
    this.catchUpReason = reason
    const a = this.catchUpAreas
    this.catchUpAreas = { items: a.items || areas.items, threads: a.threads || areas.threads, meta: a.meta || areas.meta }
    if (this.catchUpRunning) {
      this.catchUpAgain = true
      return this.catchUpRunning
    }
    const run = async () => {
      do {
        this.catchUpAgain = false
        await this.catchUpOnce()
      } while (this.catchUpAgain && !this.disposed)
    }
    this.catchUpRunning = run().finally(() => {
      this.catchUpRunning = null
    })
    return this.catchUpRunning
  }

  private async catchUpOnce(): Promise<void> {
    const areas = this.catchUpAreas
    this.catchUpAreas = NO_AREAS
    if (!this.loaded || this.lastSeen === null) return this.resync()
    const since = new Date(Date.parse(this.lastSeen) - 60_000).toISOString()
    const startedAt = performance.now()
    const reason = this.catchUpReason
    // Only what moved (polling knows from the per-area counters); otherwise everything.
    const [rows, count, threadRows, pinRows, meta] = await Promise.all([
      areas.items ? this.backend.listItems({ updatedSince: since }) : null,
      areas.items ? this.backend.countItems() : null,
      areas.threads ? this.backend.listThreads() : null,
      areas.threads ? this.backend.listPins() : null,
      areas.meta ? this.backend.getVaultMeta().catch(() => null) : null,
    ])
    if (this.disposed) return
    let arrivedFromElsewhere = 0
    for (const row of rows ?? []) {
      this.noteSeen(row.updatedAt)
      const known = this.items.get(row.id)
      if (known && !known.pending && known.updatedAt === row.updatedAt) continue
      if (!known && !this.uploads.has(row.id)) {
        arrivedFromElsewhere++
        traceSignal(row.id, reason, row.createdAt, startedAt)
        traceMark(row.id, 'fetched')
      }
      this.items.set(row.id, await this.decryptItem(row))
      traceMark(row.id, 'decrypted')
    }
    const confirmed = [...this.items.values()].filter((i) => !i.pending).length
    if (count !== null && confirmed !== count) {
      // Something was deleted elsewhere (or we're missing rows): reconcile by id.
      const ids = new Set(await this.backend.listItemIds())
      for (const [id, item] of this.items) {
        if (!item.pending && !ids.has(id)) {
          this.items.delete(id)
          this.deletedIds.add(id)
          this.forgetImage(id)
        }
      }
      const missing = [...ids].filter((id) => !this.items.has(id))
      for (const row of await this.backend.getItems(missing)) {
        this.noteSeen(row.updatedAt)
        if (!this.uploads.has(row.id)) arrivedFromElsewhere++
        this.items.set(row.id, await this.decryptItem(row))
      }
    }
    if (threadRows) {
      this.threads = new Map(await Promise.all(threadRows.map(async (t) => [t.id, await this.decryptThread(t)] as const)))
    }
    if (pinRows) {
      this.pins = new Map()
      for (const pin of pinRows) this.addPinLocal(pin.threadId, pin.itemId)
    }
    if (meta) this.retention = meta.retentionDays
    if (arrivedFromElsewhere > 0) this.maybeNotify()
    this.emit()
  }

  private maybeNotify(): void {
    if (this.options.prefs.current.notifications && document.visibilityState === 'hidden') this.options.notify?.()
  }

  // --- change signals -----------------------------------------------

  async applySignal(signal: ChangeSignal): Promise<void> {
    if (this.disposed) return
    switch (signal.table) {
      case 'all':
        return this.catchUp(signal.reason, signal.areas)
      case 'items': {
        if (signal.op === 'delete') {
          this.deletedIds.add(signal.id)
          if (this.items.delete(signal.id)) {
            this.pins.delete(signal.id)
            this.forgetImage(signal.id)
            this.emit()
          }
          return
        }
        if (this.deletedIds.has(signal.id)) return traceForget(signal.id)
        const isNew = !this.items.has(signal.id) && !this.uploads.has(signal.id)
        if (!isNew) traceForget(signal.id)
        // The other stream (broadcast or postgres_changes) may have brought this version already.
        if (this.hasVersion(signal.id, signal.row?.updatedAt ?? signal.updatedAt)) return
        const row = signal.row ?? (await this.backend.getItem(signal.id))
        traceMark(signal.id, 'fetched')
        if (!row || this.disposed || this.deletedIds.has(row.id)) return
        if (this.hasVersion(row.id, row.updatedAt)) return
        this.noteSeen(row.updatedAt)
        this.items.set(row.id, await this.decryptItem(row))
        traceMark(row.id, 'decrypted')
        if (isNew) this.maybeNotify()
        this.emit()
        return
      }
      case 'threads': {
        if (signal.op === 'delete') {
          this.threads.delete(signal.id)
          for (const set of this.pins.values()) set.delete(signal.id)
        } else {
          const row = signal.row ?? (await this.backend.listThreads()).find((t) => t.id === signal.id)
          if (row) this.threads.set(row.id, await this.decryptThread(row))
        }
        this.emit()
        return
      }
      case 'pins': {
        if (signal.op === 'delete') this.removePinLocal(signal.threadId, signal.itemId)
        else this.addPinLocal(signal.threadId, signal.itemId)
        this.emit()
        return
      }
    }
  }

  /** Whether we already hold this version (or a newer one) of a confirmed item. */
  private hasVersion(id: string, updatedAt: string | undefined): boolean {
    const known = this.items.get(id)
    // Timestamps come from Postgres in one ISO format, so strings compare in order.
    return !!known && !known.pending && !!updatedAt && !!known.updatedAt && updatedAt <= known.updatedAt
  }

  // --- decryption ---------------------------------------------------

  private async decryptItem(row: ItemRow): Promise<Item> {
    const base: ItemBase = {
      id: row.id,
      createdAt: Date.parse(row.createdAt),
      updatedAt: row.updatedAt,
      expiresAt: row.expiresAt ? Date.parse(row.expiresAt) : null,
      sizeBytes: row.sizeBytes,
      chunkCount: row.chunkCount,
      deviceLabel: '',
    }
    try {
      const envelope = await openEnvelope(this.key, row.id, row.envelope)
      if (envelope.kind !== row.kind) throw new DropError('Item kind does not match its envelope')
      base.deviceLabel = envelope.deviceLabel
      return envelope.kind === 'text'
        ? { ...base, kind: 'text', text: envelope.text }
        : {
            ...base,
            kind: 'file',
            file: envelope,
            receiving: row.status === 'uploading',
            stalled: row.status === 'uploading' && Date.now() - Date.parse(row.updatedAt) > STALL_MS,
          }
    } catch (e) {
      return { ...base, kind: 'broken', reason: describe(e) }
    }
  }

  private async decryptThread(row: ThreadRow): Promise<Thread> {
    let name: string
    try {
      name = await openThreadName(this.key, row.id, row.nameEnvelope)
    } catch {
      name = '(unreadable thread)'
    }
    return { id: row.id, name, createdAt: Date.parse(row.createdAt) }
  }

  // --- sending ------------------------------------------------------

  /** Returns false (and shows why) if the text wasn't sent, so the composer can restore it. */
  async sendText(text: string, threadId: string | null): Promise<boolean> {
    if (utf8(text).length > MAX_TEXT_BYTES) {
      this.toast(`Messages can be at most ${formatBytes(MAX_TEXT_BYTES)}. Attach it as a file instead.`)
      return false
    }
    const id = crypto.randomUUID()
    const deviceLabel = this.options.prefs.current.deviceLabel
    const pending: TextItem = {
      id,
      kind: 'text',
      text,
      deviceLabel,
      createdAt: Date.now(),
      updatedAt: '',
      expiresAt: null,
      sizeBytes: 0,
      chunkCount: 0,
      pending: true,
    }
    this.items.set(id, pending)
    if (threadId) this.addPinLocal(threadId, id)
    this.emit()
    try {
      const envelope = await sealEnvelope(this.key, id, { v: 1, kind: 'text', text, deviceLabel })
      const row = await this.backend.insertItem({ id, kind: 'text', envelope, chunkCount: 0, sizeBytes: 0 })
      if (threadId) await this.backend.pin(threadId, id)
      this.items.set(id, { ...pending, createdAt: Date.parse(row.createdAt), updatedAt: row.updatedAt, pending: false })
      this.emit()
      return true
    } catch (e) {
      this.items.delete(id)
      if (threadId) this.removePinLocal(threadId, id)
      this.toastError(e, 'Couldn’t send')
      return false
    }
  }

  /** Queues files; they're prepared and uploaded one at a time to bound memory. */
  sendFiles(files: readonly File[], options: { sendOriginal: boolean; threadId: string | null }): void {
    for (const file of files) {
      const id = crypto.randomUUID()
      const controller = new AbortController()
      this.uploads.set(id, {
        id,
        fileName: file.name || 'untitled',
        size: file.size,
        threadId: options.threadId,
        createdAt: Date.now(),
        stage: 'queued',
        done: 0,
        total: file.size,
      })
      this.uploadControllers.set(id, controller)
      this.uploadQueue = this.uploadQueue.then(() => this.uploadOne(id, file, options, controller.signal))
    }
    this.emit()
  }

  cancelUpload(id: string): void {
    this.uploadControllers.get(id)?.abort()
  }

  private updateUpload(id: string, patch: Partial<Upload>): void {
    const upload = this.uploads.get(id)
    if (!upload) return
    this.uploads.set(id, { ...upload, ...patch })
    this.emit()
  }

  private reservedBytes(exceptId: string): number {
    let total = 0
    for (const upload of this.uploads.values()) {
      if (upload.id !== exceptId && (upload.stage === 'uploading' || upload.stage === 'saving')) total += upload.total
    }
    return total
  }

  private async uploadOne(
    id: string,
    file: File,
    options: { sendOriginal: boolean; threadId: string | null },
    signal: AbortSignal,
  ): Promise<void> {
    // Once the row exists, a failure must remove it and any chunks.
    let rowWritten = false
    let chunkCount = 0
    let touchTimer: number | undefined
    try {
      if (signal.aborted || this.disposed) throw new CancelledError()
      if (file.size > MAX_FILE_SIZE) throw new DropError(`${file.name} is over the ${formatBytes(MAX_FILE_SIZE)} limit`)
      this.updateUpload(id, { stage: 'preparing' })
      const prepared = await prepareFile(file, {
        deviceLabel: this.options.prefs.current.deviceLabel,
        sendOriginal: options.sendOriginal,
        codec: this.codec,
      })
      if (signal.aborted || this.disposed) throw new CancelledError()

      const used = this.buildSnapshot().usedBytes + this.reservedBytes(id)
      if (used + prepared.encryptedSize > STORAGE_LIMIT_BYTES) {
        const left = Math.max(0, STORAGE_LIMIT_BYTES - used)
        throw new DropError(
          `Not enough space for ${file.name}: it needs ${formatBytes(prepared.encryptedSize)} and ${formatBytes(left)} is left`,
        )
      }

      // The sealed row goes first, as 'uploading', so other devices can show
      // the file (name, size, "receiving…") while the chunks go up.
      chunkCount = prepared.chunkCount
      this.updateUpload(id, { stage: 'uploading', done: 0, total: prepared.stored.length })
      const envelope = await sealEnvelope(this.key, id, prepared.envelope)
      await this.backend.insertItem({
        id,
        kind: 'file',
        envelope,
        chunkCount: prepared.chunkCount,
        sizeBytes: prepared.encryptedSize,
        status: 'uploading',
      })
      rowWritten = true
      if (options.threadId) {
        await this.backend.pin(options.threadId, id).catch((e: unknown) => this.toastError(e, 'Couldn’t pin'))
        this.addPinLocal(options.threadId, id)
      }
      // Keep the row from looking abandoned during a long upload (see stale_uploads()).
      touchTimer = window.setInterval(() => void this.backend.setItemStatus(id, 'uploading').catch(() => {}), UPLOAD_TOUCH_MS)

      await uploadChunks(this.key, id, prepared, (i, ct, s) => this.backend.uploadChunk(id, i, ct, s), {
        signal,
        retry: RETRY,
        onProgress: (done, total) => this.updateUpload(id, { done, total }),
      })

      this.updateUpload(id, { stage: 'saving' })
      window.clearInterval(touchTimer)
      const row = await this.backend.setItemStatus(id, 'ready')
      rowWritten = false // complete: nothing to undo
      if (!this.disposed) this.items.set(id, await this.decryptItem(row))
    } catch (e) {
      if (!(e instanceof CancelledError)) this.toastError(e, 'Upload failed')
      if (rowWritten) {
        // Chunks first, then the row (see deleteItem). If this fails too,
        // retention cleanup sweeps it up once it's 30 minutes stale.
        try {
          await this.backend.removeChunks(id, chunkCount)
          await this.backend.deleteItem(id)
          this.deletedIds.add(id)
          this.items.delete(id)
          if (options.threadId) this.removePinLocal(options.threadId, id)
        } catch {
          // left for cleanup
        }
      }
    } finally {
      window.clearInterval(touchTimer)
      this.uploads.delete(id)
      this.uploadControllers.delete(id)
      this.emit()
    }
  }

  // --- reading files ------------------------------------------------

  async fetchFile(item: FileItem): Promise<DownloadedFile> {
    if (item.receiving) throw new DropError('This file is still uploading')
    this.downloads.set(item.id, { done: 0, total: item.file.storedSize })
    this.emit()
    try {
      return await downloadFile(
        this.key,
        item.id,
        item.chunkCount,
        item.file,
        (i, s) => this.backend.downloadChunk(item.id, i, s),
        {
          retry: RETRY,
          onProgress: (done, total) => {
            this.downloads.set(item.id, { done, total })
            this.emit()
          },
        },
      )
    } finally {
      this.downloads.delete(item.id)
      this.emit()
    }
  }

  /** Decrypts an image once per unlock; the object URL is revoked on lock or delete. */
  imageUrl(item: FileItem): Promise<string> {
    let url = this.imageUrls.get(item.id)
    if (!url) {
      url = this.fetchFile(item).then((f) => createObjectUrl(new Blob([f.bytes], { type: f.mime })))
      url.catch(() => this.imageUrls.delete(item.id))
      this.imageUrls.set(item.id, url)
    }
    return url
  }

  private forgetImage(id: string): void {
    const url = this.imageUrls.get(id)
    if (url) void url.then(revokeObjectUrl, () => {})
    this.imageUrls.delete(id)
  }

  // --- item actions -------------------------------------------------

  async deleteItem(id: string): Promise<void> {
    const item = this.items.get(id)
    if (!item) return
    try {
      // Chunks first: a row without chunks is visible and fails cleanly,
      // but chunks without a row would be invisible forever.
      if (item.chunkCount > 0) await this.backend.removeChunks(id, item.chunkCount)
      await this.backend.deleteItem(id)
      this.items.delete(id)
      this.deletedIds.add(id)
      this.pins.delete(id)
      this.forgetImage(id)
      this.emit()
    } catch (e) {
      this.toastError(e, 'Couldn’t delete')
    }
  }

  /** Makes the item's pins exactly `threadIds`. */
  async setItemThreads(itemId: string, threadIds: readonly string[]): Promise<void> {
    const current = this.pins.get(itemId) ?? EMPTY_SET
    const wanted = new Set(threadIds)
    try {
      for (const threadId of wanted) {
        if (!current.has(threadId)) {
          await this.backend.pin(threadId, itemId)
          this.addPinLocal(threadId, itemId)
        }
      }
      for (const threadId of [...current]) {
        if (!wanted.has(threadId)) {
          await this.backend.unpin(threadId, itemId)
          this.removePinLocal(threadId, itemId)
        }
      }
      await this.refreshItem(itemId) // expiry changes server-side
    } catch (e) {
      this.toastError(e, 'Couldn’t update pins')
    }
    this.emit()
  }

  async unpin(threadId: string, itemId: string): Promise<void> {
    try {
      await this.backend.unpin(threadId, itemId)
      this.removePinLocal(threadId, itemId)
      await this.refreshItem(itemId)
    } catch (e) {
      this.toastError(e, 'Couldn’t unpin')
    }
    this.emit()
  }

  private async refreshItem(id: string): Promise<void> {
    const row = await this.backend.getItem(id)
    if (row && !this.disposed) this.items.set(id, await this.decryptItem(row))
  }

  private addPinLocal(threadId: string, itemId: string): void {
    let set = this.pins.get(itemId)
    if (!set) this.pins.set(itemId, (set = new Set()))
    set.add(threadId)
  }

  private removePinLocal(threadId: string, itemId: string): void {
    const set = this.pins.get(itemId)
    if (!set) return
    set.delete(threadId)
    if (set.size === 0) this.pins.delete(itemId)
  }

  // --- threads ------------------------------------------------------

  async createThread(name: string): Promise<string | null> {
    const id = crypto.randomUUID()
    try {
      await this.backend.upsertThread(id, await sealThreadName(this.key, id, name))
      this.threads.set(id, { id, name, createdAt: Date.now() })
      this.emit()
      return id
    } catch (e) {
      this.toastError(e, 'Couldn’t create the thread')
      return null
    }
  }

  async renameThread(id: string, name: string): Promise<void> {
    const thread = this.threads.get(id)
    if (!thread) return
    try {
      await this.backend.upsertThread(id, await sealThreadName(this.key, id, name))
      this.threads.set(id, { ...thread, name })
      this.emit()
    } catch (e) {
      this.toastError(e, 'Couldn’t rename the thread')
    }
  }

  /** Unpins everything from it (the database restores their expiry) and deletes it. */
  async deleteThread(id: string): Promise<void> {
    try {
      await this.backend.deleteThread(id)
      this.threads.delete(id)
      const affected: string[] = []
      for (const [itemId, set] of this.pins) if (set.has(id)) affected.push(itemId)
      for (const itemId of affected) this.removePinLocal(id, itemId)
      await Promise.all(affected.map((itemId) => this.refreshItem(itemId)))
      this.emit()
    } catch (e) {
      this.toastError(e, 'Couldn’t delete the thread')
    }
  }

  // --- retention ----------------------------------------------------

  /** Unpinned files a retention change would recompute. */
  unpinnedFileCount(): number {
    let count = 0
    for (const item of this.items.values()) if (item.kind === 'file' && !this.pins.has(item.id)) count++
    return count
  }

  async setRetention(days: RetentionDays): Promise<void> {
    try {
      await this.backend.setRetention(days)
      this.retention = days
      await this.resync()
    } catch (e) {
      this.toastError(e, 'Couldn’t change retention')
    }
  }

  // --- toasts -------------------------------------------------------

  toast(message: string, tone: Toast['tone'] = 'error'): void {
    const toast = { id: this.nextToastId++, message, tone }
    this.toasts = [...this.toasts, toast].slice(-4)
    this.emit()
    window.setTimeout(() => this.dismissToast(toast.id), tone === 'error' ? 8000 : 4000)
  }

  dismissToast(id: number): void {
    this.toasts = this.toasts.filter((t) => t.id !== id)
    this.emit()
  }

  toastError(error: unknown, prefix?: string): void {
    const message = describe(error)
    this.toast(prefix ? `${prefix}: ${message}` : message)
  }
}

/** User-facing error text. Never includes plaintext (our errors don't carry any). */
export function describe(error: unknown): string {
  // fetch() network failures: Chrome, Firefox and Safari word them differently.
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
    return 'Can’t reach the server. Check your connection.'
  }
  const message = (error as { message?: unknown } | null)?.message
  if (typeof message === 'string' && /Failed to fetch|NetworkError|Load failed/i.test(message)) {
    return 'Can’t reach the server. Check your connection.'
  }
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return 'Something went wrong'
}
