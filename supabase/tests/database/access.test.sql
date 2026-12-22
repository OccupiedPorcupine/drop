-- Access-rule tests for Drop. Run with: npx supabase test db
-- Sessions are simulated by setting the role and JWT claims directly.
begin;
create extension if not exists pgtap with schema extensions;

select plan(36);

-- ---------------------------------------------------------------------
-- Fixtures: two users (as the postgres superuser, bypassing RLS)
-- ---------------------------------------------------------------------
insert into auth.users (id, email, aud, role) values
  ('11111111-1111-1111-1111-111111111111', 'me@example.test', 'authenticated', 'authenticated'),
  ('22222222-2222-2222-2222-222222222222', 'other@example.test', 'authenticated', 'authenticated');

-- Helper: become a user at a given assurance level.
create function pg_temp.login(uid uuid, aal text) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims',
           json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

create function pg_temp.reset_role() returns void language sql as $$
  select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true);
$$;

-- ---------------------------------------------------------------------
-- Structure
-- ---------------------------------------------------------------------
select ok(
  (select bool_and(relrowsecurity) from pg_class
   where oid in ('public.vault_meta'::regclass, 'public.items'::regclass,
                 'public.threads'::regclass, 'public.thread_items'::regclass)),
  'RLS is enabled on every table');

