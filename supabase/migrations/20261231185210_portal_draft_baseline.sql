-- #2934: a portal draft replacement must name the complete saved line baseline.
-- Every save replaces line IDs, including a header-only save. Reuse the staff
-- baseline comparison, after replay and under the same order lock as the write.
create function private.assert_portal_draft_baseline(p_order uuid, p_expected_lines jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  if p_expected_lines is null then
    raise exception 'Reload this draft before you change it. A draft save or checkout must send expectedLines, the lines as last read.' using errcode = 'MG409';
  end if;
  perform private.refuse_outdated_save('draft',
    jsonb_build_object('lines', (select coalesce(jsonb_object_agg(id, qty_ordered), '{}') from public.order_lines where order_id = p_order)),
    jsonb_build_object('lines', p_expected_lines));
end $$;
revoke all on function private.assert_portal_draft_baseline(uuid, jsonb) from public, anon, authenticated, service_role;

-- Keep staff's optional check and the existing request payload. Portal calls,
-- including direct buyer calls omitting customer scope, must supply a baseline.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.update_draft_order(uuid,uuid,date,text,text,jsonb,uuid,boolean,uuid,uuid,boolean,jsonb)'::regprocedure);
  v_old text := $old$  if p_expected_lines is not null then
    perform private.refuse_outdated_save('draft',$old$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'update_draft_order baseline check did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, $new$  if p_expected_customer is not null or not v_is_staff then
    perform private.assert_portal_draft_baseline(p_order, p_expected_lines);
  elsif p_expected_lines is not null then
    perform private.refuse_outdated_save('draft',$new$);
end $migration$;

-- Preserve all existing quote, tenant, membership, offer and lock guards.
-- Omitted/null baselines retain the historical hash for completed requests.
-- The sixth argument defaults to null so five-argument new-cart checkouts keep working.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.portal_submit_quote(uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  v_patch record;
begin
  for v_patch in select * from (values
    ('p_request_id uuid)', 'p_request_id uuid, p_expected_lines jsonb DEFAULT NULL::jsonb)'),
    ($old$jsonb_build_object('brewery',p_brewery,'customer',p_customer,'quoteId',p_quote,'orderId',p_order));$old$,
     $new$jsonb_build_object('brewery',p_brewery,'customer',p_customer,'quoteId',p_quote,'orderId',p_order)
      || case when p_expected_lines is null then '{}'::jsonb else jsonb_build_object('expected_lines', p_expected_lines) end);$new$),
    ($old$    perform private.lock_order(p_order, array['draft']::public.order_status[]);$old$,
     $new$    perform private.lock_order(p_order, array['draft']::public.order_status[]);
    perform private.assert_portal_draft_baseline(p_order, p_expected_lines);$new$)
  ) as patches(old_text, new_text) loop
    if (length(v_definition) - length(replace(v_definition, v_patch.old_text, ''))) <> length(v_patch.old_text) then
      raise exception 'portal_submit_quote did not match the expected definition: %', v_patch.old_text;
    end if;
    v_definition := replace(v_definition, v_patch.old_text, v_patch.new_text);
  end loop;
  execute v_definition;
end $migration$;
drop function public.portal_submit_quote(uuid, uuid, uuid, uuid, uuid);
revoke all on function public.portal_submit_quote(uuid, uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.portal_submit_quote(uuid, uuid, uuid, uuid, uuid, jsonb) to authenticated;
