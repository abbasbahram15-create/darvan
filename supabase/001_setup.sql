-- =====================================================================
--  Darvan Label Scanner — database setup
--  Paste this whole file into Supabase → SQL Editor → Run.  (Run it once.)
--
--  What it creates:
--    profiles    – one row per login (username, name, role admin/worker)
--    scans       – one row per label photo (time, photo, serial, model …)
--    scan_edits  – history of every correction the admin makes
--    labels      – private photo storage bucket (only the admin can view)
--  Security:
--    • Workers can NOT read, edit or delete any scan (not even their own).
--      They only get their own counts through my_scan_stats().
--    • New scans are written only by the "scan-label" server function.
--    • Only the admin can read scans/photos and correct the text fields.
-- =====================================================================

-- ---------- 1. Profiles ------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  username    text unique not null,
  full_name   text,
  role        text not null default 'worker' check (role in ('admin','worker')),
  created_at  timestamptz not null default now()
);

-- Auto-create a profile whenever a login is created.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, full_name)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1)),
          new.raw_user_meta_data->>'full_name')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill profiles for any logins created before this script ran.
insert into public.profiles (id, username)
select id, split_part(email, '@', 1) from auth.users
on conflict (id) do nothing;

-- Helper used by the security rules below.
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------- 2. Scans ----------------------------------------------------
create table if not exists public.scans (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references public.profiles(id),
  created_at    timestamptz not null default now(),
  -- Calendar day in Erbil (Asia/Baghdad, UTC+3). Used for filters + duplicates.
  scan_date     date not null default ((now() at time zone 'Asia/Baghdad')::date),
  image_path    text not null,
  serial        text,
  tag           text,                       -- plant TAG No. or stuck-on number sticker
  model         text,
  description   text,
  "range"       text,
  manufacturer  text,
  size          text,
  location      text,                       -- filled in by the admin
  is_duplicate  boolean not null default false,
  duplicate_of  bigint,
  ai_raw        jsonb,                      -- what the AI originally read
  updated_at    timestamptz,
  updated_by    uuid references public.profiles(id)
);

-- Safe to re-run on an older database that was created before the Tag column existed.
alter table public.scans add column if not exists tag text;

create index if not exists scans_date_idx   on public.scans (scan_date desc);
create index if not exists scans_serial_idx on public.scans (scan_date, upper(btrim(serial)));
create index if not exists scans_user_idx   on public.scans (user_id, scan_date);

-- Duplicate rule: same serial (ignoring case/spaces) already scanned the SAME Erbil day.
-- To check against ALL days instead, delete the line marked  <-- SAME DAY.
create or replace function public.scans_set_duplicate()
returns trigger language plpgsql security definer set search_path = public as $$
declare first_id bigint;
begin
  if new.serial is null or btrim(new.serial) = '' then
    new.is_duplicate := false;
    new.duplicate_of := null;
    return new;
  end if;
  select min(s.id) into first_id
  from public.scans s
  where upper(btrim(s.serial)) = upper(btrim(new.serial))
    and s.scan_date = new.scan_date          -- <-- SAME DAY
    and s.id <> coalesce(new.id, -1);
  new.is_duplicate := first_id is not null;
  new.duplicate_of := first_id;
  return new;
end $$;

drop trigger if exists scans_dup on public.scans;
create trigger scans_dup
  before insert or update of serial on public.scans
  for each row execute function public.scans_set_duplicate();

-- Stamp who/when on every admin correction.
create or replace function public.scans_touch()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists scans_touch on public.scans;
create trigger scans_touch
  before update on public.scans
  for each row execute function public.scans_touch();

-- ---------- 3. Edit history ----------------------------------------------
create table if not exists public.scan_edits (
  id          bigint generated always as identity primary key,
  scan_id     bigint not null references public.scans(id) on delete cascade,
  field       text not null,
  old_value   text,
  new_value   text,
  edited_by   uuid references public.profiles(id),
  edited_at   timestamptz not null default now()
);

create or replace function public.scans_audit()
returns trigger language plpgsql security definer set search_path = public as $$
declare f text; o text; n text;
begin
  foreach f in array array['serial','tag','model','description','range','manufacturer','size','location'] loop
    execute format('select ($1).%I::text, ($2).%I::text', f, f) into o, n using old, new;
    if o is distinct from n then
      insert into public.scan_edits (scan_id, field, old_value, new_value, edited_by)
      values (new.id, f, o, n, auth.uid());
    end if;
  end loop;
  return new;
end $$;

drop trigger if exists scans_audit on public.scans;
create trigger scans_audit
  after update on public.scans
  for each row execute function public.scans_audit();

-- ---------- 4. Worker counters (the only thing workers can read) ---------
create or replace function public.my_scan_stats()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'today', count(*) filter (where scan_date = (now() at time zone 'Asia/Baghdad')::date),
    'month', count(*) filter (where date_trunc('month', scan_date) =
                                    date_trunc('month', (now() at time zone 'Asia/Baghdad')::date)),
    'total', count(*))
  from public.scans
  where user_id = auth.uid();
$$;
revoke execute on function public.my_scan_stats() from anon;

-- ---------- 5. Security rules (Row Level Security) -----------------------
alter table public.profiles   enable row level security;
alter table public.scans      enable row level security;
alter table public.scan_edits enable row level security;

drop policy if exists "read own profile or admin" on public.profiles;
create policy "read own profile or admin" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());

drop policy if exists "admin reads scans" on public.scans;
create policy "admin reads scans" on public.scans
  for select to authenticated using (public.is_admin());

drop policy if exists "admin corrects scans" on public.scans;
create policy "admin corrects scans" on public.scans
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admin reads edits" on public.scan_edits;
create policy "admin reads edits" on public.scan_edits
  for select to authenticated using (public.is_admin());

-- Nobody edits through the API except these text columns (and only the admin, per policy above).
revoke insert, update, delete on public.scans      from anon, authenticated;
revoke insert, update, delete on public.scan_edits from anon, authenticated;
revoke insert, update, delete on public.profiles   from anon, authenticated;
grant update (serial, tag, model, description, "range", manufacturer, size, location)
  on public.scans to authenticated;

-- ---------- 6. Photo storage (private) -----------------------------------
insert into storage.buckets (id, name, public)
values ('labels', 'labels', false)
on conflict (id) do nothing;

drop policy if exists "admin views label photos" on storage.objects;
create policy "admin views label photos" on storage.objects
  for select to authenticated using (bucket_id = 'labels' and public.is_admin());
-- Uploads are done by the scan-label function with the server key, so no upload policy is needed.
