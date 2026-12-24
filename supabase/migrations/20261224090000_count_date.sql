-- Date a finished-goods count the day it was taken: record_inventory_movement
-- takes p_counted_on, for an adjustment only. A Dec 31 count typed in on Jan 2
-- then lands in the old quarter. created_at stays the moment it was entered.
-- Left out, nothing changes.

comment on column public.inventory_movements.occurred_on is
  'Brewery-local effective date, frozen at insert. Defaults to the local date of created_at; packaging closes use Packaged on, shipments use Shipped on and dated adjustments use Counted on.';

-- Copied from: 20261223080000_actual_ship_date.sql; only the message changed,
-- since a count now shares it.
create or replace function private.assert_stock_held_since(p_brewery uuid, p_sku uuid, p_lot uuid, p_qty numeric, p_since date)
returns void language plpgsql stable set search_path = '' as $$
declare v_day date; v_held numeric;
begin
  select days.day, held.qty into v_day, v_held
  from (
    select p_since as day
    union select occurred_on from public.inventory_movements
      where brewery_id = p_brewery and sku_id = p_sku and lot_id is not distinct from p_lot and occurred_on > p_since
  ) days
  cross join lateral (
    select coalesce(sum(m.qty), 0) as qty from public.inventory_movements m
      where m.brewery_id = p_brewery and m.sku_id = p_sku and m.lot_id is not distinct from p_lot and m.occurred_on <= days.day
  ) held
  order by held.qty, days.day limit 1;
  if v_held < p_qty then
    raise exception '% had only % on hand on %; choose a later date or another lot',
      (select name from public.skus where id = p_sku), pg_catalog.trim_scale(v_held), v_day;
  end if;
end $$;

-- A new argument is a new function, so the old signature goes first.
drop function public.record_inventory_movement(uuid, uuid, uuid, uuid, numeric, public.movement_type, uuid, text, text, uuid, uuid, text, uuid, uuid);

