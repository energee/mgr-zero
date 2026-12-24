-- A buyer with two customer accounts could not tell which one an order
-- confirmation or a pre-order digest was for, and a confirmation gave no way to
-- call the brewery or open the order.

-- Copied from 20261012110100_adjust_after_pick_repicks.sql. New: the customer's
-- name, the brewery's phone when it has one, and, for a buyer on more than one
-- account, which account to switch to. All of it is saved in the payload, so a
-- retry sends the same words. portal_path is where link_order_emails finds the order.
create or replace function private.queue_order_confirmation_email() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_customer text; v_subject text; v_text text;
begin
  if new.kind <> 'wholesale' or new.status <> 'confirmed' or old.status is distinct from 'submitted' then return new; end if;
  -- An email subject cannot hold a line break, which an imported name may.
  select c.name, regexp_replace(b.name || ': order ' || new.order_no || ' confirmed for ' || c.name, '\s+', ' ', 'g'),
    'Your order ' || new.order_no || ' for ' || c.name || ' with ' || b.name || E' is confirmed.\n' ||
    case when new.requested_ship_date is null then '' else 'Requested ship date: ' || new.requested_ship_date || E'\n' end ||
    E'\n' || coalesce((select string_agg(ol.qty_ordered::text || ' × ' || s.name, E'\n' order by ol.id)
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

-- The database does not know the site's address, so the email job adds it to
-- each saved confirmation before leasing. Taking portal_path out makes this
-- happen once, and an email that has been attempted is never changed.
create function public.link_order_emails(p_origin text) returns void
language sql strict security definer set search_path = '' as $$
  update private.order_email_deliveries
  set payload = (payload - 'portal_path') || jsonb_build_object('text', (payload->>'text') || E'\nOpen the order: ' || p_origin || (payload->>'portal_path'))
  where state = 'pending' and first_attempt_at is null and payload ? 'portal_path';
$$;
revoke all on function public.link_order_emails(text) from public, anon, authenticated, service_role;
grant execute on function public.link_order_emails(text) to service_role;

-- Copied from 20261121120000_release_review_fixes.sql. New: customer_name, so
-- the digest can say which account it is for. A new column needs a new function.
drop function public.release_digest_rows();
create function public.release_digest_rows()
returns table(brewery_id uuid, brewery_name text, customer_id uuid, customer_name text, user_id uuid, digest_week date, today date, lift_days integer,
  brand text, package text, release_id uuid, sku_id uuid, ships_from date, orders_close_on date, new_this_week boolean,
  badge text, bbl_per_unit numeric, limit_left_bbl numeric, limit_lifts_on date, suggested_qty numeric)
language sql stable security definer set search_path = '' as $$
  -- digest_week is the week of the digest day, not of the run: moving the digest day mid-week, or catching up the day after, cannot send a second one.
  select b.id, b.name, c.id, c.name, u.id, date_trunc('week', d.day)::date, t.today, b.release_cap_lift_days, br.name, f.name, r.release_id, r.sku_id, r.ships_from, r.orders_close_on,
    -- New for the week after it opened to this customer, who may see releases some days late.
    rel.released_at + make_interval(days => coalesce(c.release_delay_days, 0)) >= now() - interval '7 days', r.badge, r.bbl_per_unit, r.limit_left_bbl, r.limit_lifts_on, s.qty
  from public.breweries b
  cross join lateral (select (now() at time zone b.timezone)::date as today) t
  -- The digest day is today, or was yesterday: a daily run that was missed is made up the next day.
  cross join lateral (select case when b.release_digest_dow = extract(dow from t.today)::int then t.today
                                  when b.release_digest_dow = extract(dow from t.today - 1)::int then t.today - 1 end as day) d
  join public.customers c on c.brewery_id = b.id
  join public.customer_users cu on cu.customer_id = c.id
  join auth.users u on u.id = cu.user_id and nullif(btrim(u.email), '') is not null
  cross join lateral private.customer_releases(c.id) r
  join public.releases rel on rel.id = r.release_id
  join public.skus sk on sk.id = r.sku_id and sk.brewery_id = b.id
  join public.brands br on br.id = sk.brand_id
  join public.formats f on f.id = sk.format_id
  left join lateral (select so.qty from private.suggested_order(b.id, c.id) so where so.release_id = r.release_id) s on true
  where d.day is not null and b.closed_at is null and r.from_batch
  order by c.id, u.id, r.ships_from, br.name, f.name;
$$;
revoke all on function public.release_digest_rows() from public, anon, authenticated, service_role;
grant execute on function public.release_digest_rows() to service_role;
