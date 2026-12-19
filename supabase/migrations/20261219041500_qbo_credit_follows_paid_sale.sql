-- A credit memo follows its sale. One whose sale has payments recorded in MGR is not sent to
-- QuickBooks, and a sale whose credit memo was sent takes no payment in MGR.
-- start_qbo_push is copied from 20261218171730_qbo_shared_invoices.sql; only the credited-sale lock and refusal are new.
create or replace function public.start_qbo_push(p_brewery uuid, p_invoice uuid, p_new_attempt_reason text, p_request_id uuid,
  p_sales_tax jsonb default null, p_preview boolean default false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv public.invoices; v_conn public.qbo_connections; v_customer public.customers;
  v_push public.qbo_pushes; v_previous public.qbo_pushes; v_ship public.ship_tos;
  v_replay jsonb; v_result jsonb; v_lines jsonb; v_snapshot_lines jsonb;
  v_body jsonb; v_address jsonb; v_email text; v_key uuid; v_reason text;
  v_original_tax jsonb; v_original_address jsonb; v_original_customer text;
  v_invalid boolean; v_beer boolean; v_fee boolean; v_missing_deposit boolean; v_tax_input jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  if p_new_attempt_reason is not null and p_new_attempt_reason not in ('corrected','remote_deleted') then raise exception 'invalid QuickBooks attempt reason'; end if;

  -- A preview shares the eligibility and mapping checks but never claims a
  -- request ID, creates an attempt or changes who owns the invoice balance.
  if p_preview is not true then
    v_replay:=private.claim_command_request(p_brewery,'push_invoice_to_qbo',p_request_id,
      jsonb_strip_nulls(jsonb_build_object('invoiceId',p_invoice,'newAttemptReason',p_new_attempt_reason,'salesTax',p_sales_tax)));
  end if;
  -- Replay of a push that already finished: return its outcome, before any refusal.
  if v_replay is not null then
    select * into v_push from public.qbo_pushes
      where id=nullif(v_replay->>'pushId','')::uuid and brewery_id=p_brewery and invoice_id=p_invoice for update;
    if found and v_push.status<>'pending' then
      return jsonb_strip_nulls(jsonb_build_object('pushId',v_push.id,'status',v_push.status,
        'remoteId',v_push.qbo_entity_id,'error',v_push.error,'alreadyFinished',true));
    end if;
  end if;

  select * into v_conn from public.qbo_connections where brewery_id=p_brewery and state='connected' for share;
  if not found then raise exception 'QuickBooks connection required'; end if;
  select * into v_inv from public.invoices where id=p_invoice and brewery_id=p_brewery for update;
  if not found then raise exception 'invoice not found'; end if;
  if v_inv.written_off_at is not null then raise exception 'written-off invoice cannot be pushed'; end if;
  if v_inv.qbo_sync_status = 'not_synced' then raise exception 'historical invoices are not sent to QuickBooks'; end if;
  if exists (select 1 from public.invoice_payments p where p.invoice_id=p_invoice and p.brewery_id=p_brewery
      and not exists (select 1 from public.invoice_payment_voids v where v.payment_id=p.id and v.brewery_id=p.brewery_id))
    then raise exception 'payments for this invoice are recorded in MGR, so it is not sent to QuickBooks'; end if;  -- voided payments do not block
  -- The command result may predate the tax read. Only the push row knows the final bytes.
  if v_replay is not null then
    if v_push.id is null then return v_replay; end if;
  else
    select * into v_push from public.qbo_pushes where invoice_id=p_invoice and brewery_id=p_brewery and status='pending';
  end if;
  if v_push.id is not null then
    if p_preview then raise exception 'QuickBooks push already started; retry the saved request' using errcode='MG409'; end if;
    if v_push.connection_id<>v_conn.id or v_push.realm_id<>v_conn.realm_id then
      raise exception 'QuickBooks connection changed; pending push remains frozen and cannot be retargeted' using errcode='MG409';
    end if;
    v_result:=jsonb_build_object('pushId',v_push.id,
      'providerRequestId',case when v_push.local_snapshot->>'taxInput' is null then v_push.provider_request_id end,
      'finishRequestId',v_push.finish_request_id,'requestBody',v_push.request_body,'entityType',v_push.entity_type,
      'realmId',v_push.realm_id,'connectionId',v_push.connection_id,'status',v_push.status,
      'taxInput',v_push.local_snapshot->'taxInput');
    if v_replay is not null then return v_result; end if;
    return private.complete_command_request(p_request_id,v_result);
  end if;

  select * into v_previous from public.qbo_pushes where invoice_id=p_invoice order by created_at desc,id desc limit 1;
  if p_new_attempt_reason='corrected' and (v_previous.id is null or v_previous.status<>'push_failed') then
    raise exception 'a corrected QuickBooks attempt requires a definitive rejected push';
  elsif p_new_attempt_reason='remote_deleted' and (v_inv.qbo_invoice_id is null or v_inv.qbo_remote_state<>'deleted') then
    raise exception 'deleted QuickBooks document recreation is not available';
  elsif p_new_attempt_reason is null and v_previous.status='push_failed' then
    raise exception 'choose corrected after fixing the QuickBooks mapping';
  elsif p_new_attempt_reason is null and v_inv.qbo_invoice_id is not null then
    if p_preview then raise exception 'Invoice already pushed to QuickBooks' using errcode='MG409'; end if;
    v_result:=jsonb_build_object('status','pushed','remoteId',v_inv.qbo_invoice_id,'alreadyPushed',true);
    return private.complete_command_request(p_request_id,v_result);
  end if;

  -- QuickBooks never receives a sale with payments recorded in MGR. Its credit
  -- stays in MGR too, or QuickBooks would credit the customer for a sale it never billed.
  -- Checked only for a new attempt: a pending one may already be in QuickBooks and must stay retryable.
  if v_inv.kind='credit_memo' then
    -- Lock before checking: record_invoice_payment holds the sale's row for update, so this waits
    -- for a payment in flight and the check below then sees it.
    perform 1 from public.invoices sale where sale.brewery_id=p_brewery and sale.id in (
        select original.invoice_id from public.invoice_lines credit
        join public.invoice_lines original on original.id=credit.credited_invoice_line_id and original.brewery_id=credit.brewery_id
        where credit.invoice_id=p_invoice and credit.brewery_id=p_brewery)
      for share;
    if exists (
        select 1 from public.invoice_lines credit
        join public.invoice_lines original on original.id=credit.credited_invoice_line_id and original.brewery_id=credit.brewery_id
        join public.invoice_payments p on p.invoice_id=original.invoice_id and p.brewery_id=original.brewery_id
        where credit.invoice_id=p_invoice and credit.brewery_id=p_brewery
          and not exists (select 1 from public.invoice_payment_voids v where v.payment_id=p.id and v.brewery_id=p.brewery_id))
      then raise exception 'payments for the credited sale are recorded in MGR, so this credit is not sent to QuickBooks'; end if;
  end if;
  select * into v_customer from public.customers where id=v_inv.customer_id and brewery_id=p_brewery;
  if nullif(v_customer.qbo_customer_id,'') is null or v_customer.qbo_realm_id is distinct from v_conn.realm_id then
    raise exception 'QuickBooks customer mapping required';
  end if;
  select st.* into v_ship from public.shipments sh
    join public.orders o on o.id=sh.order_id and o.brewery_id=sh.brewery_id
    join public.ship_tos st on st.id=o.ship_to_id and st.brewery_id=o.brewery_id
    where sh.id=v_inv.shipment_id and sh.brewery_id=p_brewery;
  if not found then
    select * into v_ship from public.ship_tos where customer_id=v_inv.customer_id and brewery_id=p_brewery and is_default limit 1;
  end if;
  if v_ship.id is not null then
    v_address:=jsonb_strip_nulls(jsonb_build_object('Line1',v_ship.address1,'Line2',v_ship.address2,
      'City',v_ship.city,'CountrySubDivisionCode',v_ship.state,'PostalCode',v_ship.zip,'Country',v_ship.country));
  end if;
  select min(u.email::text) into v_email from public.customer_users cu join auth.users u on u.id=cu.user_id
    where cu.customer_id=v_inv.customer_id;

  with resolved as (
    select il.*, case il.kind
      when 'sku' then v_conn.qbo_beer_sales_item_id
      when 'one_way_keg_fee' then v_conn.qbo_one_way_fee_item_id
      else v_conn.qbo_deposit_item_id end as item_id
    from public.invoice_lines il where il.invoice_id=p_invoice and il.brewery_id=p_brewery
  )
  select bool_or(
      (v_inv.kind='invoice' and (il.kind not in ('sku','keg_deposit','one_way_keg_fee') or il.qty<=0 or il.unit_price_cents<0 or il.amount_cents<0))
      or (v_inv.kind='credit_memo' and (il.kind not in ('sku','keg_deposit_refund','one_way_keg_fee') or il.qty>=0 or il.unit_price_cents<0 or il.amount_cents>=0))),
    bool_or(il.kind='sku'), bool_or(il.kind='one_way_keg_fee'),
    bool_or(il.kind in ('keg_deposit','keg_deposit_refund') and il.item_id is null),
    jsonb_agg(jsonb_build_object(
      'Amount',round(abs(il.amount_cents::numeric)/100,2), 'Description',il.description,
      'DetailType','SalesItemLineDetail', 'SalesItemLineDetail',jsonb_build_object(
        'ItemRef',jsonb_build_object('value',il.item_id), 'TaxCodeRef',jsonb_build_object('value','NON'),
        'Qty',abs(il.qty), 'UnitPrice',round(il.unit_price_cents::numeric/100,2))) order by il.id),
    jsonb_agg(jsonb_build_object('id',il.id,'kind',il.kind,'skuId',il.sku_id,'qty',il.qty,
      'unitPriceCents',il.unit_price_cents,'amountCents',il.amount_cents,'qboItemId',il.item_id) order by il.id)
    into v_invalid,v_beer,v_fee,v_missing_deposit,v_lines,v_snapshot_lines
  from resolved il;
  if v_lines is null then raise exception 'invoice lines required'; end if;
  if v_invalid then raise exception 'QuickBooks does not support this invoice line shape'; end if;
  if v_missing_deposit then raise exception 'QuickBooks deposit item mapping required'; end if;
  if v_fee and v_conn.qbo_one_way_fee_item_id is null then raise exception 'map the one-way keg fee item'; end if;
  if v_beer and v_conn.qbo_beer_sales_item_id is null then raise exception 'Ask an Admin to map Beer Sales in Accounting.'; end if;

  if v_beer or v_fee then
    v_tax_input:=jsonb_strip_nulls(jsonb_build_object('customerId',v_customer.qbo_customer_id,
      'beerItemId',case when v_beer then v_conn.qbo_beer_sales_item_id end,
      'feeItemId',case when v_fee then v_conn.qbo_one_way_fee_item_id end));
  end if;

  -- A return reverses the sale's exemption, item treatment and jurisdiction, even
  -- if the customer or item was edited since. Older sales have no saved tax decision.
  if v_inv.kind='credit_memo' and (v_beer or v_fee) then
    select p.local_snapshot->'tax', p.request_body::jsonb->'ShipAddr', p.local_snapshot#>>'{invoice,qboCustomerId}'
      into v_original_tax,v_original_address,v_original_customer
    from public.invoice_lines credit
    join public.invoice_lines original on original.id=credit.credited_invoice_line_id and original.brewery_id=credit.brewery_id
    join public.invoices sale on sale.id=original.invoice_id and sale.brewery_id=original.brewery_id
    join public.qbo_pushes p on p.invoice_id=sale.id and p.brewery_id=sale.brewery_id and p.qbo_entity_id=sale.qbo_invoice_id
    where credit.invoice_id=p_invoice and credit.brewery_id=p_brewery and p.realm_id=v_conn.realm_id and p.status='pushed'
    limit 1;
    if v_original_tax is not null then
      if v_original_customer is distinct from v_customer.qbo_customer_id then
        raise exception 'QuickBooks customer changed since the original sale; review the credit before pushing';
      end if;
      v_address:=v_original_address;
      v_tax_input:=v_tax_input || jsonb_build_object('original',v_original_tax);
    end if;
  end if;

  if p_preview then
    return jsonb_build_object('realmId',v_conn.realm_id,'connectionId',v_conn.id,'taxInput',v_tax_input);
  end if;
  if p_sales_tax is not null then
    if p_sales_tax->>'realmId' is distinct from v_conn.realm_id or p_sales_tax->>'customerRef' is distinct from v_customer.qbo_customer_id
       or v_tax_input is null or v_original_tax is not null then
      raise exception 'QuickBooks company, customer or tax treatment changed; review sales tax again' using errcode='MG409';
    end if;
    -- Keep the choice even if the provider fails before the first tax read.
    v_tax_input:=v_tax_input || jsonb_build_object('choice',p_sales_tax->>'code');
  end if;

  v_body:=jsonb_strip_nulls(jsonb_build_object(
    'CustomerRef',jsonb_build_object('value',v_customer.qbo_customer_id),
    'DocNumber',v_inv.invoice_no::text,'TxnDate',v_inv.issued_on,
    'DueDate',case when v_inv.kind='invoice' then v_inv.due_on end,
    'AllowOnlineACHPayment',case when v_inv.kind='invoice' then v_conn.allow_online_ach_payment end,
    'AllowOnlineCreditCardPayment',case when v_inv.kind='invoice' then v_conn.allow_online_credit_card_payment end,
    'BillAddr',v_address,'ShipAddr',v_address,'BillEmail',case when v_email is null then null else jsonb_build_object('Address',v_email) end,
    'Line',v_lines));
  v_reason:=coalesce(p_new_attempt_reason,'initial');
  v_key:=case when v_previous.id is null and p_new_attempt_reason is null then v_inv.qbo_idempotency_key else private.new_uuid() end;
  if v_key is distinct from v_inv.qbo_idempotency_key then update public.invoices set qbo_idempotency_key=v_key where id=p_invoice; end if;
  insert into public.qbo_pushes(brewery_id,invoice_id,connection_id,realm_id,entity_type,provider_request_id,
    request_body,local_snapshot,attempt_reason,supersedes_push_id)
  values(p_brewery,p_invoice,v_conn.id,v_conn.realm_id,case when v_inv.kind='credit_memo' then 'CreditMemo' else 'Invoice' end,
    v_key,v_body::text,jsonb_build_object('invoice',jsonb_build_object('id',v_inv.id,'kind',v_inv.kind,'invoiceNo',v_inv.invoice_no,
      'issuedOn',v_inv.issued_on,'dueOn',v_inv.due_on,'customerId',v_inv.customer_id,'qboCustomerId',v_customer.qbo_customer_id,
      'address',v_address,'email',v_email),'lines',v_snapshot_lines,'taxInput',v_tax_input),v_reason,v_previous.id)
  returning * into v_push;
  update public.invoices set qbo_sync_status='pending',qbo_sync_error=null where id=p_invoice;
  -- Withhold the POST key until tax is frozen. Older workers must not send a draft without tax.
  v_result:=jsonb_build_object('pushId',v_push.id,'providerRequestId',case when v_tax_input is null then v_push.provider_request_id end,
    'finishRequestId',v_push.finish_request_id,'requestBody',v_push.request_body,'entityType',v_push.entity_type,
    'realmId',v_push.realm_id,'connectionId',v_push.connection_id,'status',v_push.status,'taxInput',v_tax_input);
  return private.complete_command_request(p_request_id,v_result) || jsonb_build_object('mayPost',true);
end $function$;

-- record_invoice_payment is copied from 20261030032000_invoice_credit_balances.sql; only the sent-credit refusal is new.
create or replace function public.record_invoice_payment(
  p_brewery uuid, p_invoice uuid, p_amount_cents int, p_received_on date,
  p_method text, p_reference text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_inv public.invoices; v_tz text;
  v_total int; v_paid_before int; v_payment uuid; v_reference text := nullif(btrim(p_reference), '');
begin
  v_actor := private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'record_invoice_payment', p_request_id,
    jsonb_build_object('invoiceId', p_invoice, 'amountCents', p_amount_cents, 'receivedOn', p_received_on,
      'method', p_method, 'reference', v_reference));
  if v_replay is not null then return v_replay; end if;

  -- for update: start_qbo_push locks the same row, so a push and a payment serialize.
  select * into v_inv from public.invoices where id = p_invoice and brewery_id = p_brewery for update;
  if not found then raise exception 'invoice not found'; end if;
  if v_inv.kind <> 'invoice' then raise exception 'only an invoice takes a payment'; end if;
  if v_inv.qbo_invoice_id is not null then raise exception 'this invoice is in QuickBooks; record its payment there'; end if;
  if v_inv.written_off_at is not null then raise exception 'a written-off invoice takes no payment'; end if;
  -- Covers a historical invoice and one marked paid before a company change.
  if v_inv.paid_at is not null then raise exception 'this invoice is already paid'; end if;
  -- Any connection: a push frozen by a company or connection change also refuses.
  if exists (select 1 from public.qbo_pushes where invoice_id = p_invoice and brewery_id = p_brewery and status = 'pending')
    then raise exception 'a QuickBooks push of this invoice is unresolved; retry it first'; end if;
  -- Only an invoice whose identity a company change purged reaches this.
  if exists (select 1 from public.qbo_pushes where invoice_id = p_invoice and brewery_id = p_brewery and status = 'pushed')
    then raise exception 'this invoice was in a previous QuickBooks company; push it to the current one'; end if;
  -- Its credit memo is in QuickBooks, or a push of it is unresolved: QuickBooks must get the sale too.
  if exists (select 1 from public.invoice_lines original
      join public.invoice_lines credit on credit.credited_invoice_line_id = original.id and credit.brewery_id = original.brewery_id
      join public.qbo_pushes cp on cp.invoice_id = credit.invoice_id and cp.brewery_id = credit.brewery_id and cp.status in ('pending','pushed')
      where original.invoice_id = p_invoice and original.brewery_id = p_brewery)
    then raise exception 'a credit memo for this invoice is in QuickBooks or on its way; push the invoice and record its payment there'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'a payment must be more than $0.00'; end if;
  if p_received_on is null or p_method is null then raise exception 'a payment needs a received date and a method'; end if;
  if length(v_reference) > 200 then raise exception 'a payment reference is at most 200 characters'; end if;
  select timezone into v_tz from public.breweries where id = p_brewery;
  -- A date before issued_on is allowed: a prepayment.
  if p_received_on > (now() at time zone v_tz)::date then
    raise exception 'a payment cannot be received in the future'; end if;

  select subtotal_cents - local_credit_cents, local_paid_cents into v_total, v_paid_before
    from public.invoice_totals where invoice_id = p_invoice and brewery_id = p_brewery;
  -- Also refuses every payment on a $0.00 invoice: nothing is due.
  if p_amount_cents > v_total - v_paid_before then
    raise exception 'a payment cannot be more than the balance due'; end if;

  insert into public.invoice_payments (brewery_id, invoice_id, amount_cents, received_on, method, reference, recorded_by)
  values (p_brewery, p_invoice, p_amount_cents, p_received_on, p_method, v_reference, v_actor)
  returning id into v_payment;
  -- Paid in full: the brewery-local start of the latest received day among the
  -- unvoided payments, as record_historical_order dates paid_at. A backdated
  -- payment can complete the total, so this payment's day is not always the last.
  if v_paid_before + p_amount_cents = v_total then
    update public.invoices set paid_at = (select max(p.received_on) from public.invoice_payments p
        where p.invoice_id = p_invoice and p.brewery_id = p_brewery
          and not exists (select 1 from public.invoice_payment_voids v where v.payment_id = p.id and v.brewery_id = p.brewery_id)
      )::timestamp at time zone v_tz
      where id = p_invoice and brewery_id = p_brewery;
  end if;
  return private.complete_command_request(p_request_id, jsonb_build_object(
    'paymentId', v_payment, 'invoiceId', p_invoice, 'balanceCents', v_total - v_paid_before - p_amount_cents));
end $$;
