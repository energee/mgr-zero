-- The portal refuses a requested date before the brewery's today.
--
-- The portal let a buyer pick a past requested date and place the order.
-- private.assert_portal_offers runs only for buyers, at quote and at submit
-- (staff orders never reach it), and already read the brewery's today, so the
-- check sits there. A null date still passes. Unchanged otherwise from
-- 20261121120000_release_review_fixes.sql; create or replace keeps its grants.

create or replace function private.assert_portal_offers(p_brewery uuid, p_customer uuid, p_requested date, p_lines jsonb)
returns void language plpgsql stable set search_path = '' as $$
declare l record; b record; v_delay integer; v_today date; v_lift integer; v_share numeric; v_used numeric; v_limit numeric;
begin
  select release_delay_days into v_delay from public.customers where id = p_customer and brewery_id = p_brewery;
  select (now() at time zone timezone)::date, release_cap_lift_days into v_today, v_lift from public.breweries where id = p_brewery;
  -- A day that has passed where the brewery is cannot be asked for; a draft may hold one, but it is refused here at quote and submit.
  if p_requested < v_today then raise exception 'Choose a requested date of today or later'; end if;
  select s.name into l from jsonb_array_elements(p_lines) e
    join public.skus s on s.id = (e->>'sku_id')::uuid and s.brewery_id = p_brewery
    where e->>'release_id' is null and not s.portal_from_stock limit 1;
  if found then raise exception '% is not orderable from stock', l.name; end if;
  for l in
    select (e->>'qty')::numeric as want, s.name, r.*
    from jsonb_array_elements(p_lines) e
    join public.skus s on s.id = (e->>'sku_id')::uuid and s.brewery_id = p_brewery
    left join private.release_state(p_brewery) r on r.id = (e->>'release_id')::uuid and r.sku_id = s.id
    where e->>'release_id' is not null
  loop
    if l.id is null then raise exception 'release not found for %', l.name; end if;
    if l.withdrawn_at is not null then raise exception 'The release of % was withdrawn', l.name; end if;
    if l.cancelled then raise exception 'The release of % closed: its batch was cancelled', l.name; end if;
    if l.packaged then raise exception 'The release of % closed: its batch was packaged', l.name; end if;
    if not l.open then raise exception 'Orders for the release of % closed', l.name; end if;
    if l.days_open < coalesce(v_delay, 0) then raise exception 'The release of % is not open to this account yet', l.name; end if;
    if l.want > l.remaining then raise exception 'Only % of % left in this release', l.remaining, l.name; end if;
    if p_requested is null or p_requested < l.ships_from then
      raise exception '% ships from %; choose a requested date on or after it', l.name, l.ships_from;
    end if;
  end loop;
  select pct into v_share from private.release_shares(p_brewery) where customer_id = p_customer;
  for b in
    -- capped_bbl: the barrels wanted from releases whose ceiling has not lifted; capped_from: the latest of their ship dates.
    select r.batch_id, min(br.name) as brand, min(r.pool_bbl) as pool_bbl, min(r.pool_left_bbl) as left_bbl,
      sum((e->>'qty')::numeric * r.bbl_per_unit) as want_bbl,
      coalesce(sum((e->>'qty')::numeric * r.bbl_per_unit) filter (where v_today < r.ships_from - v_lift), 0) as capped_bbl,
      max(r.ships_from) filter (where v_today < r.ships_from - v_lift) as capped_from
    from jsonb_array_elements(p_lines) e
    join private.release_state(p_brewery) r on r.id = (e->>'release_id')::uuid
    join public.skus s on s.id = r.sku_id and s.brewery_id = p_brewery
    join public.brands br on br.id = s.brand_id
    where r.pool_bbl is not null
    group by r.batch_id
  loop
    if b.want_bbl > b.left_bbl then
      raise exception 'Only % bbl of % left in this release', trim_scale(round(greatest(b.left_bbl, 0), 2)), b.brand;
    end if;
    if v_share is not null and b.capped_bbl > 0 then
      select coalesce((select u.bbl from private.customer_batch_bbl(p_brewery, p_customer) u where u.batch_id = b.batch_id), 0) into v_used;
      v_limit := round(v_share / 100 * b.pool_bbl, 2);
      if v_used + b.capped_bbl > v_limit then
        raise exception 'Your limit on % is % bbl until %; % bbl of it is left', b.brand, trim_scale(v_limit),
          to_char(b.capped_from - v_lift, 'Mon FMDD'), trim_scale(greatest(v_limit - v_used, 0));
      end if;
    end if;
  end loop;
end $$;

