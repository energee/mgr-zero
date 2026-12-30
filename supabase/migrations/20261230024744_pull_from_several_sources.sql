-- save_batch_pulls takes several pulls for one recipe line, each from its own lot
-- and bin (#2731). It refuses the same line, lot and bin twice.
-- The body is otherwise the one in 20261022120000_brew_pulls.sql.
create or replace function public.save_batch_pulls(
  p_brewery uuid, p_batch uuid, p_vessel uuid, p_lines jsonb, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_batch public.batches; v_vessel public.vessels; a jsonb; m public.materials; v_qty numeric; v_pulls jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'save_batch_pulls', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'batch', p_batch, 'vessel', p_vessel, 'lines', p_lines));
  if v_replay is not null then return v_replay; end if;

  select * into v_batch from public.batches where id = p_batch and brewery_id = p_brewery for update;
  if v_batch.id is null then raise exception 'batch not found'; end if;
  if v_batch.cancelled_at is not null then raise exception 'batch is cancelled'; end if;
  if v_batch.brewed_on is not null then raise exception 'batch % was already brewed on %', v_batch.batch_no, v_batch.brewed_on; end if;

  -- No tank yet is fine; a chosen one must be this brewery's and in service.
  if p_vessel is not null then
    select * into v_vessel from public.vessels where id = p_vessel and brewery_id = p_brewery;
    if v_vessel.id is null then raise exception 'vessel not found'; end if;
    if not v_vessel.active then raise exception 'vessel % is retired; choose another tank', v_vessel.name; end if;
  end if;

  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'pull lines must be an array'; end if;
  -- One line may be pulled from several lots and bins. The same source twice is one pull typed twice.
  if exists(select 1 from jsonb_array_elements(p_lines) e where e->>'recipe_ingredient_id' is not null
      group by e->>'recipe_ingredient_id', e->>'material_id', e->>'bin_id', e->>'lot_id' having count(*) > 1) then raise exception 'a recipe line names the same lot and bin twice'; end if;
  for a in select * from jsonb_array_elements(p_lines) loop
    v_qty := (a->>'qty')::numeric;
    if v_qty is null or v_qty < 0 or v_qty::text in ('NaN','Infinity','-Infinity') or v_qty <> round(v_qty, 4) then raise exception 'pulled quantity must be zero or more with at most four decimals'; end if;
    select * into m from public.materials where id = (a->>'material_id')::uuid and brewery_id = p_brewery;
    if m.id is null then raise exception 'material not found'; end if;
    if m.lot_tracked <> ((a->>'lot_id') is not null) then raise exception 'choose a lot exactly when the material is lot-tracked'; end if;
    if a->>'recipe_ingredient_id' is not null and not exists(select 1 from public.recipe_ingredients where id = (a->>'recipe_ingredient_id')::uuid and recipe_version_id = v_batch.recipe_version_id and brewery_id = p_brewery) then raise exception 'ingredient is not in the pinned recipe'; end if;
    if not exists(select 1 from public.bins where id = (a->>'bin_id')::uuid and location_id = (a->>'location_id')::uuid and brewery_id = p_brewery) then raise exception 'material source bin not found'; end if;
    if a->>'lot_id' is not null and not exists(select 1 from public.material_lots where id = (a->>'lot_id')::uuid and material_id = m.id and brewery_id = p_brewery) then raise exception 'material source lot not found'; end if;
  end loop;

  delete from public.brew_pulls where brewery_id = p_brewery and batch_id = p_batch;
  insert into public.brew_pulls (brewery_id, batch_id, recipe_ingredient_id, material_id, location_id, bin_id, lot_id, qty)
    select p_brewery, p_batch, (e->>'recipe_ingredient_id')::uuid, (e->>'material_id')::uuid, (e->>'location_id')::uuid,
      (e->>'bin_id')::uuid, (e->>'lot_id')::uuid, (e->>'qty')::numeric
    from jsonb_array_elements(p_lines) e;
  update public.batches set planned_vessel_id = p_vessel where id = p_batch returning * into v_batch;
  select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb) into v_pulls from public.brew_pulls p where p.brewery_id = p_brewery and p.batch_id = p_batch;
  return private.complete_command_request(p_request_id, jsonb_build_object('batch', to_jsonb(v_batch), 'pulls', v_pulls));
end $$;
