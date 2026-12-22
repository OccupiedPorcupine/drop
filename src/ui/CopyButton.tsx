import { useState } from 'react'
import { cx } from './kit.tsx'

/** writeText needs a user gesture on some browsers; a click always is one. */
export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => setState('copied'),
      () => setState('failed'),
    )
    window.setTimeout(() => setState('idle'), 1500)
  }
  return (
    <button
      type="button"
      onClick={copy}
      title={label}
      aria-label={label}
      className={cx(
        'rounded-md border border-zinc-300 bg-white/90 px-2 py-0.5 text-xs text-zinc-700 hover:bg-zinc-100',
        'dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-200 dark:hover:bg-zinc-700',
        className,
      )}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}
    </button>
  )
}
