-- Drop: show incoming files while they upload.
--
-- A file's sealed row is now inserted as 'uploading' before its chunks,
-- then set to 'ready' once every chunk is stored. Other devices show the
-- name and size straight away and only offer the download when ready.
-- The server learns a file exists, and its size, when the upload starts
-- rather than when it ends.

alter table public.items
  add column status text not null default 'ready'
    check (status in ('uploading', 'ready')),
  add constraint items_text_is_ready check (kind = 'file' or status = 'ready');

-- 'uploading' -> 'ready' only: a finished file never goes back.
create function public.items_status_forward_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'ready' and new.status <> 'ready' then
    raise exception 'a ready item cannot go back to uploading' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger items_status_forward_only
  before update of status on public.items
  for each row execute function public.items_status_forward_only();

-- ---------------------------------------------------------------------
-- Uploads abandoned mid-way (tab closed, device offline). The sender
-- touches its row every 5 minutes while uploading, so a row untouched
-- for 30 minutes is dead. Server clock, like expired_items().
-- Security invoker: RLS (owner + aal2) applies.
-- ---------------------------------------------------------------------
create function public.stale_uploads()
returns table (id uuid, chunk_count int)
language sql
stable
set search_path = ''
as $$
  select i.id, i.chunk_count
  from public.items i
  where i.user_id = (select auth.uid())
    and i.status = 'uploading'
    and i.updated_at < now() - interval '30 minutes'
  order by i.updated_at
  limit 500;
$$;

revoke execute on function public.stale_uploads() from public, anon;
grant execute on function public.stale_uploads() to authenticated;

-- ---------------------------------------------------------------------
-- The broadcast row gains status (it's one of the columns the client reads).
-- ---------------------------------------------------------------------
create or replace function public.broadcast_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec record;
  op text := case when tg_op = 'DELETE' then 'delete' else 'upsert' end;
  payload jsonb;
begin
  if tg_op = 'DELETE' then
    rec := old;
  else
    rec := new;
  end if;
  if tg_table_name = 'items' then
    payload := jsonb_build_object('t', 'items', 'op', op, 'id', rec.id);
    if tg_op <> 'DELETE' and octet_length(rec.envelope) <= 65536 then
      payload := payload || jsonb_build_object('row', jsonb_build_object(
        'id', rec.id,
        'created_at', rec.created_at,
        'updated_at', rec.updated_at,
        'kind', rec.kind,
        'envelope', rec.envelope,
        'chunk_count', rec.chunk_count,
        'size_bytes', rec.size_bytes,
        'expires_at', rec.expires_at,
        'status', rec.status));
    end if;
  elsif tg_table_name = 'threads' then
    payload := jsonb_build_object('t', 'threads', 'op', op, 'id', rec.id);
    if tg_op <> 'DELETE' and octet_length(rec.name_envelope) <= 65536 then
      payload := payload || jsonb_build_object('row', jsonb_build_object(
        'id', rec.id,
        'created_at', rec.created_at,
        'name_envelope', rec.name_envelope));
    end if;
  else
    payload := jsonb_build_object('t', 'thread_items', 'op', op,
      'thread_id', rec.thread_id, 'item_id', rec.item_id,
      'id', rec.thread_id::text || ':' || rec.item_id::text);
  end if;
  perform realtime.send(payload, 'change', 'user:' || rec.user_id::text, true);
  return null;
end;
$$;

revoke all on function public.broadcast_change() from public, anon, authenticated;
