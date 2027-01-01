-- The driver is part of source_version. The scan already queues a closing edit
-- for the old version. Distinguish assignment loss from loss of staff access
-- without exposing the new driver to the worker (from 20261017144000).
CREATE OR REPLACE FUNCTION public.get_chat_delivery_context(p_delivery uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.chat_assert_job();
  with current_items as materialized (
    select c.* from public.notification_deliveries d
      cross join lateral public.scan_chat_today_candidates(d.brewery_id,p_now) c
      where d.id=p_delivery
  )
  select jsonb_build_object(
    'delivery', jsonb_build_object('id', d.id, 'state', d.state, 'attempt_count', d.attempt_count,
      'provider_conversation_id', d.provider_conversation_id, 'provider_message_id', d.provider_message_id,
      'resolved_at', d.resolved_at, 'semantic_key', d.semantic_key),
    'occurrence', jsonb_build_object('id', o.id, 'reason', o.reason, 'state', o.state, 'subject_type', o.subject_type,
      'subject_id', o.subject_id, 'urgency', o.urgency, 'due_at', o.due_at, 'payload', o.payload, 'semantic_key', o.semantic_key),
    'destination', jsonb_build_object('id', dest.id, 'kind', dest.kind, 'external_destination_id', dest.external_destination_id,
      'state', dest.state, 'user_id', dest.user_id),
    'installation', jsonb_build_object('id', i.id, 'state', i.state, 'external_installation_id', i.external_installation_id,
      'provider', i.provider, 'brewery_id', i.brewery_id),
    'quiet_release_at', case when dest.kind='personal' then greatest(d.next_attempt_at,
      public.chat_quiet_release(p_now, coalesce(p.quiet_hours_start,i.quiet_hours_start),
        case when p.quiet_hours_start is not null then p.quiet_hours_end else i.quiet_hours_end end,
        case when p.quiet_hours_start is not null then coalesce(p.quiet_hours_timezone,b.timezone) else coalesce(i.quiet_hours_timezone,b.timezone) end)) else null end,
    'external_user_id', l.external_user_id,
    'source_current', o.reason='operations_digest' or coalesce(c.source_version=o.source_version,false),
    -- Only edit a message sent during this link. A later link may belong
    -- to a different Slack account, even for the same MGR user.
    'can_withdraw', coalesce(o.reason='delivery_next' and dest.kind='personal'
      and c.assigned_user_id<>dest.user_id and l.linked_at<=d.sent_at
      and ('admin'=any(bu.roles) or bu.roles::text[] && c.recipient_roles), false),
    'recipient_eligible', bu.user_id is not null and
      case when c.subject_id is not null then ('admin'=any(bu.roles) or bu.roles::text[] && c.recipient_roles) and (c.assigned_user_id is null or c.assigned_user_id=dest.user_id)
        else ('admin'=any(bu.roles) or o.payload->'recipient_roles' ?| bu.roles::text[]) and (o.payload->>'assigned_user_id' is null or o.payload->>'assigned_user_id'=dest.user_id::text) end,
    'link_active', l.user_id is not null,
    'preference_enabled', coalesce((select p.enabled from public.notification_preferences p
      where p.brewery_id = d.brewery_id and p.user_id = dest.user_id and p.reason = o.reason), true),
    'counts', case when o.reason = 'operations_digest' then
      (select coalesce(jsonb_object_agg(x.reason, x.n), '{}'::jsonb)
         from (select reason, count(*) as n from current_items group by reason) x)
      else null end)
  from public.notification_deliveries d
  join public.notification_occurrences o on o.id = d.occurrence_id
  join public.notification_destinations dest on dest.id = d.destination_id
  join public.chat_installations i on i.id = d.installation_id
  join public.breweries b on b.id=d.brewery_id
  left join public.notification_preferences p on p.brewery_id=d.brewery_id and p.user_id=dest.user_id and p.reason=o.reason
  left join current_items c on c.reason=o.reason and c.subject_type=o.subject_type and c.subject_id=o.subject_id
  left join public.brewery_users bu on bu.brewery_id=d.brewery_id and bu.user_id=dest.user_id
  left join public.chat_user_links l on l.installation_id=i.id and l.user_id=dest.user_id and l.state='active'
  where d.id = p_delivery;
$function$;
