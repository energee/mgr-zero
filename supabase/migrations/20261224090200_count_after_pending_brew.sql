-- A brew recorded with ingredients pending has used its materials, but their
-- use is still on hand in the books. Counting one then would write off that use,
-- and reconciling the turn would take it out again. So a count refuses a
-- material a pending turn's brew day planned, and names the turn to reconcile.
create function private.assert_material_countable(p_brewery uuid, p_material uuid, p_name text) returns void
language plpgsql stable set search_path = '' as $$
declare turns text;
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
end $$;
revoke all on function private.assert_material_countable(uuid, uuid, text) from public, anon, authenticated, service_role;

-- The preview and the recorded count both run plan_material_count.
do $migration$
declare
  definition text := pg_get_functiondef('private.plan_material_count(uuid,uuid,uuid,jsonb)'::regprocedure);
  material_check text := $old$    if material.id is null then raise exception 'material not found'; end if;$old$;
begin
  if strpos(definition, material_check) = 0 then
    raise exception 'plan_material_count pending brew patch did not match';
  end if;
  execute replace(definition, material_check, material_check || $new$
    perform private.assert_material_countable(p_brewery, material.id, material.name);$new$);
end $migration$;
