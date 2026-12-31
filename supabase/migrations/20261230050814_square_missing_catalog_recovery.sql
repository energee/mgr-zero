-- Release only a conclusively missing Square item; keep publication and sales history.
-- CREATE OR REPLACE preserves the live signatures, owners and grants.
CREATE INDEX square_publication_events_catalog_identity_idx ON private.square_publication_events
  (brewery_id,connection_id,external_item_id,external_variation_id,catalog_group,created_at DESC,id DESC);

CREATE OR REPLACE FUNCTION public.finish_square_publication(p_brewery uuid, p_publication uuid, p_actor uuid, p_error_code text, p_response jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_attempt private.square_publications; v_result jsonb; v_object jsonb; v_maps jsonb; v_source_variation jsonb;
  v_item text; v_variation text; v_item_version bigint; v_variation_version bigint; v_present boolean; v_format uuid; v_sku uuid;
  v_expected_versions jsonb; v_changed_variations jsonb; v_request_variation jsonb; v_response_variation jsonb;
BEGIN
  SELECT * INTO v_attempt FROM private.square_publications WHERE id=p_publication AND brewery_id=p_brewery;
  IF NOT FOUND OR NOT private.actor_has_staff_roles(p_brewery, p_actor, ARRAY['admin','warehouse']::public.staff_role[]) THEN RAISE insufficient_privilege USING message='permission denied'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'square-publish:'||v_attempt.connection_id::text||':'||v_attempt.brand_id::text||':'||v_attempt.catalog_group,0));
  PERFORM private.supersede_square_publications(v_attempt.connection_id);
  SELECT * INTO v_attempt FROM private.square_publications WHERE id=p_publication FOR UPDATE;
  IF v_attempt.status IN ('succeeded','rejected','superseded') THEN RETURN v_attempt.result; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.pos_connections c JOIN private.integration_tokens t
    ON t.brewery_id=c.brewery_id AND t.provider='square' AND t.connection_id=c.id
    WHERE c.id=v_attempt.connection_id AND c.brewery_id=p_brewery AND c.state='connected'
      AND c.credential_version=v_attempt.credential_version AND c.catalog_sync_generation=v_attempt.catalog_generation
      AND t.credential_version=v_attempt.credential_version)
  THEN RAISE EXCEPTION 'Square publication was superseded' USING errcode='MG409'; END IF;
  IF p_error_code IS NOT NULL THEN
    IF p_error_code NOT IN ('version_mismatch','provider_rejected','provider_missing','provider_invalid') OR p_response IS NOT NULL
      OR (v_attempt.status='needs_snapshot' AND p_error_code NOT IN ('provider_missing','provider_invalid'))
    THEN RAISE EXCEPTION 'Square publication result is invalid'; END IF;
    IF p_error_code='provider_missing' AND v_attempt.external_item_id IS NOT NULL THEN
      DELETE FROM public.pos_catalog_ownership WHERE connection_id=v_attempt.connection_id
        AND brand_id=v_attempt.brand_id AND catalog_group=v_attempt.catalog_group
        AND external_item_id=v_attempt.external_item_id;
      DELETE FROM public.pos_catalog_items WHERE connection_id=v_attempt.connection_id
        AND brand_id=v_attempt.brand_id AND catalog_group=v_attempt.catalog_group
        AND external_item_id=v_attempt.external_item_id;
    END IF;
    v_result:=jsonb_build_object('published',false,'conflict',p_error_code='version_mismatch','errorCode',p_error_code);
    UPDATE private.square_publications SET status='rejected',error_code=p_error_code,result=v_result,finished_at=now() WHERE id=v_attempt.id;
    PERFORM private.complete_command_request_for(v_attempt.actor_id,v_attempt.request_id,private.square_publication_state(v_attempt.id));
    RETURN v_result;
  END IF;
  IF v_attempt.status<>'prepared' THEN RAISE EXCEPTION 'Square publication was not prepared' USING errcode='MG409'; END IF;
  v_object:=p_response->'catalogObject'; v_maps:=p_response->'idMappings';
  v_expected_versions:=v_attempt.expected_variation_versions->'versions';
  v_changed_variations:=v_attempt.expected_variation_versions->'changed';
  IF jsonb_typeof(v_object)<>'object' OR jsonb_typeof(v_maps)<>'array' THEN RAISE EXCEPTION 'Square publication response is invalid'; END IF;
  IF v_attempt.external_item_id IS NULL THEN
    SELECT e->>'object_id' INTO v_item FROM jsonb_array_elements(v_maps) e
      WHERE e->>'client_object_id'=(v_attempt.request_body::jsonb#>>'{object,id}');
  ELSE v_item:=v_attempt.external_item_id; END IF;
  IF v_object->>'type'='ITEM' THEN
    IF v_object->>'id'<>v_item THEN RAISE EXCEPTION 'Square publication response identity is invalid'; END IF;
    v_item_version:=(v_object->>'version')::bigint;
    IF v_attempt.expected_item_version IS NOT NULL AND v_item_version<=v_attempt.expected_item_version
      THEN RAISE EXCEPTION 'Square publication response version is invalid'; END IF;
  ELSIF v_object->>'type'='ITEM_VARIATION' THEN
    IF v_object#>>'{item_variation_data,item_id}'<>v_item THEN RAISE EXCEPTION 'Square publication response identity is invalid'; END IF;
    v_item_version:=v_attempt.expected_item_version;
  ELSE RAISE EXCEPTION 'Square publication response type is invalid'; END IF;
  IF nullif(btrim(v_item),'') IS NULL OR v_item_version IS NULL OR v_item_version<0
    THEN RAISE EXCEPTION 'Square publication response is invalid'; END IF;
  v_present:=EXISTS(SELECT 1 FROM jsonb_array_elements(v_attempt.source_snapshot->'variations') e
    WHERE coalesce((e->>'present')::boolean,false));
  INSERT INTO public.pos_catalog_items(brewery_id,connection_id,brand_id,catalog_group,external_item_id,ownership,retired_at)
  VALUES(p_brewery,v_attempt.connection_id,v_attempt.brand_id,v_attempt.catalog_group,v_item,v_attempt.ownership_intent,
    CASE WHEN v_present THEN null ELSE now() END)
  ON CONFLICT(connection_id,brand_id,catalog_group) DO UPDATE SET external_item_id=excluded.external_item_id,
    ownership=excluded.ownership,retired_at=excluded.retired_at,updated_at=now();
  FOR v_source_variation IN SELECT value FROM jsonb_array_elements(v_attempt.source_snapshot->'variations')
  LOOP
    v_format:=(v_source_variation->>'formatId')::uuid;
    v_sku:=(v_source_variation->>'skuId')::uuid;
    SELECT e->>'object_id' INTO v_variation FROM jsonb_array_elements(v_maps) e
      WHERE e->>'client_object_id'='#mgr-variation-'||(v_source_variation->>'formatId');
    IF v_variation IS NULL THEN
      v_variation:=v_source_variation->>'externalVariationId';
      IF v_variation IS NOT NULL AND NOT (v_expected_versions ? v_variation) THEN CONTINUE; END IF;
    END IF;
    IF v_variation IS NULL THEN CONTINUE; END IF;
    IF v_object->>'type'='ITEM' THEN
      SELECT e,(e->>'version')::bigint INTO v_response_variation,v_variation_version
        FROM jsonb_array_elements(v_object#>'{item_data,variations}') e
        WHERE e->>'id'=v_variation;
      SELECT e INTO v_request_variation FROM jsonb_array_elements(v_attempt.request_body::jsonb#>'{object,item_data,variations}') e
        WHERE e->>'id'=v_variation;
    ELSIF v_object->>'id'=v_variation THEN
      v_response_variation:=v_object; v_variation_version:=(v_object->>'version')::bigint;
      v_request_variation:=v_attempt.request_body::jsonb->'object';
    ELSE CONTINUE;
    END IF;
    IF v_variation_version IS NULL OR v_variation_version<0 OR
      ((v_expected_versions ? v_variation) AND
        (v_variation_version<(v_expected_versions->>v_variation)::bigint
          OR (v_changed_variations ? v_variation) AND v_variation_version=(v_expected_versions->>v_variation)::bigint
          OR v_request_variation IS NULL OR NOT (v_response_variation @> (v_request_variation-'version'))))
    THEN RAISE EXCEPTION 'Square publication response version is invalid'; END IF;
    INSERT INTO public.pos_catalog_variations(brewery_id,connection_id,external_item_id,external_variation_id,
      external_item_name,external_variation_name,source_version,available,last_seen_at)
    VALUES(p_brewery,v_attempt.connection_id,v_item,v_variation,v_attempt.source_snapshot->>'brand',
      v_source_variation->>'format',v_variation_version,true,now())
    ON CONFLICT(connection_id,external_item_id,external_variation_id) DO UPDATE SET
      external_item_name=excluded.external_item_name,external_variation_name=excluded.external_variation_name,
      source_version=excluded.source_version,available=true,last_seen_at=excluded.last_seen_at;
    INSERT INTO public.pos_item_mappings(brewery_id,connection_id,external_item_id,external_item_name,
      external_variation_id,format_id,sku_id,ignored)
    VALUES(p_brewery,v_attempt.connection_id,v_item,v_attempt.source_snapshot->>'brand',v_variation,
      CASE WHEN v_sku IS NULL THEN v_format END,v_sku,false)
    ON CONFLICT(connection_id,external_item_id,external_variation_id) DO UPDATE SET
      external_item_name=excluded.external_item_name,format_id=excluded.format_id,sku_id=excluded.sku_id,ignored=false;
    INSERT INTO public.pos_catalog_ownership(brewery_id,connection_id,brand_id,catalog_group,format_id,
      external_item_id,external_variation_id,retired_at)
    VALUES(p_brewery,v_attempt.connection_id,v_attempt.brand_id,v_attempt.catalog_group,v_format,v_item,v_variation,
      CASE WHEN coalesce((v_source_variation->>'present')::boolean,false) THEN null ELSE now() END)
    ON CONFLICT(connection_id,format_id,brand_id) DO UPDATE SET external_item_id=excluded.external_item_id,
      external_variation_id=excluded.external_variation_id,retired_at=excluded.retired_at,updated_at=now();
    INSERT INTO private.square_publication_events(publication_id,brewery_id,connection_id,brand_id,catalog_group,
      format_id,external_item_id,external_variation_id,ownership,present)
    VALUES(v_attempt.id,p_brewery,v_attempt.connection_id,v_attempt.brand_id,v_attempt.catalog_group,v_format,
      v_item,v_variation,v_attempt.ownership_intent,coalesce((v_source_variation->>'present')::boolean,false));
  END LOOP;
  v_result:=jsonb_build_object('published',v_present,'retired',NOT v_present,'externalItemId',v_item,
    'ownership',v_attempt.ownership_intent,'variations',(SELECT coalesce(jsonb_agg(jsonb_build_object(
      'formatId',o.format_id,'externalVariationId',o.external_variation_id,'retired',o.retired_at IS NOT NULL)
      ORDER BY o.format_id),'[]'::jsonb) FROM public.pos_catalog_ownership o WHERE o.connection_id=v_attempt.connection_id
        AND o.brand_id=v_attempt.brand_id AND o.catalog_group=v_attempt.catalog_group));
  UPDATE private.square_publications SET status='succeeded',result=v_result,finished_at=now() WHERE id=v_attempt.id;
  PERFORM private.complete_command_request_for(v_attempt.actor_id,v_attempt.request_id,private.square_publication_state(v_attempt.id));
  RETURN v_result;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR no_data_found THEN
  RAISE EXCEPTION 'Square publication response is invalid';
END $function$;

CREATE OR REPLACE FUNCTION private.reconcile_pos_sale (
  p_brewery uuid,
  p_sale    uuid
)
  RETURNS boolean
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
DECLARE s public.pos_sales; m public.pos_item_mappings; f public.formats; v_location uuid; v_brand uuid; v_ounces numeric; v_format uuid;
BEGIN
  SELECT * INTO s FROM public.pos_sales WHERE id=p_sale AND brewery_id=p_brewery FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sale not found'; END IF;
  IF s.fact_status<>'accepted' OR s.qty IS NULL THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.pos_sale_expectations WHERE sale_id=p_sale AND brewery_id=p_brewery) THEN RETURN true; END IF;
  SELECT location_id INTO v_location FROM public.pos_locations WHERE connection_id=s.connection_id
    AND external_location_id=s.external_location_id AND brewery_id=p_brewery AND s.sold_at>=mapping_started_at FOR SHARE;
  IF v_location IS NULL THEN
    SELECT location_id INTO v_location FROM public.pos_location_mapping_history
      WHERE connection_id=s.connection_id AND external_location_id=s.external_location_id AND brewery_id=p_brewery
        AND starts_at<=s.sold_at AND ends_at>s.sold_at;
  END IF;
  IF v_location IS NULL THEN RETURN false; END IF;
  SELECT * INTO m FROM public.pos_item_mappings WHERE connection_id=s.connection_id
    AND external_item_id=coalesce(s.external_item_id,(SELECT c.external_item_id FROM public.pos_catalog_variations c
      WHERE c.connection_id=s.connection_id AND c.external_variation_id=s.external_variation_id))
    AND external_variation_id=s.external_variation_id AND brewery_id=p_brewery FOR SHARE;
  IF NOT FOUND OR m.ignored THEN RETURN false; END IF;
  IF m.format_id IS NOT NULL THEN
    SELECT * INTO f FROM public.formats WHERE id=m.format_id AND brewery_id=p_brewery FOR SHARE;
    IF f.basis<>'poured' THEN RAISE EXCEPTION 'map a poured format'; END IF;
    -- A shared pour names no beer, so the beer comes from MGR's own Square item,
    -- else the group's only beer, else the one beer on the group on tap here
    -- when the sale was made.
    SELECT i.brand_id INTO v_brand FROM public.pos_catalog_items i
      WHERE i.connection_id=s.connection_id AND i.external_item_id=m.external_item_id AND i.brewery_id=p_brewery;
    IF v_brand IS NULL THEN
      SELECT e.brand_id INTO v_brand FROM private.square_publication_events e
        WHERE e.connection_id=s.connection_id AND e.brewery_id=p_brewery AND e.catalog_group='poured'
          AND e.external_item_id=m.external_item_id AND e.external_variation_id=s.external_variation_id
        ORDER BY e.created_at DESC,e.id DESC LIMIT 1;
    END IF;
    IF v_brand IS NULL THEN
      SELECT min(b.id::text)::uuid INTO v_brand FROM public.brands b
        WHERE b.price_group_id=f.price_group_id AND b.brewery_id=p_brewery HAVING count(*)=1;
    END IF;
    IF v_brand IS NULL THEN
      SELECT min(k.brand_id::text)::uuid INTO v_brand FROM public.tap_intervals t
        JOIN public.skus k ON k.id=t.sku_id AND k.brewery_id=t.brewery_id
        JOIN public.brands b ON b.id=k.brand_id AND b.brewery_id=k.brewery_id AND b.price_group_id=f.price_group_id
        WHERE t.brewery_id=p_brewery AND t.location_id=v_location
          AND t.opened_at<=s.sold_at AND (t.closed_at IS NULL OR t.closed_at>s.sold_at)
        HAVING count(DISTINCT k.brand_id)=1;
    END IF;
    -- None or several on tap: leave it unreconciled, like an unmapped sale.
    IF v_brand IS NULL THEN RETURN false; END IF;
    v_format:=f.id; v_ounces:=f.ounces;
  ELSE
    -- A removed publication link still has its serving size in immutable history.
    SELECT k.brand_id,coalesce((SELECT o.format_id FROM public.pos_catalog_ownership o
        WHERE o.connection_id=s.connection_id AND o.external_variation_id=s.external_variation_id
          AND o.brewery_id=p_brewery AND o.catalog_group='packaged'),
      (SELECT e.format_id FROM private.square_publication_events e
        WHERE e.connection_id=s.connection_id AND e.brewery_id=p_brewery AND e.catalog_group='packaged'
          AND e.external_item_id=m.external_item_id AND e.external_variation_id=s.external_variation_id
        ORDER BY e.created_at DESC,e.id DESC LIMIT 1),k.format_id)
      INTO v_brand,v_format FROM public.skus k WHERE k.id=m.sku_id AND k.brewery_id=p_brewery FOR SHARE;
    PERFORM 1 FROM public.formats WHERE id=v_format AND brewery_id=p_brewery FOR SHARE;
    PERFORM 1 FROM public.format_components c JOIN public.formats child ON child.id=c.child_format_id AND child.brewery_id=c.brewery_id
      WHERE c.parent_format_id=v_format AND c.brewery_id=p_brewery ORDER BY child.id FOR SHARE OF child;
    SELECT bbl_per_unit*3968 INTO v_ounces FROM public.format_volumes WHERE id=v_format AND brewery_id=p_brewery;
  END IF;
  IF v_ounces IS NULL OR v_ounces<=0 OR v_ounces::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'serving volume is unavailable'; END IF;
  INSERT INTO public.pos_sale_expectations(sale_id,brewery_id,location_id,brand_id,format_id,sku_id,serving_ounces,expected_bbl)
  VALUES(p_sale,p_brewery,v_location,v_brand,v_format,m.sku_id,v_ounces,
    CASE s.fact_kind WHEN 'return' THEN -1 ELSE 1 END*s.qty*v_ounces/3968);
  RETURN true;
END $function$;
