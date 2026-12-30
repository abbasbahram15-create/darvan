-- =====================================================================
--  Darvan Label Scanner — Check in / Check out (attendance)
--  Run AFTER 001_setup.sql:  Supabase → SQL Editor → paste → Run.
--
--  Rules (admin can change the times in the app → "Check in / out" → Work hours):
--    • Before check-in opens  → Check in is refused.
--    • After check-in closes  → allowed, recorded as Late (minutes).
--    • Before check-out opens → only allowed as Leave (type + reason required).
--    • After check-out closes → allowed, extra minutes recorded as Overtime.
--    • Days that are not work days → no Late / Leave rules (marked "Day off").
--  All times use the SERVER clock in Erbil time — changing the phone's clock does nothing.
--  Workers must be checked in (and not checked out) to scan labels.
-- =====================================================================

-- ---------- 1. Work-hours settings (one row) -----------------------------
create table if not exists public.work_settings (
  id              int primary key default 1 check (id = 1),
  checkin_start   time not null default '08:30',
  checkin_end     time not null default '09:30',
  checkout_start  time not null default '16:00',
  checkout_end    time not null default '17:00',
  -- 0 = Sunday … 6 = Saturday.  Default: Saturday–Thursday (Friday off).
  work_days       int[] not null default '{0,1,2,3,4,6}',
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles(id),
  check (checkin_start < checkin_end and checkout_start < checkout_end)
);
insert into public.work_settings (id) values (1) on conflict (id) do nothing;

create or replace function public.work_settings_touch()
returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists work_settings_touch on public.work_settings;
create trigger work_settings_touch before update on public.work_settings
  for each row execute function public.work_settings_touch();

-- ---------- 2. Attendance (one row per worker per day) -------------------
create table if not exists public.attendance (
  id                bigint generated always as identity primary key,
  user_id           uuid not null references public.profiles(id),
  work_date         date not null,                 -- Erbil date of check-in (set automatically)
  check_in          timestamptz not null,
  check_out         timestamptz,
  checkout_kind     text check (checkout_kind in ('normal','leave','overtime')),
  leave_type        text,
  leave_reason      text,
  late_minutes      int not null default 0,
  early_minutes     int not null default 0,        -- left before check-out opened
  overtime_minutes  int not null default 0,
  off_day           boolean not null default false,
  admin_note        text,
  edited_by         uuid references public.profiles(id),
  edited_at         timestamptz,
  created_at        timestamptz not null default now(),
  unique (user_id, work_date),
  check (check_out is null or check_out > check_in)
);
create index if not exists attendance_date_idx on public.attendance (work_date desc);
-- What the worker did that day — required at check-out.
alter table public.attendance add column if not exists activities text;

-- Works out date, Late / Leave / Overtime minutes from the times + current settings.
create or replace function public.attendance_compute()
returns trigger language plpgsql security definer set search_path = public as $$
declare s public.work_settings; tin time; tout time;
begin
  select * into s from public.work_settings where id = 1;
  new.work_date := (new.check_in at time zone 'Asia/Baghdad')::date;
  new.off_day   := not (extract(dow from new.work_date)::int = any (s.work_days));
  tin := (new.check_in at time zone 'Asia/Baghdad')::time;
  new.late_minutes := case when not new.off_day and tin > s.checkin_end
                           then ceil(extract(epoch from (tin - s.checkin_end)) / 60)::int else 0 end;
  if new.check_out is null then
    new.early_minutes := 0; new.overtime_minutes := 0; new.checkout_kind := null;
  else
    tout := (new.check_out at time zone 'Asia/Baghdad')::time;
    new.early_minutes := case when not new.off_day and tout < s.checkout_start
                              then ceil(extract(epoch from (s.checkout_start - tout)) / 60)::int else 0 end;
    -- overtime = time actually present after check-out closes
    new.overtime_minutes := case when not new.off_day and tout > greatest(s.checkout_end, tin)
                                 then floor(extract(epoch from (tout - greatest(s.checkout_end, tin))) / 60)::int else 0 end;
    new.checkout_kind := case when new.leave_type is not null then 'leave'
                              when new.overtime_minutes > 0 then 'overtime' else 'normal' end;
  end if;
  if tg_op = 'UPDATE' and public.is_admin() then
    new.edited_by := auth.uid(); new.edited_at := now();
  end if;
  return new;
end $$;

drop trigger if exists attendance_compute on public.attendance;
create trigger attendance_compute before insert or update on public.attendance
  for each row execute function public.attendance_compute();

