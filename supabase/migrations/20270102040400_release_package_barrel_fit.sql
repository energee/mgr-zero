-- Compare a candidate package's barrel difference, as checkout does, rather
-- than rounding a dimensionless package ratio. Only the next whole package
-- may be recovered; a zero pool never yields packages, even tiny ones.
create function private.release_packages_in(p_bbl numeric, p_bbl_per_unit numeric)
returns numeric language sql immutable strict set search_path = '' as $$
  select case when p_bbl <= 0 then 0
    when round(n.units * p_bbl_per_unit - p_bbl, 3) <= 0 then n.units
    else n.units - 1 end
  from (select ceil(p_bbl / p_bbl_per_unit) as units) n;
$$;
revoke all on function private.release_packages_in(numeric, numeric) from public, anon, authenticated, service_role;

-- Patch only package fitting. The digest's scoped candidate selection and the
-- allocator's composed-cart volume, recursive turns and date partitions stay.
-- Five arguments follow 20270102040300; four permits proving this PR alone.
do $migration$
declare
  v_suggest regprocedure := coalesce(
    to_regprocedure('private.suggested_order(uuid,uuid,jsonb,boolean,uuid[])'),
    to_regprocedure('private.suggested_order(uuid,uuid,jsonb,boolean)'));
  v_patch record; v_definition text;
begin
  for v_patch in select * from (values
    ('private.release_state(uuid)'::regprocedure,
     'floor(round(greatest(pool_left_bbl, 0) / nullif(bbl_per_unit, 0), 3))',
     'private.release_packages_in(pool_left_bbl, nullif(bbl_per_unit, 0))'),
    (v_suggest,
     'floor(round(b.pool_left_bbl / b.bbl_per_unit, 3))',
     'private.release_packages_in(b.pool_left_bbl, b.bbl_per_unit)'),
    (v_suggest,
     'floor(round(f.left_bbl / w.bbl_per_unit, 3))',
     'private.release_packages_in(f.left_bbl, w.bbl_per_unit)')
  ) as p(fn, old_text, new_text)
  loop
    v_definition := pg_get_functiondef(v_patch.fn);
    if v_definition is null or strpos(v_definition, v_patch.old_text) = 0 then
      raise exception '% did not match the expected definition: %', v_patch.fn, v_patch.old_text;
    end if;
    execute replace(v_definition, v_patch.old_text, v_patch.new_text);
  end loop;
end $migration$;
