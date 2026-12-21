-- Drop: core tables and row-level security.
--
-- Every sensitive value (text, file names, MIME types, device labels,
-- thread names) is AES-GCM ciphertext produced in the browser. Postgres
-- only sees ids, timestamps, sizes, kinds, chunk counts and links.
--
-- Every policy requires the row to belong to the caller AND the session
-- to be aal2 (password + TOTP), so a password-only session can do nothing.

-- ---------------------------------------------------------------------
-- updated_at maintenance (polling uses updated_at > lastSeen)
-- ---------------------------------------------------------------------
create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- vault_meta: one row per user, holds what's needed to derive and
-- verify the vault key. Contains no key material.
-- ---------------------------------------------------------------------
create table public.vault_meta (
  user_id        uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  kdf_salt       bytea not null check (octet_length(kdf_salt) = 16),
  kdf_iterations int   not null check (kdf_iterations >= 600000),
  key_check      bytea not null,
  -- null = keep forever
  retention_days int   default 30 check (retention_days in (7, 30, 90)),
  created_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- items: one row per text message or file. envelope is the encrypted
-- JSON (AAD 'item:{id}:envelope'). File bytes live in Storage.
-- ---------------------------------------------------------------------
create table public.items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  kind        text not null check (kind in ('text', 'file')),
  envelope    bytea not null,
  chunk_count int not null default 0 check (chunk_count >= 0),
  -- total ciphertext size, for the storage meter
  size_bytes  bigint not null default 0 check (size_bytes >= 0),
  -- null = never expires; text never expires
  expires_at  timestamptz,
  constraint items_text_never_expires check (kind = 'file' or expires_at is null),
  constraint items_text_has_no_chunks check (kind = 'file' or chunk_count = 0),
  -- lets thread_items pin to the owner's rows only (composite FK below)
  constraint items_id_user_key unique (id, user_id)
);

create index items_user_created_idx on public.items (user_id, created_at desc);
create index items_user_updated_idx on public.items (user_id, updated_at);
create index items_expires_idx on public.items (expires_at) where expires_at is not null;

create trigger items_set_updated_at
  before update on public.items
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- threads: pinboards. The name is ciphertext (AAD 'thread:{id}:name').
-- ---------------------------------------------------------------------
create table public.threads (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  name_envelope bytea not null,
  constraint threads_id_user_key unique (id, user_id)
);

create index threads_user_idx on public.threads (user_id);

-- ---------------------------------------------------------------------
-- thread_items: which items are pinned to which threads. Deleting a
-- thread or an item removes the pins, never the other side.
-- Composite FKs include user_id, so a pin can only join one user's
-- thread to the same user's item.
-- ---------------------------------------------------------------------
create table public.thread_items (
  thread_id  uuid not null,
  item_id    uuid not null,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (thread_id, item_id),
  foreign key (thread_id, user_id) references public.threads (id, user_id) on delete cascade,
  foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade
);

create index thread_items_item_idx on public.thread_items (item_id);
create index thread_items_user_idx on public.thread_items (user_id);

-- ---------------------------------------------------------------------
-- Privileges: nothing for anon; only the operations the app uses for
-- authenticated. RLS below narrows these to the caller's aal2 rows.
-- ---------------------------------------------------------------------
revoke all on public.vault_meta, public.items, public.threads, public.thread_items from anon, authenticated;

grant select, insert, update        on public.vault_meta   to authenticated;
grant select, insert, update, delete on public.items        to authenticated;
grant select, insert, update, delete on public.threads      to authenticated;
grant select, insert, delete         on public.thread_items to authenticated;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table public.vault_meta   enable row level security;
alter table public.items        enable row level security;
alter table public.threads      enable row level security;
alter table public.thread_items enable row level security;

create policy vault_meta_owner_aal2 on public.vault_meta
  for all to authenticated
  using      (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2')
  with check (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2');

create policy items_owner_aal2 on public.items
  for all to authenticated
  using      (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2')
  with check (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2');

create policy threads_owner_aal2 on public.threads
  for all to authenticated
  using      (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2')
  with check (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2');

create policy thread_items_owner_aal2 on public.thread_items
  for all to authenticated
  using      (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2')
  with check (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2');
