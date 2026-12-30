-- A planned batch can be given a recipe, or another one, and its planned barrels
-- can change (#2729).
--   * set_batch_recipe also takes an unbrewed batch. A changed recipe drops that
--     batch's Prep pulls. An unbrewed batch takes the latest version of the recipe
--     named, as create_recipe_version keeps scheduled batches on it. Otherwise as in
--     20261215052200_recipe_base.sql.
--   * reschedule_batch takes optional planned barrels, never lowered below what is
--     already confirmed on the batch. New ones clear its wholesale pool. Otherwise as
--     in 20260928220000_unstarted_plans_efficiency.sql.
--   * set_batch_pool reads that confirmed total from batch_confirmed_bbl, which
--     reschedule_batch shares and which rounds it. Otherwise as in 20261119160000_release_pool_ceilings.sql.
create or replace function public.set_batch_recipe(p_brewery uuid, p_batch uuid, p_recipe_version uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.batches; v_version uuid := p_recipe_version;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_batch_recipe', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'batch', p_batch, 'recipe_version', p_recipe_version));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_cellar_workflow(p_brewery);
  select * into v_row from public.batches where id = p_batch and brewery_id = p_brewery for update;
  if v_row.id is null then raise exception 'batch not found'; end if;
  if v_row.closed_at is not null or v_row.cancelled_at is not null then
    raise exception 'a completed or cancelled batch cannot change its recipe';
  end if;
  -- A transfer stamps brewed_on on the batch it starts; a brew day also writes a brew record. A batch
  -- brewed before brew records existed has none either, but its tank opened with its knockout.
  if exists (select 1 from public.brew_records where batch_id = p_batch)
    or exists (select 1 from public.vessel_occupancies where batch_id = p_batch and initial_bbl > 0) then
    raise exception 'a brewed batch keeps the recipe it was brewed from';
  end if;
  if not exists (select 1 from public.recipe_versions where id = p_recipe_version and brewery_id = p_brewery) then
    raise exception 'recipe version not found';
  end if;
  if v_row.brewed_on is null then
    -- As schedule_batch refuses it.
    if exists (select 1 from public.recipe_versions rv join public.recipes r on r.id = rv.recipe_id
      where rv.id = p_recipe_version and r.base_recipe_id is not null) then
      raise exception 'a recipe that starts from a base is not brewed; split it from a batch of its base';
    end if;
    -- A page opened before the recipe's last save still names the version it loaded.
    select latest.id into v_version from public.recipe_versions named
      join public.recipe_versions latest on latest.brewery_id = named.brewery_id and latest.recipe_id = named.recipe_id
      where named.id = p_recipe_version order by latest.version desc limit 1;
    -- Prep's pulls name the lines of the recipe they were saved for.
    if v_row.recipe_version_id is distinct from v_version then
      delete from public.brew_pulls where brewery_id = p_brewery and batch_id = p_batch;
    end if;
  end if;
  update public.batches set recipe_version_id = v_version where id = p_batch returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- The barrels already confirmed on a batch, withdrawn releases included: their orders stay. Rounded to the three
-- decimals of planned_bbl: 42 sixtels sum to 7.00000014, and a refusal naming 7 bbl must then accept 7.
create function private.batch_confirmed_bbl(p_brewery uuid, p_batch uuid)
returns numeric language sql stable set search_path = '' as $$
  select round(coalesce(sum(r.confirmed * r.bbl_per_unit), 0), 3) from private.release_state(p_brewery) r where r.batch_id = p_batch;
$$;
revoke all on function private.batch_confirmed_bbl(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.set_batch_pool(p_brewery uuid, p_batch uuid, p_wholesale_bbl numeric)
returns void language plpgsql set search_path = '' as $$
declare v_planned numeric; v_confirmed numeric := private.batch_confirmed_bbl(p_brewery, p_batch);
begin
  select planned_bbl into v_planned from public.batches where id = p_batch and brewery_id = p_brewery;
  if p_wholesale_bbl <= 0 then raise exception 'barrels open to wholesale must be above zero'; end if;
  if p_wholesale_bbl > v_planned then
    raise exception 'cannot open % bbl: the batch is planned at % bbl', trim_scale(p_wholesale_bbl), trim_scale(v_planned);
  end if;
  if p_wholesale_bbl < v_confirmed then
    raise exception 'cannot lower the pool below the % bbl already confirmed', trim_scale(v_confirmed);
  end if;
  update public.batches set wholesale_bbl = p_wholesale_bbl where id = p_batch;
end $$;

-- Dropped first: a new parameter would otherwise leave two functions.
drop function public.reschedule_batch(uuid, uuid, date, uuid);
create function public.reschedule_batch(p_brewery uuid, p_batch uuid, p_planned_on date, p_request_id uuid, p_planned_bbl numeric default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_replay jsonb; v_row public.batches; v_confirmed numeric;
  v_bbl numeric := round(p_planned_bbl, 3); -- as planned_bbl stores it, so 9.0004 is no change from 9
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  if p_planned_on is null then raise exception 'planned date is required'; end if;
  -- strip_nulls: a request without p_planned_bbl keeps the identity it had before p_planned_bbl existed.
  v_replay := private.claim_command_request(p_brewery, 'reschedule_batch', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'batch', p_batch, 'planned_on', p_planned_on)
      || jsonb_strip_nulls(jsonb_build_object('planned_bbl', p_planned_bbl)));
  if v_replay is not null then return v_replay; end if;
  v_row := private.lock_unstarted_batch(p_brewery, p_batch);
  -- A release's pool was set from the planned barrels.
  if v_bbl <> v_row.planned_bbl and exists (
    select 1 from public.releases where brewery_id = p_brewery and batch_id = p_batch and withdrawn_at is null) then
    raise exception 'this batch has a release; withdraw it before changing the planned barrels';
  end if;
  if v_bbl < v_row.planned_bbl then
    v_confirmed := private.batch_confirmed_bbl(p_brewery, p_batch);
    if v_bbl < v_confirmed then
      raise exception 'cannot lower the planned barrels below the % bbl already confirmed', trim_scale(v_confirmed);
    end if;
  end if;
  -- A withdrawn release leaves its pool on the batch, where the next release would take it unchecked.
  update public.batches set planned_on = p_planned_on, planned_bbl = coalesce(v_bbl, planned_bbl),
    wholesale_bbl = case when v_bbl <> planned_bbl then null else wholesale_bbl end
    where brewery_id = p_brewery and id = p_batch returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.reschedule_batch(uuid, uuid, date, uuid, numeric) from public, anon, authenticated, service_role;
grant execute on function public.reschedule_batch(uuid, uuid, date, uuid, numeric) to authenticated;
