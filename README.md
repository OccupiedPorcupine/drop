# Drop

A private, end-to-end encrypted drop box for moving text, snippets, screenshots and files between my own devices. Everything is encrypted in the browser; servers only store ciphertext.

Status: Phase 0 (reachability probe).

## Reachability probe

`public/probe/` is a standalone page, served at `/drop/probe/`, that checks from a given browser whether GitHub, Supabase REST, Supabase Storage and Supabase Realtime are reachable, and which browser APIs Drop needs are available. It has no dependencies and no build step.

The Supabase URL and anon/publishable key come from `public/probe/config.js`, from the URL hash (`#url=...&key=...`), or can be typed into the page. Both values are public by design.
