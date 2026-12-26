-- In also counts opening stock entered during the period, and no line of the TTB
-- report said so, so the lines that explain In did not add up to it (#2472).
-- openingStock is that line. It explains the report; no existing figure, warning
-- or balance changes, and a filed snapshot keeps the figures it was filed with.
--
-- Copied from: 20261224091400_ttb_report_figures.sql; only openingStock is new.

-- Beer produced: the knockout volume of each current brew turn, on Brewed on.
-- The others: finished-goods movements, on the day the ledger counts them.
-- side follows a reversal's original, so a reversed overage nets out of overage.
create or replace function private.report_form_figures(p_brewery uuid, p_start date, p_end date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'beerProduced', (
      select round(coalesce(sum(record.initial_bbl), 0), 2) from public.brew_records record
      where record.brewery_id = p_brewery and record.brewed_on between p_start and p_end
        and not exists (select 1 from public.brew_records later where later.corrects_id = record.id)),
    'returnedToBrewery', round(coalesce(sum(bbl) filter (where type = 'return_in'), 0), 2),
    'countOverage', round(coalesce(sum(bbl) filter (where type = 'adjustment' and side = 'in'), 0), 2),
    'openingStock', round(coalesce(sum(bbl) filter (where type = 'opening_balance'), 0), 2),
    'countShortage', round(coalesce(-sum(bbl) filter (where type = 'adjustment' and side = 'out'), 0), 2))
  from private.report_movements(p_brewery, p_end) where d >= p_start
$$;
revoke all on function private.report_form_figures(uuid, date, date) from public, anon, authenticated, service_role;