select ok(
  (select count(*) = 0 from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  'no table in public has RLS off');

select ok(
  (select count(*) = 0 from pg_policies
   where schemaname = 'public' and (qual not like '%aal2%' or (with_check is not null and with_check not like '%aal2%'))),
  'every public policy requires aal2');

select set_eq(
  $$ select cmd::text from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname like 'blobs_%' $$,
  array['SELECT', 'INSERT', 'DELETE'],
  'blobs has exactly select, insert and delete storage policies');

select ok(
  (select count(*) = 0 from pg_policies
   where schemaname = 'storage' and tablename = 'objects' and policyname like 'blobs_%'
     and coalesce(qual, '') not like '%aal2%' and coalesce(with_check, '') not like '%aal2%'),
  'every blobs storage policy requires aal2');

select set_eq(
  $$ select tablename::text from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' $$,
  array['items', 'threads', 'thread_items'],
  'items, threads and thread_items are published to Realtime');

select ok(
  (select not public and file_size_limit = 10000000 from storage.buckets where id = 'blobs'),
  'blobs bucket is private with a 10 MB limit');

-- ---------------------------------------------------------------------
-- Seed data for user 1 (superuser, bypasses RLS)
-- ---------------------------------------------------------------------
insert into public.vault_meta (user_id, kdf_salt, kdf_iterations, key_check)
values ('11111111-1111-1111-1111-111111111111', '\x00112233445566778899aabbccddeeff', 600000, '\xdead');

insert into public.items (id, user_id, kind, envelope, updated_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'text', '\x01', now() - interval '1 hour');

insert into public.threads (id, user_id, name_envelope) values
  ('bbbbbbbb-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '\x02');

insert into storage.objects (bucket_id, name, owner_id) values
  ('blobs', '11111111-1111-1111-1111-111111111111/aaaaaaaa-0000-0000-0000-000000000001/0', '11111111-1111-1111-1111-111111111111');

-- ---------------------------------------------------------------------
-- anon can do nothing
-- ---------------------------------------------------------------------
select set_config('role', 'anon', true);
select throws_ok($$ select * from public.items $$, '42501', null, 'anon cannot read items');
select throws_ok($$ select * from public.vault_meta $$, '42501', null, 'anon cannot read vault_meta');
select is((select count(*) from storage.objects where bucket_id = 'blobs'), 0::bigint, 'anon sees no blobs');
select pg_temp.reset_role();

-- ---------------------------------------------------------------------
-- user 1, password only (aal1): sees and changes nothing
-- ---------------------------------------------------------------------
select pg_temp.login('11111111-1111-1111-1111-111111111111', 'aal1');
select is((select count(*) from public.items), 0::bigint, 'aal1 sees no items');
select is((select count(*) from public.vault_meta), 0::bigint, 'aal1 sees no vault_meta');
select is((select count(*) from public.threads), 0::bigint, 'aal1 sees no threads');
select is((select count(*) from storage.objects where bucket_id = 'blobs'), 0::bigint, 'aal1 sees no blobs');
select throws_ok(
  $$ insert into public.items (kind, envelope) values ('text', '\x01') $$,
  '42501', null, 'aal1 cannot insert items');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('blobs', '11111111-1111-1111-1111-111111111111/x/0') $$,
  '42501', null, 'aal1 cannot upload blobs');
update public.items set envelope = '\xff';
delete from public.items;
select pg_temp.reset_role();
select is((select envelope from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'), '\x01'::bytea,
  'aal1 update and delete had no effect');

-- ---------------------------------------------------------------------
-- user 1 at aal2: full access to own rows
-- ---------------------------------------------------------------------
select pg_temp.login('11111111-1111-1111-1111-111111111111', 'aal2');
select is((select count(*) from public.items), 1::bigint, 'aal2 owner sees own item');
select is((select count(*) from public.vault_meta), 1::bigint, 'aal2 owner sees own vault_meta');
select is((select count(*) from storage.objects where bucket_id = 'blobs'), 1::bigint, 'aal2 owner sees own blob');

select lives_ok(
  $$ insert into public.items (id, kind, envelope, chunk_count, size_bytes, expires_at)
     values ('aaaaaaaa-0000-0000-0000-000000000002', 'file', '\x03', 2, 100, now() + interval '30 days') $$,
  'aal2 owner can insert a file item (user_id defaults to auth.uid())');
select is((select user_id from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000002'),
  '11111111-1111-1111-1111-111111111111'::uuid, 'user_id defaulted to the caller');

select lives_ok(
  $$ insert into public.thread_items (thread_id, item_id)
     values ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002') $$,
  'aal2 owner can pin own item to own thread');

select lives_ok(
  $$ insert into storage.objects (bucket_id, name)
     values ('blobs', '11111111-1111-1111-1111-111111111111/aaaaaaaa-0000-0000-0000-000000000002/0') $$,
  'aal2 owner can upload under own folder');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     values ('blobs', '22222222-2222-2222-2222-222222222222/aaaaaaaa-0000-0000-0000-000000000002/0') $$,
  '42501', null, 'aal2 owner cannot upload under another user''s folder');

select throws_ok(
  $$ insert into public.items (user_id, kind, envelope)
     values ('22222222-2222-2222-2222-222222222222', 'text', '\x01') $$,
  '42501', null, 'cannot insert a row owned by someone else');

-- (On insert the expiry trigger clears it first; on update the check catches it.)
select throws_ok(
  $$ update public.items set expires_at = now() where kind = 'text' $$,
  '23514', null, 'text items cannot expire');

select throws_ok(
  $$ update public.vault_meta set retention_days = 14 $$,
  '23514', null, 'retention must be 7, 30, 90 or null');
select lives_ok($$ update public.vault_meta set retention_days = null $$, 'retention can be forever (null)');

-- Seeded with updated_at = now() - 1 hour; the trigger sets it to now().
with u as (
  update public.items set expires_at = null where id = 'aaaaaaaa-0000-0000-0000-000000000001'
  returning updated_at
)
select ok((select updated_at = now() from u), 'updating an item bumps updated_at');

select lives_ok($$ delete from public.threads where id = 'bbbbbbbb-0000-0000-0000-000000000001' $$,
  'aal2 owner can delete own thread');
select is((select count(*) from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000002'), 1::bigint,
  'deleting a thread keeps its items');
select is((select count(*) from public.thread_items), 0::bigint, 'deleting a thread removes its pins');
select pg_temp.reset_role();

-- ---------------------------------------------------------------------
-- user 2 at aal2: cannot see or touch user 1's data
-- ---------------------------------------------------------------------
insert into public.threads (id, user_id, name_envelope) values
  ('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', '\x04');

select pg_temp.login('22222222-2222-2222-2222-222222222222', 'aal2');
select is((select count(*) from public.items), 0::bigint, 'other user sees none of my items');
select is((select count(*) from storage.objects where bucket_id = 'blobs'), 0::bigint, 'other user sees none of my blobs');
select throws_ok(
  $$ insert into public.thread_items (thread_id, item_id)
     values ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002') $$,
  '23503', null, 'other user cannot pin my item to their thread');
select pg_temp.reset_role();

select * from finish();
rollback;
