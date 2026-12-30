-- =====================================================================
--  Darvan Label Scanner — workers write their day notes during the shift
--  Run AFTER 001, 002 and 003 (SQL Editor → paste → Run). Safe to run again.
--
--  • save_my_activities(text): a worker saves "what I did today" any time
--    between check-in and check-out (the app saves automatically as they type).
--    After check-out the notes are locked (only the admin can change them).
--  • Workers can already read their OWN check-in/out history (rule from 002),
--    which the app now shows them with an Excel export.
-- =====================================================================

create or replace function public.save_my_activities(p_text text)
returns json language plpgsql security definer set search_path = public as $$
declare a public.attendance;
begin
  if auth.uid() is null then raise exception 'Please log in again.'; end if;
  update public.attendance
     set activities = nullif(left(btrim(coalesce(p_text, '')), 4000), '')
   where user_id = auth.uid()
     and work_date = (now() at time zone 'Asia/Baghdad')::date
     and check_out is null
  returning * into a;
  if not found then raise exception 'Notes can only be written while you are checked in.'; end if;
  return json_build_object('saved_at', now());
end $$;

revoke execute on function public.save_my_activities(text) from anon;
grant execute on function public.save_my_activities(text) to authenticated;

-- (Re-stated so this file also works on its own) workers read only their own rows:
grant select on public.attendance to authenticated;
