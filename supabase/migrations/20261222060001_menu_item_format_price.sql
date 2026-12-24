-- Item sheets show the channel price separately from the effective location price.
CREATE OR REPLACE FUNCTION public.get_pos_menu_item (
  p_brewery           uuid,
  p_external_location text,
  p_format            uuid,
  p_brand             uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
DECLARE v_snapshot jsonb; v_item jsonb; v_format_price integer;
BEGIN
  v_snapshot:=public.get_pos_menu(p_brewery,p_external_location);
  SELECT value INTO v_item FROM jsonb_array_elements((v_snapshot->'items')||(v_snapshot->'excluded'))
    WHERE value->>'formatId'=p_format::text AND value->>'brandId'=p_brand::text;
  IF NOT FOUND THEN RAISE EXCEPTION 'Menu item not found'; END IF;
  IF v_item->>'priceOverrideCents' IS NULL THEN
    RETURN v_item || jsonb_build_object('formatPriceCents',v_item->'priceCents');
  END IF;
  SELECT cp.unit_price_cents INTO v_format_price
    FROM public.formats f
    JOIN public.channel_prices cp ON cp.brewery_id=f.brewery_id
      AND cp.price_group_id=f.price_group_id AND cp.format_id=f.id
      AND cp.sale_channel_id=(v_snapshot->'channel'->>'id')::uuid
    WHERE f.brewery_id=p_brewery AND f.id=p_format;
  RETURN v_item || jsonb_build_object('formatPriceCents',v_format_price);
END $function$;
REVOKE ALL ON FUNCTION public.get_pos_menu_item(uuid,text,uuid,uuid) FROM public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_pos_menu_item(uuid,text,uuid,uuid) TO authenticated;
