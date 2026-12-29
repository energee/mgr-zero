-- The address printed under the brewery's name on invoices and credit memos, set in Settings.
-- It is its own column because the portal's tax quote reads locations.address as the place beer ships from.
alter table public.breweries add column invoice_address text check (char_length(invoice_address) <= 300);
comment on column public.breweries.invoice_address is 'staff-only; never add it to portal_brewery';

-- Copied from 20261030002000_ledger_compliance_integrity.sql, with the reading hours kept as in
-- 20261225150000_brewery_details_keep_reading_hours.sql; only p_invoice_address is new.
-- Null keeps the saved address and an empty one clears it.
drop function public.update_brewery(uuid, text, text, text, text, int, uuid);
create function public.update_brewery(
  p_brewery uuid, p_name text, p_timezone text, p_ttb_registry_no text,
  p_customer_phone text, p_reading_due_hours int, p_request_id uuid, p_invoice_address text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.breweries; v_timezone text;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'update_brewery', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'name', p_name, 'timezone', p_timezone, 'ttb', p_ttb_registry_no,
      'phone', p_customer_phone, 'hours', p_reading_due_hours)
      || case when p_invoice_address is null then '{}'::jsonb else jsonb_build_object('invoice_address', p_invoice_address) end);
  if v_replay is not null then return v_replay; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'unknown timezone %', p_timezone using errcode = 'P0001';
  end if;
  perform private.lock_cellar_workflow(p_brewery);
  select timezone into v_timezone from public.breweries where id = p_brewery;
  if p_timezone is distinct from v_timezone and exists (
    select 1 from public.report_filings where brewery_id = p_brewery and filed_at is not null
  ) then
    raise exception 'timezone cannot change after a report is filed; keep the saved timezone and consult your compliance owner about a correction';
  end if;
  update public.breweries set name = p_name, timezone = p_timezone, ttb_registry_no = p_ttb_registry_no,
    customer_phone = p_customer_phone, fermentation_reading_due_hours = coalesce(p_reading_due_hours, fermentation_reading_due_hours),
    invoice_address = case when p_invoice_address is null then invoice_address else nullif(p_invoice_address, '') end
    where id = p_brewery returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.update_brewery(uuid, text, text, text, text, int, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.update_brewery(uuid, text, text, text, text, int, uuid, text) to authenticated;
