-- Only drafts containing a label need to serialize with label vendor changes.
-- Take the brewery lock before assigning a PO number, as draft_label_order does.
-- If Settings won the lock, don't silently address this draft to a stale vendor.
create function private.lock_label_order_vendor(p_brewery uuid, p_lines jsonb)
returns void language plpgsql set search_path = '' as $$
declare v_vendor uuid;
begin
  select label_vendor_id into v_vendor from public.breweries
  where id = p_brewery and exists (
    select 1 from jsonb_array_elements(p_lines) line
    join public.brands b on b.label_material_id = (line->>'material_id')::uuid
    where b.brewery_id = p_brewery
  );
  if not found then return; end if;

  -- FOR SHARE conflicts with the settings writer's FOR NO KEY UPDATE. Postgres
  -- rechecks the vendor predicate against the committed row after waiting.
  perform 1 from public.breweries
  where id = p_brewery and label_vendor_id is not distinct from v_vendor for share;
  if not found then
    raise exception 'label vendor changed; review the vendor and save the order again' using errcode = 'MG409';
  end if;
end $$;
revoke all on function private.lock_label_order_vendor(uuid,jsonb) from public, anon, authenticated, service_role;

-- Copied from: 20261029104000_update_draft_purchase_order.sql. Lock after
-- request replay and before writing either the header or the replacement lines.
create or replace function public.create_purchase_order(
  p_brewery uuid, p_vendor uuid, p_expected_on date, p_note text, p_lines jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_po public.purchase_orders;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'create_purchase_order', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'vendor', p_vendor, 'expected_on', p_expected_on, 'note', p_note, 'lines', p_lines));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_label_order_vendor(p_brewery, p_lines);
  if jsonb_array_length(p_lines) = 0 then raise exception 'a purchase order needs at least one line'; end if;
  insert into public.purchase_orders (brewery_id, vendor_id, expected_on, note, created_by)
  values (p_brewery, p_vendor, p_expected_on, p_note, v_actor) returning * into v_po;
  perform private.insert_purchase_order_lines(p_brewery, v_po.id, p_vendor, p_lines);
  return private.complete_command_request(p_request_id, to_jsonb(v_po));
end $$;

-- A draft has no receipts, so its lines are replaced whole: nothing refers to
-- them yet. The note is kept; marking sent stays its own step.
create or replace function public.update_purchase_order(
  p_brewery uuid, p_po uuid, p_vendor uuid, p_expected_on date, p_lines jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_po public.purchase_orders;
begin
  perform private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'update_purchase_order', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'po', p_po, 'vendor', p_vendor, 'expected_on', p_expected_on, 'lines', p_lines));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_label_order_vendor(p_brewery, p_lines);
  perform private.lock_purchase_order(p_brewery, p_po, array['draft']::public.po_status[]);
  update public.purchase_orders set vendor_id = p_vendor, expected_on = p_expected_on
    where id = p_po and brewery_id = p_brewery returning * into v_po;
  delete from public.purchase_order_lines where po_id = p_po and brewery_id = p_brewery;
  perform private.insert_purchase_order_lines(p_brewery, p_po, p_vendor, p_lines);
  return private.complete_command_request(p_request_id, to_jsonb(v_po));
end $$;

-- A brand consumes one label per can before any movement or PO exists.
-- Extend the current unit guard, including the later lot-tracking protections.
do $migration$
declare
  definition text := pg_get_functiondef('public.upsert_material(uuid,uuid,text,public.material_category,public.uom,public.uom,numeric,boolean,uuid,numeric,boolean,numeric,numeric,uuid,text,numeric)'::regprocedure);
  end_of_uses text := E'\n      ) as u(ord, what, purchase_units, used)';
begin
  if strpos(definition, end_of_uses) = 0 then
    raise exception 'upsert_material unit guard did not match';
  end if;
  execute replace(definition, end_of_uses, $new$,
        (8, 'a brand''s label',                false, exists (select 1 from public.brands where brewery_id = p_brewery and label_material_id = p_material))$new$ || end_of_uses);
end $migration$;
