-- Drop: file expiry rules, retention changes, and a change counter for polling.
--
-- Expiry is computed here rather than in each browser, so every device
-- agrees and a pin or unpin can't race a retention change on another one.
-- All functions except bump_sync_state run as the caller, so RLS (owner +
-- aal2) still applies to everything they read and write.

-- ---------------------------------------------------------------------
-- Expiry on insert: files get now() + retention (null = forever);
-- text never expires. Client-supplied values are ignored.
-- ---------------------------------------------------------------------
create function public.items_set_expiry()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  days int;
begin
  if new.kind <> 'file' then
    new.expires_at := null;
    return new;
  end if;
  select retention_days into days from public.vault_meta where user_id = new.user_id;
  new.expires_at := case when days is null then null else now() + make_interval(days => days) end;
  return new;
end;
$$;

create trigger items_set_expiry
  before insert on public.items
  for each row execute function public.items_set_expiry();

-- ---------------------------------------------------------------------
-- Pinning to any thread clears expiry; unpinning from the last thread
-- restores now() + retention. Deleting a thread cascades to its pins,
-- so its items get the same treatment.
-- ---------------------------------------------------------------------
create function public.thread_items_after_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.items set expires_at = null
  where id = new.item_id and expires_at is not null;
  return null;
end;
$$;

create function public.thread_items_after_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  days int;
begin
  if exists (select 1 from public.thread_items where item_id = old.item_id) then
    return null;
  end if;
  select retention_days into days from public.vault_meta where user_id = old.user_id;
  -- No-op when the item itself is being deleted (the row is already gone).
  update public.items
  set expires_at = case when days is null then null else now() + make_interval(days => days) end
  where id = old.item_id and kind = 'file';
  return null;
end;
$$;

create trigger thread_items_after_insert
  after insert on public.thread_items
  for each row execute function public.thread_items_after_insert();

create trigger thread_items_after_delete
  after delete on public.thread_items
  for each row execute function public.thread_items_after_delete();

-- ---------------------------------------------------------------------
-- Changing retention: unpinned files become max(created_at + new
-- retention, now() + 24h), so a setting change never wipes anything
-- instantly. Returns how many files were updated.
-- ---------------------------------------------------------------------
create function public.set_retention(new_days int)
returns int
language plpgsql
set search_path = ''
as $$
declare
  affected int;
begin
  if new_days is not null and new_days not in (7, 30, 90) then
    raise exception 'retention must be 7, 30, 90 or null' using errcode = '22023';
  end if;
  update public.vault_meta set retention_days = new_days where user_id = (select auth.uid());
  if not found then
    raise exception 'no vault for this session' using errcode = '42501';
  end if;
  update public.items i
  set expires_at = case
    when new_days is null then null
    else greatest(i.created_at + make_interval(days => new_days), now() + interval '24 hours')
  end
  where i.user_id = (select auth.uid())
    and i.kind = 'file'
    and not exists (select 1 from public.thread_items t where t.item_id = i.id);
  get diagnostics affected = row_count;
  return affected;
end;
$$;

revoke execute on function public.set_retention(int) from public, anon;
grant execute on function public.set_retention(int) to authenticated;

-- ---------------------------------------------------------------------
-- sync_state: a per-user counter bumped by every change to items,
-- threads or pins. Polling reads this one tiny row every 2 s and only
-- fetches more when it moves. It also catches deletes, which
-- updated_at > lastSeen can't see.
-- ---------------------------------------------------------------------
create table public.sync_state (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  version    bigint not null default 0,
  updated_at timestamptz not null default now()
);

revoke all on public.sync_state from anon, authenticated;
grant select on public.sync_state to authenticated;
alter table public.sync_state enable row level security;

create policy sync_state_owner_aal2 on public.sync_state
  for select to authenticated
  using (user_id = (select auth.uid()) and (select auth.jwt() ->> 'aal') = 'aal2');

-- Security definer: callers can read their counter but never write it.
create function public.bump_sync_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
begin
  if tg_op = 'DELETE' then
    uid := old.user_id;
  else
    uid := new.user_id;
  end if;
  insert into public.sync_state as s (user_id, version, updated_at)
  values (uid, 1, now())
  on conflict (user_id) do update set version = s.version + 1, updated_at = now();
  return null;
end;
$$;

revoke execute on function public.bump_sync_state() from public, anon, authenticated;

create trigger items_bump_sync
  after insert or update or delete on public.items
  for each row execute function public.bump_sync_state();

create trigger threads_bump_sync
  after insert or update or delete on public.threads
  for each row execute function public.bump_sync_state();

create trigger thread_items_bump_sync
  after insert or delete on public.thread_items
  for each row execute function public.bump_sync_state();
