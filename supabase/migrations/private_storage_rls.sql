-- SiteDrop Private Storage Migration (Supabase SQL Editor)
-- Run this SQL in your Supabase project to lock down storage so NO unauthenticated
-- or publishable-key direct downloads/uploads/deletes can access private user files.

-- 1. Create dedicated private bucket `files-private` (public = false)
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('files-private', 'files-private', false, 52428800)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 52428800;

-- 2. Make existing `files` bucket private as well (prevents new permanent public URLs)
UPDATE storage.buckets
SET public = false
WHERE id = 'files';

-- 3. Drop any permissive anon/public policies on storage.objects for `files` and `files-private`
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        qual::text ILIKE '%files%'
        OR with_check::text ILIKE '%files%'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects;', pol.policyname);
  END LOOP;
END $$;

-- 4. Deny all direct anon/authenticated browser access to `files-private` and `files`.
--    Only the `private-storage` Edge Function (using SUPABASE_SERVICE_ROLE_KEY after verifying
--    the caller's Firebase ID token and Firestore senderUid/recipientUid ownership) can mint
--    short-lived 60-second signed URLs or delete objects.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
