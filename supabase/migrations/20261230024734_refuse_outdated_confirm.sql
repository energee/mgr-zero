-- Confirm reserves stock and emails the buyers for whatever the order holds, so
-- a page opened before a coworker's change confirmed lines the seller never saw.
-- A confirm can now say which lines were reviewed, as adjust_order_lines does,
-- and is refused when they changed since (#2755). Without them nothing is
-- compared, so older requests and other callers work as before.
-- Copied from: 00001_baseline.sql; p_expected_lines and its check are new.
drop function public.confirm_order(uuid, uuid);
create function public.confirm_order(p_order uuid, p_request_id uuid, p_expected_lines jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb;
begin
  v_brewery := private.assert_order_staff(p_order, array['admin','sales']::public.staff_role[]);
  -- Requests completed before p_expected_lines existed keep their original hash.
  v_replay := private.claim_command_request(v_brewery, 'confirm_order', p_request_id,
    jsonb_build_object('order', p_order)
      || case when p_expected_lines is null then '{}'::jsonb else jsonb_build_object('expected_lines', p_expected_lines) end);
  if v_replay is not null then return v_replay; end if;
  perform private.lock_order(p_order, array['submitted']::public.order_status[]);
  if p_expected_lines is not null and p_expected_lines is distinct from (
    select coalesce(jsonb_object_agg(id, qty_ordered), '{}'::jsonb) from public.order_lines where order_id = p_order
  ) then
    raise exception 'This order was changed after you opened it. Reload the page, then review the lines before confirming.' using errcode = 'MG409';
  end if;
  v_result := private.confirm_order_impl(p_order);
  return private.complete_command_request(p_request_id, v_result);
end $$;
revoke all on function public.confirm_order(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.confirm_order(uuid, uuid, jsonb) to authenticated;
