-- Check the original decimal inside the row transaction, before numeric(4,2)
-- can round an out-of-range ABV into the allowed range (#2633).
do $migration$
declare
  definition text := pg_get_functiondef('public.import_csv_row(uuid,uuid,integer)'::regprocedure);
  anchor text := $sql$if v_cell.key = 'qty' and v_cell.value::numeric <= 0$sql$;
begin
  if array_length(string_to_array(definition, anchor), 1) <> 2 then
    raise exception 'Expected one quantity check in import_csv_row';
  end if;
  execute replace(definition, anchor, $sql$if v_cell.key = 'abv' and v_cell.value::numeric not between 0 and 99.99 then
          raise exception 'ABV must be a percent from 0 to 99.99';
        end if;
        $sql$ || anchor);
end $migration$;
