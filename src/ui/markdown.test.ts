import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown.tsx'

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

describe('Markdown', () => {
  it('never renders raw HTML, but shows it as text', () => {
    const html = render('<script>alert(1)</script>\n\nhi <b onclick="x()">there</b> <img src=x onerror=alert(1)>')
    expect(html).not.toMatch(/<script|<b |<b>|<img/)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;b onclick=&quot;x()&quot;&gt;')
  })

  it('drops markdown images, so nothing is fetched', () => {
    expect(render('![tracker](https://example.com/t.png)')).not.toContain('<img')
  })

  it('neutralises javascript: links', () => {
    const html = render('[click](javascript:alert(1))')
    expect(html).not.toContain('javascript:')
  })

  it('opens links without leaking the opener or referrer', () => {
    expect(render('<https://example.com>')).toContain('rel="noopener noreferrer"')
  })

  it('renders GFM and highlights fenced code', () => {
    const html = render('| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1\n```')
    expect(html).toContain('<table')
    expect(html).toContain('hljs-keyword')
  })
})
