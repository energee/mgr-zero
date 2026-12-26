-- Two dates still used the database's day (UTC) instead of the brewery's, so they
-- were a day ahead every evening in the United States:
--   * the portal's "the latest on" date for a suggested order;
--   * the "is not registered in" warning when a sample or festival removal is previewed.
do $migration$
declare
  v_edit record;
  v_definition text;
begin
  for v_edit in select * from (values
    ('private.suggested_order(uuid,uuid)'::regprocedure,
      'max(w.ordered_at)::date as last_on',
      '(max(w.ordered_at) at time zone (select timezone from public.breweries where id = p_brewery))::date as last_on'),
    ('private.inventory_movement_proposal(uuid,uuid,uuid,uuid,numeric,public.movement_type,uuid,text,text,uuid,boolean)'::regprocedure,
      '(v_registration->>''approved_on'')::date>current_date',
      '(v_registration->>''approved_on'')::date>private.brewery_today(p_brewery)'),
    ('private.inventory_movement_proposal(uuid,uuid,uuid,uuid,numeric,public.movement_type,uuid,text,text,uuid,boolean)'::regprocedure,
      '(v_registration->>''expires_on'')::date<current_date',
      '(v_registration->>''expires_on'')::date<private.brewery_today(p_brewery)')
  ) as edits(target, old_text, new_text) loop
    v_definition := pg_get_functiondef(v_edit.target);
    if array_length(string_to_array(v_definition, v_edit.old_text), 1) <> 2 then
      raise exception '% does not contain the expected date exactly once: %', v_edit.target, v_edit.old_text;
    end if;
    execute replace(v_definition, v_edit.old_text, v_edit.new_text);
  end loop;
end $migration$;
