-- Add the stock guard to the live generator, preserving later additions such
-- as pending packaging warnings and TTB form figures, all grants and snapshots.
do $migration$
declare
  definition text := pg_get_functiondef('private.generate_compliance_report(uuid,text,date,date)'::regprocedure);
  anchor text := $balance$coalesce((select array_agg(class::text || ' does not balance' order by class) from per_class where b + i - o <> e), '{}')$balance$;
begin
  if array_length(string_to_array(definition, anchor), 1) is distinct from 2 then
    raise exception 'unexpected compliance report';
  end if;
  execute replace(definition, anchor, anchor || $negative$
      || coalesce((select array_agg(class::text || ' has negative stock' order by class)
        from per_class where round(b, 2) < 0 or round(b + i - o, 2) < 0), '{}')$negative$);
end $migration$;
