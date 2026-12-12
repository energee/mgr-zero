-- A recipe linked to a brand is titled by the brand (owner decision,
-- 2026-12-10): a series name like "Pond Series #7" is the alias of its brand,
-- not a second name. The title is worked out on read (recipeTitle in
-- lib/mgr/labels.ts); the recipe's own name becomes optional, an extra
-- description, once it has a brand. Existing names are kept as they are.

alter table public.recipes alter column name drop not null;
-- Unique (brewery_id, name) still holds: nulls never collide.
alter table public.recipes add constraint recipes_brand_or_name
  check (brand_id is not null or nullif(btrim(name), '') is not null);

-- create_recipe: a blank name is stored as none; a recipe without a brand
-- still needs one, refused in words rather than by the check.
create or replace function public.create_recipe(p_brewery uuid, p_brand uuid, p_name text, p_note text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.recipes;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'create_recipe', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'brand', p_brand, 'name', p_name, 'note', p_note));
  if v_replay is not null then return v_replay; end if;
  if p_brand is null and nullif(btrim(p_name), '') is null then raise exception 'a recipe needs a name or a brand'; end if;
  insert into public.recipes (brewery_id, brand_id, name, note)
  values (p_brewery, p_brand, nullif(btrim(p_name), ''), p_note) returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- update_recipe: a branded recipe may drop its name (stored as none).
create or replace function public.update_recipe(p_brewery uuid, p_recipe uuid, p_name text, p_note text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.recipes;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'update_recipe', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'recipe', p_recipe, 'name', p_name, 'note', p_note));
  if v_replay is not null then return v_replay; end if;
  select * into v_row from public.recipes where id = p_recipe and brewery_id = p_brewery for update;
  if v_row.id is null then raise exception 'recipe not found'; end if;
  if v_row.brand_id is null and nullif(btrim(p_name), '') is null then raise exception 'a recipe needs a name or a brand'; end if;
  update public.recipes set name = nullif(btrim(p_name), ''), note = p_note where id = p_recipe returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- set_recipe_brand: clearing the brand of a recipe with no name is refused.
create or replace function public.set_recipe_brand(p_brewery uuid, p_recipe uuid, p_brand uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.recipes;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_recipe_brand', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'recipe', p_recipe, 'brand', p_brand));
  if v_replay is not null then return v_replay; end if;
  if p_brand is not null and not exists (select 1 from public.brands where id = p_brand and brewery_id = p_brewery)
    then raise exception 'brand not found'; end if;
  select * into v_row from public.recipes where id = p_recipe and brewery_id = p_brewery for update;
  if v_row.id is null then raise exception 'recipe not found'; end if;
  if p_brand is null and nullif(btrim(v_row.name), '') is null then raise exception 'a recipe needs a name or a brand'; end if;
  update public.recipes set brand_id = p_brand where id = p_recipe returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;

-- The brew plan also carries the recipe's brand (recipeBrand: name and alias,
-- null without one), so the plan sheet and every brew record frozen from now
-- on title the recipe as the rest of MGR does. The rest is the
-- 20261022120000_brew_pulls.sql body unchanged.
create or replace function private.brew_plan_snapshot(p_batch uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('recipe',r.name,
    'recipeBrand',case when rb.id is null then null else jsonb_build_object('name',rb.name,'alias',rb.alias) end,
    'version',to_jsonb(v),
    'units',jsonb_build_object('temperature','F','beerVolume','bbl','waterVolume','gal','duration','minutes','waterIons','ppm'),
    'sourceWater',to_jsonb(sw),'targetWater',to_jsonb(tw),
    'ingredients',coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object('materialName',m.name,'unit',m.base_uom,'purchaseUomFactor',m.purchase_uom_factor) order by i.sort,i.id)
      from public.recipe_ingredients i join public.materials m on m.id=i.material_id where i.recipe_version_id=v.id),'[]'::jsonb),
    'waterAdditions',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('materialName',m.name,'baseUnit',m.base_uom) order by a.sort,a.id)
      from public.recipe_water_additions a join public.materials m on m.id=a.material_id where a.recipe_version_id=v.id),'[]'::jsonb))
  from public.batches b left join public.recipe_versions v on v.id=b.recipe_version_id
  left join public.recipes r on r.id=v.recipe_id left join public.brands rb on rb.id=r.brand_id
  left join public.water_profiles sw on sw.id=v.source_water_profile_id
  left join public.water_profiles tw on tw.id=v.target_water_profile_id where b.id=p_batch;
$$;
