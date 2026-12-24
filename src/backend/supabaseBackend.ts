// Backend implemented on Supabase: PostgREST for rows, Storage for
// chunks. Live updates (subscribe/status) live in liveSync.ts.

import { fromBytea, toBytea, type Bytes } from '../core/bytes.ts'
import type { Database } from './database.types.ts'
import type { DropSupabase } from './supabase.ts'
import type { Backend, ChangeSignal, ConnectionStatus, ItemRow, NewItem, PinRow, ThreadRow } from './types.ts'
import { BackendError, getVaultMeta, type RetentionDays } from './vaultMeta.ts'

const BUCKET = 'blobs'
/** PostgREST's default max-rows; page through anything bigger. */
const PAGE = 1000
/** Keep `id=in.(…)` URLs well under any proxy's URL limit. */
const ID_BATCH = 100
const ITEM_COLUMNS = 'id, created_at, updated_at, kind, envelope, chunk_count, size_bytes, expires_at, status'

export type ItemsRow = Pick<
  Database['public']['Tables']['items']['Row'],
  'id' | 'created_at' | 'updated_at' | 'kind' | 'envelope' | 'chunk_count' | 'size_bytes' | 'expires_at' | 'status'
>

export function toItem(row: ItemsRow): ItemRow {
  if (row.kind !== 'text' && row.kind !== 'file') throw new BackendError(`Unknown item kind: ${row.kind}`)
  if (row.status !== 'uploading' && row.status !== 'ready') throw new BackendError(`Unknown item status: ${row.status}`)
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    kind: row.kind,
    envelope: fromBytea(row.envelope),
    chunkCount: row.chunk_count,
    sizeBytes: row.size_bytes,
    expiresAt: row.expires_at,
    status: row.status,
  }
}

function check(error: { message: string; code?: string } | null): void {
  if (error) throw new BackendError(error.message, error.code)
}

/** Network errors, 5xx, 408 and 429 are worth retrying; other 4xx aren't. */
export function isRetryable(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  if (typeof status !== 'number') return true
  return status >= 500 || status === 408 || status === 429
}

function chunkPath(userId: string, itemId: string, index: number): string {
  return `${userId}/${itemId}/${index}`
}

export class SupabaseBackend implements Backend {
  readonly userId: string
  private readonly supabase: DropSupabase
  private live: { subscribe: Backend['subscribe']; status: () => ConnectionStatus } | null = null

  constructor(supabase: DropSupabase, userId: string) {
    this.supabase = supabase
    this.userId = userId
  }

  /** The realtime/polling engine (liveSync.ts) plugs in here. */
  attachLive(live: { subscribe: Backend['subscribe']; status: () => ConnectionStatus }): void {
    this.live = live
  }

  get client(): DropSupabase {
    return this.supabase
  }

  // --- vault --------------------------------------------------------

  getVaultMeta() {
    return getVaultMeta(this.supabase)
  }

  async setRetention(days: RetentionDays): Promise<number> {
    // The generated type says number, but the function takes null (= forever).
    const { data, error } = await this.supabase.rpc('set_retention', { new_days: days as number })
    check(error)
    return data ?? 0
  }

  // --- items --------------------------------------------------------

