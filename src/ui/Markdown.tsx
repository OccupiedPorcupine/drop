// Text messages as markdown: GFM, syntax highlighting, a copy button on
// every code block. Raw HTML is never rendered: there's no rehype-raw, and
// remarkHtmlAsText turns it into plain text first, so a pasted HTML
// snippet shows up literally (React escapes it) instead of vanishing.
// Images are disallowed so a message can't make the browser fetch
// anything (the CSP would block it anyway).

import { memo, useMemo, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { fenceAsCode, looksLikeCode } from './format.ts'
import { CopyButton } from './CopyButton.tsx'

interface HastNode {
  type: string
  value?: string
  children?: HastNode[]
}

function textOf(node: HastNode | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(textOf).join('')
}

const components: Components = {
  pre({ node, children }) {
    return (
      <div className="group/code relative my-2">
        <pre className="overflow-x-auto rounded-lg bg-zinc-100 p-3 text-[13px] leading-relaxed dark:bg-zinc-950">
          {children}
        </pre>
        <CopyButton
          text={textOf(node).replace(/\n$/, '')}
          className="absolute top-1.5 right-1.5 opacity-70 group-hover/code:opacity-100"
          label="Copy code"
        />
      </div>
    )
  },
  a({ href, children }) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-sky-600 underline dark:text-sky-400">
        {children}
      </a>
    )
  },
  table({ children }) {
    return (
      <div className="my-2 overflow-x-auto">
        <table className="text-sm">{children}</table>
      </div>
    )
  },
}

interface MdastNode {
  type: string
  children?: MdastNode[]
}

/** Raw HTML nodes become text nodes (same `value`), so they render escaped. */
export function remarkHtmlAsText() {
  const visit = (node: MdastNode) => {
    if (node.type === 'html') node.type = 'text'
    node.children?.forEach(visit)
  }
  return visit
}

const remarkPlugins = [remarkGfm, remarkHtmlAsText]
const rehypePlugins = [[rehypeHighlight, { detect: true, ignoreMissing: true }]] as const

export const Markdown = memo(function Markdown({ text }: { text: string }): ReactNode {
  const source = useMemo(() => (looksLikeCode(text) ? fenceAsCode(text) : text), [text])
  return (
    <div className="markdown min-w-0 text-[15px] leading-relaxed break-words">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins as never}
        components={components}
        disallowedElements={['img']}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
})
