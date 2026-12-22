# Drop

A private, end-to-end encrypted drop box for moving text, snippets, screenshots and files between my own devices. Everything is encrypted in the browser; servers only store ciphertext.

- **Frontend:** Vite + React + TypeScript, served from GitHub Pages at `/drop/`.
- **Backend:** Supabase (Postgres, Realtime, Storage, Auth with TOTP). The project is in Tokyo (`ap-northeast-1`): the new-project form only offered "Asia Pacific".
- **Crypto:** WebCrypto only (PBKDF2-SHA256 → AES-GCM-256).

## Encryption and what the server can see

All encryption happens in the browser with WebCrypto (`src/core/`).

- **Key:** passphrase → PBKDF2-SHA256, 600,000 iterations, random 16-byte salt → AES-GCM-256. The key is non-extractable and only held in memory. It is never stored on any device or server. A wrong passphrase is detected by decrypting `key_check`, a sealed known constant.
- **Every encryption** uses a fresh random 96-bit IV and binds its context as additional authenticated data (AAD), so ciphertext can't be moved, swapped or reordered:
  - item envelope: `item:{id}:envelope`
  - file chunk: `item:{id}:chunk:{index}:{count}`
  - thread name: `thread:{id}:name`
- **Files** are compressed first (gzip for text, WebP or JPEG for large images), then split into 8 MiB chunks. Each chunk is encrypted separately. Downloads are verified against a SHA-256 stored inside the encrypted envelope.
- **There is no recovery.** A lost passphrase means all data is gone.

**Inside ciphertext (unreadable to Supabase, GitHub or anyone with database access):** message text, file names, MIME types, device labels, thread names, original file hashes and the compression method.

**Visible to the server (metadata exposure):**

| Visible | Where |
|---|---|
| That an account exists, its email, and login and TOTP events | Supabase Auth |
| When each item was created and updated, and when files expire | `items.created_at`, `updated_at`, `expires_at` |
| Whether an item is text or a file | `items.kind` |
| Sizes: envelope length (roughly the text length plus file-name length) and the exact file size after compression | `items.envelope`, `size_bytes`, `chunk_count`, Storage object sizes |
| How many threads exist and which items are pinned to which | `threads`, `thread_items` |
| IP addresses, user agents and request timing | Supabase and GitHub Pages logs |

The server could also delete data, or replay an older version of a row, but it cannot read or forge content without the passphrase.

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
