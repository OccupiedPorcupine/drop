-- Per-area change counters. Run with: npx supabase test db
begin;
create extension if not exists pgtap with schema extensions;

select plan(9);

insert into auth.users (id, email, aud, role) values
  ('99999999-9999-9999-9999-999999999999', 'me9@example.test', 'authenticated', 'authenticated'),
  ('aaaaaaaa-9999-9999-9999-999999999999', 'other@example.test', 'authenticated', 'authenticated');

create function pg_temp.login(uid uuid, aal text) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims',
           json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

create function pg_temp.counters() returns int[] language sql as $$
  select array[version, items_version, threads_version, meta_version]::int[] from public.sync_state;
$$;

select pg_temp.login('99999999-9999-9999-9999-999999999999', 'aal2');
insert into public.vault_meta (kdf_salt, kdf_iterations, key_check)
values (decode('00112233445566778899aabbccddeeff', 'hex'), 600000, '\x01');
select is(pg_temp.counters(), array[1, 0, 0, 1], 'creating the vault bumps meta');

insert into public.items (id, kind, envelope) values ('99999999-0000-0000-0000-000000000001', 'text', '\x01');
select is(pg_temp.counters(), array[2, 1, 0, 1], 'an item bumps items only');

insert into public.threads (id, name_envelope) values ('99999999-0000-0000-0000-0000000000aa', '\x01');
select is(pg_temp.counters(), array[3, 1, 1, 1], 'a thread bumps threads');

-- Pinning text changes no item (text never expires): threads only.
insert into public.thread_items (thread_id, item_id)
values ('99999999-0000-0000-0000-0000000000aa', '99999999-0000-0000-0000-000000000001');
select is((pg_temp.counters())[3], 2, 'a pin bumps threads');

select set_retention(7);
select ok((pg_temp.counters())[4] = 2, 'changing retention bumps meta, even with no files to update');

delete from public.items where id = '99999999-0000-0000-0000-000000000001';
select ok((pg_temp.counters())[2] = 2, 'a delete bumps items');

select throws_ok($$ update public.sync_state set items_version = 0 $$, '42501', null, 'the counters stay read-only');

select pg_temp.login('99999999-9999-9999-9999-999999999999', 'aal1');
select is((select count(*)::int from public.sync_state), 0, 'aal1 cannot read them');

select pg_temp.login('aaaaaaaa-9999-9999-9999-999999999999', 'aal2');
select is((select count(*)::int from public.sync_state), 0, 'nor can another user');

select * from finish();
rollback;
