-- A mistyped sample, destruction, festival removal or depletion can be reversed
-- like a mistyped adjustment or loss: the original stays, and one linked entry
-- puts the same quantity and barrels back in the same bin and lot.
--
-- Only entries typed on Record movement qualify. A removal a document or a
-- taproom count wrote carries that document's id in ref, and is still refused.
--
-- The report already nets a reversal out of the original's removal class, on the
-- day the reversal is saved. That is the existing rule for losses and corrected
-- taproom counts, so no report function changes and a filed snapshot stays as filed.

alter table public.inventory_movements drop constraint removal_shape;
-- Copied from: 20261030032500_packaging_output_corrections.sql; destruction,
-- sample and festival_removal gain the exception depletion and loss had.
alter table public.inventory_movements add constraint removal_shape check (
  (dest_country is null or type = 'sale_removal') and
  case type
    when 'sale_removal' then qty < 0 and sale_channel_id is not null and tax_treatment is not null
      and num_nonnulls(dest_state, dest_country) = 1 and (dest_country is null or tax_treatment = 'export')
    when 'depletion'    then (qty < 0 or compensates_id is not null) and sale_channel_id is not null and dest_state is null and tax_treatment is not null
    when 'destruction'      then (qty < 0 or compensates_id is not null) and sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'loss'             then (qty < 0 or compensates_id is not null) and sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'sample'           then (qty < 0 or compensates_id is not null) and dest_state is not null
    when 'festival_removal' then (qty < 0 or compensates_id is not null) and dest_state is not null
    when 'opening_balance'  then qty > 0 and sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'production_in'    then (qty > 0 or compensates_id is not null) and sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'return_in'        then qty > 0 and sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'adjustment'       then sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'taproom_transfer' then sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'location_transfer' then sale_channel_id is null and dest_state is null and tax_treatment is null
    when 'repack'           then sale_channel_id is null and dest_state is null and tax_treatment is null
    else true
  end);

-- Three functions list the types that can be reversed. Each body changes in one place.
do $migration$
declare
  patch record; definition text;
begin
  for patch in select * from (values
    -- The trigger that admits a reversal. A count's depletion has a ref and keeps its own branch.
    ('public.enforce_bbl_integrity()',
     'if original.type in (''adjustment'',''loss'') then',
     'if original.type in (''adjustment'',''loss'',''destruction'',''sample'',''festival_removal'')
       or (original.type = ''depletion'' and original.ref is null) then'),
    ('public.reverse_inventory_movement(uuid,uuid,text,uuid)',
     'original.type not in (''adjustment'',''loss'')',
     'original.type not in (''adjustment'',''loss'',''depletion'',''destruction'',''sample'',''festival_removal'')'),
    ('public.reverse_inventory_movement(uuid,uuid,text,uuid)',
     'only standalone adjustment and loss movements can be reversed',
     'only a standalone adjustment, loss, depletion, destruction, sample or festival removal can be reversed'),
    -- Ask MGR's preview names the command that corrects the entry.
    ('private.inventory_movement_proposal(uuid,uuid,uuid,uuid,numeric,public.movement_type,uuid,text,text,uuid,boolean)',
     'when p_type in (''adjustment'',''loss'') then ''reverse_inventory_movement''',
     'when p_type in (''adjustment'',''loss'',''depletion'',''destruction'',''sample'',''festival_removal'') then ''reverse_inventory_movement''')
  ) as patches(function_name, old_text, new_text)
  loop
    definition := pg_get_functiondef(patch.function_name::regprocedure);
    if array_length(string_to_array(definition, patch.old_text), 1) is distinct from 2 then
      raise exception 'unexpected definition of %', patch.function_name;
    end if;
    execute replace(definition, patch.old_text, patch.new_text);
  end loop;
end $migration$;
