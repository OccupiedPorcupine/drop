import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { classifyFile } from '../core/compression.ts'
import { formatBytes } from './format.ts'
import { Button, cx } from './kit.tsx'

export interface ComposerHandle {
  addFiles: (files: readonly File[]) => void
}

/** Pasted screenshots arrive as "image.png"; give them a useful name. */
function namePasted(file: File): File {
  if (file.name && file.name !== 'image.png') return file
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
  return new File([file], `Screenshot ${stamp}.${ext}`, { type: file.type, lastModified: file.lastModified })
}

export function Composer({
  onSendText,
  onSendFiles,
  placeholder,
  registerHandle,
}: {
  onSendText: (text: string) => Promise<boolean>
  onSendFiles: (files: File[], sendOriginal: boolean) => void
  placeholder: string
  registerHandle: (handle: ComposerHandle) => void
}) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sendOriginal, setSendOriginal] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    registerHandle({
      addFiles: (added) => {
        setFiles((prev) => [...prev, ...added])
        // So Enter sends them straight away.
        textareaRef.current?.focus()
      },
    })
  }, [registerHandle])

  // Grow with the content, up to a limit.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`
  }, [text])

  const hasImages = files.some((f) => classifyFile(f.name, f.type) === 'image')

  const send = () => {
    const toSend = text
    const attachments = files
    if (!toSend.trim() && attachments.length === 0) return
    setText('')
    setFiles([])
    if (attachments.length > 0) onSendFiles(attachments, sendOriginal)
    if (toSend.trim()) {
      void onSendText(toSend).then((ok) => {
        // Put the text back if it didn't go, unless something new was typed.
        if (!ok) setText((current) => current || toSend)
      })
    }
    textareaRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files]
    if (pasted.length === 0) return
    e.preventDefault()
    setFiles((prev) => [...prev, ...pasted.map(namePasted)])
  }

  return (
    <div className="border-t border-zinc-200 bg-white/80 p-3 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/80">
      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {files.map((file, i) => (
            <span
              key={`${file.name}-${i}`}
              className="inline-flex max-w-64 items-center gap-1.5 rounded-full bg-zinc-200 py-1 pr-1 pl-3 text-xs text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
            >
              <span className="truncate">{file.name}</span>
              <span className="text-zinc-500">{formatBytes(file.size)}</span>
              <button
                type="button"
                className="rounded-full px-1.5 hover:bg-zinc-300 dark:hover:bg-zinc-700"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          ))}
          {hasImages && (
            <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
              <input type="checkbox" checked={sendOriginal} onChange={(e) => setSendOriginal(e.target.checked)} />
              Send original
            </label>
          )}
        </div>
      )}
      <div className="flex items-end gap-2">
        <Button
          variant="ghost"
          className="shrink-0 px-2.5"
          aria-label="Attach files"
          title="Attach files"
          onClick={() => fileInputRef.current?.click()}
        >
          <svg viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
            <path d="M14.5 9.5 9 15a3.5 3.5 0 0 1-5-5l6.5-6.5a2.3 2.3 0 0 1 3.3 3.3L7.5 13a1.2 1.2 0 0 1-1.7-1.7L11 6" />
          </svg>
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const picked = [...(e.target.files ?? [])]
            if (picked.length) setFiles((prev) => [...prev, ...picked])
            e.target.value = ''
          }}
        />
        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label="Message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          autoComplete="off"
          spellCheck
          className={cx(
            'max-h-60 min-h-10 flex-1 resize-none rounded-xl border border-zinc-300 bg-white px-3 py-2 text-[15px] text-zinc-900',
            'placeholder:text-zinc-400 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 focus:outline-none',
            'dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100',
          )}
        />
        <Button variant="primary" className="shrink-0" onClick={send} disabled={!text.trim() && files.length === 0}>
          Send
        </Button>
      </div>
    </div>
  )
}