-- Copied from: 20261104010440_brewery_ledger_locks.sql; only the counted day is new.
CREATE FUNCTION public.record_inventory_movement(p_brewery uuid, p_sku uuid, p_location uuid, p_bin uuid, p_qty numeric, p_type movement_type, p_sale_channel uuid, p_dest_state text, p_note text, p_request_id uuid, p_lot uuid DEFAULT NULL::uuid, p_origin text DEFAULT 'ui'::text, p_conversation uuid DEFAULT NULL::uuid, p_preview_token uuid DEFAULT NULL::uuid, p_counted_on date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_replay jsonb; v_row public.inventory_movements; v_tax public.tax_treatment; v_actor uuid; v_input jsonb;
  v_preview private.command_previews; v_current jsonb;
  v_tz text; v_books date; v_today date;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','warehouse']::public.staff_role[]);
  if (p_origin='chat') is distinct from (p_conversation is not null and p_preview_token is not null)
    then raise exception 'chat preview token required'; end if;
  if p_origin not in ('ui','chat') then raise exception 'invalid command origin'; end if;
  if p_origin='chat' and p_type not in ('opening_balance','production_in','adjustment','depletion','return_in','destruction','loss','sample','festival_removal')
    then raise exception 'movement type is not supported in chat'; end if;
  v_input := jsonb_build_object('brewery', p_brewery, 'sku', p_sku, 'location', p_location, 'bin', p_bin, 'qty', p_qty, 'type', p_type, 'sale_channel', p_sale_channel, 'dest_state', p_dest_state, 'note', p_note, 'lot', p_lot)
    -- strip_nulls: a request without p_counted_on keeps the identity it had before p_counted_on existed.
    || jsonb_strip_nulls(jsonb_build_object('counted_on', p_counted_on));
  v_replay := private.claim_command_request(p_brewery, 'record_inventory_movement', p_request_id, v_input,
    p_origin,p_conversation,p_preview_token);
  if v_replay is not null then return v_replay; end if;

  if not exists (select 1 from public.skus where id = p_sku and brewery_id = p_brewery and active) then
    raise exception 'inactive SKU cannot receive a new movement';
  end if;
  if (p_type in ('sample','festival_removal','sale_removal')
      and (p_dest_state is null or p_dest_state !~ '^[A-Z]{2}$'))
     or (p_type not in ('sample','festival_removal','sale_removal') and p_dest_state is not null) then
    raise exception 'classified removals require a two-letter uppercase destination state';
  end if;
  if p_counted_on is not null then
    if p_type <> 'adjustment' then raise exception 'only an adjustment takes a counted day'; end if;
    -- The lock filing a report takes, so a dated count cannot land in a period while it is being filed.
    perform private.lock_cellar_workflow(p_brewery);
    select timezone, books_opened_on into v_tz, v_books from public.breweries where id = p_brewery;
    v_today := (clock_timestamp() at time zone v_tz)::date;
    if p_counted_on > v_today then raise exception 'a count cannot be dated in the future'; end if;
    if p_counted_on < v_books then
      raise exception 'the books opened on %; a count cannot be dated before that', v_books;
    end if;
    if exists (select 1 from public.report_filings
      where brewery_id = p_brewery and filed_at is not null and period_end >= p_counted_on) then
      raise exception 'a report is filed for a period ending on or after %', p_counted_on;
    end if;
  end if;

  if p_origin='chat' then
    select * into v_preview from private.command_previews
      where token=p_preview_token and actor_id=v_actor and brewery_id=p_brewery
        and command_name='record_movement' and rpc_name='record_inventory_movement'
        and canonical_input=v_input and conversation_id=p_conversation;
    if not found then raise exception 'invalid preview token'; end if;
    if v_preview.expires_at<=now() then raise exception 'expired preview token'; end if;
    perform private.lock_ledger(p_brewery, 'inventory_movements');
    v_current:=private.inventory_movement_proposal(p_brewery,p_sku,p_location,p_bin,p_qty,p_type,
      p_sale_channel,p_dest_state,p_note,p_lot,true);
    if v_current->'version' is distinct from v_preview.version
       or v_current->'effects' is distinct from v_preview.effects
       or v_current->'warnings' is distinct from v_preview.warnings then
      raise exception 'preview changed; preview again' using errcode='MG409';
    end if;
    v_tax:=(v_current->'effects'->0->>'taxTreatment')::public.tax_treatment;
  else
    if p_qty is null or p_qty::text in ('NaN','Infinity','-Infinity') or p_qty = 0 or p_qty <> round(p_qty,2) then raise exception 'invalid movement quantity'; end if;
    if p_lot is not null and not exists (select 1 from public.inventory_movements where brewery_id = p_brewery and sku_id = p_sku and lot_id = p_lot)
      then raise exception 'lot does not belong to SKU'; end if;
    if p_qty < 0 then
      perform private.lock_ledger(p_brewery, 'inventory_movements');
      -- #450: the same bin/lot stock check the chat preview applies.
      perform private.assert_movement_stock(p_brewery,p_sku,p_location,p_bin,p_lot,p_qty);
      if p_counted_on < v_today then
        perform private.assert_stock_held_since(p_brewery,p_sku,p_lot,-p_qty,p_counted_on);
      end if;
    end if;
    -- A staff-entered movement has no customer, so the channel default is the
    -- resolved treatment; the composite FK below rejects another brewery's channel.
    if p_sale_channel is not null then
      select tax_treatment into v_tax from public.sale_channels
       where id = p_sale_channel and brewery_id = p_brewery;
    end if;
  end if;
  insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, lot_id, qty, type, sale_channel_id, tax_treatment, dest_state, note, created_by, occurred_on)
    values (p_brewery, p_sku, p_location, p_bin, p_lot, p_qty, p_type, p_sale_channel, v_tax, p_dest_state, p_note, auth.uid(), p_counted_on) returning * into v_row;
  if p_origin='chat' then
    insert into private.chat_messages(conversation_id,brewery_id,actor_id,role,result,request_id)
      values(p_conversation,p_brewery,v_actor,'result',to_jsonb(v_row),p_request_id);
  end if;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $function$;
revoke all on function public.record_inventory_movement(uuid, uuid, uuid, uuid, numeric, public.movement_type, uuid, text, text, uuid, uuid, text, uuid, uuid, date) from public, anon;
grant execute on function public.record_inventory_movement(uuid, uuid, uuid, uuid, numeric, public.movement_type, uuid, text, text, uuid, uuid, text, uuid, uuid, date) to authenticated, service_role;
