-- Broadcast fast path: what the triggers send, and who may receive it.
-- Run with: npx supabase test db
begin;
create extension if not exists pgtap with schema extensions;

select plan(16);

insert into auth.users (id, email, aud, role) values
  ('55555555-5555-5555-5555-555555555555', 'me5@example.test', 'authenticated', 'authenticated'),
  ('66666666-6666-6666-6666-666666666666', 'other6@example.test', 'authenticated', 'authenticated');

create function pg_temp.login(uid uuid, aal text) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims',
           json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

create function pg_temp.as_admin() returns void language sql as $$
  select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true);
$$;

-- The newest message a trigger sent for an id (read as admin).
create function pg_temp.last_message(for_id text) returns realtime.messages language sql as $$
  select * from realtime.messages where payload ->> 'id' = for_id order by inserted_at desc, id desc limit 1;
$$;

-- --- what the triggers send --------------------------------------------
select pg_temp.login('55555555-5555-5555-5555-555555555555', 'aal2');
insert into public.vault_meta (kdf_salt, kdf_iterations, key_check)
values (decode('00112233445566778899aabbccddeeff', 'hex'), 600000, '\x01');
insert into public.items (id, kind, envelope) values ('cccccccc-0000-0000-0000-000000000001', 'text', '\x0102');
-- Just over the 64 KiB limit: id only.
insert into public.items (id, kind, envelope)
values ('cccccccc-0000-0000-0000-000000000002', 'text', ('\x' || repeat('ab', 65537))::bytea);
insert into public.threads (id, name_envelope) values ('dddddddd-0000-0000-0000-000000000001', '\x03');
insert into public.thread_items (thread_id, item_id)
values ('dddddddd-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000001');
select pg_temp.as_admin();

select is((pg_temp.last_message('cccccccc-0000-0000-0000-000000000001')).topic,
  'user:55555555-5555-5555-5555-555555555555', 'an item change goes to the owner''s topic');
select ok((pg_temp.last_message('cccccccc-0000-0000-0000-000000000001')).private,
  'on a private topic');
select is((pg_temp.last_message('cccccccc-0000-0000-0000-000000000001')).payload -> 'row' ->> 'envelope',
  '\x0102', 'the envelope is sent as the ciphertext the client reads');
select is(
  (select array_agg(k order by k) from jsonb_object_keys(
     (pg_temp.last_message('cccccccc-0000-0000-0000-000000000001')).payload -> 'row') k),
  array['chunk_count', 'created_at', 'envelope', 'expires_at', 'id', 'kind', 'size_bytes', 'status', 'updated_at'],
  'the row carries exactly the columns the client reads (no user_id)');
select ok(not ((pg_temp.last_message('cccccccc-0000-0000-0000-000000000002')).payload ? 'row'),
  'an envelope over 64 KiB is sent as an id only');
select is((pg_temp.last_message('dddddddd-0000-0000-0000-000000000001')).payload -> 'row' ->> 'name_envelope',
  '\x03', 'thread changes carry the encrypted name');
select is(
  (pg_temp.last_message('dddddddd-0000-0000-0000-000000000001:cccccccc-0000-0000-0000-000000000001')).payload ->> 'op',
  'upsert', 'pins are sent by their ids');

select pg_temp.login('55555555-5555-5555-5555-555555555555', 'aal2');
delete from public.items where id = 'cccccccc-0000-0000-0000-000000000002';
select pg_temp.as_admin();
select is(
  (pg_temp.last_message('cccccccc-0000-0000-0000-000000000002')).payload - 'id',
  '{"t": "items", "op": "delete"}'::jsonb, 'a delete sends the id only');

select pg_temp.login('66666666-6666-6666-6666-666666666666', 'aal2');
insert into public.items (id, kind, envelope) values ('cccccccc-0000-0000-0000-000000000006', 'text', '\x06');
select pg_temp.as_admin();
select is((pg_temp.last_message('cccccccc-0000-0000-0000-000000000006')).topic,
  'user:66666666-6666-6666-6666-666666666666', 'another user''s change goes to their own topic');

-- --- who may receive it (Realtime checks this policy on join) ------------
create function pg_temp.visible_on(topic text) returns bigint language sql as $$
  select set_config('realtime.topic', topic, true);
  select count(*) from realtime.messages where realtime.messages.topic = visible_on.topic;
$$;

select pg_temp.login('55555555-5555-5555-5555-555555555555', 'aal2');
select ok(pg_temp.visible_on('user:55555555-5555-5555-5555-555555555555') > 0,
  'the owner at aal2 can receive on their topic');

select pg_temp.login('55555555-5555-5555-5555-555555555555', 'aal1');
select is(pg_temp.visible_on('user:55555555-5555-5555-5555-555555555555'), 0::bigint,
  'a password-only (aal1) session cannot');

select pg_temp.login('66666666-6666-6666-6666-666666666666', 'aal2');
select is(pg_temp.visible_on('user:55555555-5555-5555-5555-555555555555'), 0::bigint,
  'another user cannot join someone else''s topic');

select pg_temp.login('55555555-5555-5555-5555-555555555555', 'aal2');
select is((select count(*) from realtime.messages
           where topic = 'user:66666666-6666-6666-6666-666666666666'
             and set_config('realtime.topic', 'user:55555555-5555-5555-5555-555555555555', true) is not null),
  0::bigint, 'nor read another topic''s messages from their own');

select throws_ok(
  $$ insert into realtime.messages (topic, extension, event, payload, private)
     values ('user:55555555-5555-5555-5555-555555555555', 'broadcast', 'change', '{}', true) $$,
  '42501', null, 'clients cannot broadcast on the topic themselves');

select pg_temp.as_admin();
select ok(not has_function_privilege('authenticated', 'public.broadcast_change()', 'execute'),
  'the trigger function cannot be called directly');
select ok(not has_function_privilege('anon', 'public.broadcast_change()', 'execute'),
  'nor by anon');

select * from finish();
rollback;
