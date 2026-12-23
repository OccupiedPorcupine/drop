import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { SUPABASE_URL } from './src/config.ts'

const supabaseHost = new URL(SUPABASE_URL).host

// GitHub Pages can't send headers, so the CSP goes in a <meta> tag.
// Build only: the dev server relies on an inline React Refresh preamble.
const csp = [
  "default-src 'self'",
  "script-src 'self'",
  // The Realtime heartbeat worker, served from our own origin (public/realtime-worker.js).
  "worker-src 'self'",
  `connect-src 'self' https://${supabaseHost} wss://${supabaseHost} https://api.github.com`,
  "img-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function cspMeta(): Plugin {
  return {
    name: 'drop-csp-meta',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' },
    ],
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: '/drop/',
  plugins: [react(), tailwindcss(), cspMeta()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Real crypto over 20 MB files; CI runners are slower than a laptop.
    testTimeout: 20_000,
  },
})
