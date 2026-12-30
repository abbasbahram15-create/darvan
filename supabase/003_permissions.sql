-- =====================================================================
--  Darvan Label Scanner — table permissions
--  Run AFTER 001_setup.sql and 002_attendance.sql (SQL Editor → paste → Run).
--
--  Why: newer Supabase projects no longer give logged-in users access to new
--  tables automatically, so the app got "permission denied for table profiles".
--  This grants exactly what the app needs. Row Level Security (set up in 001/002)
--  still decides WHICH rows each person can see — workers still cannot read scans.
--  Safe to run more than once.
-- =====================================================================

grant usage on schema public to authenticated, service_role;

-- Logged-in users: read (rows are filtered by the security rules)
grant select on public.profiles      to authenticated;
grant select on public.scans         to authenticated;
grant select on public.scan_edits    to authenticated;
grant select on public.work_settings to authenticated;
grant select on public.attendance    to authenticated;

-- Admin corrections (only these columns; the security rules allow admins only)
grant update (serial, tag, model, description, "range", manufacturer, size, location) on public.scans to authenticated;
grant update (checkin_start, checkin_end, checkout_start, checkout_end, work_days) on public.work_settings to authenticated;
grant insert (user_id, work_date, check_in, check_out, leave_type, leave_reason, activities, admin_note) on public.attendance to authenticated;
grant update (check_in, check_out, leave_type, leave_reason, activities, admin_note) on public.attendance to authenticated;
grant delete on public.attendance to authenticated;

-- Numbering of new rows (identity columns)
grant usage, select on all sequences in schema public to authenticated;

-- App functions
grant execute on function public.is_admin()                  to authenticated;
grant execute on function public.my_scan_stats()             to authenticated;
grant execute on function public.my_day()                    to authenticated;
grant execute on function public.check_in()                  to authenticated;
grant execute on function public.check_out(text, text, text) to authenticated;

-- Server functions (scan-label, admin-users) use the service role
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Anonymous visitors (not logged in) get nothing
revoke all on all tables in schema public from anon;
