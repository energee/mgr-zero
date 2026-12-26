-- Brewery details does not show the reading-overdue hours, but had to send back the
-- value it loaded. A change saved in Production defaults meanwhile was undone.
-- update_brewery now keeps the saved hours when it is sent none.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.update_brewery(uuid,text,text,text,text,integer,uuid)'::regprocedure);
  v_old text := 'fermentation_reading_due_hours = p_reading_due_hours';
begin
  if array_length(string_to_array(v_definition, v_old), 1) <> 2 then
    raise exception 'update_brewery does not set the reading hours exactly once';
  end if;
  execute replace(v_definition, v_old,
    'fermentation_reading_due_hours = coalesce(p_reading_due_hours, fermentation_reading_due_hours)');
end $migration$;
