-- Upload status: incoming files, and abandoned uploads. Run with: npx supabase test db
begin;
create extension if not exists pgtap with schema extensions;

select plan(12);

insert into auth.users (id, email, aud, role) values
  ('77777777-7777-7777-7777-777777777777', 'me7@example.test', 'authenticated', 'authenticated'),
  ('88888888-8888-8888-8888-888888888888', 'other8@example.test', 'authenticated', 'authenticated');

create function pg_temp.login(uid uuid, aal text) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims',
           json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

select pg_temp.login('77777777-7777-7777-7777-777777777777', 'aal2');
insert into public.vault_meta (kdf_salt, kdf_iterations, key_check)
values (decode('00112233445566778899aabbccddeeff', 'hex'), 600000, '\x01');

insert into public.items (id, kind, envelope) values ('eeeeeeee-0000-0000-0000-000000000001', 'text', '\x01');
select is((select status from public.items where id = 'eeeeeeee-0000-0000-0000-000000000001'),
  'ready', 'items are ready by default');

select throws_ok(
  $$ insert into public.items (kind, envelope, status) values ('text', '\x01', 'uploading') $$,
  '23514', null, 'text is never uploading');
select throws_ok(
  $$ insert into public.items (kind, envelope, chunk_count, status) values ('file', '\x01', 1, 'half-done') $$,
  '23514', null, 'status is uploading or ready');

insert into public.items (id, kind, envelope, chunk_count, size_bytes, status)
values ('eeeeeeee-0000-0000-0000-000000000002', 'file', '\x01', 2, 100, 'uploading');
select is((select status from public.items where id = 'eeeeeeee-0000-0000-0000-000000000002'),
  'uploading', 'a file row can be written before its chunks');
select lives_ok(
  $$ update public.items set status = 'uploading' where id = 'eeeeeeee-0000-0000-0000-000000000002' $$,
  'the sender can touch an uploading row');
select lives_ok(
  $$ update public.items set status = 'ready' where id = 'eeeeeeee-0000-0000-0000-000000000002' $$,
  'and mark it ready');
select throws_ok(
  $$ update public.items set status = 'uploading' where id = 'eeeeeeee-0000-0000-0000-000000000002' $$,
  '23514', null, 'a ready file never goes back to uploading');

-- Abandoned: uploading and untouched for over 30 minutes (server clock).
insert into public.items (id, kind, envelope, chunk_count, status, updated_at) values
  ('eeeeeeee-0000-0000-0000-000000000003', 'file', '\x01', 3, 'uploading', now() - interval '31 minutes'),
  ('eeeeeeee-0000-0000-0000-000000000004', 'file', '\x01', 1, 'uploading', now() - interval '29 minutes'),
  ('eeeeeeee-0000-0000-0000-000000000005', 'file', '\x01', 1, 'ready', now() - interval '2 days');
select results_eq(
  $$ select id::text, chunk_count from public.stale_uploads() $$,
  $$ values ('eeeeeeee-0000-0000-0000-000000000003', 3) $$,
  'stale_uploads lists only uploads untouched for 30 minutes');

select pg_temp.login('77777777-7777-7777-7777-777777777777', 'aal1');
select is((select count(*) from public.stale_uploads()), 0::bigint, 'nothing at aal1');

select pg_temp.login('88888888-8888-8888-8888-888888888888', 'aal2');
select is((select count(*) from public.stale_uploads()), 0::bigint, 'nor for another user');
select is(
  (select count(*) from public.items where id = 'eeeeeeee-0000-0000-0000-000000000003'),
  0::bigint, 'who cannot see the row either');

select set_config('role', 'postgres', true);
select ok(not has_function_privilege('anon', 'public.stale_uploads()', 'execute'), 'anon cannot call stale_uploads');

select * from finish();
rollback;
