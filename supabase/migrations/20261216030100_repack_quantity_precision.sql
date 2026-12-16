-- Validate the exact quantities before stock, volume, and BOM calculations.
-- Rounding either leg independently can preserve volume while consuming a
-- different number of carriers than the finished-goods ledger records.
-- Keep the public wrapper's raw request hash and completed-request replay.
do $migration$
declare
  definition text := pg_get_functiondef('private.record_repack_impl(uuid,uuid,uuid,uuid,numeric,uuid,numeric,uuid,uuid)'::regprocedure);
  old text := $old$  if p_parent_qty <= 0 then raise exception 'parentQty must be positive'; end if;$old$;
  replacement text := $new$  if exists (
    select 1 from unnest(array[p_parent_qty, p_child_qty]) qty
    where qty is null or qty <= 0 or qty::text in ('NaN','Infinity','-Infinity')
      or qty <> round(qty, 2)
  ) then
    raise exception 'Repack quantities must be positive and finite, with at most two decimal places.';
  end if;
  if p_parent_qty > 9999999999.99 or p_child_qty > 9999999999.99 then
    raise exception 'Repack quantities must be no greater than 9,999,999,999.99.';
  end if;$new$;
begin
  if strpos(definition, old) = 0 then
    raise exception 'record_repack_impl quantity guard did not match the expected definition';
  end if;
  execute replace(definition, old, replacement);
end $migration$;
