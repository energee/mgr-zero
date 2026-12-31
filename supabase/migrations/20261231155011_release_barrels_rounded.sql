-- 20261231155011_release_barrels_rounded.sql: a sixtel is stored as 0.16666667 of
-- a barrel, so 60 of them come to 10.0000002 bbl and a 10 bbl pool sold only 59
-- (#2701). Every check now compares barrels at three decimals, as batch volumes
-- are stored, and packages that fit are counted from the rounded division:
-- floor(round(barrels / bbl_per_unit, 3)). lib/mgr/release-view.ts holds the same
-- rule for the screens. release_state keeps pool_left_bbl unrounded, so nothing
-- drifts as sales add up.
-- Only these comparisons change, so each is patched in place like 20261230024647,
-- and a definition that no longer matches stops the migration.
do $migration$
declare
  v_patch record; v_definition text;
begin
  for v_patch in select * from (values
    ('private.release_state(uuid)',
     'floor(greatest(pool_left_bbl, 0) / nullif(bbl_per_unit, 0))',
     'floor(round(greatest(pool_left_bbl, 0) / nullif(bbl_per_unit, 0), 3))'),
    ('private.assert_portal_offers(uuid,uuid,date,jsonb)',
     'if b.want_bbl > b.left_bbl then',
     'if round(b.want_bbl - b.left_bbl, 3) > 0 then'),
    ('private.assert_portal_offers(uuid,uuid,date,jsonb)',
     'if v_used + b.capped_bbl > v_limit then',
     'if round(v_used + b.capped_bbl - v_limit, 3) > 0 then'),
    ('private.assert_portal_offers(uuid,uuid,date,jsonb)',
     'trim_scale(greatest(v_limit - v_used, 0))',
     'trim_scale(round(greatest(v_limit - v_used, 0), 2))'),
    ('private.set_batch_pool(uuid,uuid,numeric)',
     'select coalesce(sum(r.confirmed * r.bbl_per_unit), 0) into v_confirmed',
     'select round(coalesce(sum(r.confirmed * r.bbl_per_unit), 0), 3) into v_confirmed')
  ) as p(fn, old_text, new_text)
  loop
    v_definition := pg_get_functiondef(v_patch.fn::regprocedure);
    -- private.batch_confirmed_bbl (another change to set_batch_pool) already rounds to three decimals.
    continue when strpos(v_definition, 'private.batch_confirmed_bbl(') > 0;
    if strpos(v_definition, v_patch.old_text) = 0 then
      raise exception '% did not match the expected definition: %', v_patch.fn, v_patch.old_text;
    end if;
    execute replace(v_definition, v_patch.old_text, v_patch.new_text);
  end loop;
end $migration$;

-- The same rule for the packages a planned batch is projected to fill. The view
-- is otherwise the one in 20261118190000_releases.sql.
create or replace view public.projected_batch_packaging_units with (security_invoker = true) as
  select b.brewery_id, s.id as sku_id,
    fit.units,
    coalesce(b.brewed_on, b.planned_on) + br.days_to_package as needed_by,
    b.id as batch_id, b.batch_no
  from public.batches b
  join public.breweries br on br.id = b.brewery_id
  join public.skus s on s.brand_id = b.intended_brand_id and s.brewery_id = b.brewery_id
    and s.active and s.batch_share is not null
  join public.format_volumes fv on fv.id = s.format_id and fv.bbl_per_unit > 0
  cross join lateral (select floor(round(b.planned_bbl * s.batch_share / fv.bbl_per_unit, 3)) as units) fit
  where b.cancelled_at is null and b.closed_at is null
    and b.brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer']::public.staff_role[]))
    and fit.units > 0
    and not exists (
      select 1 from public.packaging_runs r
      left join public.vessel_occupancies o on o.id = r.occupancy_id and o.brewery_id = r.brewery_id
      where r.brewery_id = b.brewery_id and r.cancelled_at is null
        and (r.batch_id = b.id or o.batch_id = b.id));
