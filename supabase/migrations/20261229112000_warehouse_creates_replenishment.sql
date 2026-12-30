-- Warehouse may create a replenishment order (#2524). Admin and Sales already
-- could; Taproom and Brewer still cannot. Only the role list changes from
-- 20261017144000_staff_roles.sql: the order is still confirmed at once and
-- reserves stock. Warehouse gains neither create_order nor confirm_order.
create or replace function public.create_replenishment_order(p_from uuid, p_to uuid, p_lines jsonb, p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid; v_replay jsonb; v_result jsonb;
begin
  select l.brewery_id into v_brewery
  from public.locations l
  where l.id = p_to
    and exists (
      select 1 from public.brewery_users bu
      where bu.brewery_id = l.brewery_id
        and bu.user_id = auth.uid()
        and bu.roles && array['admin','sales','warehouse']::public.staff_role[]
    );
  if v_brewery is null then raise exception 'permission denied' using errcode = '42501'; end if;
  v_replay := private.claim_command_request(v_brewery,'create_replenishment_order',p_request_id,jsonb_build_object('from',p_from,'to',p_to,'lines',p_lines));
  if v_replay is not null then return v_replay; end if;
  v_result := private.create_replenishment_order_impl(p_from,p_to,p_lines); return private.complete_command_request(p_request_id,v_result);
end $$;
