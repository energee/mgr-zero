-- #2705: full returnable kegs take their shells along when beer moves between
-- the brewery's own locations. Shipping to a customer already did this; a
-- taproom transfer order and a stock transfer moved only the beer, so Keg fleet
-- kept every shell at the source. Old transfers are not backfilled.

-- Which bins at a location give up p_qty shells, taken by bin name. A remainder
-- the bins cannot cover stays at the last bin drained; when none held shells,
-- first_bin is the existing location fallback, not where the beer was.
create function private.drain_keg_shells(p_brewery uuid, p_location uuid, p_pool uuid, p_size public.keg_size, p_qty integer)
returns table(bin_id uuid, qty integer)
language sql stable set search_path to ''
as $function$
  with held as (
    select k.bin_id,k.bin_name,k.qty,
           coalesce(sum(k.qty) over (order by k.bin_name,k.bin_id rows between unbounded preceding and 1 preceding),0) before
      from private.keg_location_bins(p_brewery,p_location) k
     where k.pool_id=p_pool and k.keg_size=p_size and k.qty>0),
  taken as (
    select h.bin_id,h.bin_name,least(h.qty,p_qty-h.before)::integer qty from held h where h.before<p_qty),
  rest as (
    select coalesce((select t.bin_id from taken t order by t.bin_name desc,t.bin_id desc limit 1),
                    private.first_bin(p_location)) bin_id,
           p_qty-coalesce((select sum(t.qty) from taken t),0)::integer qty)
  select t.bin_id,t.qty from taken t union all select r.bin_id,r.qty from rest r where r.qty>0;
$function$;
revoke all on function private.drain_keg_shells(uuid, uuid, uuid, public.keg_size, integer) from public, anon, authenticated, service_role;

-- Moves the shells of p_qty full kegs of one SKU to a bin at another location.
-- A case, or a one-way keg, has no pool and writes nothing. Like shipping, it
-- may overdraw the source: the beer must still move, and Keg fleet flags it.
create function private.move_keg_shells(p_brewery uuid, p_sku uuid, p_from uuid, p_to uuid, p_to_bin uuid, p_qty numeric, p_note text, p_at timestamptz)
returns void
language plpgsql set search_path to ''
as $function$
declare v_pool uuid; v_size public.keg_size;
begin
  select s.keg_pool_id, f.keg_size into v_pool, v_size
    from public.skus s join public.formats f on f.id=s.format_id and f.brewery_id=s.brewery_id
   where s.id=p_sku and s.brewery_id=p_brewery and s.container_source in ('owned_fleet','per_fill_rental');
  if v_pool is null then return; end if;
  if p_qty <> trunc(p_qty) then raise exception 'returnable kegs move in whole kegs'; end if;
  insert into public.keg_events(brewery_id,pool_id,keg_size,location_id,bin_id,qty,reason,note,created_by,at,created_at)
  select p_brewery,v_pool,v_size,p_from,d.bin_id,d.qty,'transferred_out'::public.keg_event_reason,p_note,auth.uid(),p_at,p_at
    from private.drain_keg_shells(p_brewery,p_from,v_pool,v_size,p_qty::integer) d
  union all
  select p_brewery,v_pool,v_size,p_to,p_to_bin,p_qty::integer,'transferred_in',p_note,auth.uid(),p_at,p_at;
end $function$;
revoke all on function private.move_keg_shells(uuid, uuid, uuid, uuid, uuid, numeric, text, timestamptz) from public, anon, authenticated, service_role;

-- Patch the newest definitions in place, and stop if either has moved on.
create function pg_temp.patch_function(target regprocedure, old_text text, new_text text) returns void
language plpgsql as $patch$
declare definition text := pg_get_functiondef(target);
begin
  if strpos(definition, old_text) = 0 then raise exception '% did not match the expected definition', target; end if;
  execute replace(definition, old_text, new_text);
end $patch$;

