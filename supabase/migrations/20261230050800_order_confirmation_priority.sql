-- Copied from: 20261224091700_undelivered_order_email_count.sql; keep the existing grants and retry window.
create or replace function public.lease_order_emails(p_from text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d private.order_email_deliveries; v_now timestamptz := clock_timestamp(); v_result jsonb := '[]';
begin
  if nullif(btrim(p_from),'') is null then raise exception 'email sender required'; end if;
  for d in
    select * from private.order_email_deliveries
    where state in ('pending','sending') and next_attempt_at <= v_now
      and (lease_expires_at is null or lease_expires_at <= v_now)
    -- Confirmations precede weekly digests. Within each kind, oldest first.
    order by digest_week is not null, created_at, id limit 10 for update skip locked
  loop
    -- Resend keeps keys 24h. Stop at 23h rather than risk a duplicate after expiry.
    if d.first_attempt_at is not null and d.first_attempt_at + interval '23 hours' <= v_now then
      update private.order_email_deliveries set state='blocked',last_error='retry_window_expired',next_attempt_at=v_now,lease_token=null,lease_expires_at=null where id=d.id;
      continue;
    end if;
    if d.order_id is not null and exists (
      select 1 from public.orders o where o.id=d.order_id and o.brewery_id=d.brewery_id and o.status='cancelled'
    ) then
      update private.order_email_deliveries set state='suppressed',last_error='order_cancelled',lease_token=null,lease_expires_at=null where id=d.id;
      continue;
    end if;
    if not exists (select 1 from public.customer_users cu join auth.users u on u.id=cu.user_id
      join public.customers c on c.id=cu.customer_id
      where cu.customer_id=d.customer_id and cu.user_id=d.user_id and c.brewery_id=d.brewery_id and u.email=d.recipient) then
      update private.order_email_deliveries set state='suppressed',last_error='recipient_changed',lease_token=null,lease_expires_at=null where id=d.id;
      continue;
    end if;
    update private.order_email_deliveries set
      payload=case when first_attempt_at is null then payload || jsonb_build_object('from',p_from) else payload end,
      first_attempt_at=coalesce(first_attempt_at,v_now),state='sending',attempt_count=attempt_count+1,
      lease_token=private.new_uuid(),lease_expires_at=v_now+interval '10 minutes'
    where id=d.id returning * into d;
    v_result := v_result || jsonb_build_array(jsonb_build_object('id',d.id,'lease_token',d.lease_token,
      'lease_expires_at',d.lease_expires_at,'retry_before',d.first_attempt_at+interval '23 hours','payload',d.payload));
  end loop;
  return v_result;
end $$;
