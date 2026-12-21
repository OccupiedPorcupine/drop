# Drop

A private, end-to-end encrypted drop box for moving text, snippets, screenshots and files between my own devices. Everything is encrypted in the browser; servers only store ciphertext.

- **Frontend:** Vite + React + TypeScript, served from GitHub Pages at `/drop/`.
- **Backend:** Supabase (Postgres, Realtime, Storage, Auth with TOTP). The project is in Tokyo (`ap-northeast-1`): the new-project form only offered "Asia Pacific".
- **Crypto:** WebCrypto only (PBKDF2-SHA256 → AES-GCM-256).

## Development

```sh
npm install
npm run dev      # local dev server (no CSP; the build adds it)
npm run lint
npm test
npm run build
```

Pushing to `main` lints, tests, builds and deploys to Pages.

## Backend

Everything the backend needs lives in `supabase/migrations/`, so it can be rebuilt from scratch:

| Migration | What it does |
|---|---|
| `…000100_tables.sql` | `vault_meta`, `items`, `threads`, `thread_items`; grants; RLS |
| `…000200_storage.sql` | private `blobs` bucket (10 MB object limit) and its storage policies |
| `…000300_realtime.sql` | publishes `items`, `threads`, `thread_items` to Realtime |

Every RLS policy, on tables and on storage, requires the row (or the storage folder) to belong to the caller **and** the session to be `aal2` (password + TOTP). A password-only session can read or write nothing.

### Applying migrations to the hosted project

```sh
npx supabase login
npx supabase link --project-ref nrprwwuvkxfnpjmrlnkb   # asks for the database password
npx supabase db push
```

### Testing the access rules locally (needs Docker)

```sh
npx supabase start
npx supabase test db     # pgTAP tests in supabase/tests/database/
npx supabase stop
```

The tests simulate sessions by setting JWT claims, so they need no keys. The `service_role` key is never used by this app and must never be committed.

## Reachability probe

`public/probe/` is a standalone page, served at `/drop/probe/`, that checks from a given browser whether GitHub, Supabase REST, Storage and Realtime are reachable, and which browser APIs Drop needs are available. It has no dependencies and ships as-is through the Vite build.
