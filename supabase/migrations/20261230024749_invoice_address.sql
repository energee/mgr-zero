-- The address printed under the brewery's name on invoices and credit memos, set in Settings.
-- It is its own column because the portal's tax quote reads locations.address as the place beer ships from.
alter table public.breweries add column invoice_address text check (char_length(invoice_address) <= 300);
comment on column public.breweries.invoice_address is 'staff-only; never add it to portal_brewery';

-- update_brewery gains p_invoice_address, by editing the installed text so that every other rule in it stays.
-- Like the phone, null keeps the saved address and a blank clears it. The request record names the address only
-- when one is sent, so a request made before this migration still replays.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.update_brewery(uuid,text,text,text,text,integer,uuid)'::regprocedure);
  v_edit record;
begin
  for v_edit in select * from (values
    ('parameter', 'p_request_id uuid)', 'p_request_id uuid, p_invoice_address text default null)'),
    ('request record', $old$'hours', p_reading_due_hours)$old$, $new$'hours', p_reading_due_hours)
      || case when p_invoice_address is null then '{}'::jsonb else jsonb_build_object('invoice_address', p_invoice_address) end$new$),
    ('saved value', $old$coalesce(p_reading_due_hours, fermentation_reading_due_hours)$old$, $new$coalesce(p_reading_due_hours, fermentation_reading_due_hours),
    invoice_address = nullif(btrim(coalesce(p_invoice_address, invoice_address), E' \t\r\n'), '')$new$)
  ) as edits(part, old_text, new_text) loop
    if array_length(string_to_array(v_definition, v_edit.old_text), 1) <> 2 then
      raise exception 'Expected exactly one place for the invoice address in update_brewery: %', v_edit.part;
    end if;
    v_definition := replace(v_definition, v_edit.old_text, v_edit.new_text);
  end loop;
  execute v_definition;
end $migration$;
drop function public.update_brewery(uuid, text, text, text, text, integer, uuid);
revoke all on function public.update_brewery(uuid, text, text, text, text, integer, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.update_brewery(uuid, text, text, text, text, integer, uuid, text) to authenticated;
