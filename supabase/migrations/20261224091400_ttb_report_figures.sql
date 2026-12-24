-- Four lines of the TTB report that MGR already records but did not show: beer
-- produced, beer returned to the brewery, and count overage and shortage. Staff
-- had to add up brew days by hand, and the rest were mixed into In and Out.
--
-- Each is a direct sum over the period, on the date the source row counts on.
-- They explain the report; no existing figure, warning or balance changes.

-- Beer produced: the knockout volume of each current brew turn, on Brewed on.
-- The other three: finished-goods movements, on the day the ledger counts them.
-- side follows a reversal's original, so a reversed overage nets out of overage.
create function private.report_form_figures(p_brewery uuid, p_start date, p_end date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'beerProduced', (
      select round(coalesce(sum(record.initial_bbl), 0), 2) from public.brew_records record
      where record.brewery_id = p_brewery and record.brewed_on between p_start and p_end
        and not exists (select 1 from public.brew_records later where later.corrects_id = record.id)),
    'returnedToBrewery', round(coalesce(sum(bbl) filter (where type = 'return_in'), 0), 2),
    'countOverage', round(coalesce(sum(bbl) filter (where type = 'adjustment' and side = 'in'), 0), 2),
    'countShortage', round(coalesce(-sum(bbl) filter (where type = 'adjustment' and side = 'out'), 0), 2))
  from private.report_movements(p_brewery, p_end) where d >= p_start
$$;
revoke all on function private.report_form_figures(uuid, date, date) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('private.generate_compliance_report(uuid,text,date,date)'::regprocedure);
  anchor text := '''balances'', cardinality(v_warnings) = 0)';
begin
  if array_length(string_to_array(definition, anchor), 1) is distinct from 2 then
    raise exception 'unexpected compliance report';
  end if;
  execute replace(definition, anchor, anchor || ' || private.report_form_figures(p_brewery, p_start, p_end)');
end $migration$;
