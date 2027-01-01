-- A started packaging run is using its cans, lids and trays, but their use leaves
-- stock only when the run closes. A count in between posted that use as a
-- shortage, and closing took it out again. So a count now also refuses a material
-- a started run's planned packages use, as it does for a pending brew turn.
-- assert_material_countable as of 20261224090200_count_after_pending_brew.sql,
-- with the packaging check added.
create or replace function private.assert_material_countable(p_brewery uuid, p_material uuid, p_name text) returns void
language plpgsql stable set search_path = '' as $$
declare turns text; runs text;
begin
  select string_agg(private.doc_no('B', b.batch_no) || ' turn ' || pending.turn, ', ' order by b.batch_no, pending.turn) into turns
  from private.pending_brew_turns pending
  join public.brew_records r on r.id = pending.id
  join public.batches b on b.id = pending.batch_id
  where pending.brewery_id = p_brewery and (
    exists (select 1 from public.recipe_ingredients i where i.recipe_version_id = r.recipe_version_id
      and i.material_id = p_material and i.stage in ('mash', 'boil', 'whirlpool'))
    or exists (select 1 from public.recipe_water_additions a where a.recipe_version_id = r.recipe_version_id and a.material_id = p_material));
  if turns is not null then
    raise exception 'Reconcile ingredients on % before counting %, or its use would come out of stock twice. Other materials can still be counted.', turns, p_name
      using errcode = 'MG409';
  end if;
  select string_agg(private.doc_no('RUN', run.run_no), ', ' order by run.run_no) into runs
  from public.packaging_runs run
  where run.brewery_id = p_brewery and run.started_at is not null and run.closed_at is null and run.cancelled_at is null
    and exists (select 1 from public.packaging_run_outputs output
      join public.sku_packaging_materials used on used.sku_id = output.sku_id
      where output.run_id = run.id and used.material_id = p_material);
  if runs is not null then
    raise exception 'Close % before counting %, or its use would come out of stock twice. Other materials can still be counted.', runs, p_name
      using errcode = 'MG409';
  end if;
end $$;
