-- Drop: publish row changes for live updates. The client treats these
-- events as signals only and refetches rows by id, so payload size
-- limits don't matter. Realtime applies the same RLS (owner + aal2).

alter publication supabase_realtime add table public.items, public.threads, public.thread_items;
