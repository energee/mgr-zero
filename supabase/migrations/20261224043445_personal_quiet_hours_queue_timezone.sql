-- Reschedule personal deliveries with the same window and timezone precedence
-- used by chat_fanout_deliveries and get_chat_delivery_context. A saved timezone
-- without a personal window remains a preference, not an installation override.
create or replace function private.set_chat_quiet_hours(
  p_brewery uuid, p_user uuid, p_start time, p_end time, p_timezone text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.actor_has_staff_roles(p_brewery, p_user, array['admin','sales','warehouse','brewer']::public.staff_role[]) then
    raise exception 'permission denied' using errcode='42501';
  end if;
  if (p_start is null) <> (p_end is null) or p_start = p_end or p_start >= time '24:00' or p_end >= time '24:00'
    or (p_timezone is not null and not exists (select 1 from pg_catalog.pg_timezone_names where name=p_timezone)) then
    raise exception 'invalid quiet hours' using errcode = '22023';
  end if;
  insert into public.notification_preferences (brewery_id,user_id,reason,quiet_hours_start,quiet_hours_end,quiet_hours_timezone,use_brewery_timezone)
  select p_brewery,p_user,r,p_start,p_end,p_timezone,p_timezone is null
    from unnest(array['submitted_order','pick_due','restock_due','delivery_next','fermentation_reading_overdue','invoice_question','operations_digest']) r
  on conflict (brewery_id,user_id,reason) do update set quiet_hours_start=excluded.quiet_hours_start,
    quiet_hours_end=excluded.quiet_hours_end,quiet_hours_timezone=excluded.quiet_hours_timezone,
    use_brewery_timezone=excluded.use_brewery_timezone,updated_at=now();
  update public.notification_deliveries d set next_attempt_at=greatest(d.next_attempt_at,
    public.chat_quiet_release(now(),coalesce(p_start,i.quiet_hours_start),
      case when p_start is not null then p_end else i.quiet_hours_end end,
      case when p_start is not null then coalesce(p_timezone,b.timezone) else coalesce(i.quiet_hours_timezone,b.timezone) end)),updated_at=now()
    from public.notification_destinations dst,public.chat_installations i,public.breweries b
    where dst.id=d.destination_id and dst.user_id=p_user and d.brewery_id=p_brewery
      and i.id=d.installation_id and b.id=p_brewery and d.state in ('queued','retrying');
end $$;
