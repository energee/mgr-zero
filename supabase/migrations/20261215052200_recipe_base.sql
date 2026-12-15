-- A final beer's recipe starts from a base recipe (docs/plans/recipe-base.md).
--   * recipes.base_recipe_id: the recipe this one starts from. One level only.
--   * create_recipe takes the base; set_recipe_base sets or clears it before any version is saved.
--   * create_recipe_version: a recipe with a base saves only what goes in after knockout.
--   * schedule_batch refuses such a recipe: a final beer is split, not brewed.
--   * split_batch without a version uses the one recipe that brews the new batch's brand.
--   * set_batch_recipe changes the recipe of a batch that started from a transfer.
alter table public.recipes
  add column base_recipe_id uuid,
  add constraint recipes_base_fk foreign key (base_recipe_id, brewery_id) references public.recipes (id, brewery_id),
  add constraint recipes_base_not_self check (base_recipe_id <> id);
create index recipes_base_idx on public.recipes (base_recipe_id) where base_recipe_id is not null;

-- The rules for pointing p_recipe (null while it is being created) at p_base. Locks the base row,
-- so it cannot gain a base of its own before the caller commits.
create function private.assert_recipe_base(p_brewery uuid, p_recipe uuid, p_base uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_base public.recipes;
begin
  if p_base is null then return; end if;
  if p_base = p_recipe then raise exception 'a recipe cannot start from itself'; end if;
  select * into v_base from public.recipes where id = p_base and brewery_id = p_brewery for update;
  if v_base.id is null then raise exception 'base recipe not found'; end if;
  if v_base.base_recipe_id is not null then raise exception 'a base recipe cannot itself start from a base'; end if;
  if exists (select 1 from public.recipes where base_recipe_id = p_recipe and brewery_id = p_brewery) then
    raise exception 'other recipes start from this one, so it cannot start from a base';
  end if;
end $$;
revoke all on function private.assert_recipe_base(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- create_recipe as in 20261210190000_recipe_brand_title.sql, plus p_base.
drop function public.create_recipe(uuid, uuid, text, text, uuid);
create function public.create_recipe(p_brewery uuid, p_brand uuid, p_name text, p_note text, p_request_id uuid, p_base uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.recipes;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  -- strip_nulls: a request without p_base keeps the identity it had before p_base existed.
  v_replay := private.claim_command_request(p_brewery, 'create_recipe', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'brand', p_brand, 'name', p_name, 'note', p_note)
      || jsonb_strip_nulls(jsonb_build_object('base', p_base)));
  if v_replay is not null then return v_replay; end if;
  if p_brand is null and nullif(btrim(p_name), '') is null then raise exception 'a recipe needs a name or a brand'; end if;
  perform private.assert_recipe_base(p_brewery, null, p_base);
  insert into public.recipes (brewery_id, brand_id, name, note, base_recipe_id)
  values (p_brewery, p_brand, nullif(btrim(p_name), ''), p_note, p_base) returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.create_recipe(uuid, uuid, text, text, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.create_recipe(uuid, uuid, text, text, uuid, uuid) to authenticated;

-- A recipe's versions are written for one shape, brew day or cellar only, so the base
-- cannot change once a version exists.
create function public.set_recipe_base(p_brewery uuid, p_recipe uuid, p_base uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.recipes;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_recipe_base', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'recipe', p_recipe, 'base', p_base));
  if v_replay is not null then return v_replay; end if;
  -- create_recipe_version takes this row lock too, so a version cannot be saved under the change.
  select * into v_row from public.recipes where id = p_recipe and brewery_id = p_brewery for update;
  if v_row.id is null then raise exception 'recipe not found'; end if;
  if exists (select 1 from public.recipe_versions where recipe_id = p_recipe) then
    raise exception 'a recipe with saved versions cannot change its base';
  end if;
  perform private.assert_recipe_base(p_brewery, p_recipe, p_base);
  update public.recipes set base_recipe_id = p_base where id = p_recipe returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_recipe_base(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_recipe_base(uuid, uuid, uuid, uuid) to authenticated;

-- create_recipe_version as in 20261117180000_recipe_save_waits_for_brew_day.sql; only the
-- checks after the recipe is read changed.
create or replace function public.create_recipe_version(
  p_brewery uuid, p_recipe uuid, p_mash_schedule jsonb, p_fermentation_schedule jsonb, p_process jsonb,
  p_brewhouse_efficiency numeric, p_yeast_attenuation numeric, p_boil_minutes int, p_target_ibu numeric, p_note text,
  p_ingredients jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_recipe public.recipes; v_row public.recipe_versions; v_mash_temp numeric; v_batches uuid[];
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'create_recipe_version', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'recipe', p_recipe, 'mash_schedule', p_mash_schedule,
      'fermentation_schedule', p_fermentation_schedule, 'process', p_process,
      'brewhouse_efficiency', p_brewhouse_efficiency, 'yeast_attenuation', p_yeast_attenuation,
      'boil_minutes', p_boil_minutes, 'target_ibu', p_target_ibu, 'note', p_note, 'ingredients', p_ingredients));
  if v_replay is not null then return v_replay; end if;
  -- record_brew_day holds this lock while it brews a batch; taking it first means
  -- the batches chosen below are read after any brew day in progress commits.
  perform private.lock_cellar_workflow(p_brewery);
  select * into v_recipe from public.recipes where id = p_recipe and brewery_id = p_brewery for update;
  if v_recipe.id is null then raise exception 'recipe not found'; end if;
  if jsonb_array_length(p_ingredients) = 0 then raise exception 'a recipe version needs at least one ingredient'; end if;
  if v_recipe.base_recipe_id is null then
    if jsonb_array_length(p_mash_schedule) = 0 then raise exception 'a recipe version needs a mash schedule'; end if;
    if p_brewhouse_efficiency is null or p_yeast_attenuation is null then
      raise exception 'a recipe version needs brewhouse efficiency and yeast attenuation';
    end if;
  else
    -- A final recipe is what goes in after the split. batch_bbl is the size it is written for, and
    -- water_additions is always sent, so neither counts as brew-day process.
    if jsonb_array_length(p_mash_schedule) > 0 or p_boil_minutes is not null
      or p_brewhouse_efficiency is not null or p_yeast_attenuation is not null
      or jsonb_strip_nulls(p_process) - 'batch_bbl' - 'water_additions' <> '{}'::jsonb
      or jsonb_array_length(coalesce(p_process->'water_additions', '[]'::jsonb)) > 0 then
      raise exception 'a recipe that starts from a base has no brew day: leave out the mash, boil, water and assumptions';
    end if;
    if exists (select 1 from jsonb_array_elements(p_ingredients) line where line->>'stage' in ('mash', 'boil', 'whirlpool')) then
      raise exception 'a recipe that starts from a base takes only additions after knockout';
    end if;
  end if;

  -- The saccharification rest: the longest step between 144 and 162 °F
  -- (lib/mgr/recipe-schedule.ts says the same); none in range → null.
  select (s->>'tempF')::numeric into v_mash_temp from jsonb_array_elements(p_mash_schedule) s
  where (s->>'tempF')::numeric between 144 and 162 order by (s->>'minutes')::numeric desc limit 1;

  insert into public.recipe_versions (brewery_id, recipe_id, version, mash_temp_f, brewhouse_efficiency, yeast_attenuation,
    boil_minutes, target_ibu, note, created_by, mash_schedule, fermentation_schedule,
    pre_boil_bbl, whirlpool_minutes, whirlpool_temp_f, whirlpool_rest_minutes, knockout_temp_f,
    target_water_profile_id, source_water_profile_id, mash_water_gal, sparge_water_gal, target_mash_ph, batch_bbl)
  select p_brewery, p_recipe, coalesce(max(rv.version), 0) + 1, v_mash_temp, p_brewhouse_efficiency, p_yeast_attenuation,
    p_boil_minutes, p_target_ibu, p_note, v_actor, p_mash_schedule, p_fermentation_schedule,
    (p_process->>'pre_boil_bbl')::numeric, (p_process->>'whirlpool_minutes')::int, (p_process->>'whirlpool_temp_f')::numeric,
    (p_process->>'whirlpool_rest_minutes')::int, (p_process->>'knockout_temp_f')::numeric,
    (p_process->>'target_water_profile_id')::uuid, (p_process->>'source_water_profile_id')::uuid,
    (p_process->>'mash_water_gal')::numeric, (p_process->>'sparge_water_gal')::numeric, (p_process->>'target_mash_ph')::numeric,
    (p_process->>'batch_bbl')::numeric
  from public.recipe_versions rv where rv.recipe_id = p_recipe
  returning * into v_row;

  insert into public.recipe_ingredients (brewery_id, recipe_version_id, material_id, per_bbl_qty, stage, timing_minutes, sort, extract_snapshot, alpha_snapshot)
  select p_brewery, v_row.id, (line->>'material_id')::uuid, (line->>'per_bbl_qty')::numeric,
    (line->>'stage')::public.ingredient_stage, (line->>'timing_minutes')::int, (ord - 1)::int,
    m.extract_potential, m.alpha_acid
  from jsonb_array_elements(p_ingredients) with ordinality as t(line, ord)
  left join public.materials m on m.id = (line->>'material_id')::uuid and m.brewery_id = p_brewery;

  insert into public.recipe_water_additions (brewery_id, recipe_version_id, material_id, qty, unit, stage, sort)
  select p_brewery, v_row.id, (a->>'material_id')::uuid, (a->>'qty')::numeric, a->>'unit', a->>'stage', (ord - 1)::int
  from jsonb_array_elements(coalesce(p_process->'water_additions', '[]'::jsonb)) with ordinality as t(a, ord);

  -- The recipe's scheduled batches brew this copy from now on: not brewed, not cancelled. A brewed batch keeps the
  -- copy it was brewed from. The recipe row is locked above, so two saves cannot both move the same batch.
  select coalesce(array_agg(b.id), '{}') into v_batches
  from public.batches b join public.recipe_versions rv on rv.id = b.recipe_version_id
  where b.brewery_id = p_brewery and rv.recipe_id = p_recipe and b.recipe_version_id <> v_row.id
    and b.brewed_on is null and b.cancelled_at is null;
  -- A Prep pull follows its line: the nth line of a material in a stage stays the nth in this copy.
  with lines as (
    select ri.id, ri.recipe_version_id, ri.material_id, ri.stage,
      row_number() over (partition by ri.recipe_version_id, ri.material_id, ri.stage order by ri.sort, ri.id) as nth
    from public.recipe_ingredients ri
    where ri.recipe_version_id in (select b.recipe_version_id from public.batches b where b.id = any(v_batches)) or ri.recipe_version_id = v_row.id
  )
  update public.brew_pulls p set recipe_ingredient_id = now_line.id
  from lines was_line join lines now_line
    on now_line.recipe_version_id = v_row.id and now_line.material_id = was_line.material_id
      and now_line.stage = was_line.stage and now_line.nth = was_line.nth
  where p.batch_id = any(v_batches) and p.recipe_ingredient_id = was_line.id and was_line.recipe_version_id <> v_row.id;
  -- A pull whose line this copy no longer has is dropped: Prep is a draft and moved no stock.
  delete from public.brew_pulls p
  where p.batch_id = any(v_batches) and p.recipe_ingredient_id is not null
    and not exists (select 1 from public.recipe_ingredients ri where ri.id = p.recipe_ingredient_id and ri.recipe_version_id = v_row.id);
  update public.batches set recipe_version_id = v_row.id where id = any(v_batches);

  return private.complete_command_request(p_request_id, to_jsonb(v_row) || jsonb_build_object('moved_batches', cardinality(v_batches)));
end $$;

-- schedule_batch as in the baseline, plus the refusal of a final recipe.
create or replace function public.schedule_batch(
  p_brewery uuid, p_brand uuid, p_recipe_version uuid, p_planned_on date, p_planned_bbl numeric,
  p_note text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_row public.batches;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'schedule_batch', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'brand', p_brand, 'recipe_version', p_recipe_version,
      'planned_on', p_planned_on, 'planned_bbl', p_planned_bbl, 'note', p_note));
  if v_replay is not null then return v_replay; end if;
  -- The composite FKs on (intended_brand_id, brewery_id) and
  -- (recipe_version_id, brewery_id) already refuse another tenant's rows; these
  -- checks only turn that into a readable error.
  if p_brand is not null and not exists (select 1 from public.brands where id = p_brand and brewery_id = p_brewery)
    then raise exception 'brand not found'; end if;
  if p_recipe_version is not null and not exists (
    select 1 from public.recipe_versions where id = p_recipe_version and brewery_id = p_brewery)
    then raise exception 'recipe version not found'; end if;
  if exists (select 1 from public.recipe_versions rv join public.recipes r on r.id = rv.recipe_id
    where rv.id = p_recipe_version and r.base_recipe_id is not null) then
    raise exception 'a recipe that starts from a base is not brewed; split it from a batch of its base';
  end if;

  insert into public.batches (brewery_id, intended_brand_id, recipe_version_id, planned_on, planned_bbl, note, created_by)
  values (p_brewery, p_brand, p_recipe_version, p_planned_on, p_planned_bbl, p_note, v_actor) returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- split_batch as in 20261211200000_split_batch_backdate.sql, plus the default recipe.
create or replace function public.split_batch(
  p_brewery uuid, p_from_occupancy uuid, p_to_vessel uuid, p_volume_bbl numeric, p_loss_bbl numeric,
  p_brand uuid, p_recipe_version uuid, p_on date, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_batch public.batches; v_moved jsonb;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'split_batch', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'from_occupancy', p_from_occupancy, 'to_vessel', p_to_vessel,
      'volume_bbl', p_volume_bbl, 'loss_bbl', p_loss_bbl, 'brand', p_brand, 'recipe_version', p_recipe_version, 'on', p_on));
  if v_replay is not null then return v_replay; end if;
  -- As in schedule_batch: the composite FKs already refuse another tenant's rows; these give a readable error.
  if not exists (select 1 from public.brands where id = p_brand and brewery_id = p_brewery)
    then raise exception 'brand not found'; end if;
  if p_recipe_version is not null and not exists (
    select 1 from public.recipe_versions where id = p_recipe_version and brewery_id = p_brewery)
    then raise exception 'recipe version not found'; end if;
  -- No version given: the latest version of the one recipe that brews this brand. With no such
  -- recipe, or several, the batch has none (splitRecipe in lib/mgr/cellar-transfer-view.ts names the same pick).
  if p_recipe_version is null then
    select rv.id into p_recipe_version from public.recipe_versions rv
    where rv.brewery_id = p_brewery
      and rv.recipe_id = (select case when count(*) = 1 then (array_agg(r.id))[1] end
        from public.recipes r where r.brewery_id = p_brewery and r.brand_id = p_brand)
    order by rv.version desc limit 1;
  end if;

  insert into public.batches (brewery_id, intended_brand_id, recipe_version_id, planned_on, planned_bbl, created_by)
  values (p_brewery, p_brand, p_recipe_version,
    coalesce(p_on, private.brewery_today(p_brewery)), p_volume_bbl, v_actor) returning * into v_batch;
  v_moved := private.cellar_transfer(p_brewery, v_actor, p_from_occupancy, p_to_vessel, p_volume_bbl, p_loss_bbl, v_batch.id, p_on);
  -- Re-read: the transfer stamped brewed_on.
  select * into v_batch from public.batches where id = v_batch.id;
  return private.complete_command_request(p_request_id, v_moved || jsonb_build_object('batch', to_jsonb(v_batch)));
end $$;

-- The recipe of a batch that started from a transfer. Such a batch has no brew record, so no
-- frozen plan depends on the recipe it was given at the split.
create function public.set_batch_recipe(p_brewery uuid, p_batch uuid, p_recipe_version uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.batches;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_batch_recipe', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'batch', p_batch, 'recipe_version', p_recipe_version));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_cellar_workflow(p_brewery);
  select * into v_row from public.batches where id = p_batch and brewery_id = p_brewery for update;
  if v_row.id is null then raise exception 'batch not found'; end if;
  -- A transfer stamps brewed_on on the batch it starts; a brew day also writes a brew record. A batch
  -- brewed before brew records existed has none either, but its tank opened with its knockout.
  if v_row.brewed_on is null or exists (select 1 from public.brew_records where batch_id = p_batch)
    or exists (select 1 from public.vessel_occupancies where batch_id = p_batch and initial_bbl > 0) then
    raise exception 'only a batch that started from a transfer can change its recipe';
  end if;
  if v_row.closed_at is not null or v_row.cancelled_at is not null then
    raise exception 'a completed or cancelled batch cannot change its recipe';
  end if;
  if not exists (select 1 from public.recipe_versions where id = p_recipe_version and brewery_id = p_brewery) then
    raise exception 'recipe version not found';
  end if;
  update public.batches set recipe_version_id = p_recipe_version where id = p_batch returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_batch_recipe(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_batch_recipe(uuid, uuid, uuid, uuid) to authenticated;
