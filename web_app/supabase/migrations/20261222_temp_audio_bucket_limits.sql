-- AIRhythm security hardening (2026-12-22).
-- Apply with the Supabase SQL editor / migration workflow using a project owner role.
-- The browser uploads audio directly through a signed upload URL, so the Worker-side
-- 10 MiB check happens only after the object is stored. Enforce the same cap at the
-- Storage bucket boundary to prevent an oversized PUT from consuming project storage.
-- Re-runnable: UPDATE is idempotent. Fail closed if the expected bucket is absent.

do $migration$
declare
  affected_rows integer;
begin
  update storage.buckets
     set public = false,
         file_size_limit = 10485760
   where id = 'temp-audio';

  get diagnostics affected_rows = row_count;

  if affected_rows <> 1 then
    raise exception
      'Expected exactly one existing Supabase Storage bucket named temp-audio; updated % rows',
      affected_rows;
  end if;
end;
$migration$;

-- Post-apply verification (run separately in the SQL editor):
-- select id, public, file_size_limit
-- from storage.buckets
-- where id = 'temp-audio';
-- Expected: public = false, file_size_limit = 10485760.
