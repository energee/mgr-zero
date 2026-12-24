-- How many emails an outage is holding back or has lost, for the hourly email
-- job's status. lease_order_emails blocks an expired email without returning
-- it, so the job saw nothing to do, answered 200, and its own alert closed as
-- the mail was lost.
--
-- Counted: an email still waiting an hour after its first attempt (the job has
-- had its turn to resend it), and one given up on within the last day (23 hours
-- of retries, then 24 more). So the count clears by itself. Not counted:
-- provider_rejected (one bad address, shown on its order) and no_recipient (a
-- customer with no portal buyer).
create function public.count_undelivered_order_emails() returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from private.order_email_deliveries
  where (state in ('pending','sending') and last_error='provider_uncertain' and first_attempt_at <= now() - interval '1 hour')
    or (state='blocked' and last_error='retry_window_expired' and first_attempt_at > now() - interval '47 hours');
$$;
revoke all on function public.count_undelivered_order_emails() from public, anon, authenticated, service_role;
grant execute on function public.count_undelivered_order_emails() to service_role;
