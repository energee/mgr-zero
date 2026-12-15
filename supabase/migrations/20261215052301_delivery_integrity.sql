-- Physical non-keg check-ins can split a whole refusal across shipped sources.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.check_in_refused_return(uuid,uuid,jsonb,uuid)'::regprocedure);
  v_old text := $old$      if v_qty is null or v_qty<=0 or v_qty<>trunc(v_qty) then raise exception 'invalid return quantity'; end if;$old$;
  v_new text := $new$      if v_qty is null or v_qty::text in ('NaN','Infinity','-Infinity') or v_qty<=0 or v_qty<>round(v_qty,2) then raise exception 'invalid return quantity'; end if;
      if m.package_type='keg' and v_qty<>trunc(v_qty) then raise exception 'return kegs in whole kegs'; end if;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'check_in_refused_return quantity guard did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

-- A supported zero shipment can close its stop without numbering an empty invoice.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.confirm_delivery(uuid,text,uuid,jsonb,text,text,boolean)'::regprocedure);
  v_old text := $old$    if v_invoice is null and sh.invoice_timing='on_delivery' and o.kind='wholesale' and v_outcome<>'refused' then$old$;
  v_new text := $new$    if v_invoice is null and sh.invoice_timing='on_delivery' and o.kind='wholesale' and v_outcome<>'refused'
       and exists(select 1 from public.order_lines where order_id=o.id and qty_shipped>qty_refused) then$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'confirm_delivery invoice guard did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;
