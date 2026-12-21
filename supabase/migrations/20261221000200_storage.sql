-- Drop: private bucket for encrypted file chunks.
--
-- Object path: {user_id}/{item_id}/{chunk_index}. Chunks are 8 MiB of
-- plaintext plus a 16-byte GCM tag, so the 10 MB limit only stops bugs.
-- Every object is opaque ciphertext, uploaded as application/octet-stream.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blobs', 'blobs', false, 10 * 1000 * 1000, array['application/octet-stream']);

-- Select is needed for downloads and for remove(); insert for uploads
-- (no upsert, so no update policy); delete for remove().
create policy blobs_select_owner_aal2 on storage.objects
  for select to authenticated
  using (
    bucket_id = 'blobs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );

create policy blobs_insert_owner_aal2 on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'blobs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );

create policy blobs_delete_owner_aal2 on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'blobs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select auth.jwt() ->> 'aal') = 'aal2'
  );
