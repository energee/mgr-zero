-- #2950 could erase a due DM after a second finish/reopen advanced only
-- the occurrence. Neither timestamps nor action intents contain its Slack ts.
-- Quarantine already-sent, marked edits on active work, including snoozes
-- queued since the repair. A real reopen clears both the error and resolved_at
-- in chat_upsert_occurrences. Never infer a reference from another delivery.
update public.notification_deliveries d
   set state='suppressed', last_error_code='slack_reference_missing', lease_expires_at=null
  from public.notification_occurrences o
 where o.id=d.occurrence_id and o.state='active' and d.provider='slack'
   and d.state in ('updated','queued','retrying','leased','suppressed','terminal')
   and d.sent_at is not null and d.resolved_at is not null
   and d.provider_message_id is null and d.provider_conversation_id is null;

-- From 20261017144100: extend the deadline but don't turn a missing edit
-- into a new post. A confirmed message reference removes the hold.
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
    state=case when d.last_error_code='slack_reference_missing' then 'suppressed' else 'queued' end,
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

-- From 20261017144100: recover only inside the authorized one-time action.
create or replace function public.consume_chat_action_intent(p_receipt uuid, p_intent uuid, p_action text, p_input jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.chat_callback_receipts; t public.chat_action_intents; i public.chat_installations;
  actor jsonb; v_result jsonb; pref record; submit_intent uuid;
begin
  perform public.chat_assert_job();
  select * into r from public.chat_callback_receipts where id=p_receipt for update;
  if not found then raise exception 'receipt required' using errcode='42501'; end if;
  if r.result is not null then return r.result; end if;
  select * into t from public.chat_action_intents where id=p_intent for update;
  select * into i from public.chat_installations where id=r.installation_id;
  actor:=public.resolve_chat_actor(r.provider,i.external_installation_id,r.external_user_id);
  v_result:='{"disposition":"ignored","code":"stale_action"}';
  if t.id is not null and actor is not null and t.installation_id=r.installation_id and t.brewery_id=r.brewery_id
    and t.provider=r.provider and t.user_id=(actor->>'user_id')::uuid and t.external_user_id=r.external_user_id
    and t.allowed_action=p_action and r.callback_kind=p_action and t.expires_at>now() and t.consumed_at is null then
    begin
      if p_action='mgr_snooze' then
        if not private.actor_has_staff_roles(t.brewery_id, t.user_id, array['admin','sales','warehouse','brewer']::public.staff_role[]) then raise exception 'permission denied' using errcode='42501'; end if;
        -- A signed Snooze on the due edit supplies both IDs. An intent from
        -- the original send predates sent_at and cannot attest to that edit.
        -- The snooze below rechecks eligibility; failure rolls this back too.
        update public.notification_deliveries d
          set provider_conversation_id=p_input->>'channel', provider_message_id=p_input->>'ts',
              resolved_at=null, last_error_code=null
          from public.notification_destinations dst
          where d.id=(t.integration_input->>'delivery')::uuid and d.id::text=t.subject_id
            and d.installation_id=t.installation_id and d.brewery_id=t.brewery_id and d.provider='slack'
            and dst.id=d.destination_id and dst.installation_id=t.installation_id and dst.user_id=t.user_id
            and dst.external_destination_id in (p_input->>'channel',t.external_user_id)
            and d.last_error_code='slack_reference_missing'
            and t.created_at between d.sent_at and d.updated_at
            and d.provider_message_id is null and d.provider_conversation_id is null
            and p_input->>'channel' ~ '^D[A-Z0-9]+$' and p_input->>'ts' ~ '^[0-9]+[.][0-9]+$';
        perform private.snooze_chat_delivery(t.brewery_id,t.user_id,(t.integration_input->>'delivery')::uuid,(t.integration_input->>'until')::timestamptz);
      elsif p_action='mgr_mute_reason' then
        perform private.set_chat_preference(t.brewery_id,t.user_id,t.integration_input->>'reason',false);
      elsif p_action='mgr_save_preferences' then
        if not private.actor_has_staff_roles(t.brewery_id, t.user_id, array['admin','sales','warehouse','brewer']::public.staff_role[]) then raise exception 'permission denied' using errcode='42501'; end if;
        if jsonb_typeof(p_input->'enabled') <> 'boolean' or nullif(p_input->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          or nullif(p_input->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
          raise exception 'invalid preferences' using errcode='22023'; end if;
        perform private.set_chat_preference(t.brewery_id,t.user_id,p_input->>'reason',(p_input->>'enabled')::boolean);
        perform private.set_chat_quiet_hours(t.brewery_id,t.user_id,nullif(p_input->>'start','')::time,nullif(p_input->>'end','')::time,nullif(p_input->>'timezone',''));
      elsif p_action='mgr_unlink' then
        perform private.unlink_chat_identity(t.installation_id,t.user_id);
      end if;
      v_result:=jsonb_build_object('disposition','processed');
      if p_action='mgr_preferences' then
        submit_intent:=public.issue_chat_action_intent(t.installation_id,r.external_user_id,'mgr_save_preferences');
        select quiet_hours_start,quiet_hours_end,quiet_hours_timezone into pref from public.notification_preferences
          where brewery_id=t.brewery_id and user_id=t.user_id order by reason limit 1;
        v_result:=v_result || jsonb_build_object('intentId',submit_intent,'quietHours',jsonb_build_object('start',pref.quiet_hours_start,'end',pref.quiet_hours_end,'timezone',pref.quiet_hours_timezone));
      end if;
      if p_action in ('mgr_refresh','mgr_unlink') then
        insert into public.chat_callback_receipts (brewery_id,installation_id,provider,callback_id,callback_kind,external_user_id,disposition,payload_hash,received_at)
          values (r.brewery_id,r.installation_id,r.provider,'action-home:'||r.id,'app_home_opened',r.external_user_id,'pending',r.payload_hash,now())
          on conflict (installation_id,callback_id) do nothing;
      end if;
      update public.chat_action_intents set consumed_at=now(),first_result_reference=r.id::text where id=t.id;
    exception when invalid_parameter_value or invalid_datetime_format or datetime_field_overflow or insufficient_privilege then
      v_result:='{"disposition":"ignored","code":"invalid_action"}';
    end;
  end if;
  update public.chat_callback_receipts set disposition=v_result->>'disposition',result=v_result,completed_at=now() where id=r.id;
  return v_result;
end $$;
