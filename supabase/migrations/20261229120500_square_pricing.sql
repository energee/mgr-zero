-- Price management is separate from Square availability and publication.
-- Location discovery is the only additional base-table read Menu needs;
-- menu details and connected status remain guarded definer projections.
alter policy staff_read on public.pos_locations using (
  brewery_id in (select public.my_staff_brewery_ids(array['admin','warehouse','taproom','pricing_manager']::public.staff_role[]))
);

create or replace function public.get_square_connected(p_brewery uuid)
returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff(p_brewery,array['admin','warehouse','pricing_manager']::public.staff_role[]);
  return exists (
    select 1 from public.pos_connections c
    where c.brewery_id=p_brewery and c.provider='square' and c.state='connected');
end;
$$;
comment on function public.get_square_connected(uuid) is
  'Whether Square is connected; boolean only, for Admin, Warehouse and Pricing Manager.';

create or replace function public.get_pos_menu(p_brewery uuid, p_external_location text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_menu uuid;
begin
  perform private.assert_staff(p_brewery,array['admin','warehouse','pricing_manager']::public.staff_role[]);
  select m.id into v_menu from public.pos_menus m
    where m.brewery_id=p_brewery and m.external_location_id=p_external_location;
  if not found then raise exception 'Menu is not configured'; end if;
  return private.pos_menu_snapshot(v_menu);
end;
$$;

create or replace function public.set_pos_price_override(
  p_brewery uuid, p_external_location text, p_format uuid, p_brand uuid,
  p_unit_price_cents integer, p_request_id uuid
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_menu public.pos_menus; v_result jsonb;
begin
  v_actor:=private.assert_staff(p_brewery,array['admin','pricing_manager']::public.staff_role[]);
  v_replay:=private.claim_command_request_for(v_actor,p_brewery,'set_pos_price_override',p_request_id,
    jsonb_build_object('posLocationId',p_external_location,'formatId',p_format,'brandId',p_brand,'unitPriceCents',p_unit_price_cents));
  if v_replay is not null then return v_replay; end if;
  if p_unit_price_cents<0 then raise exception 'price must be zero or more'; end if;
  select m.* into v_menu from public.pos_menus m join public.pos_locations pl on pl.connection_id=m.connection_id
    and pl.external_location_id=m.external_location_id and pl.location_id=m.location_id and pl.brewery_id=m.brewery_id
    join public.pos_connections c on c.id=m.connection_id and c.brewery_id=m.brewery_id and c.state='connected'
    where m.brewery_id=p_brewery and m.external_location_id=p_external_location for update of m;
  if not found or not private.pours_for_brand(p_brewery,p_format,p_brand)
  then raise insufficient_privilege using message='permission denied'; end if;
  insert into public.pos_menu_lines(menu_id,brewery_id,format_id,brand_id,price_override_cents)
    values(v_menu.id,p_brewery,p_format,p_brand,p_unit_price_cents)
    on conflict(menu_id,format_id,brand_id) do update set price_override_cents=excluded.price_override_cents,updated_at=now();
  delete from public.pos_menu_lines where menu_id=v_menu.id and format_id=p_format and brand_id=p_brand
    and price_override_cents is null and website_published_at is null;
  v_result:=jsonb_build_object('saved',true,'unitPriceCents',p_unit_price_cents);
  return private.complete_command_request_for(v_actor,p_request_id,v_result);
end;
$$;

create or replace function public.configure_pos_menu(
  p_brewery uuid, p_external_location text, p_bin uuid, p_sale_channel uuid, p_request_id uuid
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_location uuid; v_connection uuid; v_menu public.pos_menus; v_result jsonb;
begin
  v_actor:=private.assert_staff(p_brewery,array['admin','warehouse']::public.staff_role[]);
  v_replay:=private.claim_command_request_for(v_actor,p_brewery,'configure_pos_menu',p_request_id,
    jsonb_build_object('posLocationId',p_external_location,'binId',p_bin,'saleChannelId',p_sale_channel));
  if v_replay is not null then return v_replay; end if;
  select pl.location_id,pl.connection_id into v_location,v_connection
    from public.pos_locations pl join public.pos_connections c on c.id=pl.connection_id and c.brewery_id=pl.brewery_id
    where pl.brewery_id=p_brewery and pl.external_location_id=p_external_location and pl.available
      and pl.location_id is not null and c.provider='square' and c.state='connected' for update of pl;
  if not found or not exists(select 1 from public.bins b where b.id=p_bin and b.brewery_id=p_brewery and b.location_id=v_location)
    or not exists(select 1 from public.sale_channels c where c.id=p_sale_channel and c.brewery_id=p_brewery)
  then raise insufficient_privilege using message='permission denied'; end if;
  -- The location lock serializes both first configuration and later changes.
  -- Warehouse can change the bin; choosing prices also needs Pricing Manager.
  if not public.has_staff_role(p_brewery,array['admin','pricing_manager']::public.staff_role[]) and not exists (
    select 1 from public.pos_menus m where m.connection_id=v_connection
      and m.external_location_id=p_external_location and m.brewery_id=p_brewery and m.sale_channel_id=p_sale_channel
  ) then raise insufficient_privilege using message='permission denied'; end if;
  insert into public.pos_menus(brewery_id,connection_id,external_location_id,location_id,bin_id,sale_channel_id)
    values(p_brewery,v_connection,p_external_location,v_location,p_bin,p_sale_channel)
    on conflict(connection_id,external_location_id) do update set location_id=excluded.location_id,
      bin_id=excluded.bin_id,sale_channel_id=excluded.sale_channel_id,updated_at=now()
    returning * into v_menu;
  v_result:=jsonb_build_object('configured',true,'menuId',v_menu.id,'publicId',v_menu.public_id);
  return private.complete_command_request_for(v_actor,p_request_id,v_result);
end;
$$;
