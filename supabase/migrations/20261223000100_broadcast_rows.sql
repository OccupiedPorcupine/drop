-- Drop: push each change to the owner's devices as a Realtime broadcast
-- on a private topic, 'user:<uid>', carrying the row as the client reads
-- it (the envelope stays ciphertext). The receiver applies it without a
-- refetch. postgres_changes and polling still run; this is a fast path
-- that may be missed, and the client dedupes by id + updated_at.

-- ---------------------------------------------------------------------
-- Envelopes bigger than this go out as ids only (the client refetches).
-- Hex doubles the size: 64 KiB -> ~128 KiB of JSON, well under the 256 KB
-- broadcast payload limit on the Free plan.
-- ---------------------------------------------------------------------
create function public.broadcast_change()
returns trigger
language plpgsql
-- realtime.messages is only writable through realtime.send as its owner.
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
        'expires_at', rec.expires_at));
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
      -- realtime.send adds a random id otherwise; keep it deterministic
      'id', rec.thread_id::text || ':' || rec.item_id::text);
  end if;
  -- Never fails the write: realtime.send turns its own errors into warnings.
  perform realtime.send(payload, 'change', 'user:' || rec.user_id::text, true);
  return null;
end;
$$;

revoke all on function public.broadcast_change() from public, anon, authenticated;

create trigger items_broadcast
  after insert or update or delete on public.items
  for each row execute function public.broadcast_change();

create trigger threads_broadcast
  after insert or update or delete on public.threads
  for each row execute function public.broadcast_change();

create trigger thread_items_broadcast
  after insert or update or delete on public.thread_items
  for each row execute function public.broadcast_change();

-- ---------------------------------------------------------------------
-- Who may join 'user:<uid>': only that user, only at aal2. Realtime
-- checks this policy when a private channel joins. There is no insert
-- policy, so clients can't broadcast on the topic themselves; only the
-- trigger above (as the function owner) puts messages there.
-- ---------------------------------------------------------------------
create policy "own topic, aal2: receive broadcasts"
  on realtime.messages
  for select
  to authenticated
  using (
    extension = 'broadcast'
    -- the channel being joined, and each message on it, must be the user's own
    and (select realtime.topic()) = 'user:' || (select auth.uid())::text
    and topic = 'user:' || (select auth.uid())::text
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );
