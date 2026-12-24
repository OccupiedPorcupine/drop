# Drop

A private, end-to-end encrypted drop box for moving text, snippets, screenshots and files between my own devices. Everything is encrypted in the browser; servers only store ciphertext.

- **Frontend:** Vite + React + TypeScript, served from GitHub Pages at `/drop/`.
- **Backend:** Supabase (Postgres, Realtime, Storage, Auth with TOTP). The project is in Tokyo (`ap-northeast-1`): the new-project form only offered "Asia Pacific".
- **Crypto:** WebCrypto only (PBKDF2-SHA256 → AES-GCM-256).

## Using it

1. **First visit in a browser:** say whether the device is **trusted** (your own Mac or phone: stays signed in, and stays unlocked across reloads) or **untrusted** (a machine you don't control: closing the tab signs out, and every reload asks for the passphrase), and give it a label like "Mac" or "Dev box".
2. **Sign in** with email and password, then the 6-digit code from your authenticator app. The first sign-in sets the authenticator up by showing a QR code.
3. **Unlock** with your passphrase. The very first unlock creates it. **A lost passphrase means all data is gone.** On a trusted device a reload doesn't ask again until 2 days pass without use (see "Staying unlocked" below).
4. **Send:**
   - Type and press Enter; Shift+Enter adds a new line. Markdown and code blocks render, and pasted code without fences is shown as code.
   - Paste a screenshot, drop files anywhere on the window, or use the paperclip. Dropped files are attached to the message; press Enter to send. Large images are re-encoded to WebP (JPEG on Safari) unless you tick "Send original".
5. **Threads** are pinboards. The Inbox shows everything; a thread shows only what's pinned to it, and one item can be pinned to several. Sending while viewing a thread pins to it.
6. **Expiry:** unpinned files expire after the retention period (30 days by default; also 7, 90 or forever, in Settings). Pinned files and text never expire. Whichever device is open deletes expired files: on unlock and every 6 hours. It also removes uploads that were abandoned partway (untouched for 30 minutes).
7. **Locking:** double-tap Esc, press Lock, or leave the app idle: 2 days on a trusted device, 120 minutes on an untrusted one (configurable in Settings). Content also blurs when the window loses focus.

The pill next to the title shows **Live** (websocket), **Polling** (websocket blocked: checks every 2 s) or **Offline**.

## Encryption and what the server can see

All encryption happens in the browser with WebCrypto (`src/core/`).

- **Key:** passphrase → PBKDF2-SHA256, 600,000 iterations, random 16-byte salt → AES-GCM-256. The key is non-extractable. It never reaches any server, and on untrusted devices it is only held in memory. A wrong passphrase is detected by decrypting `key_check`, a sealed known constant.
- **Staying unlocked (trusted devices only, issue #10):** after an unlock, the same non-extractable `CryptoKey` is kept in this browser's IndexedDB (`drop-keys`) with only the user id and the time of last use. Page script can use it to decrypt but can't read its bytes. A reload uses it instead of asking for the passphrase, if it's still fresh and still decrypts `key_check`. It's deleted on Lock, double-Esc, sign-out, switching the device to untrusted, turning off "Stay unlocked after reload" in Settings, and once the idle limit (2 days by default) passes with no input in any tab. **The trade-off:** while it's kept, anyone who can use this browser profile can open the vault without the passphrase, and the key is on disk in the browser's storage. Untrusted devices never keep it.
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
| That a file is being sent, and its final stored size, from the moment its upload starts (not when it finishes), and when it finishes | `items.status` (`uploading` → `ready`), `size_bytes`, `updated_at` |
| Whether an item is text or a file | `items.kind` |
| Sizes: envelope length (roughly the text length plus file-name length) and the exact file size after compression | `items.envelope`, `size_bytes`, `chunk_count`, Storage object sizes |
| How many threads exist and which items are pinned to which | `threads`, `thread_items` |
| A copy of each change (the encrypted row, or just ids for deletes and pins), kept for about 3 days, even after the item is deleted | `realtime.messages` (the broadcast fast path) |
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
| `…000100_expiry_and_sync.sql` | file expiry computed in the database (on insert, pin, unpin and thread delete); `set_retention()`; the `sync_state` change counter that polling reads |
| `…000200_expired_items.sql` | `expired_items()`: which files have expired, by the database's clock rather than the device's |
| `…000100_broadcast_rows.sql` | triggers that broadcast each change, with the encrypted row, on the private topic `user:<uid>`; the `realtime.messages` policy that lets only that user, at `aal2`, receive it |
| `…000200_upload_status.sql` | `items.status` (`uploading` → `ready`, never back); `stale_uploads()`: uploads untouched for 30 minutes, by the server's clock |
| `…000300_sync_areas.sql` | per-area `sync_state` counters (items; threads and pins; vault meta), so polling fetches only what moved |

Every RLS policy, on tables and on storage, requires the row (or the storage folder) to belong to the caller **and** the session to be `aal2` (password + TOTP). A password-only session can read or write nothing.

### Applying migrations to the hosted project

```sh
npx supabase login
npx supabase link --project-ref nrprwwuvkxfnpjmrlnkb
npx supabase db push --remote   # the CLI targets the local stack unless told otherwise
```

### Testing the access rules locally (needs Docker)

```sh
npx supabase start
npx supabase test db     # pgTAP tests in supabase/tests/database/
npx supabase stop
```

The tests simulate sessions by setting JWT claims, so they need no keys. The `service_role` key is never used by this app and must never be committed.

### Running the app against the local stack

With the stack running, put the local URL and the local **publishable** key (from `npx supabase status`) in `.env.local`, which is gitignored:

```sh
VITE_SUPABASE_URL=http://127.0.0.1:55321
VITE_SUPABASE_KEY=sb_publishable_…
```

`npm run dev` then uses the local stack. Production builds ignore these and always use the hosted project. The local config uses ports 553xx so it doesn't clash with other Supabase projects on the same machine.

## How live updates work

- **Live:** two Realtime streams carry each change, on one websocket:
  - **Broadcast (fast path):** a trigger on items, threads and pins sends the changed row as the app reads it, envelope still encrypted, on the private channel `user:<uid>`. The receiver decrypts it without a refetch. Rows with an envelope over 64 KiB, and deletes, are sent as ids only. Only that user, at `aal2`, may join the channel: a policy on `realtime.messages`. Supabase keeps these messages for about 3 days.
  - **`postgres_changes`:** id-only signals on a separate public channel; the app refetches the row by id. It's kept as a second path in case a broadcast is lost (`realtime.send` turns its errors into warnings and never fails the write). This channel decides Live vs Polling.

  Whichever arrives first is applied. The other is skipped by id and `updated_at` without a refetch, and a deleted id is never brought back by a late upsert. Either way, content is only trusted once it decrypts: the AAD binds every envelope to its id. The private channel joins after the other one. If it's refused (for example, before the migration is applied), the app carries on with `postgres_changes` alone and tries again at the next reconnect.
- **Incoming files** show up on other devices as soon as the upload starts: the sender writes the encrypted row first as `uploading`, with the name and size inside the envelope, then uploads the chunks and marks it `ready`. Until then, other devices show "Receiving…" and offer no download. A long upload touches its row every 5 minutes, so one untouched for 30 minutes is treated as abandoned and cleaned up.
- **Fallback:** if the websocket hasn't joined within 5 s, or drops 3 times in 2 minutes, the app polls. Every 2 s it reads one tiny row (`sync_state`): a total counter plus one per area (items; threads and pins; vault settings), each bumped by a trigger. When one moves, it fetches only that area. For items, that's the rows changed since the last one it saw, plus a row count to notice deletes. It goes back to Live once the websocket has held for 30 s. While Live it still reads the counter every 15 s, so a socket that's connected but silent can't leave the view stale for long.
- **Background tabs:** the Realtime heartbeat runs in a small Web Worker (`public/realtime-worker.js`, served from our own origin, allowed by `worker-src 'self'`). Hidden tabs throttle ordinary timers enough for the server to drop the socket, but worker timers keep going.
- **Replacing a dead socket:** the app closes the socket and joins a fresh channel straight away, catching up and polling until it's back, when:
  - a heartbeat fails or times out;
  - the page comes back from the back/forward cache (`pageshow` with `persisted`) or is unfrozen (`resume`);
  - the machine wakes from sleep: the 1 s ticker sees a gap of 10 s or more while the tab is visible.
- **Catch-up** runs after every (re)connect, when the tab becomes visible or the window gets focus (at most once a second), and when the network returns.

### Measuring it

Set `localStorage['drop:debug-timing'] = '1'` in a browser's console and reload. From then on, that browser logs one line per incoming item, with ids and milliseconds only:

- **created→signal:** from the row's `created_at` (server clock) to the signal arriving. It includes any clock skew between the device and the server.
- **signal→fetched:** time to fetch the row.
- **fetched→decrypted:** time to decrypt it.
- **decrypted→rendered:** time until it's on screen.

The records are also kept in `window.__dropTiming`. To stop, remove the key.

## Reachability probe

`public/probe/` is a standalone page, served at `/drop/probe/`, that checks from a given browser whether GitHub, Supabase REST, Storage and Realtime are reachable, and which browser APIs Drop needs are available. It has no dependencies and ships as-is through the Vite build.