-- Shipping keeps its behavior; the drain is now the shared function above.
select pg_temp.patch_function('private.ship_order_impl(uuid,jsonb,text,text,text,date)',
$old$          -- Drain bins holding shells by name. A remainder the bins cannot cover
          -- stays at the last bin drained; when none held shells, first_bin is
          -- the existing location fallback, not FG stock. Earlier lines' Shipped
          -- events are already in the ledger, so the next line sees them.
          with held as (
            select bin_id,bin_name,qty,
                   coalesce(sum(qty) over (order by bin_name,bin_id rows between unbounded preceding and 1 preceding),0) before
              from private.keg_location_bins(o.brewery_id,o.from_location_id)
             where pool_id=v_pool and keg_size=v_size and qty>0),
          taken as (
            select bin_id,bin_name,least(qty,sp.qty::integer-before) qty from held where before<sp.qty::integer),
          rest as (
            select coalesce((select bin_id from taken order by bin_name desc,bin_id desc limit 1),
                            private.first_bin(o.from_location_id)) bin_id,
                   sp.qty::integer-coalesce((select sum(qty) from taken),0) qty)
          select jsonb_agg(jsonb_build_object('bin_id',bin_id,'qty',qty)) into v_drain
            from (select bin_id,qty from taken union all select bin_id,qty from rest where qty>0) d;
          insert into public.keg_events(brewery_id,pool_id,keg_size,location_id,bin_id,qty,reason,customer_id,shipment_id,note,created_by,at,created_at)
            select o.brewery_id,v_pool,v_size,o.from_location_id,(d->>'bin_id')::uuid,(d->>'qty')::integer,'shipped',
                   o.customer_id,v_shipment,private.doc_no('ORD',o.order_no),auth.uid(),v_shipped_at,v_posted_at
              from jsonb_array_elements(v_drain) d;$old$,
$new$          -- Earlier lines' Shipped events are already in the ledger, so the next line's drain sees them.
          insert into public.keg_events(brewery_id,pool_id,keg_size,location_id,bin_id,qty,reason,customer_id,shipment_id,note,created_by,at,created_at)
            select o.brewery_id,v_pool,v_size,o.from_location_id,d.bin_id,d.qty,'shipped',
                   o.customer_id,v_shipment,private.doc_no('ORD',o.order_no),auth.uid(),v_shipped_at,v_posted_at
              from private.drain_keg_shells(o.brewery_id,o.from_location_id,v_pool,v_size,sp.qty::integer) d;$new$);
select pg_temp.patch_function('private.ship_order_impl(uuid,jsonb,text,text,text,date)',
  $old$  v_drain jsonb; v_warnings$old$, $new$  v_warnings$new$);
select pg_temp.patch_function('private.ship_order_impl(uuid,jsonb,text,text,text,date)',
  $old$Automatic Shipped alone may overdraw shells: beer must still leave.$old$,
  $new$Automatic Shipped and transfer events may overdraw shells: beer must still leave.$new$);
select pg_temp.patch_function('private.ship_order_impl(uuid,jsonb,text,text,text,date)',
$old$'taproom_transfer'::public.movement_type, p_order, auth.uid(), v_posted_at, v_shipped_on from jsonb_array_elements(v_sources) e;
      end if;$old$,
$new$'taproom_transfer'::public.movement_type, p_order, auth.uid(), v_posted_at, v_shipped_on from jsonb_array_elements(v_sources) e;
        perform private.move_keg_shells(o.brewery_id,v_line.sku_id,o.from_location_id,o.to_location_id,dest.bin_id,dest.qty,private.doc_no('ORD',o.order_no),v_posted_at)
          from (select (e->>'to_bin_id')::uuid bin_id, sum((e->>'qty')::numeric) qty from jsonb_array_elements(v_sources) e group by 1) dest;
      end if;$new$);

-- Lines of empty kegs post first: they name their bin, while the beer's shells
-- drain any bin at the source and could otherwise take the empties' count.
select pg_temp.patch_function('private.receive_stock_transfer_impl(uuid,jsonb)',
  $old$for l in select * from public.stock_transfer_lines where transfer_id = p_transfer loop$old$,
  $new$for l in select * from public.stock_transfer_lines where transfer_id = p_transfer order by keg_pool_id is null, seq loop$new$);
-- get_stock_transfer reads an empty-keg line's receipt back by its note, so the
-- shells under beer carry a different one.
select pg_temp.patch_function('private.receive_stock_transfer_impl(uuid,jsonb)',
$old$'location_transfer'::public.movement_type, t.id, auth.uid() from jsonb_array_elements(v_sources) e;
    elsif$old$,
$new$'location_transfer'::public.movement_type, t.id, auth.uid() from jsonb_array_elements(v_sources) e;
      perform private.move_keg_shells(t.brewery_id, l.sku_id, t.from_location_id, t.to_location_id, l.to_bin_id, v_qty, 'full kegs ' || private.doc_no('TRF', t.transfer_no), now());
    elsif$new$);
drop function pg_temp.patch_function(regprocedure, text, text);
