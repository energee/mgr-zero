alter table public.qbo_connections add column qbo_beer_sales_item_id text;

-- Only the server can attest to a live provider read. A preflight returns a
-- durable replay without contacting Intuit; it never claims an unverified save.
create function public.set_qbo_beer_sales_mapping(
  p_brewery uuid, p_connection uuid, p_actor uuid, p_qbo_item_id text,
  p_request_id uuid, p_verified boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_connection public.qbo_connections;
  v_request private.command_requests;
  v_payload jsonb;
  v_replay jsonb;
  v_result jsonb;
begin
  if not private.actor_has_staff_roles(p_brewery,p_actor,array['admin']::public.staff_role[]) then
    raise exception 'permission denied' using errcode='42501';
  end if;
  if nullif(btrim(p_qbo_item_id),'') is null then
    raise exception 'QuickBooks Beer Sales item mapping required' using errcode='22023';
  end if;
  -- Matches portal quote/submit lock order; company replacement cannot race a save.
  perform 1 from public.breweries where id=p_brewery for update;
  select * into v_connection from public.qbo_connections where brewery_id=p_brewery for update;
  if v_connection.id is distinct from p_connection or v_connection.state is distinct from 'connected' then
    raise exception 'QuickBooks connection changed; choose Beer Sales in the current company' using errcode='MG409';
  end if;
  if not private.actor_has_staff_roles(p_brewery,p_actor,array['admin']::public.staff_role[]) then
    raise exception 'permission denied' using errcode='42501';
  end if;
  v_payload:=jsonb_build_object('connectionId',p_connection,'qboItemId',btrim(p_qbo_item_id));
  select * into v_request from private.command_requests where actor_id=p_actor and request_id=p_request_id;
  if found then
    if v_request.brewery_id<>p_brewery or v_request.command_name<>'set_qbo_beer_sales_mapping'
      or v_request.payload_hash<>extensions.digest(v_payload::text,'sha256') then
      raise exception 'request id was already used with a different payload' using errcode='MG409';
    end if;
    if v_request.result is null then raise exception 'request is incomplete'; end if;
    return v_request.result;
  end if;
  if p_verified is not true then return null; end if;
  v_replay:=private.claim_command_request_for(p_actor,p_brewery,'set_qbo_beer_sales_mapping',p_request_id,v_payload);
  if v_replay is not null then return v_replay; end if;
  update public.qbo_connections set qbo_beer_sales_item_id=btrim(p_qbo_item_id),updated_at=now()
    where id=p_connection and brewery_id=p_brewery;
  v_result:=jsonb_build_object('connectionId',p_connection,'qboItemId',btrim(p_qbo_item_id));
  return private.complete_command_request_for(p_actor,p_request_id,v_result);
end $$;
revoke all on function public.set_qbo_beer_sales_mapping(uuid,uuid,uuid,text,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.set_qbo_beer_sales_mapping(uuid,uuid,uuid,text,uuid,boolean) to service_role;

drop function public.set_qbo_item_mapping(uuid,uuid,text,uuid);

-- Same-company consent retains the approved item; a different company starts empty.
CREATE OR REPLACE FUNCTION public.complete_qbo_oauth(p_intent uuid, p_actor uuid, p_realm_id text, p_realm_label text, p_access_token text, p_refresh_token text, p_received_at timestamp with time zone, p_access_seconds integer, p_refresh_seconds integer, p_hard_seconds integer, p_granted_scopes text[] DEFAULT NULL::text[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i private.qbo_oauth_intents; v_id uuid:=private.new_uuid(); v_version bigint; v_scopes text[];
begin
 select * into i from private.qbo_oauth_intents where id=p_intent for update;
 if i.id is null or i.actor_id<>p_actor or i.exchange_state<>'exchanging' or not private.actor_has_staff_roles(i.brewery_id, p_actor, array['admin']::public.staff_role[]) then raise exception 'oauth state invalid'; end if;
 if p_granted_scopes is not null and not p_granted_scopes<@i.requested_scopes then raise exception 'oauth scopes invalid'; end if;
 v_scopes:=coalesce(p_granted_scopes,i.requested_scopes);
 perform 1 from private.integration_tokens where brewery_id=i.brewery_id and provider='qbo' for update;
 insert into public.qbo_connections(id,brewery_id,realm_id,realm_label,state,access_expires_at,refresh_expires_at,refresh_hard_expires_at,remote_revocation_state,last_error,credential_version,connected_by,updated_at,granted_scopes)
 values(v_id,i.brewery_id,p_realm_id,p_realm_label,'connected',p_received_at+make_interval(secs=>p_access_seconds),case when p_refresh_seconds is null then null else p_received_at+make_interval(secs=>p_refresh_seconds) end,case when p_hard_seconds is null then null else p_received_at+make_interval(secs=>p_hard_seconds) end,'not_requested',null,1,p_actor,now(),v_scopes)
 on conflict(brewery_id) do update set id=case when qbo_connections.realm_id=excluded.realm_id then qbo_connections.id else excluded.id end,realm_id=excluded.realm_id,realm_label=excluded.realm_label,state='connected',access_expires_at=excluded.access_expires_at,refresh_expires_at=excluded.refresh_expires_at,refresh_hard_expires_at=excluded.refresh_hard_expires_at,remote_revocation_state='not_requested',last_error=null,
   qbo_beer_sales_item_id=case when qbo_connections.realm_id=excluded.realm_id then qbo_connections.qbo_beer_sales_item_id end,
   qbo_deposit_item_id=case when qbo_connections.realm_id=excluded.realm_id then qbo_connections.qbo_deposit_item_id end,
   qbo_one_way_fee_item_id=case when qbo_connections.realm_id=excluded.realm_id then qbo_connections.qbo_one_way_fee_item_id end,
   granted_scopes=excluded.granted_scopes,credential_version=qbo_connections.credential_version+1,connected_by=p_actor,updated_at=now()
 returning id,credential_version into v_id,v_version;
 insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
 values(i.brewery_id,'qbo',v_id,p_access_token,p_refresh_token,v_version)
 on conflict(brewery_id,provider) do update set connection_id=excluded.connection_id,access_token=excluded.access_token,refresh_token=excluded.refresh_token,credential_version=excluded.credential_version,refresh_lease=null,refresh_leased_until=null,updated_at=now();
 update private.qbo_oauth_intents set exchange_state='completed' where id=i.id;
 insert into private.qbo_connection_events(brewery_id,connection_id,kind) values(i.brewery_id,v_id,'connected'); return v_id;
end $function$;

-- Retired SKU accounting fields stay inert pending approved data removal.
CREATE OR REPLACE FUNCTION private.purge_qbo_identity()
  RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
begin
 if old.realm_id is distinct from new.realm_id then
  update public.customers set qbo_customer_id=null,qbo_realm_id=null where brewery_id=old.brewery_id;
  update public.invoices set qbo_invoice_id=null,qbo_sync_status='pending',qbo_sync_error=null,qbo_sync_token=null,qbo_remote_state='live',qbo_tax_cents=null,qbo_total_cents=null,qbo_balance_cents=null,qbo_cash_collected_cents=0,qbo_accountant_drift=false where brewery_id=old.brewery_id and qbo_sync_status<>'not_synced';
 end if; return new;
end $function$;
