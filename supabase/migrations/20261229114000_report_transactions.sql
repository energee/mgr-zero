-- One download of every transaction behind a compliance report, each with the
-- report line it counts on (#2527).
--
-- The rule that puts a row on a line was written inside the report's sums. It
-- moves into the two reads every report is built on, as a new column, line, so
-- the report and the download cannot disagree. A line is named by its key in the
-- report's figures: packaged, returnedToBrewery, countOverage, openingStock,
-- countShortage, or one key of removals. No figure changes.

-- Copied from: 20261014100100_report_books_opened_on.sql; only line is new. It is
-- null for a move inside the brewery and for a type the report has no column for.
drop function private.report_movements(uuid, date);
create function private.report_movements(p_brewery uuid, p_end date)
returns table (class public.package_type, bbl numeric, type public.movement_type, tax_treatment public.tax_treatment,
  dest_state text, d date, side text, id uuid, original_id uuid, line text)
language sql stable set search_path = '' as $$
  select m.package_type, m.bbl, m.type, m.tax_treatment, m.dest_state, m.occurred_on, sides.side,
    m.id, coalesce(m.source_movement_id, m.compensates_id, m.correction_source_id),
    case
      when m.type = 'production_in' then 'packaged'
      when m.type = 'return_in' then 'returnedToBrewery'
      when m.type = 'opening_balance' then 'openingStock'
      when m.type = 'adjustment' then case sides.side when 'in' then 'countOverage' else 'countShortage' end
      when m.type in ('sale_removal', 'depletion') then m.tax_treatment::text
      when sides.side = 'out' then m.type::text
    end
  from public.breweries b
  join public.inventory_movements m on m.brewery_id = b.id
    and m.occurred_on <= p_end
    and m.occurred_on >= coalesce(b.books_opened_on, '-infinity'::date)
  left join public.inventory_movements original on original.id = m.compensates_id and original.brewery_id = m.brewery_id
  cross join lateral (select case m.type
      when 'production_in' then 'in' when 'return_in' then 'in' when 'opening_balance' then 'in'
      when 'adjustment' then case when coalesce(original.bbl, m.bbl) > 0 then 'in' else 'out' end
      when 'sale_removal' then 'out' when 'depletion' then 'out' when 'destruction' then 'out'
      when 'loss' then 'out' when 'sample' then 'out' when 'festival_removal' then 'out'
      when 'taproom_transfer' then 'transfer' when 'location_transfer' then 'transfer' when 'repack' then 'transfer'
    end as side) sides
  where b.id = p_brewery
$$;
revoke all on function private.report_movements(uuid, date) from public, anon, authenticated;

-- Copied from: 20261215023000_complete_batch_on_day.sql; only line is new.
drop function private.report_cellar_removals(uuid, date, date);
create function private.report_cellar_removals(p_brewery uuid, p_start date, p_end date)
returns table (id uuid, removal_class text, tax_treatment text, dest_state text, d date, bbl numeric, line text)
language sql stable set search_path = '' as $$
  select a.id, a.removal_class::text, a.tax_treatment::text, a.dest_state,
    coalesce(a.occurred_on, (a.created_at at time zone b.timezone)::date), a.bbl,
    case when a.removal_class = 'taproom' then a.tax_treatment::text else a.removal_class::text end
  from public.breweries b
  join public.volume_adjustments a on a.brewery_id = b.id
    and (a.occurred_on between p_start and p_end
      or a.occurred_on is null
        and a.created_at >= (p_start::timestamp at time zone b.timezone)
        and a.created_at < ((p_end + 1)::timestamp at time zone b.timezone))
  where b.id = p_brewery and a.removal_class is not null
$$;
revoke all on function private.report_cellar_removals(uuid, date, date) from public, anon, authenticated;

-- Part of generate_compliance_report's figures. Copied from:
-- 20261225160010_report_opening_stock.sql; only the ledger sums change, to go by line.
-- Beer produced: the knockout volume of each current brew turn, on Brewed on.
-- The others: finished-goods movements, on the day the ledger counts them.
create or replace function private.report_form_figures(p_brewery uuid, p_start date, p_end date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'beerProduced', (
      select round(coalesce(sum(record.initial_bbl), 0), 2) from public.brew_records record
      where record.brewery_id = p_brewery and record.brewed_on between p_start and p_end
        and not exists (select 1 from public.brew_records later where later.corrects_id = record.id)),
    'returnedToBrewery', round(coalesce(sum(bbl) filter (where line = 'returnedToBrewery'), 0), 2),
    'countOverage', round(coalesce(sum(bbl) filter (where line = 'countOverage'), 0), 2),
    'openingStock', round(coalesce(sum(bbl) filter (where line = 'openingStock'), 0), 2),
    'countShortage', round(coalesce(-sum(bbl) filter (where line = 'countShortage'), 0), 2))
  from private.report_movements(p_brewery, p_end) where d >= p_start
$$;

-- The report's own three copies of the rule read the column instead. Its removal
-- sum already keeps only beer out that is not an adjustment, and each of those
-- rows has the same line there as before.
do $migration$
declare
  definition text := pg_get_functiondef('private.generate_compliance_report(uuid,text,date,date)'::regprocedure);
  edit record;
begin
  for edit in select * from (values
    ($old$case when type in ('sale_removal', 'depletion') then tax_treatment::text else type::text end as k$old$, 'line as k'),
    ($old$case when removal_class = 'taproom' then tax_treatment else removal_class end, -sum(bbl)$old$, 'line, -sum(bbl)'),
    ($old$type = 'production_in'$old$, $new$line = 'packaged'$new$)
  ) as edits(old_text, new_text)
  loop
    if array_length(string_to_array(definition, edit.old_text), 1) is distinct from 2 then
      raise exception 'unexpected compliance report';
    end if;
    definition := replace(definition, edit.old_text, edit.new_text);
  end loop;
  execute definition;
end $migration$;

-- Every row the report counts in the period, with the names a person reads. qty
-- and bbl carry the report's sign: beer out is positive and its reversal negative.
-- It returns the figures from the same moment, and the filed ones when this exact
-- period is filed, so the file can say where its rows and the report differ.
-- One jsonb value, so the API's row limit cannot cut a long period short.
create function public.list_compliance_transactions(p_brewery uuid, p_jurisdiction text, p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery, array['admin']::public.staff_role[]);
  perform private.assert_period_after_books_opened(p_brewery, p_start);
  return jsonb_build_object(
    'figures', (private.generate_compliance_report(p_brewery, p_jurisdiction, p_start, p_end)->'figures') - 'stateTransactions',
    'filedFigures', (select figures - 'stateTransactions' from public.report_filings
      where brewery_id = p_brewery and jurisdiction = p_jurisdiction and period_start = p_start and period_end = p_end),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
        'countsOn', entry.d, 'line', entry.line, 'class', entry.class, 'side', entry.side, 'type', entry.type,
        'beer', entry.beer, 'package', entry.package, 'qty', entry.qty * entry.sign, 'bbl', entry.bbl * entry.sign,
        'state', entry.dest_state, 'ref', entry.ref, 'originalRef', entry.original_ref, 'batchNo', entry.batch_no)
        order by entry.d, entry.created_at, entry.id), '[]'::jsonb)
      from (
        select r.d, r.line, r.class::text, r.side, r.type::text, brand.name as beer, format.name as package, m.qty, r.bbl,
          case r.side when 'out' then -1 else 1 end as sign, r.dest_state, m.ref, original.ref as original_ref,
          null::bigint as batch_no, m.created_at, r.id
        from private.report_movements(p_brewery, p_end) r
        join public.inventory_movements m on m.id = r.id
        join public.skus sku on sku.id = m.sku_id
        join public.brands brand on brand.id = sku.brand_id
        join public.formats format on format.id = sku.format_id
        left join public.inventory_movements original on original.id = r.original_id
        where r.d >= p_start
        union all
        select c.d, c.line, 'cellar', 'out', c.removal_class, brand.name, null, null, c.bbl,
          -1, c.dest_state, null, null, batch.batch_no, a.created_at, c.id
        from private.report_cellar_removals(p_brewery, p_start, p_end) c
        join public.volume_adjustments a on a.id = c.id
        join public.vessel_occupancies occupancy on occupancy.id = a.occupancy_id
        join public.batches batch on batch.id = occupancy.batch_id
        left join public.brands brand on brand.id = batch.intended_brand_id
      ) entry));
end $$;
revoke all on function public.list_compliance_transactions(uuid, text, date, date) from public, anon;
grant execute on function public.list_compliance_transactions(uuid, text, date, date) to authenticated;
