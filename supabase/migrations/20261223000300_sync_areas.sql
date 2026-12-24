-- Drop: per-area change counters, so a polling catch-up fetches only
-- what moved. `version` still counts every change (older clients read it).
--   items_version    items
--   threads_version  threads and pins (thread_items)
--   meta_version     vault_meta (retention)

alter table public.sync_state
  add column items_version   bigint not null default 0,
  add column threads_version bigint not null default 0,
  add column meta_version    bigint not null default 0;

-- Security definer: callers can read their counters but never write them.
create or replace function public.bump_sync_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  is_items int := (tg_table_name = 'items')::int;
  is_threads int := (tg_table_name in ('threads', 'thread_items'))::int;
  is_meta int := (tg_table_name = 'vault_meta')::int;
begin
  if tg_op = 'DELETE' then
    uid := old.user_id;
  else
    uid := new.user_id;
  end if;
  insert into public.sync_state as s (user_id, version, items_version, threads_version, meta_version, updated_at)
  values (uid, 1, is_items, is_threads, is_meta, now())
  on conflict (user_id) do update set
    version = s.version + 1,
    items_version = s.items_version + is_items,
    threads_version = s.threads_version + is_threads,
    meta_version = s.meta_version + is_meta,
    updated_at = now();
  return null;
end;
$$;

revoke execute on function public.bump_sync_state() from public, anon, authenticated;

-- Retention changes reach other devices even when no file's expiry moves.
create trigger vault_meta_bump_sync
  after insert or update on public.vault_meta
  for each row execute function public.bump_sync_state();
