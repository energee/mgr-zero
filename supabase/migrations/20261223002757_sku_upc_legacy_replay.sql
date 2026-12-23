create or replace function public.update_sku(
  p_brewery uuid, p_id uuid, p_active boolean, p_upc text, p_request_id uuid,
  p_keg_pool uuid default null, p_clear_keg_pool boolean default false,
  p_batch_share numeric default null, p_clear_batch_share boolean default false,
  p_portal_from_stock boolean default null, p_keep_upc boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_payload jsonb; v_row public.skus;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  p_upc := private.normalize_upc(p_upc);
  if p_keep_upc and p_upc is not null then raise exception 'choose a UPC or keep it, not both'; end if;
  v_payload := jsonb_build_object('brewery', p_brewery, 'id', p_id, 'active', p_active, 'upc', p_upc)
      || case when p_keg_pool is not null or p_clear_keg_pool then jsonb_build_object('keg_pool', p_keg_pool, 'clear_keg_pool', p_clear_keg_pool) else '{}'::jsonb end
      || case when p_batch_share is not null or p_clear_batch_share then jsonb_build_object('batch_share', p_batch_share, 'clear_batch_share', p_clear_batch_share) else '{}'::jsonb end
      || case when p_portal_from_stock is not null then jsonb_build_object('portal_from_stock', p_portal_from_stock) else '{}'::jsonb end;
  -- Legacy clients sent null for both omission and clear. Reuse that payload only
  -- for completed legacy requests; new requests must distinguish both directions.
  if p_upc is null and not exists (
    select 1 from private.command_requests r
    where r.actor_id = auth.uid() and r.request_id = p_request_id
      and r.brewery_id = p_brewery and r.command_name = 'update_sku'
      and r.result is not null and r.payload_hash = extensions.digest(v_payload::text, 'sha256')
  ) then
    v_payload := v_payload || jsonb_build_object('keep_upc', coalesce(p_keep_upc, false));
  end if;
  v_replay := private.claim_command_request(p_brewery, 'update_sku', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;
  if p_active is null then raise exception 'active is required'; end if;
  -- All share editors take the brand lock before a SKU lock, matching the trigger.
  perform 1 from public.brands b join public.skus s on s.brand_id = b.id and s.brewery_id = b.brewery_id
    where s.id = p_id and s.brewery_id = p_brewery for update of b;
  select * into v_row from public.skus where id = p_id and brewery_id = p_brewery for update;
  if v_row.id is null then raise exception 'sku not found'; end if;
  if p_clear_keg_pool and p_keg_pool is not null then raise exception 'choose a keg pool or clear it, not both'; end if;
  if p_clear_batch_share and p_batch_share is not null then raise exception 'choose a batch share or clear it, not both'; end if;
  if p_keg_pool is distinct from v_row.keg_pool_id and p_keg_pool is not null then
    v_row.container_source := private.sku_keg_source(p_brewery, v_row.format_id, p_keg_pool);
    v_row.keg_pool_id := p_keg_pool;
  end if;
  if p_clear_keg_pool then v_row.keg_pool_id := null; v_row.container_source := null; end if;
  begin
    update public.skus set active = p_active, upc = case when p_keep_upc then v_row.upc else p_upc end,
      keg_pool_id = v_row.keg_pool_id, container_source = v_row.container_source,
      batch_share = case when p_clear_batch_share then null else coalesce(p_batch_share, v_row.batch_share) end,
      portal_from_stock = coalesce(p_portal_from_stock, v_row.portal_from_stock)
      where id = p_id and brewery_id = p_brewery returning * into v_row;
  exception when unique_violation then
    raise exception 'UPC is already assigned to another SKU; use a different UPC or clear it';
  end;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
