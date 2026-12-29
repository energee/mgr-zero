-- Pricing needs the grid, brand picker, and customer accounts, not invoices or orders.
alter policy staff_read on public.channel_prices using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.price_group_barcodes using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.customers using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.ship_tos using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.sale_channels using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.price_groups using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.styles using (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer','pricing_manager']::public.staff_role[])));
alter policy staff_read on public.brands using (brewery_id in (select public.my_staff_brewery_ids(enum_range(null::public.staff_role))));
alter policy staff_read on public.skus using (brewery_id in (select public.my_staff_brewery_ids(enum_range(null::public.staff_role))));
alter policy staff_read on public.formats using (brewery_id in (select public.my_staff_brewery_ids(enum_range(null::public.staff_role))));
alter policy staff_read on public.format_components using (brewery_id in (select public.my_staff_brewery_ids(enum_range(null::public.staff_role))));

-- OAuth consent and MCP discovery need the agent switch, not the brewery's
-- private operating settings. Preserve the existing non-Taproom role scope.
create function public.list_my_agent_breweries()
returns table (id uuid, name text, timezone text, agents_enabled boolean)
language sql stable security definer set search_path = '' as $$
  select b.id, b.name, b.timezone, b.agents_enabled
  from public.breweries b
  where b.id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer','pricing_manager']::public.staff_role[]))
$$;
revoke all on function public.list_my_agent_breweries() from public, anon, authenticated, service_role;
grant execute on function public.list_my_agent_breweries() to authenticated;

-- Keep the existing per-user, tenant and proposal checks; only expand the
-- membership check on operations available to every staff role.
do $$
declare
  target regprocedure;
  definition text;
  all_staff constant text := 'array[''admin'',''sales'',''warehouse'',''brewer'',''taproom'']::public.staff_role[]';
begin
  foreach target in array array[
    'private.current_agent_session(uuid,uuid)'::regprocedure,
    'public.create_agent_proposal(uuid,text,jsonb,uuid,uuid)'::regprocedure,
    'public.begin_agent_proposal(uuid,uuid,jsonb)'::regprocedure,
    'public.finish_agent_proposal(uuid,text,text)'::regprocedure,
    'public.decline_agent_proposal(uuid,uuid)'::regprocedure,
    'private.assert_chat_member(uuid)'::regprocedure,
    'public.consume_chat_link_proof(uuid,text,uuid)'::regprocedure,
    'public.get_chat_link_intent(uuid,text)'::regprocedure,
    'public.unlink_chat_user(uuid,uuid,uuid)'::regprocedure,
    'public.set_my_gravity_unit(uuid,text,uuid)'::regprocedure,
    'public.set_notification_preference(uuid,text,boolean,time,time,text,boolean,uuid)'::regprocedure,
    'public.set_personal_notification_destination(uuid,text,uuid,uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if strpos(definition, all_staff) = 0 then raise exception 'unexpected staff guard in %', target; end if;
    execute replace(definition, all_staff, 'enum_range(null::public.staff_role)');
  end loop;

  definition := pg_get_functiondef('public.list_sale_channels(uuid)'::regprocedure);
  if strpos(definition, 'array[''admin'',''sales'',''warehouse'']') = 0 then raise exception 'unexpected sale channel guard'; end if;
  execute replace(definition, 'array[''admin'',''sales'',''warehouse'']', 'array[''admin'',''sales'',''warehouse'',''pricing_manager'']');
end $$;
