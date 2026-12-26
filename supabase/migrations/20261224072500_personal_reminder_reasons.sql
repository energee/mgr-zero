-- The operations digest belongs to a channel. A quiet-hours save may still
-- store a row for it, but neither personal control can configure the digest.
create function private.is_personal_notification_reason(p_reason text) returns boolean
language sql immutable set search_path = '' as $$
  select p_reason is not null and p_reason in (
    'submitted_order','pick_due','restock_due','delivery_next','fermentation_reading_overdue','invoice_question'
  )
$$;
revoke all on function private.is_personal_notification_reason(text) from public, anon, authenticated, service_role;

create or replace function private.set_chat_preference(p_brewery uuid, p_user uuid, p_reason text, p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_personal_notification_reason(p_reason) or p_enabled is null then
    raise exception 'invalid notification preference' using errcode = '22023';
  end if;
  insert into public.notification_preferences (brewery_id,user_id,reason,enabled)
  values (p_brewery,p_user,p_reason,p_enabled)
  on conflict (brewery_id,user_id,reason) do update set enabled=excluded.enabled, updated_at=now();
end $$;

create or replace function public.set_personal_notification_destination(p_brewery uuid, p_reason text, p_personal_destination uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare replay jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  replay := private.claim_command_request(p_brewery, 'set_notification_destination', p_request_id,
    jsonb_build_object('reason',p_reason,'personal_destination',p_personal_destination));
  if replay is not null then return replay; end if;
  if not exists (
    select 1 from public.notification_destinations d
    join public.chat_installations i on i.id=d.installation_id and i.brewery_id=d.brewery_id and i.state='active'
    join public.chat_user_links l on l.installation_id=i.id and l.brewery_id=d.brewery_id and l.user_id=d.user_id and l.state='active'
    where d.id=p_personal_destination and d.brewery_id=p_brewery and d.user_id=auth.uid()
      and d.kind='personal' and d.privacy_class='direct' and d.state='active' and d.validated_at is not null
  ) then raise exception 'permission denied' using errcode='42501'; end if;
  if not private.is_personal_notification_reason(p_reason) then
    raise exception 'invalid notification reason' using errcode='22023';
  end if;
  insert into public.notification_preferences(brewery_id,user_id,reason,personal_destination_id)
    values(p_brewery,auth.uid(),p_reason,p_personal_destination)
    on conflict(brewery_id,user_id,reason) do update
    set personal_destination_id=excluded.personal_destination_id, updated_at=now();
  return private.complete_command_request(p_request_id,jsonb_build_object('id',p_personal_destination));
end $$;