  async listItems(options: { updatedSince?: string } = {}): Promise<ItemRow[]> {
    const rows: ItemRow[] = []
    for (let from = 0; ; from += PAGE) {
      let query = this.supabase.from('items').select(ITEM_COLUMNS)
      if (options.updatedSince) query = query.gt('updated_at', options.updatedSince)
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + PAGE - 1)
      check(error)
      rows.push(...(data ?? []).map(toItem))
      if (!data || data.length < PAGE) return rows
    }
  }

  async listItemIds(): Promise<string[]> {
    const ids: string[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.supabase.from('items').select('id').order('id').range(from, from + PAGE - 1)
      check(error)
      ids.push(...(data ?? []).map((r) => r.id))
      if (!data || data.length < PAGE) return ids
    }
  }

  async countItems(): Promise<number> {
    const { count, error } = await this.supabase.from('items').select('id', { count: 'exact', head: true })
    check(error)
    return count ?? 0
  }

  async getItem(id: string): Promise<ItemRow | null> {
    const { data, error } = await this.supabase.from('items').select(ITEM_COLUMNS).eq('id', id).maybeSingle()
    check(error)
    return data ? toItem(data) : null
  }

  async getItems(ids: readonly string[]): Promise<ItemRow[]> {
    const rows: ItemRow[] = []
    for (let i = 0; i < ids.length; i += ID_BATCH) {
      const { data, error } = await this.supabase
        .from('items')
        .select(ITEM_COLUMNS)
        .in('id', ids.slice(i, i + ID_BATCH))
      check(error)
      rows.push(...(data ?? []).map(toItem))
    }
    return rows
  }

  async insertItem(item: NewItem): Promise<ItemRow> {
    const { data, error } = await this.supabase
      .from('items')
      .insert({
        id: item.id,
        kind: item.kind,
        envelope: toBytea(item.envelope),
        chunk_count: item.chunkCount,
        size_bytes: item.sizeBytes,
        status: item.status ?? 'ready',
      })
      .select(ITEM_COLUMNS)
      .single()
    check(error)
    return toItem(data as ItemsRow)
  }

  async setItemStatus(id: string, status: ItemRow['status']): Promise<ItemRow> {
    const { data, error } = await this.supabase.from('items').update({ status }).eq('id', id).select(ITEM_COLUMNS).single()
    check(error)
    return toItem(data as ItemsRow)
  }

  async deleteItem(id: string): Promise<void> {
    const { error } = await this.supabase.from('items').delete().eq('id', id)
    check(error)
  }

  /** Judged by the database's clock (expired_items()), never this device's. */
  async listExpiredItems(): Promise<{ id: string; chunkCount: number }[]> {
    const { data, error } = await this.supabase.rpc('expired_items')
    check(error)
    return (data ?? []).map((r) => ({ id: r.id, chunkCount: r.chunk_count }))
  }

  async listStaleUploads(): Promise<{ id: string; chunkCount: number }[]> {
    const { data, error } = await this.supabase.rpc('stale_uploads')
    check(error)
    return (data ?? []).map((r) => ({ id: r.id, chunkCount: r.chunk_count }))
  }

  // --- chunks -------------------------------------------------------

  async uploadChunk(itemId: string, index: number, ciphertext: Bytes): Promise<void> {
    const { error } = await this.supabase.storage
      .from(BUCKET)
      .upload(chunkPath(this.userId, itemId, index), new Blob([ciphertext]), {
        contentType: 'application/octet-stream',
        upsert: false,
      })
    if (!error) return
    // A retry after a lost response finds the chunk already there: the bytes are identical.
    const code = (error as { code?: string }).code
    const statusCode = (error as { statusCode?: string }).statusCode
    if (code === 'ResourceAlreadyExists' || statusCode === '409') return
    throw error
  }

  async downloadChunk(itemId: string, index: number, signal: AbortSignal): Promise<Bytes> {
    const { data, error } = await this.supabase.storage
      .from(BUCKET)
      .download(chunkPath(this.userId, itemId, index), {}, { signal })
    if (error) throw error
    return new Uint8Array(await data.arrayBuffer())
  }

  async removeChunks(itemId: string, chunkCount: number): Promise<void> {
    const paths = Array.from({ length: chunkCount }, (_, i) => chunkPath(this.userId, itemId, i))
    for (let i = 0; i < paths.length; i += PAGE) {
      const { error } = await this.supabase.storage.from(BUCKET).remove(paths.slice(i, i + PAGE))
      if (error) throw error
    }
  }

  async listChunkFolders(): Promise<{ itemId: string; createdAt: string | null }[]> {
    const folders: { itemId: string; createdAt: string | null }[] = []
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await this.supabase.storage.from(BUCKET).list(this.userId, { limit: PAGE, offset })
      if (error) throw error
      for (const entry of data) folders.push({ itemId: entry.name, createdAt: entry.created_at })
      if (data.length < PAGE) return folders
    }
  }

  /** Lists one item's chunk objects (used to date and clean up orphans). */
  async listChunks(itemId: string): Promise<{ name: string; createdAt: string | null }[]> {
    const { data, error } = await this.supabase.storage.from(BUCKET).list(`${this.userId}/${itemId}`, { limit: PAGE })
    if (error) throw error
    return data.map((o) => ({ name: o.name, createdAt: o.created_at }))
  }

  // --- threads and pins ----------------------------------------------

  async listThreads(): Promise<ThreadRow[]> {
    const { data, error } = await this.supabase
      .from('threads')
      .select('id, created_at, name_envelope')
      .order('created_at')
      .limit(PAGE)
    check(error)
    return (data ?? []).map((r) => ({ id: r.id, createdAt: r.created_at, nameEnvelope: fromBytea(r.name_envelope) }))
  }

  async upsertThread(id: string, nameEnvelope: Bytes): Promise<void> {
    const { error } = await this.supabase.from('threads').upsert({ id, name_envelope: toBytea(nameEnvelope) })
    check(error)
  }

  async deleteThread(id: string): Promise<void> {
    const { error } = await this.supabase.from('threads').delete().eq('id', id)
    check(error)
  }

  async listPins(): Promise<PinRow[]> {
    const pins: PinRow[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.supabase
        .from('thread_items')
        .select('thread_id, item_id')
        .order('thread_id')
        .order('item_id')
        .range(from, from + PAGE - 1)
      check(error)
      pins.push(...(data ?? []).map((r) => ({ threadId: r.thread_id, itemId: r.item_id })))
      if (!data || data.length < PAGE) return pins
    }
  }

  async pin(threadId: string, itemId: string): Promise<void> {
    const { error } = await this.supabase.from('thread_items').insert({ thread_id: threadId, item_id: itemId })
    if (error?.code === '23505') return // already pinned
    check(error)
  }

  async unpin(threadId: string, itemId: string): Promise<void> {
    const { error } = await this.supabase.from('thread_items').delete().eq('thread_id', threadId).eq('item_id', itemId)
    check(error)
  }

  // --- live updates ---------------------------------------------------

  subscribe(onChange: (signal: ChangeSignal) => void, onStatus: (status: ConnectionStatus) => void): () => void {
    return this.live ? this.live.subscribe(onChange, onStatus) : () => {}
  }

  status(): ConnectionStatus {
    return this.live ? this.live.status() : 'offline'
  }
}