-- ---------- 3. Worker actions --------------------------------------------
create or replace function public.check_in()
returns json language plpgsql security definer set search_path = public as $$
declare s public.work_settings; t timestamp := now() at time zone 'Asia/Baghdad'; r public.attendance; off boolean;
begin
  if auth.uid() is null then raise exception 'Please log in again.'; end if;
  select * into s from public.work_settings where id = 1;
  if exists (select 1 from public.attendance where user_id = auth.uid() and work_date = t::date) then
    raise exception 'You already checked in today.';
  end if;
  off := not (extract(dow from t::date)::int = any (s.work_days));
  if not off and t::time < s.checkin_start then
    raise exception 'Check-in opens at %.', to_char(s.checkin_start, 'HH24:MI');
  end if;
  insert into public.attendance (user_id, work_date, check_in)
  values (auth.uid(), t::date, now()) returning * into r;
  return row_to_json(r);
end $$;

drop function if exists public.check_out(text, text);
create or replace function public.check_out(p_activities text, p_leave_type text default null, p_reason text default null)
returns json language plpgsql security definer set search_path = public as $$
declare s public.work_settings; t timestamp := now() at time zone 'Asia/Baghdad'; a public.attendance;
begin
  if auth.uid() is null then raise exception 'Please log in again.'; end if;
  if p_activities is null or length(btrim(p_activities)) < 10 then
    raise exception 'Please write what you did today before checking out.';
  end if;
  select * into s from public.work_settings where id = 1;
  select * into a from public.attendance where user_id = auth.uid() and work_date = t::date for update;
  if not found then raise exception 'You have not checked in today.'; end if;
  if a.check_out is not null then raise exception 'You already checked out today.'; end if;

  if not a.off_day and t::time < s.checkout_start then
    -- leaving early = Leave: type + reason are required
    if p_leave_type is null or p_leave_type not in ('Sick','Personal','Emergency','Work errand','Other') then
      raise exception 'Please choose a leave type.';
    end if;
    if p_reason is null or length(btrim(p_reason)) < 3 then
      raise exception 'Please write a short reason for the leave.';
    end if;
    update public.attendance
      set check_out = now(), leave_type = p_leave_type, leave_reason = left(btrim(p_reason), 500),
          activities = left(btrim(p_activities), 4000)
      where id = a.id returning * into a;
  else
    update public.attendance set check_out = now(), activities = left(btrim(p_activities), 4000)
      where id = a.id returning * into a;
  end if;
  return row_to_json(a);
end $$;

-- Today's status for the worker screen (uses the server clock).
create or replace function public.my_day()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'now', now(),
    'settings', (select row_to_json(s) from public.work_settings s where s.id = 1),
    'today', (select row_to_json(a) from public.attendance a
              where a.user_id = auth.uid()
                and a.work_date = (now() at time zone 'Asia/Baghdad')::date));
$$;

revoke execute on function public.check_in() from anon;
revoke execute on function public.check_out(text, text, text) from anon;
revoke execute on function public.my_day() from anon;

-- ---------- 4. Security rules ---------------------------------------------
alter table public.work_settings enable row level security;
alter table public.attendance    enable row level security;

drop policy if exists "everyone reads work hours" on public.work_settings;
create policy "everyone reads work hours" on public.work_settings
  for select to authenticated using (true);
drop policy if exists "admin changes work hours" on public.work_settings;
create policy "admin changes work hours" on public.work_settings
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "read own attendance or admin" on public.attendance;
create policy "read own attendance or admin" on public.attendance
  for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists "admin adds attendance" on public.attendance;
create policy "admin adds attendance" on public.attendance
  for insert to authenticated with check (public.is_admin());
drop policy if exists "admin fixes attendance" on public.attendance;
create policy "admin fixes attendance" on public.attendance
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "admin deletes attendance" on public.attendance;
create policy "admin deletes attendance" on public.attendance
  for delete to authenticated using (public.is_admin());

revoke all on public.work_settings from anon;
revoke all on public.attendance    from anon;
revoke insert, update, delete on public.work_settings from authenticated;
grant update (checkin_start, checkin_end, checkout_start, checkout_end, work_days) on public.work_settings to authenticated;
revoke insert, update on public.attendance from authenticated;
grant insert (user_id, work_date, check_in, check_out, leave_type, leave_reason, activities, admin_note) on public.attendance to authenticated;
grant update (check_in, check_out, leave_type, leave_reason, activities, admin_note) on public.attendance to authenticated;
