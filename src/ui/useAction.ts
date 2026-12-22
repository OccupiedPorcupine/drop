import { useCallback, useState } from 'react'
import { errorMessage } from './kit.tsx'

/** Runs one async action at a time and tracks busy/error state for a form. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }, [])

  return { busy, error, setError, run }
}
