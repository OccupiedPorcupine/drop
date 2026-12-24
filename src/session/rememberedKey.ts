// Trusted devices only (issue #10): keeps the vault key across reloads.
//
// The key is the same non-extractable AES-GCM CryptoKey that unlocking
// derives, stored in IndexedDB by structured clone. Page script can use it
// to decrypt but can never read its bytes. Nothing else is stored with it:
// the user id it belongs to and when this device was last used.
//
// It is deleted on Lock, double-Esc, sign-out, switching to untrusted, turning
// the setting off, and once the idle limit passes with no input in any tab.
// Every failure here falls back to asking for the passphrase.

const DB_NAME = 'drop-keys'
const STORE = 'keys'
const RECORD_ID = 'vault'
/** Activity is written at most this often. */
export const TOUCH_EVERY_MS = 60_000
/** A lastActive this far ahead of the clock means the clock went back: don't trust it. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000

export interface RememberedKey {
  userId: string
  key: CryptoKey
  lastActive: number
}

function isRecord(value: unknown): value is RememberedKey {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r.userId === 'string' &&
    typeof r.lastActive === 'number' &&
    Number.isFinite(r.lastActive) &&
    typeof CryptoKey !== 'undefined' &&
    r.key instanceof CryptoKey &&
    !r.key.extractable &&
    r.key.algorithm.name === 'AES-GCM'
  )
}

/** True while the stored record still belongs to this user and hasn't gone idle. */
export function isFresh(value: unknown, userId: string, now: number, maxIdleMs: number): value is RememberedKey {
  if (!isRecord(value) || value.userId !== userId) return false
  if (value.lastActive > now + MAX_CLOCK_SKEW_MS) return false
  return now - value.lastActive < maxIdleMs
}

/** True when the record has gone idle (or is unusable) and should be deleted. */
export function isStale(value: unknown, now: number, maxIdleMs: number): boolean {
  return !isRecord(value) || !isFresh(value, value.userId, now, maxIdleMs)
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'))
    request.onblocked = () => reject(new Error('IndexedDB open blocked'))
  })
}

/** Runs one transaction on the record and resolves once it has committed. */
async function withRecord<T>(
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      let result: T
      body(tx.objectStore(STORE), (value) => {
        result = value
      })
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
    })
  } finally {
    db.close()
  }
}

/** Stores the key for this user, marked as used now. */
export async function rememberKey(userId: string, key: CryptoKey, now: number): Promise<void> {
  if (key.extractable) return // never store raw key bytes
  const record: RememberedKey = { userId, key, lastActive: now }
  await withRecord<void>('readwrite', (store, done) => {
    store.put(record, RECORD_ID)
    done(undefined)
  }).catch(() => undefined)
}

/** The stored key if it's still fresh for this user; deletes it otherwise. */
export async function recallKey(userId: string, now: number, maxIdleMs: number): Promise<CryptoKey | null> {
  try {
    return await withRecord<CryptoKey | null>('readwrite', (store, done) => {
      done(null)
      const get = store.get(RECORD_ID)
      get.onsuccess = () => {
        if (get.result === undefined) return
        if (isFresh(get.result, userId, now, maxIdleMs)) done(get.result.key)
        else store.delete(RECORD_ID)
      }
    })
  } catch {
    return null
  }
}

/** Marks the device as used now. Never creates a record: a forgotten key stays forgotten. */
export async function touchKey(now: number): Promise<void> {
  await withRecord<void>('readwrite', (store, done) => {
    done(undefined)
    const get = store.get(RECORD_ID)
    get.onsuccess = () => {
      if (isRecord(get.result) && get.result.lastActive < now) store.put({ ...get.result, lastActive: now }, RECORD_ID)
    }
  }).catch(() => undefined)
}

/** Deletes the stored key. */
export async function forgetKey(): Promise<void> {
  await withRecord<void>('readwrite', (store, done) => {
    store.delete(RECORD_ID)
    done(undefined)
  }).catch(() => undefined)
}

/**
 * Deletes the stored key only if it has gone idle. An idle tab locks itself,
 * but another tab may still be in use and keeping the key fresh.
 */
export async function forgetIfIdle(now: number, maxIdleMs: number): Promise<void> {
  await withRecord<void>('readwrite', (store, done) => {
    done(undefined)
    const get = store.get(RECORD_ID)
    get.onsuccess = () => {
      if (get.result !== undefined && isStale(get.result, now, maxIdleMs)) store.delete(RECORD_ID)
    }
  }).catch(() => undefined)
}
