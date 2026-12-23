// Developer timing for live updates, on the receiving device. Off unless
// this browser has localStorage['drop:debug-timing'] = '1' (set it by hand
// in the console; the app never sets it). Logs ids and milliseconds only,
// never content.
//
// Stages, per incoming item:
//   created→signal     server's created_at to the signal arriving here
//                      (crosses clocks: includes any device clock skew)
//   signal→fetched     getting the row (0 when the event carried it)
//   fetched→decrypted  opening the envelope
//   decrypted→rendered until the item has been painted

export const TIMING_FLAG = 'drop:debug-timing'

type Stage = 'fetched' | 'decrypted' | 'rendered'

interface Trace {
  source: string
  /** performance.now() at each stage. */
  signal: number
  fetched?: number
  decrypted?: number
  /** Server created_at minus device time at the signal, in ms (null if unknown). */
  createdToSignal: number | null
}

export interface TimingRecord {
  id: string
  source: string
  createdToSignal: number | null
  signalToFetched: number
  fetchedToDecrypted: number
  decryptedToRendered: number
  signalToRendered: number
}

let enabled: boolean | null = null
const traces = new Map<string, Trace>()
/** Finished records, newest last; kept small. Read by tests via window.__dropTiming. */
const records: TimingRecord[] = []

export function timingOn(): boolean {
  if (enabled === null) {
    try {
      enabled = window.localStorage.getItem(TIMING_FLAG) === '1'
    } catch {
      enabled = false
    }
  }
  return enabled
}

/** A new item is on its way. `signalAt` defaults to now (performance clock). */
export function traceSignal(id: string, source: string, createdAt: string | null, signalAt = performance.now()): void {
  if (!timingOn() || traces.has(id)) return
  const created = createdAt ? Date.parse(createdAt) : NaN
  const wallAtSignal = Date.now() - (performance.now() - signalAt)
  traces.set(id, { source, signal: signalAt, createdToSignal: Number.isNaN(created) ? null : Math.round(wallAtSignal - created) })
}

export function traceMark(id: string, stage: Stage): void {
  if (!timingOn()) return
  const trace = traces.get(id)
  if (!trace) return
  const now = performance.now()
  if (stage !== 'rendered') {
    trace[stage] ??= now
    return
  }
  traces.delete(id)
  const fetched = trace.fetched ?? trace.signal
  const decrypted = trace.decrypted ?? fetched
  const record: TimingRecord = {
    id,
    source: trace.source,
    createdToSignal: trace.createdToSignal,
    signalToFetched: Math.round(fetched - trace.signal),
    fetchedToDecrypted: Math.round(decrypted - fetched),
    decryptedToRendered: Math.round(now - decrypted),
    signalToRendered: Math.round(now - trace.signal),
  }
  records.push(record)
  if (records.length > 200) records.shift()
  ;(window as { __dropTiming?: TimingRecord[] }).__dropTiming = records
  // eslint-disable-next-line no-console -- opt-in developer timing: ids and ms only
  console.info(
    `[drop timing] ${record.source} ${id.slice(0, 8)}: created→signal ${record.createdToSignal ?? '?'} ms · ` +
      `signal→fetched ${record.signalToFetched} · fetched→decrypted ${record.fetchedToDecrypted} · ` +
      `decrypted→rendered ${record.decryptedToRendered} · signal→rendered ${record.signalToRendered} ms`,
  )
}

/** Drop traces for items that never rendered (deleted, filtered out). */
export function traceForget(id: string): void {
  traces.delete(id)
}
