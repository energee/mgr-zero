-- A filing recomputed the figures at the moment of Save, so it could record
-- figures nobody reviewed or filed (#2738). A generated report now carries a
-- version of its figures, and a filing that names one is refused when they have
-- changed since. The filed snapshot itself is unchanged and still never rewritten.

-- The same figures always give the same version: jsonb keeps one key order, and
-- the report lists its transactions in one fixed order.
create function private.report_version(p_figures jsonb)
returns text language sql immutable set search_path = '' as $$
  select md5(p_figures::text)
$$;
revoke all on function private.report_version(jsonb) from public, anon, authenticated, service_role;

-- Copied from 20261014100100; only version is new.
create or replace function public.generate_compliance_report(p_brewery uuid, p_jurisdiction text, p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_report jsonb;
begin
  perform private.assert_staff_read(p_brewery, array['admin','sales']::public.staff_role[]);
  perform private.assert_period_after_books_opened(p_brewery, p_start);
  v_report := private.generate_compliance_report(p_brewery, p_jurisdiction, p_start, p_end);
  return v_report || jsonb_build_object('version', private.report_version(v_report->'figures'));
end $$;

-- Copied from the function in the database, which 20261223044141 last patched
-- with the pending packaging check; only p_expected_version is new. A new
-- argument needs a new signature, so the old one is dropped.
drop function public.file_compliance_report(uuid, text, date, date, text, uuid);
create function public.file_compliance_report(
  p_brewery uuid, p_jurisdiction text, p_start date, p_end date, p_note text, p_request_id uuid,
  p_expected_version text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_report jsonb; v_row public.report_filings;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  -- strip_nulls: a request without a version keeps the identity it had before versions existed.
  v_replay := private.claim_command_request(p_brewery, 'file_compliance_report', p_request_id,
    jsonb_build_object('jurisdiction', p_jurisdiction, 'start', p_start, 'end', p_end, 'note', p_note)
      || jsonb_strip_nulls(jsonb_build_object('expected_version', p_expected_version)));
  if v_replay is not null then return v_replay; end if;
  perform private.lock_cellar_workflow(p_brewery);
  if exists (select 1 from public.vessel_occupancies
    where brewery_id = p_brewery and packaging_pending_on <= p_end) then
    raise exception 'packaging reconciliation is pending on or before this period end; reconcile its packaging before filing';
  end if;
  perform private.assert_period_after_books_opened(p_brewery, p_start);
  if p_jurisdiction = 'TTB' and not (
      p_end = (p_start + interval '1 month - 1 day')::date and p_start = date_trunc('month', p_start)::date
      or p_end = (p_start + interval '3 months - 1 day')::date and p_start = date_trunc('quarter', p_start)::date
      or p_end = (p_start + interval '1 year - 1 day')::date and p_start = date_trunc('year', p_start)::date) then
    raise exception 'a TTB filing covers one calendar month, quarter, or year';
  end if;
  v_report := private.generate_compliance_report(p_brewery, p_jurisdiction, p_start, p_end);
  if not (v_report->'figures'->>'balances')::boolean then
    raise exception 'the report does not balance: %', array_to_string(array(select jsonb_array_elements_text(v_report->'warnings')), '; ');
  end if;
  if p_end >= (select (now() at time zone timezone)::date from public.breweries where id = p_brewery) then
    raise exception 'the period has not ended yet; file it once it is over';
  end if;
  if p_expected_version <> private.report_version(v_report->'figures') then
    raise exception 'the figures for this period changed after you opened it; review them again before saving' using errcode = 'MG409';
  end if;
  begin
    insert into public.report_filings (brewery_id, jurisdiction, period_start, period_end, figures, filed_at, filed_by, note)
      values (p_brewery, p_jurisdiction, p_start, p_end, v_report->'figures', now(), auth.uid(), p_note) returning * into v_row;
  exception when unique_violation or exclusion_violation then
    raise exception 'this period is already filed' using errcode = 'MG409';
  end;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.file_compliance_report(uuid, text, date, date, text, uuid, text) from public, anon;
grant execute on function public.file_compliance_report(uuid, text, date, date, text, uuid, text) to authenticated, service_role;
