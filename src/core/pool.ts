// Bounded concurrency, cancellation and retry with exponential backoff.

import { CancelledError } from './errors.ts'

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CancelledError()
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError())
    const onAbort = () => {
      clearTimeout(timer)
      reject(new CancelledError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface RetryOptions {
  /** Total attempts, including the first. */
  attempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  /** Return false for errors that retrying can't fix (e.g. 4xx). */
  isRetryable?: (error: unknown) => boolean
  /** Injected for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  signal: AbortSignal | undefined,
  options: RetryOptions = {},
): Promise<T> {
  const { attempts = 5, baseDelayMs = 500, maxDelayMs = 8000, isRetryable = () => true, sleep: wait = sleep } = options
  for (let attempt = 1; ; attempt++) {
    throwIfAborted(signal)
    try {
      return await fn()
    } catch (error) {
      if (signal?.aborted) throw new CancelledError()
      if (error instanceof CancelledError || attempt >= attempts || !isRetryable(error)) throw error
      // Exponential backoff with jitter: 0.5x..1x of base * 2^(attempt-1), capped.
      const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1))
      await wait(ceiling * (0.5 + Math.random() * 0.5), signal)
    }
  }
}

/**
 * Runs task(0..count-1) with at most `concurrency` in flight. The first
 * failure aborts the rest and is rethrown; an outer abort throws CancelledError.
 */
export async function runPool(
  count: number,
  concurrency: number,
  task: (index: number, signal: AbortSignal) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  const inner = new AbortController()
  const forward = () => inner.abort()
  signal?.addEventListener('abort', forward, { once: true })

  let next = 0
  let firstError: unknown = null
  const worker = async () => {
    while (!inner.signal.aborted && next < count) {
      const index = next++
      try {
        await task(index, inner.signal)
      } catch (error) {
        if (firstError === null) firstError = error
        inner.abort()
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, count) }, worker))
  } finally {
    signal?.removeEventListener('abort', forward)
  }
  if (signal?.aborted) throw new CancelledError()
  if (firstError !== null) throw firstError instanceof Error ? firstError : new Error('Task failed', { cause: firstError })
}
