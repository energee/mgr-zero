-- A receiving transaction must choose its lot behavior from a locked material,
-- not a snapshot taken while another transaction is changing tracking.
do $migration$
declare
  definition text := pg_get_functiondef('public.receive_purchase_order(uuid,uuid,uuid,uuid,date,jsonb,uuid)'::regprocedure);
  material_read text := '    select * into v_mat from public.materials where id = v_line.material_id;';
begin
  if strpos(definition, material_read) = 0 then
    raise exception 'receive_purchase_order material lock patch did not match';
  end if;
  execute replace(definition, material_read,
    '    select * into v_mat from public.materials where id = v_line.material_id for share;');
end $migration$;

-- Legacy untracked materials may hold both lotted and unlotted stock. A count
-- changes only the unlotted residual; recorded lot identities stay untouched.
-- At the lot subtotal, the residual becomes zero and tracking can turn on again.
do $migration$
declare
  definition text := pg_get_functiondef('private.plan_material_count(uuid,uuid,uuid,jsonb)'::regprocedure);
  quantities text := '  expected numeric; counted numeric; delta numeric; remaining numeric; taken numeric;';
  untracked_branch text := $old$    if delta <> 0 and not material.lot_tracked then
      if exists (select 1 from jsonb_to_recordset(lots) as l(qty numeric) where qty <> 0) then
        raise exception 'material has lot stock: turn on lot tracking before counting';
      end if;
      adjustments := jsonb_build_array(jsonb_build_object('lot_id', null, 'lot_code', null, 'qty_expected', expected, 'qty_counted', counted, 'delta', delta));$old$;
begin
  if strpos(definition, quantities) = 0 or strpos(definition, untracked_branch) = 0 then
    raise exception 'plan_material_count residual patch did not match';
  end if;
  definition := replace(definition, quantities, quantities || ' lot_stock numeric;');
  definition := replace(definition, untracked_branch, $new$    if not material.lot_tracked then
      select coalesce(sum(qty), 0) into lot_stock from jsonb_to_recordset(lots) as l(qty numeric);
      if counted < lot_stock then
        raise exception 'count cannot be below % of recorded lot stock; count at that subtotal to zero the unlotted balance before turning on lot tracking', lot_stock;
      end if;
      if delta <> 0 then
        adjustments := jsonb_build_array(jsonb_build_object('lot_id', null, 'lot_code', null,
          'qty_expected', expected - lot_stock, 'qty_counted', counted - lot_stock, 'delta', delta));
      end if;$new$);
  execute definition;
end $migration$;
