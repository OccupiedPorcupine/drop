-- Drop: which files have expired, judged by the database's clock.
--
-- Cleanup runs in the browser (no server cron, no service key), but a
-- device's clock can be wrong. Comparing against now() here means a
-- machine whose clock runs fast can't delete files early.
-- Security invoker: RLS (owner + aal2) applies.

create function public.expired_items()
returns table (id uuid, chunk_count int)
language sql
stable
set search_path = ''
as $$
  select i.id, i.chunk_count
  from public.items i
  where i.user_id = (select auth.uid())
    and i.kind = 'file'
    and i.expires_at < now()
  order by i.expires_at
  limit 500;
$$;

revoke execute on function public.expired_items() from public, anon;
grant execute on function public.expired_items() to authenticated;
