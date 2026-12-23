// Dropping files anywhere on the window, the way chat apps do it.

import { useEffect, useRef, useState } from 'react'

/** Only drags that carry files from outside the page; text and in-page drags are left alone. */
export function isFileDrag(e: DragEvent): boolean {
  return e.dataTransfer?.types.includes('Files') ?? false
}

/** Splits a drop into readable files and folders (a folder can't be read as one File). */
export function droppedFiles(dt: DataTransfer): { files: File[]; folders: number } {
  const items = [...dt.items].filter((item) => item.kind === 'file')
  if (items.length === 0) return { files: [...dt.files], folders: 0 }
  const files: File[] = []
  let folders = 0
  for (const item of items) {
    if (item.webkitGetAsEntry()?.isDirectory) {
      folders++
      continue
    }
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  return { files, folders }
}

/**
 * A file dropped where nothing handles it makes the browser open it, leaving
 * the app (and, when unlocked, throwing away the in-memory key). Refuse those
 * drops everywhere; the unlocked app accepts them on top of this.
 */
export function preventFileNavigation(target: Window = window): void {
  const refuse = (e: DragEvent) => {
    if (!isFileDrag(e) || e.defaultPrevented) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  }
  target.addEventListener('dragover', refuse)
  target.addEventListener('drop', refuse)
}

/** No dragover for this long means the drag left (Safari doesn't always send dragleave). */
const DRAG_IDLE_MS = 1_000

/** Accepts files dropped anywhere on the window. Returns whether a file drag is over it. */
export function useWindowFileDrop(onDrop: (dt: DataTransfer) => void): boolean {
  const [dragging, setDragging] = useState(false)
  const onDropRef = useRef(onDrop)
  useEffect(() => {
    onDropRef.current = onDrop
  })

  useEffect(() => {
    let depth = 0
    let idle: number | undefined
    const hide = () => {
      depth = 0
      window.clearTimeout(idle)
      setDragging(false)
    }
    const enter = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      depth++
      setDragging(true)
    }
    const over = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      setDragging(true)
      window.clearTimeout(idle)
      idle = window.setTimeout(hide, DRAG_IDLE_MS)
    }
    const leave = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) hide()
    }
    const drop = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      e.preventDefault()
      hide()
      if (e.dataTransfer) onDropRef.current(e.dataTransfer)
    }
    // Capture, so this runs before the page-wide refusal in preventFileNavigation.
    const opts = { capture: true }
    window.addEventListener('dragenter', enter, opts)
    window.addEventListener('dragover', over, opts)
    window.addEventListener('dragleave', leave, opts)
    window.addEventListener('drop', drop, opts)
    window.addEventListener('dragend', hide, opts)
    return () => {
      window.clearTimeout(idle)
      window.removeEventListener('dragenter', enter, opts)
      window.removeEventListener('dragover', over, opts)
      window.removeEventListener('dragleave', leave, opts)
      window.removeEventListener('drop', drop, opts)
      window.removeEventListener('dragend', hide, opts)
    }
  }, [])

  return dragging
}
