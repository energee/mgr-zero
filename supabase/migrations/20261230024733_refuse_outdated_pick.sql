-- A pick answers the ordered quantity the worker was looking at. When Sales
-- changed that line while Pick was open, the old count cut the order to it or
-- marked the new beer short. A pick can now say which ordered quantity it
-- counted against, and is refused when the line no longer has it (#2707).
-- Without that quantity nothing is compared, so older requests work as before.
do $migration$
declare
  definition text := pg_get_functiondef('private.record_pick_impl(uuid,jsonb)'::regprocedure);
  old_read text := $old$(e->>'qty_picked')::numeric as qty from jsonb_array_elements$old$;
  new_read text := $new$(e->>'qty_picked')::numeric as qty,
      (e->>'qty_ordered')::numeric as reviewed from jsonb_array_elements$new$;
  old_guard text := $old$    if not found then
      raise exception 'Order lines changed. Reload Pick and review the working counts before saving.' using errcode = 'MG409';$old$;
  new_guard text := $new$    if not found or pk.reviewed <> v_ordered then
      raise exception 'This order was changed after you opened it. Check the current lines and counts before saving again.' using errcode = 'MG409';$new$;
begin
  if strpos(definition, old_read) = 0 or strpos(definition, old_guard) = 0 then
    raise exception 'record_pick_impl did not match';
  end if;
  execute replace(replace(definition, old_read, new_read), old_guard, new_guard);
end $migration$;

-- Copied from: 00001_baseline.sql; p_qty_ordered and its check are new.
drop function public.resolve_short_pick(uuid, uuid, numeric, text, text, uuid);
create function public.resolve_short_pick(
  p_order uuid, p_line uuid, p_qty_picked numeric, p_reason text, p_resolution text, p_request_id uuid,
  p_qty_ordered numeric default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb;
begin
  v_brewery := private.assert_order_staff(p_order, array['admin','warehouse']::public.staff_role[]);
  -- Requests completed before p_qty_ordered existed keep their original hash.
  v_replay := private.claim_command_request(v_brewery, 'resolve_short_pick', p_request_id,
    jsonb_build_object('order', p_order, 'line', p_line, 'qty_picked', p_qty_picked, 'reason', p_reason, 'resolution', p_resolution)
      || case when p_qty_ordered is null then '{}'::jsonb else jsonb_build_object('qty_ordered', p_qty_ordered) end);
  if v_replay is not null then return v_replay; end if;
  perform private.lock_order(p_order, array['confirmed','picked']::public.order_status[]);
  if p_qty_ordered is not null and not exists (
    select 1 from public.order_lines where id = p_line and order_id = p_order and qty_ordered = p_qty_ordered
  ) then
    raise exception 'This order was changed after you opened it. Check the current lines and counts before saving again.' using errcode = 'MG409';
  end if;
  v_result := private.resolve_short_pick_impl(p_order, p_line, p_qty_picked, p_reason, p_resolution);
  return private.complete_command_request(p_request_id, v_result);
end $$;
revoke all on function public.resolve_short_pick(uuid, uuid, numeric, text, text, uuid, numeric) from public, anon, authenticated, service_role;
grant execute on function public.resolve_short_pick(uuid, uuid, numeric, text, text, uuid, numeric) to authenticated;
