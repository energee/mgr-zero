-- One operator result for direct success, lookup recovery and completed replay.
-- TaxCode is an observed response fact, including JSON null when no code was returned.
-- Older responses did not retain that fact: use their recorded zero tax, never guess a code.
create function private.qbo_push_result(p_push public.qbo_pushes)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('pushId',p_push.id,'status',p_push.status,'remoteId',p_push.qbo_entity_id)
    || case when p_push.status='pushed'
      and p_push.request_body::jsonb#>>'{TxnTaxDetail,TxnTaxCodeRef,value}' is not null
      and (p_push.response->'TotalTax'='0'::jsonb
        or (p_push.response ? 'TaxCode' and p_push.response->>'TaxCode' is distinct from
          p_push.request_body::jsonb#>>'{TxnTaxDetail,TxnTaxCodeRef,value}'))
      then jsonb_build_object('taxWarning',
        'QuickBooks created the document but did not confirm the expected sales tax. Review the rate and amount in QuickBooks before sending.')
      else '{}'::jsonb end;
$$;
revoke all on function private.qbo_push_result(public.qbo_pushes) from public,anon,authenticated,service_role;

-- Share the outcome without replacing any eligibility, replay or credit-settlement rules.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  replay text := $old$return jsonb_strip_nulls(jsonb_build_object('pushId',v_push.id,'status',v_push.status,
        'remoteId',v_push.qbo_entity_id,'error',v_push.error,'alreadyFinished',true));$old$;
  linked text := $old$v_result:=jsonb_build_object('status','pushed','remoteId',v_inv.qbo_invoice_id,'alreadyPushed',true);$old$;
begin
  if strpos(definition, replay) = 0 or strpos(definition, linked) = 0 then
    raise exception 'start_qbo_push replay or existing link changed';
  end if;
  definition := replace(definition, replay, $new$return jsonb_strip_nulls(private.qbo_push_result(v_push) ||
        jsonb_build_object('error',v_push.error,'alreadyFinished',true));$new$);
  -- A new request for a linked document must use the matching push, not a
  -- different attempt or an invoice total changed by a later accounting sync.
  execute replace(definition, linked, $new$select * into v_push from public.qbo_pushes
      where invoice_id=p_invoice and brewery_id=p_brewery and status='pushed'
        and realm_id=v_conn.realm_id and qbo_entity_id=v_inv.qbo_invoice_id
      order by created_at desc,id desc limit 1;
    -- Imported links may have no recorded request or tax observation.
    v_result:=case when found then private.qbo_push_result(v_push)
      else jsonb_build_object('status','pushed','remoteId',v_inv.qbo_invoice_id) end
      || jsonb_build_object('alreadyPushed',true);$new$);
end $migration$;

do $migration$
declare
  definition text := pg_get_functiondef('public.finish_qbo_push(uuid,uuid,uuid,text,text,text,jsonb,uuid)'::regprocedure);
  finish text := 'finished_at=now() where id=p_push;';
  result text := $old$v_result:=jsonb_build_object('pushId',p_push,'status',p_status,'remoteId',p_qbo_entity_id);$old$;
begin
  if strpos(definition, finish) = 0 or strpos(definition, result) = 0 then
    raise exception 'finish_qbo_push update or result changed';
  end if;
  definition := replace(definition, finish, 'finished_at=now() where id=p_push returning * into v_push;');
  execute replace(definition, result, 'v_result:=private.qbo_push_result(v_push);');
end $migration$;
