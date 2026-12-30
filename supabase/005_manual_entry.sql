-- =====================================================================
--  Darvan Label Scanner — manual entries + workers check every scan
--  Run AFTER 001, 002, 003 and 004 (SQL Editor → paste → Run). Safe to run again.
--
--  • Photo scans: the AI reads the label, then the WORKER compares the fields
--    with the label, fixes mistakes and confirms. Until it is confirmed the
--    scan is a draft (the admin sees "Not checked yet").
--  • Manual entries: when there is no label photo the worker types the details
--    (a photo is optional), checks them and confirms.
--  • After saving, workers still cannot change anything — only the admin can.
-- =====================================================================

-- ---------- 1. New columns ----------------------------------------------
alter table public.scans alter column image_path drop not null;                 -- manual entries may have no photo
alter table public.scans add column if not exists source        text not null default 'photo'; -- 'photo' | 'manual'
alter table public.scans add column if not exists manual_reason text;            -- why it was typed in
alter table public.scans add column if not exists worker_values jsonb;           -- what the worker confirmed
alter table public.scans add column if not exists confirmed_at  timestamptz default now(); -- null = not checked yet

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'scans_source_check') then
    alter table public.scans add constraint scans_source_check check (source in ('photo', 'manual'));
  end if;
end $$;

create index if not exists scans_pending_idx on public.scans (user_id) where confirmed_at is null;

-- ---------- 2. A worker confirming their own scan is not an admin edit ---
create or replace function public.scans_touch()
returns trigger language plpgsql as $$
begin
  if old.confirmed_at is null and new.confirmed_at is not null then
    return new;                      -- worker check & save: keep updated_at / updated_by for admin corrections
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

-- ---------- 3. Worker counters count only saved (checked) scans ----------
create or replace function public.my_scan_stats()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'today', count(*) filter (where scan_date = (now() at time zone 'Asia/Baghdad')::date),
    'month', count(*) filter (where date_trunc('month', scan_date) =
                                    date_trunc('month', (now() at time zone 'Asia/Baghdad')::date)),
    'total', count(*))
  from public.scans
  where user_id = auth.uid() and confirmed_at is not null;
$$;

-- ---------- 4. Today's scans the worker has not checked yet --------------
--  (e.g. the phone locked while they were checking). Text only — no photos.
create or replace function public.my_pending_scans()
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
           'id', id, 'created_at', created_at, 'source', source, 'is_duplicate', is_duplicate,
           'ai_ok', ai_raw is not null and not (ai_raw ? 'error'),
           'serial', serial, 'tag', tag, 'model', model, 'description', description,
           'range', "range", 'manufacturer', manufacturer, 'size', size) order by id), '[]'::json)
  from public.scans
  where user_id = auth.uid()
    and confirmed_at is null
    and scan_date = (now() at time zone 'Asia/Baghdad')::date;
$$;

-- ---------- 5. Worker checks & saves a scan the AI just read -------------
--  Only their own, only today's, only once. Every field they change is
--  written to scan_edits (edited_by = the worker) by the audit trigger.
create or replace function public.confirm_my_scan(p_id bigint, p_fields jsonb)
returns json language plpgsql security definer set search_path = public as $$
declare
  s   public.scans;
  v   jsonb := '{}'::jsonb;
  f   text;
  val text;
begin
  if auth.uid() is null then raise exception 'Please log in again.'; end if;
  select * into s from public.scans where id = p_id and user_id = auth.uid() for update;
  if not found then raise exception 'Scan not found.'; end if;
  if s.confirmed_at is not null then raise exception 'This scan is already saved. Only the admin can change it now.'; end if;
  if s.scan_date <> (now() at time zone 'Asia/Baghdad')::date then
    raise exception 'This scan is from another day. The admin will check it.';
  end if;

  -- Clean each value: trim, collapse spaces, max 500 characters, empty → blank.
  foreach f in array array['serial','tag','model','description','range','manufacturer','size'] loop
    val := nullif(left(btrim(regexp_replace(coalesce(p_fields ->> f, ''), '\s+', ' ', 'g')), 500), '');
    v := v || jsonb_build_object(f, val);
  end loop;

  update public.scans set
    serial = v ->> 'serial', tag = v ->> 'tag', model = v ->> 'model', description = v ->> 'description',
    "range" = v ->> 'range', manufacturer = v ->> 'manufacturer', size = v ->> 'size',
    worker_values = v, confirmed_at = now()
  where id = p_id
  returning * into s;

  return json_build_object(
    'id', s.id, 'created_at', s.created_at, 'is_duplicate', s.is_duplicate, 'duplicate_of', s.duplicate_of,
    'source', s.source, 'serial', s.serial, 'tag', s.tag, 'model', s.model, 'description', s.description,
    'range', s."range", 'manufacturer', s.manufacturer, 'size', s.size);
end $$;

-- ---------- 6. Permissions -----------------------------------------------
revoke all on function public.my_pending_scans()               from public, anon;
revoke all on function public.confirm_my_scan(bigint, jsonb)   from public, anon;
grant execute on function public.my_pending_scans()             to authenticated, service_role;
grant execute on function public.confirm_my_scan(bigint, jsonb) to authenticated, service_role;
grant execute on function public.my_scan_stats()                to authenticated;
grant select on public.scans to authenticated;   -- rows are still admin-only (security rules from 001)
grant all    on public.scans to service_role;
