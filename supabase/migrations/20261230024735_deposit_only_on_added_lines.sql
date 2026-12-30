-- A keg line submitted while its pool charged no deposit has no deposit row, so
-- the helper took it for a new line at the next change and charged it today's
-- deposit. Changing an order now charges only the lines it adds (#2708).
-- p_lines names the lines to charge; null means every line, which submit wants.
-- Copied from: 20261117190000_channel_one_way_keg_fee.sql; p_lines is new.
drop function private.ensure_order_deposit_lines(public.orders);
create function private.ensure_order_deposit_lines(o public.orders, p_lines uuid[] default null)
returns void language plpgsql set search_path = '' as $$
declare r record;
begin
  if o.kind <> 'wholesale' then return; end if;
  for r in
    select ol.id as line_id, ol.qty_ordered, f.package_type, f.keg_size, k.id as pool_id, k.name, k.deposit_cents
    from public.order_lines ol
    join public.skus s on s.id = ol.sku_id and s.brewery_id = o.brewery_id
    join public.formats f on f.id = s.format_id and f.brewery_id = o.brewery_id
    left join public.keg_pools k on k.id = s.keg_pool_id and k.brewery_id = o.brewery_id
    where ol.order_id = o.id and (p_lines is null or ol.id = any(p_lines))
      and s.container_source in ('owned_fleet','per_fill_rental')
      and not exists (select 1 from public.order_deposit_lines d where d.order_line_id = ol.id)
  loop
    if r.package_type is distinct from 'keg' or r.keg_size is null or r.pool_id is null then
      raise exception 'returnable keg deposit is not configured';
    end if;
    if r.deposit_cents > 0 then
      insert into public.order_deposit_lines (brewery_id, order_id, order_line_id, keg_pool_id, keg_size, description, qty_ordered, unit_price_cents)
      values (o.brewery_id, o.id, r.line_id, r.pool_id, r.keg_size, r.name || ' deposit', r.qty_ordered, r.deposit_cents);
    end if;
  end loop;
end $$;
revoke all on function private.ensure_order_deposit_lines(public.orders, uuid[]) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure);
  old_declare text := $old$v_staged_picks jsonb;
begin$old$;
  new_declare text := $new$v_staged_picks jsonb; v_added uuid[] := '{}';
begin$new$;
  old_kept text := $old$      update public.order_deposit_lines set qty_ordered=l.qty where order_line_id=v_line;
    end if;$old$;
  new_kept text := $new$      update public.order_deposit_lines set qty_ordered=l.qty where order_line_id=v_line;
    else
      v_added := v_added || v_line;
    end if;$new$;
  old_charge text := $old$  -- New lines are charged by the same helper submit uses (#413).
  perform private.ensure_order_deposit_lines(o);$old$;
  new_charge text := $new$  -- Only added lines are charged, by the same helper submit uses (#413, #2708).
  perform private.ensure_order_deposit_lines(o, v_added);$new$;
begin
  if strpos(definition, old_declare) = 0 or strpos(definition, old_kept) = 0 or strpos(definition, old_charge) = 0 then
    raise exception 'adjust_order_lines_impl deposit lines did not match';
  end if;
  execute replace(replace(replace(definition, old_declare, new_declare), old_kept, new_kept), old_charge, new_charge);
end $migration$;
