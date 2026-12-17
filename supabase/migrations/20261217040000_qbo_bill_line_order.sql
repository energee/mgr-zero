-- A QuickBooks Bill lists its lines in the order the receipt was counted.
-- start_qbo_receipt_bill sorted the receipt's lines by their random uuid, so the
-- Bill's lines came out in a different order from the receipt on screen.
-- receipt_lines.seq (20261216213500_line_entry_order.sql) is the entry order;
-- the Bill's lines now sort by it.
--
-- The function is its only earlier definition, 20261017143000_receipt_qbo_bills.sql,
-- with that one sort key changed. A Bill already saved keeps the line order it
-- was frozen with: a retry resends the saved request unchanged.
create or replace function public.start_qbo_receipt_bill(p_brewery uuid,p_receipt uuid,p_request_id uuid,p_new_attempt_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_receipt public.receipts; v_conn public.qbo_connections; v_vendor public.vendors;
  v_po public.purchase_orders; v_bill private.qbo_receipt_bills; v_chain uuid[];
  v_replay jsonb; v_lines jsonb; v_key uuid; v_body jsonb;
begin
  perform private.assert_staff(p_brewery,array['admin']::public.staff_role[]);
  if p_new_attempt_reason is not null and p_new_attempt_reason<>'corrected' then raise exception 'invalid Bill attempt reason'; end if;
  v_replay:=private.claim_command_request(p_brewery,'post_receipt_bill',p_request_id,
    jsonb_strip_nulls(jsonb_build_object('receiptId',p_receipt,'newAttemptReason',p_new_attempt_reason)));
  select * into v_receipt from public.receipts where id=p_receipt and brewery_id=p_brewery;
  if not found then raise exception 'receipt not found'; end if;
  -- Same PO-before-receipt lock order as correct_purchase_receipt.
  select * into v_po from public.purchase_orders where id=v_receipt.po_id and brewery_id=p_brewery for update;
  select * into v_receipt from public.receipts where id=p_receipt and brewery_id=p_brewery for update;
  with recursive ancestors as (
    select id,corrects_receipt_id from public.receipts where id=p_receipt and brewery_id=p_brewery
    union all select r.id,r.corrects_receipt_id from public.receipts r join ancestors a on r.id=a.corrects_receipt_id
  ) select array_agg(id) into v_chain from ancestors;
  if v_replay is not null then
    select * into v_bill from private.qbo_receipt_bills where id=(v_replay->>'billAttemptId')::uuid and receipt_id=any(v_chain);
    if not found then raise exception 'Bill request snapshot missing'; end if;
  else
    select * into v_bill from private.qbo_receipt_bills where receipt_id=any(v_chain) order by created_at desc,id desc limit 1;
  end if;
  if v_bill.id is not null then
    select * into v_receipt from public.receipts where id=v_bill.receipt_id;
    if v_bill.status='push_failed' and (v_replay is not null or p_new_attempt_reason is null) then
      if v_replay is null then perform private.complete_command_request(p_request_id,jsonb_build_object('billAttemptId',v_bill.id)); end if;
      return jsonb_build_object('receiptId',v_bill.receipt_id,'status','push_failed','error',v_bill.error);
    end if;
    -- Completed Bills remain tied to their original company, even after reconnect.
    if v_bill.status='pushed' then
      if v_replay is null then perform private.complete_command_request(p_request_id,jsonb_build_object('billAttemptId',v_bill.id)); end if;
      return jsonb_build_object('receiptId',v_bill.receipt_id,'status','pushed','remoteId',v_bill.response->>'Id');
    end if;
    -- A pending attempt may have posted, so it stays bound to its company. A
    -- definitive rejection never posted; its corrected attempt uses the current one.
    if v_bill.status='pending' then
      select * into v_conn from public.qbo_connections where brewery_id=p_brewery and state='connected' for share;
      if not found or v_conn.id<>v_bill.connection_id or v_conn.realm_id<>v_bill.realm_id then
        raise exception 'QuickBooks connection changed; frozen Bill must be reconciled in its original company' using errcode='MG409';
      end if;
    end if;
    if p_new_attempt_reason='corrected' and v_replay is null then
      if v_bill.status<>'push_failed' then raise exception 'Only a definitive rejected Bill allows a corrected attempt; reconcile the pending Bill' using errcode='MG409'; end if;
      -- A rejected attempt is known not to have posted; preserve its immutable
      -- snapshot and use the latest receipt facts for the explicit new attempt.
      select * into v_receipt from public.receipts where id=p_receipt;
    else
      if v_replay is null then perform private.complete_command_request(p_request_id,jsonb_build_object('billAttemptId',v_bill.id)); end if;
      return jsonb_build_object('receiptId',v_bill.receipt_id,'status',v_bill.status,'mayPost',false,
        'error',v_bill.error,'providerRequestId',v_bill.provider_request_id,'requestBody',v_bill.request_body,'realmId',v_bill.realm_id,'connectionId',v_bill.connection_id);
    end if;
  end if;
  if p_new_attempt_reason='corrected' and v_bill.id is null then raise exception 'A corrected Bill requires a definitive rejected attempt'; end if;
  if exists(select 1 from public.receipts where corrects_receipt_id=p_receipt) then
    raise exception 'Receipt superseded; open its latest revision before posting a Bill';
  end if;
  select * into v_conn from public.qbo_connections where brewery_id=p_brewery and state='connected' for share;
  if not found then raise exception 'Connect QuickBooks in Settings → Accounting first'; end if;
  select * into v_vendor from public.vendors where id=v_po.vendor_id and brewery_id=p_brewery;
  if nullif(v_vendor.qbo_vendor_id,'') is null or v_vendor.qbo_realm_id is distinct from v_conn.realm_id then
    raise exception 'Map this vendor in Settings → Accounting → QuickBooks mappings';
  end if;
  if nullif(v_conn.qbo_purchase_account_id,'') is null then
    raise exception 'Map the purchase account for all materials in Settings → Accounting → QuickBooks mappings';
  end if;
  if exists(select 1 from public.receipt_lines rl left join public.material_movements m on m.id=rl.movement_id and m.brewery_id=rl.brewery_id
    where rl.receipt_id=p_receipt and rl.qty_counted>0 and (m.id is null or m.unit_cost_cents is null)) then
    raise exception 'Receipt material has no recorded unit cost; enter a priced PO and receipt before posting a Bill';
  end if;
  select jsonb_agg(jsonb_build_object('DetailType','AccountBasedExpenseLineDetail',
    'Description',coalesce(rl.material_name,mat.name)||' · '||rl.qty_counted::text||' '||coalesce(rl.purchase_uom::text,'purchase units'),
    'Amount',round(m.qty*m.unit_cost_cents)/100,
    'AccountBasedExpenseLineDetail',jsonb_build_object('AccountRef',jsonb_build_object('value',v_conn.qbo_purchase_account_id))) order by rl.seq)
    into v_lines from public.receipt_lines rl
    join public.material_movements m on m.id=rl.movement_id and m.brewery_id=rl.brewery_id
    join public.materials mat on mat.id=m.material_id and mat.brewery_id=m.brewery_id
    where rl.receipt_id=p_receipt and rl.qty_counted>0;
  if v_lines is null then raise exception 'A Bill requires a positive counted receipt quantity'; end if;
  v_key:=private.new_uuid();
  v_body:=jsonb_build_object('VendorRef',jsonb_build_object('value',v_vendor.qbo_vendor_id),'TxnDate',v_receipt.received_on,
    'DocNumber','MGR-'||left(replace(v_key::text,'-',''),17),'PrivateNote','MGR receipt bill '||v_key::text,'Line',v_lines);
  insert into private.qbo_receipt_bills(receipt_id,brewery_id,connection_id,realm_id,provider_request_id,request_body)
    values(p_receipt,p_brewery,v_conn.id,v_conn.realm_id,v_key,v_body::text) returning * into v_bill;
  update public.receipts set qbo_bill_request_id=v_key,qbo_bill_status='pending',qbo_bill_error=null where id=p_receipt;
  perform private.complete_command_request(p_request_id,jsonb_build_object('billAttemptId',v_bill.id));
  return jsonb_build_object('receiptId',p_receipt,'status','pending','mayPost',true,'providerRequestId',v_key,
    'requestBody',v_body::text,'realmId',v_conn.realm_id,'connectionId',v_conn.id);
end $$;
