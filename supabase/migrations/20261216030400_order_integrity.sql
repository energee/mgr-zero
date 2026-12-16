-- Full replacements compare the exact line identities and quantities reviewed by
-- the caller, under the same order lock as adjustment. Completed legacy requests
-- still replay; a fresh request must carry its baseline.
drop function public.adjust_order_lines(uuid,jsonb,text,uuid,text);
create function public.adjust_order_lines(
  p_order uuid, p_lines jsonb, p_reason text, p_request_id uuid,
  p_reason_code text default null, p_expected_lines jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb; v_current jsonb;
begin
  v_brewery := private.assert_order_staff(p_order, array['admin','sales']::public.staff_role[]);
  v_replay := private.claim_command_request(v_brewery, 'adjust_order_lines', p_request_id,
    jsonb_build_object('order', p_order, 'lines', p_lines, 'reason', p_reason)
      || case when p_reason_code is null then '{}'::jsonb else jsonb_build_object('reason_code', p_reason_code) end
      || case when p_expected_lines is null then '{}'::jsonb else jsonb_build_object('expected_lines', p_expected_lines) end);
  if v_replay is not null then return v_replay; end if;
  perform private.lock_order(p_order, array['submitted','confirmed','picked']::public.order_status[]);
  select coalesce(jsonb_object_agg(id::text, qty_ordered), '{}'::jsonb) into v_current
    from public.order_lines where order_id = p_order;
  if p_expected_lines is distinct from v_current then
    raise exception 'Order lines changed or were not reviewed. Reload the order and review your changes before saving.' using errcode = 'MG409';
  end if;
  v_result := private.adjust_order_lines_impl(p_order, p_lines, p_reason, p_reason_code);
  return private.complete_command_request(p_request_id, v_result);
end $$;
revoke all on function public.adjust_order_lines(uuid,jsonb,text,uuid,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.adjust_order_lines(uuid,jsonb,text,uuid,text,jsonb) to authenticated;

-- Retain the staged-stock handling from #2019. A deleted or foreign line must
-- abort the whole pick, not silently succeed and retire the browser's counts.
do $$
declare
  definition text := pg_get_functiondef('private.record_pick_impl(uuid,jsonb)'::regprocedure);
  old_text text := $old$    if found and pk.qty > v_ordered then$old$;
  new_text text := $new$    if not found then
      raise exception 'Order lines changed. Reload Pick and review the working counts before saving.' using errcode = 'MG409';
    end if;
    if pk.qty > v_ordered then$new$;
begin
  if position(old_text in definition) = 0 then raise exception 'record_pick line guard did not match'; end if;
  execute replace(definition, old_text, new_text);
end $$;

-- Short changes the quantity, not the frozen deposit price or pool.
do $$
declare
  definition text := pg_get_functiondef('private.resolve_short_pick_impl(uuid,uuid,numeric,text,text)'::regprocedure);
  old_text text := $old$  update public.allocations set qty = p_qty where source = 'order_line' and ref = p_line and status = 'open';$old$;
  new_text text := $new$  update public.allocations set qty = p_qty where source = 'order_line' and ref = p_line and status = 'open';
  update public.order_deposit_lines set qty_ordered = p_qty where order_line_id = p_line;$new$;
begin
  if position(old_text in definition) = 0 then raise exception 'short-pick deposit patch did not match'; end if;
  execute replace(definition, old_text, new_text);
end $$;

-- Cases can ship in hundredths, so their refusal must use the same precision.
-- Kegs remain whole. Keep #2019's accepted-only invoicing and return sources.
do $$
declare
  definition text := pg_get_functiondef('public.confirm_delivery(uuid,text,uuid,jsonb,text,text,boolean)'::regprocedure);
  old_text text := $old$      if v_qty is null or v_qty<=0 or v_qty<>trunc(v_qty) or v_qty>coalesce(ol.qty_shipped,0) then raise exception 'invalid refused quantity'; end if;$old$;
  new_text text := $new$      if v_qty is null or v_qty::text in ('NaN','Infinity','-Infinity') or v_qty<=0 or v_qty<>round(v_qty,2) or v_qty>coalesce(ol.qty_shipped,0) then raise exception 'invalid refused quantity'; end if;
      if v_qty<>trunc(v_qty) and exists (
        select 1 from public.skus s join public.formats f on f.id=s.format_id and f.brewery_id=s.brewery_id
        where s.id=ol.sku_id and s.brewery_id=o.brewery_id and f.package_type='keg'
      ) then raise exception 'refuse kegs in whole kegs'; end if;$new$;
begin
  if position(old_text in definition) = 0 then raise exception 'delivery refusal precision patch did not match'; end if;
  execute replace(definition, old_text, new_text);
end $$;
