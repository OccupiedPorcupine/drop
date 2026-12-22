-- Expiry, retention and sync_state tests. Run with: npx supabase test db
begin;
create extension if not exists pgtap with schema extensions;

select plan(20);

insert into auth.users (id, email, aud, role) values
  ('33333333-3333-3333-3333-333333333333', 'me3@example.test', 'authenticated', 'authenticated'),
  ('44444444-4444-4444-4444-444444444444', 'other4@example.test', 'authenticated', 'authenticated');

create function pg_temp.login(uid uuid, aal text) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims',
           json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

select pg_temp.login('33333333-3333-3333-3333-333333333333', 'aal2');

insert into public.vault_meta (kdf_salt, kdf_iterations, key_check, retention_days)
values (decode('00112233445566778899aabbccddeeff', 'hex'), 600000, '\x01', 30);

-- Client-supplied expiry is ignored either way.
insert into public.items (id, kind, envelope, chunk_count, size_bytes, expires_at) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'file', '\x01', 1, 100, now() - interval '1 day'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'text', '\x01', 0, 0, null);

select ok(
  (select expires_at between now() + interval '29 days 23 hours' and now() + interval '30 days 1 hour'
   from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'a new file expires after the retention period, whatever the client sent');

select is(
  (select expires_at from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000002'),
  null, 'text never expires');

insert into public.threads (id, name_envelope) values
  ('bbbbbbbb-0000-0000-0000-000000000001', '\x01'),
  ('bbbbbbbb-0000-0000-0000-000000000002', '\x01');

insert into public.thread_items (thread_id, item_id) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001');

select is(
  (select expires_at from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  null, 'pinning a file clears its expiry');

delete from public.thread_items
where thread_id = 'bbbbbbbb-0000-0000-0000-000000000001' and item_id = 'aaaaaaaa-0000-0000-0000-000000000001';

select is(
  (select expires_at from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  null, 'unpinning from one of two threads keeps it pinned');

delete from public.threads where id = 'bbbbbbbb-0000-0000-0000-000000000002';

select isnt(
  (select expires_at from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  null, 'deleting the last thread it was pinned to restores expiry');

select is(
  (select count(*)::int from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  1, 'deleting a thread never deletes its items');

-- Retention changes: an old unpinned file gets at least 24 hours.
update public.items set created_at = now() - interval '20 days'
where id = 'aaaaaaaa-0000-0000-0000-000000000001';

select is(public.set_retention(7), 1, 'set_retention reports how many files it updated');

select ok(
  (select expires_at between now() + interval '23 hours 59 minutes' and now() + interval '24 hours 1 minute'
   from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'shortening retention never expires a file sooner than 24 hours from now');

select set_retention(90);
select ok(
  (select abs(extract(epoch from expires_at - (created_at + interval '90 days'))) < 60
   from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'lengthening retention counts from created_at');

select set_retention(null);
select is(
  (select expires_at from public.items where id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  null, 'retention "forever" clears expiry');
select is((select retention_days from public.vault_meta), null, 'retention is saved');

select throws_ok($$ select public.set_retention(14) $$, '22023', null, 'only 7, 30, 90 or forever are allowed');

-- sync_state counts changes and is read-only to its owner.
select ok((select version > 0 from public.sync_state), 'changes bump the sync counter');

select throws_ok($$ update public.sync_state set version = 0 $$, '42501', null, 'its owner cannot write sync_state');
select throws_ok(
  $$ insert into public.sync_state (user_id) values ('33333333-3333-3333-3333-333333333333') $$,
  '42501', null, 'or insert into it');

select pg_temp.login('33333333-3333-3333-3333-333333333333', 'aal1');
select is((select count(*)::int from public.sync_state), 0, 'aal1 cannot read sync_state');

select pg_temp.login('44444444-4444-4444-4444-444444444444', 'aal2');
select throws_ok($$ select public.set_retention(7) $$, '42501', null, 'set_retention fails without a vault of your own');

-- expired_items: by the database clock, own rows only, aal2 only.
select pg_temp.login('33333333-3333-3333-3333-333333333333', 'aal2');
update public.items set expires_at = now() - interval '1 minute' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select set_eq(
  $$ select id from public.expired_items() $$,
  array['aaaaaaaa-0000-0000-0000-000000000001'::uuid],
  'expired_items lists files past their expiry');

select pg_temp.login('44444444-4444-4444-4444-444444444444', 'aal2');
select is((select count(*)::int from public.expired_items()), 0, 'expired_items never shows another user''s files');

select pg_temp.login('33333333-3333-3333-3333-333333333333', 'aal1');
select is((select count(*)::int from public.expired_items()), 0, 'expired_items returns nothing at aal1');

select * from finish();
rollback;
