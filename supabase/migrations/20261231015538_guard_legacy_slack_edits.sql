-- #2950 could erase a due DM after a second finish/reopen advanced only
-- the occurrence. Hold these edits in 'updated' so neither a lease nor
-- the 90-day prune can cause a duplicate. A real reopen clears the marker.
-- Snooze can change the state but keeps the old resolution date. A mute
-- or disconnect on the current cycle marks resolution AFTER reactivation.
update public.notification_deliveries d
   set state='updated', last_error_code='slack_reference_missing', lease_expires_at=null
  from public.notification_occurrences o
 where o.id=d.occurrence_id and o.state='active' and d.provider='slack'
   and d.sent_at is not null and d.resolved_at is not null
   and (d.state='updated' or d.resolved_at < o.updated_at)
   and d.provider_message_id is null and d.provider_conversation_id is null;

-- From 20261017144100: extend the deadline but don't turn a missing edit
-- into a new post. chat_upsert_occurrences clears the hold on a real reopen.
CREATE OR REPLACE FUNCTION private.snooze_chat_delivery(p_brewery uuid, p_user uuid, p_delivery uuid, p_until timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.actor_has_staff_roles(p_brewery, p_user, array['admin','sales','warehouse','brewer']::public.staff_role[]) then
    raise exception 'permission denied' using errcode='42501';
  end if;
  if p_until is null or p_until <= now() or p_until > now() + interval '7 days' then
    raise exception 'snooze must be within the next seven days' using errcode='22023';
  end if;
  update public.notification_deliveries d set next_attempt_at=greatest(d.next_attempt_at,p_until),
    state=case when d.last_error_code='slack_reference_missing' then 'updated' else 'queued' end,
    lease_expires_at=null,updated_at=now()
    from public.notification_destinations dst, public.chat_installations i, public.chat_user_links l, public.notification_occurrences o
    where d.id=p_delivery and d.brewery_id=p_brewery and dst.id=d.destination_id and dst.user_id=p_user
      and dst.kind='personal' and dst.state='active' and i.id=d.installation_id and i.state='active'
      and l.installation_id=i.id and l.user_id=p_user and l.state='active'
      and o.id=d.occurrence_id and o.state='active'
      and exists (
        select 1 from public.scan_chat_today_candidates(p_brewery,now()) c
          join public.brewery_users bu on bu.brewery_id=c.brewery_id and bu.user_id=p_user
          where c.reason=o.reason and c.subject_type=o.subject_type and c.subject_id=o.subject_id and c.source_version=o.source_version
            and ('admin'=any(bu.roles) or (bu.roles::text[] && c.recipient_roles and (c.assigned_user_id is null or c.assigned_user_id=p_user))));
  if not found then raise exception 'permission denied' using errcode='42501'; end if;
end $function$;
