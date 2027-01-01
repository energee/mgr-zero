-- Square page cursors expire after five minutes. Keep the last saved update time
-- for an inclusive search on retry, while preserving the original coverage window.
ALTER TABLE private.square_sales_syncs ADD COLUMN resume_from timestamptz;

CREATE OR REPLACE FUNCTION public.begin_square_sales_sync (
  p_brewery    uuid,
  p_request_id uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
DECLARE v_actor uuid; v_attempt private.square_sales_syncs; v_connection public.pos_connections;
  v_replay jsonb; v_end timestamptz:=clock_timestamp(); v_epoch timestamptz:='1970-01-01T00:00:00Z';
BEGIN
  v_actor:=private.assert_staff(p_brewery,ARRAY['admin']::public.staff_role[]);
  SELECT * INTO v_attempt FROM private.square_sales_syncs WHERE actor_id=v_actor AND request_id=p_request_id FOR UPDATE;
  IF FOUND THEN
    IF v_attempt.brewery_id<>p_brewery THEN RAISE EXCEPTION 'Square sales sync request changed' USING errcode='MG409'; END IF;
    IF v_attempt.status='completed' THEN RETURN jsonb_build_object('replayResult',v_attempt.result); END IF;
    PERFORM 1 FROM public.pos_connections c JOIN private.integration_tokens t
      ON t.brewery_id=c.brewery_id AND t.provider='square' AND t.connection_id=c.id
      WHERE c.id=v_attempt.connection_id AND c.brewery_id=p_brewery AND c.provider='square' AND c.state='connected'
        AND c.merchant_id=v_attempt.merchant_id AND c.credential_version=v_attempt.credential_version
        AND t.credential_version=v_attempt.credential_version FOR SHARE OF c,t;
    IF NOT FOUND THEN RAISE EXCEPTION 'Square connection changed' USING errcode='MG409'; END IF;
    UPDATE private.square_sales_syncs SET cursor=null,seen_cursors='{}'
      WHERE actor_id=v_actor AND request_id=p_request_id RETURNING * INTO v_attempt;
  ELSE
    v_replay:=private.claim_command_request(p_brewery,'sync_square_sales',p_request_id,'{}'::jsonb);
    IF v_replay IS NOT NULL THEN RETURN jsonb_build_object('replayResult',v_replay); END IF;
    SELECT * INTO v_connection FROM public.pos_connections c WHERE c.brewery_id=p_brewery AND c.provider='square' AND c.state='connected' FOR UPDATE;
    IF NOT FOUND OR v_connection.merchant_id IS NULL THEN RAISE EXCEPTION 'Square connection required'; END IF;
    PERFORM 1 FROM private.integration_tokens t WHERE t.brewery_id=p_brewery AND t.provider='square'
      AND t.connection_id=v_connection.id AND t.credential_version=v_connection.credential_version FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Square connection changed' USING errcode='MG409'; END IF;
    INSERT INTO private.square_sales_syncs(actor_id,request_id,brewery_id,connection_id,merchant_id,credential_version,
      starts_at,ends_at,coverage_starts_at)
    VALUES(v_actor,p_request_id,p_brewery,v_connection.id,v_connection.merchant_id,v_connection.credential_version,
      greatest(v_epoch,coalesce(v_connection.sales_synced_through-interval '72 hours',v_epoch)),v_end,
      coalesce(v_connection.sales_synced_through,v_epoch)) RETURNING * INTO v_attempt;
  END IF;
  RETURN jsonb_build_object('actorId',v_attempt.actor_id,'requestId',v_attempt.request_id,'connectionId',v_attempt.connection_id,
    'merchantId',v_attempt.merchant_id,'credentialVersion',v_attempt.credential_version,'startsAt',coalesce(v_attempt.resume_from,v_attempt.starts_at),
    'endsAt',v_attempt.ends_at,'locationsCaptured',v_attempt.locations_captured,'locationIds',v_attempt.external_location_ids,
    'locationOffset',v_attempt.location_offset,'cursor',v_attempt.cursor,'pages',v_attempt.pages);
END $function$;

CREATE OR REPLACE FUNCTION public.record_square_sales_page(p_brewery uuid, p_connection uuid, p_actor uuid, p_request_id uuid, p_expected_version bigint, p_location_ids text[], p_cursor text, p_next_cursor text, p_orders jsonb, p_facts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_attempt private.square_sales_syncs; v_expected_locations text[]; v_order jsonb; v_fact jsonb; v_previous record;
  v_order_id text; v_line_id text; v_kind text; v_status text; v_reason text; v_source_order text; v_source_line text;
  v_version bigint; v_qty numeric; v_source_qty numeric; v_returned numeric; v_sale_id uuid; v_hash text; v_snapshot_hash text;
  v_inserted integer:=0; v_accepted integer:=0; v_unsupported integer:=0; v_result jsonb;
BEGIN
  IF jsonb_typeof(p_orders)<>'array' OR jsonb_typeof(p_facts)<>'array' THEN RAISE EXCEPTION 'Square sales page invalid'; END IF;
  SELECT * INTO v_attempt FROM private.square_sales_syncs WHERE actor_id=p_actor AND request_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR v_attempt.brewery_id<>p_brewery OR v_attempt.connection_id<>p_connection
    OR v_attempt.credential_version<>p_expected_version OR v_attempt.status<>'in_progress' OR NOT v_attempt.locations_captured
    OR v_attempt.cursor IS DISTINCT FROM p_cursor
    OR NOT private.actor_has_staff_roles(p_brewery, p_actor, array['admin']::public.staff_role[])
    OR NOT EXISTS(SELECT 1 FROM public.pos_connections c JOIN private.integration_tokens t
      ON t.brewery_id=c.brewery_id AND t.provider='square' AND t.connection_id=c.id
      WHERE c.id=p_connection AND c.brewery_id=p_brewery AND c.state='connected' AND c.merchant_id=v_attempt.merchant_id
        AND c.credential_version=p_expected_version AND t.credential_version=p_expected_version)
  THEN RAISE EXCEPTION 'Square connection changed' USING errcode='MG409'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_connection::text,0));
  PERFORM 1 FROM public.pos_connections c JOIN private.integration_tokens t
    ON t.brewery_id=c.brewery_id AND t.provider='square' AND t.connection_id=c.id
    WHERE c.id=p_connection AND c.brewery_id=p_brewery AND c.state='connected' AND c.merchant_id=v_attempt.merchant_id
      AND c.credential_version=p_expected_version AND t.credential_version=p_expected_version FOR SHARE OF c,t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Square connection changed' USING errcode='MG409'; END IF;
  v_expected_locations:=v_attempt.external_location_ids[v_attempt.location_offset+1:v_attempt.location_offset+10];
  IF p_location_ids IS DISTINCT FROM v_expected_locations THEN RAISE EXCEPTION 'Square sales location page changed' USING errcode='MG409'; END IF;
  IF p_next_cursor IS NOT NULL AND (p_next_cursor IS NOT DISTINCT FROM p_cursor OR p_next_cursor=ANY(v_attempt.seen_cursors)) THEN
    RAISE EXCEPTION 'Square sales cursor repeated';
  END IF;

  FOR v_order IN SELECT value FROM jsonb_array_elements(p_orders)
  LOOP
    v_order_id:=nullif(btrim(v_order->>'externalOrderId'),''); v_version:=(v_order->>'sourceVersion')::bigint;
    IF v_order_id IS NULL OR NOT((v_order->>'externalLocationId')=ANY(p_location_ids)) THEN
      RAISE EXCEPTION 'Square order snapshot invalid';
    END IF;
    v_snapshot_hash:=encode(extensions.digest(jsonb_build_object(
      'externalOrderId',v_order_id,'sourceVersion',v_version,'externalLocationId',v_order->>'externalLocationId',
      'soldAt',v_order->>'soldAt','orderUpdatedAt',v_order->>'orderUpdatedAt','facts',coalesce((
        SELECT jsonb_agg(jsonb_build_object('factKind',f->>'factKind','externalLineId',f->>'externalLineId',
          'sourceHash',f->>'sourceHash') ORDER BY f->>'factKind',f->>'externalLineId')
        FROM jsonb_array_elements(p_facts) f WHERE f->>'externalOrderId'=v_order_id
          AND (f->>'sourceVersion')::bigint=v_version
      ),'[]'::jsonb))::text,'sha256'),'hex');
    INSERT INTO private.square_order_snapshots(brewery_id,connection_id,merchant_id,external_order_id,source_version,snapshot_hash)
    VALUES(p_brewery,p_connection,v_attempt.merchant_id,v_order_id,v_version,v_snapshot_hash)
    ON CONFLICT(connection_id,external_order_id,source_version) DO NOTHING;
    IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM private.square_order_snapshots s WHERE s.connection_id=p_connection
      AND s.external_order_id=v_order_id AND s.source_version=v_version AND s.snapshot_hash=v_snapshot_hash) THEN
      RAISE EXCEPTION 'Square order changed within one source version' USING errcode='MG409';
    END IF;
  END LOOP;

  FOR v_fact IN SELECT value FROM jsonb_array_elements(p_facts) WITH ORDINALITY rows(value,n)
    ORDER BY (value->>'factKind'='return'),n
  LOOP
    v_order_id:=nullif(btrim(v_fact->>'externalOrderId'),''); v_line_id:=nullif(btrim(v_fact->>'externalLineId'),'');
    v_kind:=v_fact->>'factKind'; v_status:=v_fact->>'factStatus'; v_reason:=nullif(v_fact->>'unsupportedReason','');
    v_version:=(v_fact->>'sourceVersion')::bigint; v_qty:=CASE WHEN v_fact->>'qty' IS NULL THEN null ELSE (v_fact->>'qty')::numeric END;
    v_source_order:=nullif(v_fact->>'sourceOrderId',''); v_source_line:=nullif(v_fact->>'sourceLineId',''); v_hash:=v_fact->>'sourceHash';
    IF v_order_id IS NULL OR v_line_id IS NULL OR v_kind NOT IN ('sale','return') OR v_status NOT IN ('accepted','unsupported')
      OR nullif(v_hash,'') IS NULL OR NOT((v_fact->>'externalLocationId')=ANY(p_location_ids))
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_orders) o WHERE o->>'externalOrderId'=v_order_id
        AND (o->>'sourceVersion')::bigint=v_version AND o->>'externalLocationId'=v_fact->>'externalLocationId')
    THEN RAISE EXCEPTION 'Square sales fact invalid'; END IF;
    IF v_status='accepted' AND (v_qty IS NULL OR v_qty<=0 OR v_qty::text IN ('NaN','Infinity','-Infinity')) THEN
      RAISE EXCEPTION 'Square sales quantity invalid';
    END IF;
    IF v_kind='return' AND v_status='accepted' THEN
      SELECT s.qty INTO v_source_qty FROM private.pos_current_sales s
        WHERE s.connection_id=p_connection AND s.external_order_id=v_source_order AND s.fact_kind='sale'
          AND s.external_line_id=v_source_line AND s.fact_status='accepted'
          AND s.external_variation_id=v_fact->>'externalVariationId';
      SELECT coalesce(sum(r.qty),0) INTO v_returned FROM private.pos_current_sales r
        WHERE r.connection_id=p_connection AND r.fact_kind='return' AND r.fact_status='accepted'
          AND r.source_order_id=v_source_order AND r.source_line_id=v_source_line
          AND NOT(r.external_order_id=v_order_id AND r.external_line_id=v_line_id);
      IF v_source_qty IS NULL THEN v_status:='unsupported'; v_reason:='return_source_not_found'; v_qty:=null;
      ELSIF v_returned+v_qty>v_source_qty THEN v_status:='unsupported'; v_reason:='return_quantity_exceeds_source'; v_qty:=null;
      END IF;
    END IF;
    INSERT INTO public.pos_sales(brewery_id,connection_id,merchant_id,external_order_id,external_line_id,source_version,
      fact_kind,fact_status,source_quantity,qty,gross_cents,external_item_id,external_variation_id,external_location_id,
      sold_at,source_order_updated_at,catalog_version,quantity_unit,source_order_id,source_line_id,unsupported_reason,source_hash)
    VALUES(p_brewery,p_connection,v_attempt.merchant_id,v_order_id,v_line_id,v_version,v_kind,v_status,
      v_fact->>'sourceQuantity',v_qty,CASE WHEN v_fact->>'grossCents' IS NULL THEN null ELSE (v_fact->>'grossCents')::bigint END,
      (SELECT c.external_item_id FROM public.pos_catalog_variations c WHERE c.connection_id=p_connection
        AND c.external_variation_id=v_fact->>'externalVariationId'),nullif(v_fact->>'externalVariationId',''),
      v_fact->>'externalLocationId',(v_fact->>'soldAt')::timestamptz,(v_fact->>'orderUpdatedAt')::timestamptz,
      CASE WHEN v_fact->>'catalogVersion' IS NULL THEN null ELSE (v_fact->>'catalogVersion')::bigint END,
      v_fact->'quantityUnit',v_source_order,v_source_line,v_reason,v_hash)
    ON CONFLICT(connection_id,external_order_id,fact_kind,external_line_id,source_version) DO NOTHING
    RETURNING id INTO v_sale_id;
    GET DIAGNOSTICS v_inserted=ROW_COUNT;
    IF v_inserted=0 THEN
      SELECT id INTO v_sale_id FROM public.pos_sales WHERE connection_id=p_connection AND external_order_id=v_order_id
        AND fact_kind=v_kind AND external_line_id=v_line_id AND source_version=v_version AND source_hash=v_hash;
      IF NOT FOUND THEN RAISE EXCEPTION 'Square fact changed within one source version' USING errcode='MG409'; END IF;
    ELSE
      IF v_status='accepted' THEN v_accepted:=v_accepted+1; ELSE v_unsupported:=v_unsupported+1; END IF;
    END IF;
    -- Wait for a portal order being placed, before locking the beers it uses (#2798).
    PERFORM 1 FROM public.breweries WHERE id=p_brewery FOR SHARE;
    PERFORM private.reconcile_pos_sale(p_brewery,v_sale_id);
  END LOOP;

  FOR v_order IN SELECT value FROM jsonb_array_elements(p_orders)
  LOOP
    v_order_id:=v_order->>'externalOrderId'; v_version:=(v_order->>'sourceVersion')::bigint;
    FOR v_previous IN SELECT DISTINCT ON (s.fact_kind,s.external_line_id) s.* FROM public.pos_sales s
      WHERE s.connection_id=p_connection AND s.external_order_id=v_order_id AND s.source_version<v_version
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_facts) f WHERE f->>'externalOrderId'=v_order_id
          AND f->>'factKind'=s.fact_kind AND f->>'externalLineId'=s.external_line_id)
      ORDER BY s.fact_kind,s.external_line_id,s.source_version DESC,s.id DESC
    LOOP
      v_hash:=encode(extensions.digest(concat_ws('|',p_connection,v_order_id,v_previous.fact_kind,
        v_previous.external_line_id,v_version,'removed'),'sha256'),'hex');
      INSERT INTO public.pos_sales(brewery_id,connection_id,merchant_id,external_order_id,external_line_id,source_version,
        fact_kind,fact_status,external_item_id,external_variation_id,external_location_id,sold_at,source_order_updated_at,
        catalog_version,source_order_id,source_line_id,source_hash)
      VALUES(p_brewery,p_connection,v_attempt.merchant_id,v_order_id,v_previous.external_line_id,v_version,
        v_previous.fact_kind,'removed',v_previous.external_item_id,v_previous.external_variation_id,v_order->>'externalLocationId',
        (v_order->>'soldAt')::timestamptz,(v_order->>'orderUpdatedAt')::timestamptz,v_previous.catalog_version,
        v_previous.source_order_id,v_previous.source_line_id,v_hash)
      ON CONFLICT(connection_id,external_order_id,fact_kind,external_line_id,source_version) DO NOTHING;
      IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM public.pos_sales s WHERE s.connection_id=p_connection
        AND s.external_order_id=v_order_id AND s.fact_kind=v_previous.fact_kind
        AND s.external_line_id=v_previous.external_line_id AND s.source_version=v_version
        AND s.fact_status='removed' AND s.source_hash=v_hash) THEN
        RAISE EXCEPTION 'Square fact changed within one source version' USING errcode='MG409';
      END IF;
    END LOOP;
  END LOOP;

  UPDATE private.square_sales_syncs SET pages=pages+1,accepted_facts=accepted_facts+v_accepted,
    unsupported_facts=unsupported_facts+v_unsupported,cursor=p_next_cursor,
    resume_from=CASE WHEN p_next_cursor IS NOT NULL AND jsonb_array_length(p_orders)>0 THEN
      (SELECT max((o->>'orderUpdatedAt')::timestamptz) FROM jsonb_array_elements(p_orders) o) ELSE resume_from END,
    seen_cursors=CASE WHEN p_next_cursor IS NULL THEN seen_cursors ELSE array_append(seen_cursors,p_next_cursor) END
    WHERE actor_id=p_actor AND request_id=p_request_id RETURNING * INTO v_attempt;
  IF p_next_cursor IS NULL AND v_attempt.location_offset+10<cardinality(v_attempt.external_location_ids) THEN
    UPDATE private.square_sales_syncs SET location_offset=location_offset+10,resume_from=null
      WHERE actor_id=p_actor AND request_id=p_request_id RETURNING * INTO v_attempt;
  ELSIF p_next_cursor IS NULL THEN
    INSERT INTO public.pos_sales_coverage(brewery_id,connection_id,external_location_id,location_id,starts_at,ends_at,complete)
      SELECT p_brewery,p_connection,l.external_location_id,l.location_id,v_attempt.coverage_starts_at,v_attempt.ends_at,true
      FROM public.pos_locations l WHERE l.connection_id=p_connection AND l.external_location_id=ANY(v_attempt.external_location_ids)
      ;
    UPDATE public.pos_connections SET sales_synced_through=greatest(coalesce(sales_synced_through,v_attempt.ends_at),v_attempt.ends_at),updated_at=now()
      WHERE id=p_connection AND brewery_id=p_brewery AND credential_version=p_expected_version;
    v_result:=jsonb_build_object('complete',true,'acceptedFacts',v_attempt.accepted_facts,'unsupportedFacts',v_attempt.unsupported_facts,
      'pages',v_attempt.pages,'locations',cardinality(v_attempt.external_location_ids),'startsAt',v_attempt.starts_at,'endsAt',v_attempt.ends_at);
    UPDATE private.square_sales_syncs SET status='completed',result=v_result WHERE actor_id=p_actor AND request_id=p_request_id;
    PERFORM private.complete_command_request_for(p_actor,p_request_id,v_result);
    RETURN v_result;
  END IF;
  RETURN jsonb_build_object('complete',false,'locationIds',v_attempt.external_location_ids,
    'startsAt',coalesce(v_attempt.resume_from,v_attempt.starts_at),
    'locationOffset',v_attempt.location_offset,'cursor',v_attempt.cursor,'pages',v_attempt.pages);
END $function$;
