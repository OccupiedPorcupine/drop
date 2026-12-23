// The Backend interface: everything the app needs from a server. The UI
// and store only ever talk to this, never to Supabase directly. Every
// byte array here is ciphertext; decryption happens in the store.

import type { Bytes } from '../core/bytes.ts'
import type { RetentionDays, VaultMeta } from './vaultMeta.ts'

export type ItemKind = 'text' | 'file'
/** A file's row is written before its chunks ('uploading'), then marked 'ready'. Text is always ready. */
export type ItemStatus = 'uploading' | 'ready'

export interface ItemRow {
  id: string
  /** ISO timestamps, as the server returns them. */
  createdAt: string
  updatedAt: string
  kind: ItemKind
  envelope: Bytes
  chunkCount: number
  /** Ciphertext bytes in storage (0 for text). */
  sizeBytes: number
  /** null = never expires. */
  expiresAt: string | null
  status: ItemStatus
}

export interface NewItem {
  id: string
  kind: ItemKind
  envelope: Bytes
  chunkCount: number
  sizeBytes: number
  /** Default 'ready'. */
  status?: ItemStatus
}

export interface ThreadRow {
  id: string
  createdAt: string
  nameEnvelope: Bytes
}

export interface PinRow {
  threadId: string
  itemId: string
}

export type ConnectionStatus = 'live' | 'polling' | 'offline'

/** Parts of the vault a catch-up refreshes: items; threads and pins; vault meta (retention). */
export interface SyncAreas {
  items: boolean
  threads: boolean
  meta: boolean
}

export const ALL_AREAS: SyncAreas = { items: true, threads: true, meta: true }
export const NO_AREAS: SyncAreas = { items: false, threads: false, meta: false }

/**
 * Change signals. An upsert may carry the row itself (the broadcast fast
 * path); otherwise the store refetches it by id. Either way the content is
 * only trusted once it decrypts: the AAD binds every envelope to its id.
 */
export type ChangeSignal =
  | { table: 'items'; op: 'upsert' | 'delete'; id: string; row?: ItemRow; updatedAt?: string }
  | { table: 'threads'; op: 'upsert' | 'delete'; id: string; row?: ThreadRow }
  | { table: 'pins'; op: 'upsert' | 'delete'; threadId: string; itemId: string }
  /**
   * Something may have changed (polling, reconnect, tab visible): catch up.
   * `areas` limits it to what moved (from the polled counters); default all.
   * `reason` is for timing logs.
   */
  | { table: 'all'; reason?: string; areas?: SyncAreas }

export interface Backend {
  readonly userId: string

  getVaultMeta(): Promise<VaultMeta | null>
  /** Saves retention and recomputes unpinned files' expiry; returns how many changed. */
  setRetention(days: RetentionDays): Promise<number>

  /** Newest first. With updatedSince, only rows changed after it. */
  listItems(options?: { updatedSince?: string }): Promise<ItemRow[]>
  listItemIds(): Promise<string[]>
  /** Row count only (cheap): lets a catch-up notice deletes without listing ids. */
  countItems(): Promise<number>
  getItem(id: string): Promise<ItemRow | null>
  getItems(ids: readonly string[]): Promise<ItemRow[]>
  insertItem(item: NewItem): Promise<ItemRow>
  /** Marks an upload ready, or (with 'uploading') touches it so it isn't taken for abandoned. Returns the row. */
  setItemStatus(id: string, status: ItemStatus): Promise<ItemRow>
  deleteItem(id: string): Promise<void>
  /** File items whose expires_at has passed (by the server's clock). */
  listExpiredItems(): Promise<{ id: string; chunkCount: number }[]>
  /** Uploads abandoned mid-way: 'uploading' and untouched for 30 minutes (server clock). */
  listStaleUploads(): Promise<{ id: string; chunkCount: number }[]>

  uploadChunk(itemId: string, index: number, ciphertext: Bytes, signal: AbortSignal): Promise<void>
  downloadChunk(itemId: string, index: number, signal: AbortSignal): Promise<Bytes>
  removeChunks(itemId: string, chunkCount: number): Promise<void>
  /** Item ids that have chunk folders in storage (to find orphaned uploads). */
  listChunkFolders(): Promise<{ itemId: string; createdAt: string | null }[]>
  /** One item's chunk objects, named by index. */
  listChunks(itemId: string): Promise<{ name: string; createdAt: string | null }[]>

  listThreads(): Promise<ThreadRow[]>
  upsertThread(id: string, nameEnvelope: Bytes): Promise<void>
  deleteThread(id: string): Promise<void>

  listPins(): Promise<PinRow[]>
  pin(threadId: string, itemId: string): Promise<void>
  unpin(threadId: string, itemId: string): Promise<void>

  /** Change signals plus connection status. Returns an unsubscribe function. */
  subscribe(onChange: (signal: ChangeSignal) => void, onStatus: (status: ConnectionStatus) => void): () => void
  status(): ConnectionStatus
}
