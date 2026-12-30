-- The order confirmation email called an order "order 4" and printed "2.00 ×" and
-- "2026-12-19". It now reads as the portal does: ORD-0004, 2 × and Dec 19, 2026 (#2817).
-- Copied from 20261224096130_buyer_email_names_account.sql with only those changes.
-- Emails already saved keep their words, so a retry sends the same message.
create or replace function private.queue_order_confirmation_email() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_customer text; v_subject text; v_text text;
begin
  if new.kind <> 'wholesale' or new.status <> 'confirmed' or old.status is distinct from 'submitted' then return new; end if;
  -- An email subject cannot hold a line break, which an imported name may.
  select c.name, regexp_replace(b.name || ': ' || private.doc_no('ORD', new.order_no) || ' confirmed for ' || c.name, '\s+', ' ', 'g'),
    'Your order ' || private.doc_no('ORD', new.order_no) || ' for ' || c.name || ' with ' || b.name || E' is confirmed.\n' ||
    case when new.requested_ship_date is null then '' else 'Requested ship date: ' || to_char(new.requested_ship_date, 'Mon FMDD, YYYY') || E'\n' end ||
    E'\n' || coalesce((select string_agg(trim_scale(ol.qty_ordered)::text || ' × ' || s.name, E'\n' order by ol.id)
      from public.order_lines ol join public.skus s on s.id=ol.sku_id and s.brewery_id=ol.brewery_id
      where ol.order_id=new.id and ol.brewery_id=new.brewery_id), '') ||
    E'\n\nThese are the details at confirmation. Check your customer portal for the current order.' ||
    coalesce(E'\nQuestions about this order? Call ' || b.name || ' at ' || nullif(btrim(b.customer_phone),'') || '.', '')
  into v_customer, v_subject, v_text
  from public.breweries b join public.customers c on c.id=new.customer_id and c.brewery_id=b.id where b.id=new.brewery_id;

  insert into private.order_email_deliveries(brewery_id,order_id,customer_id,user_id,recipient,payload,state,last_error)
  select new.brewery_id,new.id,new.customer_id,u.id,u.email,
    jsonb_build_object('to',u.email,'subject',v_subject,'text',v_text ||
      case when exists (select 1 from public.customer_users o where o.user_id=u.id and o.customer_id<>new.customer_id)
        then E'\nYour login has more than one customer account. To see this order, open Me and switch to ' || v_customer || '.' else '' end,
      'portal_path','/portal/orders/' || new.id),
    case when nullif(btrim(u.email),'') is null then 'blocked' else 'pending' end,
    case when nullif(btrim(u.email),'') is null then 'no_recipient' else null end
  from public.customer_users cu join auth.users u on u.id=cu.user_id
  where cu.customer_id=new.customer_id;
  if not found then
    insert into private.order_email_deliveries(brewery_id,order_id,customer_id,payload,state,last_error)
    values(new.brewery_id,new.id,new.customer_id,jsonb_build_object('subject',v_subject,'text',v_text),'blocked','no_recipient');
  end if;
  return new;
end $$;
revoke all on function private.queue_order_confirmation_email() from public, anon, authenticated, service_role;
