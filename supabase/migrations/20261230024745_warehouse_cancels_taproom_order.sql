-- Warehouse may cancel an unshipped taproom transfer order (#2879), whoever
-- created it, as it already may cancel a stock transfer. A customer's order
-- stays with Admin and Sales. Only the role list changes:
-- private.cancel_order_impl still releases the reservations, flags picked beer
-- for put-back and refuses a shipped order.
-- Copied from: 00001_baseline.sql, public.cancel_order.
create or replace function public.cancel_order(p_order uuid, p_reason text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb;
begin
  v_brewery := private.assert_order_staff(p_order, case
    when exists (select 1 from public.orders where id = p_order and kind = 'taproom_transfer')
      then array['admin','sales','warehouse']::public.staff_role[]
    else array['admin','sales']::public.staff_role[] end);
  v_replay := private.claim_command_request(v_brewery,'cancel_order',p_request_id,jsonb_build_object('order',p_order,'reason',p_reason));
  if v_replay is not null then return v_replay; end if;
  v_result := private.cancel_order_impl(p_order,p_reason); return private.complete_command_request(p_request_id,v_result);
end $$;
